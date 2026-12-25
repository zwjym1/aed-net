type Channel = "effects" | "music";
const cues = {
  tap: [69], period: [62, 69], building: [65, 72], lift: [60, 65],
  drop: [67, 60], invalid: [48], plan: [57, 64, 72], export: [62, 69, 76],
};
const beat = 60 / 72;
const chords = [
  [38, 53, 57, 64], [34, 53, 57, 60], [41, 52, 55, 60], [36, 50, 55, 64],
  [43, 53, 58, 62], [38, 52, 57, 65], [34, 50, 57, 60], [36, 52, 55, 62],
];
const key = "aed-net.audio.v1";

function tone(bus: GainNode, note: number, start: number, duration: number, level: number, attack = 0.006) {
  const ctx = bus.context;
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.frequency.value = 440 * 2 ** ((note - 69) / 12);
  env.gain.setValueAtTime(0, start);
  env.gain.linearRampToValueAtTime(level, start + attack);
  env.gain.exponentialRampToValueAtTime(0.00001, start + duration);
  osc.connect(env).connect(bus);
  osc.onended = () => {
    osc.disconnect();
    env.disconnect();
  };
  osc.start(start);
  osc.stop(start + duration);
  return osc;
}

class DispatchAudio {
  private ctx?: AudioContext;
  private day?: GainNode;
  private night?: GainNode;
  private dark = false;
  private timer?: number;
  private last = -Infinity;
  effects = true;
  music = false;

  constructor() {
    try {
      const prefs = JSON.parse(localStorage.getItem(key) ?? "{}");
      this.effects = prefs?.effects !== false;
      this.music = prefs?.music === true;
    } catch { /* 使用默认值 */ }
  }

  unlock() {
    if (typeof AudioContext === "undefined" || document.hidden) return;
    if (!this.ctx) {
      try { this.ctx = new AudioContext(); } catch { return; }
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
          this.stopMusic();
          void this.ctx?.suspend().catch(() => {});
        } else this.unlock();
      });
    }
    if (this.ctx.state !== "running") void this.ctx.resume().catch(() => {});
    if (this.music && !this.day) this.startMusic(this.ctx);
  }

  toggle(channel: Channel) {
    this[channel] = !this[channel];
    try {
      localStorage.setItem(key, JSON.stringify({ effects: this.effects, music: this.music }));
    } catch { /* 本次会话内仍可切换 */ }
    if (this[channel]) this.unlock();
    else if (channel === "music") this.stopMusic();
    return this[channel];
  }

  play(cue: keyof typeof cues) {
    const ctx = this.ctx;
    if (!this.effects || !ctx || document.hidden || ctx.currentTime - this.last < 0.075) return;
    this.last = ctx.currentTime;
    const out = ctx.createGain();
    out.connect(ctx.destination);
    cues[cue].forEach((note, i) => tone(out, note, this.last + i * 0.065, cue === "tap" ? 0.07 : 0.22, 0.032));
  }

  setNight(value: boolean) {
    if (value === this.dark) return;
    this.dark = value;
    if (this.ctx && this.day && this.night) {
      this.day.gain.setTargetAtTime(value ? 0 : 1, this.ctx.currentTime, 0.55);
      this.night.gain.setTargetAtTime(value ? 1 : 0, this.ctx.currentTime, 0.55);
    }
  }

  private startMusic(ctx: AudioContext) {
    const day = this.day = ctx.createGain();
    const night = this.night = ctx.createGain();
    day.gain.value = this.dark ? 0 : 1;
    night.gain.value = this.dark ? 1 : 0;
    day.connect(ctx.destination);
    night.connect(ctx.destination);
    let bar = 0, next = ctx.currentTime + 0.03;
    const schedule = () => {
      if (ctx.currentTime + 0.3 < next) return;
      next = Math.max(next, ctx.currentTime);
      const chord = chords[bar];
      for (const bus of [day, night]) {
        const dim = bus === night;
        chord.forEach((n, i) => tone(bus, dim && i === 3 ? n - 12 : n, next, beat * 6, dim ? 0.006 : 0.008, beat * 1.6));
        for (const b of [0, 2.5]) tone(bus, chord[0] + 12, next + b * beat, 0.24, dim ? 0.008 : 0.012, 0.02);
        const note = chord[1 + (bar * 2) % 3] + (dim ? 0 : 12);
        const at = next + (bar % 2 ? 1.5 : 0.5) * beat;
        tone(bus, note, at, 2.6, dim ? 0.009 : 0.013);
        tone(bus, note + 12, at, 0.42, dim ? 0.001 : 0.004);
      }
      bar = (bar + 1) % chords.length;
      next += beat * 4;
    };
    schedule();
    this.timer = window.setInterval(schedule, 150);
  }

  private stopMusic() {
    window.clearInterval(this.timer);
    for (const bus of [this.day, this.night]) {
      if (bus) bus.gain.setTargetAtTime(0, bus.context.currentTime, 0.035);
    }
    this.day = this.night = undefined;
  }
}

export const audio = new DispatchAudio();
