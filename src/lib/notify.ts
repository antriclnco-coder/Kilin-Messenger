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
