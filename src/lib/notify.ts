/*
  Звук и вибрация для уведомлений о новых сообщениях.

  AudioContext можно создать только после жеста пользователя (политика
  автоплея), поэтому он «заряжается» на первом pointerdown/keydown, а до
  этого playChime() молчит — это лучше, чем падать или копить ошибку.
*/

let ctx: AudioContext | null = null;

export function primeAudio() {
  if (typeof window === "undefined") return;
  if (!ctx) {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    ctx = new Ctor();
  }
  if (ctx.state === "suspended") void ctx.resume();
}

// Короткий мягкий «поп» — две ноты с быстрым затуханием, как у системных
// уведомлений. Без внешних файлов: синтез на месте.
export function playChime() {
  if (!ctx || ctx.state !== "running") return;
  const start = ctx.currentTime;

  // E5 → A5: узнаваемый подъём, тише и короче push-звука iOS.
  const notes: { freq: number; at: number }[] = [
    { freq: 659.25, at: 0 },
    { freq: 880, at: 0.09 },
  ];

  for (const { freq, at } of notes) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    const t = start + at;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.12, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.4);
  }
}

export function vibrate() {
  if (typeof navigator === "undefined" || !("vibrate" in navigator)) return;
  try {
    navigator.vibrate([10, 40, 10]);
  } catch {
    // Вибромотор недоступен — не важно.
  }
}

/*
  Звуки звонка. "ringback" — гудки у звонящего (425 Гц: секунда тона,
  три тишины, как в телефонной сети), "ring" — мелодия входящего.
  Возвращает функцию остановки; без «заряженного» AudioContext молчит.
*/
export function playCallTone(kind: "ring" | "ringback"): () => void {
  if (!ctx || ctx.state !== "running") return () => undefined;
  const audio = ctx;
  const out = audio.createGain();
  out.gain.value = kind === "ring" ? 0.14 : 0.08;
  out.connect(audio.destination);

  const beep = (freq: number, at: number, length: number) => {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(1, at + 0.02);
    gain.gain.setValueAtTime(1, at + length - 0.03);
    gain.gain.linearRampToValueAtTime(0, at + length);
    osc.connect(gain).connect(out);
    osc.start(at);
    osc.stop(at + length + 0.05);
  };

  const cycle = () => {
    const t = audio.currentTime + 0.05;
    if (kind === "ringback") {
      beep(425, t, 1);
    } else {
      // Короткая «трель»: две пары нот, как у мессенджеров.
      [0, 0.18, 0.6, 0.78].forEach((offset, i) => beep(i % 2 ? 880 : 660, t + offset, 0.15));
      vibrate();
    }
  };
  cycle();
  const timer = window.setInterval(cycle, kind === "ringback" ? 4000 : 2500);
  return () => {
    clearInterval(timer);
    out.gain.setTargetAtTime(0, audio.currentTime, 0.02);
    window.setTimeout(() => out.disconnect(), 200);
  };
}
