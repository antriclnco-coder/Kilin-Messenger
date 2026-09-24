"use client";

/*
  WebRTC-сторона звонков: peer connection, микрофон и обмен сигналингом
  через /api/calls. Компонент звонка только рисует UI, вся логика — здесь.

  Аудио-обработка микрофона включена вся: эхоподавление, шумодав и
  авторегуляция усиления — это даёт «как в телефоне» без ручных настроек.
  Для пробития симметричных NAT (мобильные операторы) добавлен публичный
  TURN openrelay — STUN alone часто не хватает сотовым сетям.
*/

const ICE_SERVERS: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] },
  {
    // Публичный бесплатный TURN openrelay: адреса менялись, держим оба варианта.
    urls: [
      "turn:standard.relay.metered.ca:80",
      "turn:standard.relay.metered.ca:443",
      "turn:standard.relay.metered.ca:443?transport=tcp",
      "turn:openrelay.metered.ca:80",
      "turn:openrelay.metered.ca:443",
      "turn:openrelay.metered.ca:443?transport=tcp",
    ],
    username: "openrelayproject",
    credential: "openrelayproject",
  },
];

export type CallPhase = "idle" | "calling" | "incoming" | "connecting" | "active";

export type CallSignal = {
  call: {
    id: string;
    chatId: string;
    status: "ringing" | "active" | "ended";
    role: "from" | "to";
    endedBy: "from" | "to" | null;
    offer: { type: string; sdp: string } | null;
    answer: { type: string; sdp: string } | null;
  } | null;
  ice: RTCIceCandidateInit[];
};

async function getMicStream(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });
}

function createPeer(
  onIce: (candidate: RTCIceCandidate) => void,
  onRemoteStream: (stream: MediaStream) => void,
): RTCPeerConnection {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  pc.onicecandidate = (event) => {
    if (event.candidate) onIce(event.candidate);
  };
  pc.ontrack = (event) => onRemoteStream(event.streams[0]);
  return pc;
}

// Один аудиоэлемент на соединение — гасим его при cleanup.
let remoteAudio: HTMLAudioElement | null = null;

function playRemote(stream: MediaStream): void {
  if (!remoteAudio) {
    remoteAudio = new Audio();
  }
  remoteAudio.srcObject = stream;
  remoteAudio.autoplay = true;
  void remoteAudio.play().catch(() => {
    // Автоплей заблокирован — после тапа по «принять» жест уже был,
    // но на всякий случай повторяем на следующем касании.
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

export type CallSession = {
  pc: RTCPeerConnection;
  localStream: MediaStream;
  cleanup: () => void;
  setMuted: (muted: boolean) => void;
  // Кандидаты, пришедшие раньше remote description: WebRTC их отбрасывает,
  // поэтому копим и применяем после setRemoteDescription.
  applyCandidate: (candidate: RTCIceCandidateInit) => Promise<void>;
  flushPendingCandidates: () => Promise<void>;
};

function makeCandidateQueue(pc: RTCPeerConnection) {
  const pending: RTCIceCandidateInit[] = [];
  const applyCandidate = async (candidate: RTCIceCandidateInit) => {
    if (!pc.remoteDescription) {
      pending.push(candidate);
      return;
    }
    await pc.addIceCandidate(new RTCIceCandidate(candidate));
  };
  const flushPendingCandidates = async () => {
    while (pending.length > 0) {
      const candidate = pending.shift() as RTCIceCandidateInit;
      await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => undefined);
    }
  };
  return { pending, applyCandidate, flushPendingCandidates };
}

// Инициатор: звоним в чат.
export async function startCallSession(
  chatId: string,
  onIce: (candidate: RTCIceCandidate) => void,
): Promise<CallSession> {
  const stream = await getMicStream();
  const pc = createPeer(onIce, playRemote);
  stream.getAudioTracks().forEach((track) => pc.addTrack(track, stream));

  const offer = await pc.createOffer({ offerToReceiveAudio: true });
  await pc.setLocalDescription(offer);

  const queue = makeCandidateQueue(pc);

  const response = await fetch("/api/calls", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "start", chatId, sdp: offer, role: "from" }),
  });
  if (!response.ok) {
    stream.getTracks().forEach((track) => track.stop());
    pc.close();
    const data = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? "Не удалось позвонить");
  }

  return {
    pc,
    localStream: stream,
    setMuted: (muted) => stream.getAudioTracks().forEach((t) => (t.enabled = !muted)),
    cleanup: () => {
      stream.getTracks().forEach((track) => track.stop());
      pc.close();
      stopRemoteAudio();
    },
    applyCandidate: queue.applyCandidate,
    flushPendingCandidates: queue.flushPendingCandidates,
  };
}

// Принимающий: поднял трубку.
export async function acceptCallSession(
  offer: { type: string; sdp: string },
  chatId: string,
  onIce: (candidate: RTCIceCandidate) => void,
): Promise<CallSession> {
  const stream = await getMicStream();
  const pc = createPeer(onIce, playRemote);
  stream.getAudioTracks().forEach((track) => pc.addTrack(track, stream));

  const queue = makeCandidateQueue(pc);
  await pc.setRemoteDescription(new RTCSessionDescription(offer as RTCSessionDescriptionInit));
  await queue.flushPendingCandidates();
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);

  const response = await fetch("/api/calls", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "answer", chatId, sdp: answer, role: "to" }),
  });
  if (!response.ok) {
    stream.getTracks().forEach((track) => track.stop());
    pc.close();
    throw new Error("Не удалось принять звонок");
  }

  return {
    pc,
    localStream: stream,
    setMuted: (muted) => stream.getAudioTracks().forEach((t) => (t.enabled = !muted)),
    cleanup: () => {
      stream.getTracks().forEach((track) => track.stop());
      pc.close();
      stopRemoteAudio();
    },
    applyCandidate: queue.applyCandidate,
    flushPendingCandidates: queue.flushPendingCandidates,
  };
}

export async function sendSignal(body: Record<string, unknown>): Promise<void> {
  await fetch("/api/calls", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function pollSignal(chatId: string | null): Promise<CallSignal> {
  const url = chatId ? `/api/calls?chatId=${encodeURIComponent(chatId)}` : "/api/calls";
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) return { call: null, ice: [] };
  return (await response.json()) as CallSignal;
}
