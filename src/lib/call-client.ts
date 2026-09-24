"use client";

/*
  WebRTC-сторона звонков: peer connection, микрофон и обмен сигналингом
  через /api/calls. Компонент звонка только рисует UI, вся логика — здесь.

  Сигналинг — опрос раз в секунду, поэтому offer и answer отправляются
  вместе с уже собранными ICE-кандидатами (ждём сбор до 1,2 с): собеседнику
  не нужно ловить их по одному. Опоздавшие кандидаты досылаются отдельно,
  но только когда звонок уже есть на сервере — раньше им некуда лечь.

  Аудио-обработка микрофона включена вся: эхоподавление, шумодав и
  авторегуляция усиления — «как в телефоне» без ручных настроек.
*/

export type Sdp = { type: string; sdp: string };

export type CallPhase = "idle" | "calling" | "incoming" | "connecting" | "active" | "ended";

// good — всё хорошо, weak — потери или большая задержка, lost — связь пропала.
export type CallQuality = "good" | "weak" | "lost";

export type CallSignal = {
  call: {
    id: string;
    chatId: string;
    status: "ringing" | "active" | "ended";
    role: "from" | "to";
    rev: number;
    endedBy: "from" | "to" | null;
    lost: boolean;
    offer: Sdp | null;
    answer: Sdp | null;
  } | null;
  ice: RTCIceCandidateInit[];
};

const GATHER_MS = 1200;
const FALLBACK_ICE: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] },
];

let iceServers: { servers: RTCIceServer[]; until: number } | null = null;

// Список STUN/TURN с сервера (там же временные логины TURN). Кэшируем
// на 10 минут, чтобы звонок не ждал лишний запрос.
export async function loadIceServers(): Promise<RTCIceServer[]> {
  if (iceServers && iceServers.until > Date.now()) return iceServers.servers;
  try {
    const response = await fetch("/api/calls/ice-servers", { cache: "no-store" });
    const data = (await response.json()) as { iceServers?: RTCIceServer[] };
    if (response.ok && data.iceServers?.length) {
      iceServers = { servers: data.iceServers, until: Date.now() + 10 * 60_000 };
      return data.iceServers;
    }
  } catch {
    // Нет сети — попробуем хотя бы STUN.
  }
  return FALLBACK_ICE;
}

async function getMicStream(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("Браузер не даёт доступ к микрофону");
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : "";
    throw new Error(
      name === "NotAllowedError" ? "Нет доступа к микрофону — разрешите его в настройках" : "Не удалось включить микрофон",
    );
  }
}

// Один аудиоэлемент на соединение — гасим его при cleanup.
let remoteAudio: HTMLAudioElement | null = null;

function playRemote(stream: MediaStream): void {
  if (!remoteAudio) {
    remoteAudio = new Audio();
    remoteAudio.setAttribute("playsinline", "");
  }
  remoteAudio.srcObject = stream;
  remoteAudio.autoplay = true;
  void remoteAudio.play().catch(() => {
    // Автоплей заблокирован — повторяем на следующем касании.
    const resume = () => void remoteAudio?.play().catch(() => undefined);
    window.addEventListener("pointerdown", resume, { once: true });
  });
}

function stopRemoteAudio(): void {
  if (remoteAudio) {
    remoteAudio.srcObject = null;
    remoteAudio.pause();
  }
}

// Ждём, пока браузер соберёт кандидатов, но не дольше limit: мёртвый
// TURN-сервер иначе держал бы звонок на десятки секунд. Появился
// relay-кандидат — дальше ждать незачем: через TURN соединится всегда.
function waitForGathering(pc: RTCPeerConnection, limit: number): Promise<void> {
  return new Promise((resolve) => {
    let relayTimer = 0;
    const done = () => {
      clearTimeout(timer);
      clearTimeout(relayTimer);
      pc.removeEventListener("icegatheringstatechange", check);
      pc.removeEventListener("icecandidate", onCandidate);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === "complete") done();
    };
    const onCandidate = (event: RTCPeerConnectionIceEvent) => {
      if (event.candidate?.type === "relay" && !relayTimer) relayTimer = window.setTimeout(done, 300);
    };
    const timer = window.setTimeout(done, limit);
    pc.addEventListener("icegatheringstatechange", check);
    pc.addEventListener("icecandidate", onCandidate);
    // Состояние могло смениться до подписки.
    window.setTimeout(check, 0);
  });
}

export type CallStats = { rtt: number | null; lost: number; received: number };

export type CallSession = {
  pc: RTCPeerConnection;
  cleanup: () => void;
  setMuted: (muted: boolean) => void;
  // Кандидат собеседника. Пришедшие раньше remote description WebRTC
  // отбрасывает, поэтому они копятся до setRemoteDescription.
  applyCandidate: (candidate: RTCIceCandidateInit) => Promise<void>;
  // Offer с собранными кандидатами; iceRestart — переподключение.
  makeOffer: (iceRestart?: boolean) => Promise<Sdp>;
  // Принять offer собеседника и вернуть answer.
  acceptOffer: (offer: Sdp) => Promise<Sdp>;
  applyAnswer: (answer: Sdp) => Promise<void>;
  // Описание дошло до сервера — можно досылать опоздавших кандидатов.
  resumeTrickle: () => void;
  readStats: () => Promise<CallStats>;
};

export async function createCallSession(
  onIce: (candidate: RTCIceCandidate) => void,
): Promise<CallSession> {
  const [stream, servers] = await Promise.all([getMicStream(), loadIceServers()]);
  const pc = new RTCPeerConnection({ iceServers: servers, bundlePolicy: "max-bundle" });
  stream.getAudioTracks().forEach((track) => pc.addTrack(track, stream));

  let trickle = false;
  let held: RTCIceCandidate[] = [];
  pc.onicecandidate = (event) => {
    if (!event.candidate) return;
    if (trickle) onIce(event.candidate);
    else held.push(event.candidate);
  };
  pc.ontrack = (event) => playRemote(event.streams[0] ?? new MediaStream([event.track]));

  const pending: RTCIceCandidateInit[] = [];
  const flushPending = async () => {
    while (pending.length > 0) {
      const candidate = pending.shift() as RTCIceCandidateInit;
      await pc.addIceCandidate(candidate).catch(() => undefined);
    }
  };

  // Локальное описание со всем, что успели собрать. Собранные до этого
  // кандидаты уже внутри SDP, отдельно их слать не нужно.
  const snapshot = async (): Promise<Sdp> => {
    await waitForGathering(pc, GATHER_MS);
    const description = pc.localDescription as RTCSessionDescription;
    held = [];
    return { type: description.type, sdp: description.sdp };
  };

  return {
    pc,
    setMuted: (muted) => stream.getAudioTracks().forEach((track) => (track.enabled = !muted)),
    cleanup: () => {
      stream.getTracks().forEach((track) => track.stop());
      pc.onconnectionstatechange = null;
      pc.close();
      stopRemoteAudio();
    },
    applyCandidate: async (candidate) => {
      if (!pc.remoteDescription) {
        pending.push(candidate);
        return;
      }
      await pc.addIceCandidate(candidate);
    },
    makeOffer: async (iceRestart = false) => {
      trickle = false;
      await pc.setLocalDescription(await pc.createOffer({ iceRestart }));
      return snapshot();
    },
    acceptOffer: async (offer) => {
      trickle = false;
      await pc.setRemoteDescription(offer as RTCSessionDescriptionInit);
      await flushPending();
      await pc.setLocalDescription(await pc.createAnswer());
      return snapshot();
    },
    applyAnswer: async (answer) => {
      await pc.setRemoteDescription(answer as RTCSessionDescriptionInit);
      await flushPending();
    },
    resumeTrickle: () => {
      trickle = true;
      held.forEach(onIce);
      held = [];
    },
    readStats: async () => {
      const stats = await pc.getStats();
      const result: CallStats = { rtt: null, lost: 0, received: 0 };
      stats.forEach((report) => {
        if (
          report.type === "candidate-pair" &&
          report.state === "succeeded" &&
          report.nominated &&
          typeof report.currentRoundTripTime === "number"
        ) {
          result.rtt = report.currentRoundTripTime;
        }
        if (report.type === "inbound-rtp" && report.kind === "audio") {
          result.lost += report.packetsLost ?? 0;
          result.received += report.packetsReceived ?? 0;
        }
      });
      return result;
    },
  };
}

type SignalResult = { ok: boolean; data: { error?: string; rev?: number; call?: { id: string } } };

export async function sendSignal(body: Record<string, unknown>): Promise<SignalResult> {
  try {
    const response = await fetch("/api/calls", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { ok: response.ok, data: await response.json().catch(() => ({})) };
  } catch {
    return { ok: false, data: { error: "Нет соединения с сервером" } };
  }
}

// Ошибка сети — исключение: «звонка нет» и «не дозвонились до сервера»
// для клиента разные вещи.
export async function pollSignal(chatId: string | null): Promise<CallSignal> {
  const url = chatId ? `/api/calls?chatId=${encodeURIComponent(chatId)}` : "/api/calls";
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`calls ${response.status}`);
  return (await response.json()) as CallSignal;
}
