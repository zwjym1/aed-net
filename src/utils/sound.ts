class Sound {
  private context?: AudioContext;
  private voices = new Set<OscillatorNode>();
  private active = true;

  get enabled(): boolean {
    return this.active;
  }

  set enabled(value: boolean) {
    this.active = value;
    if (!value) this.stop();
  }

  unlock(): void {
    if (!this.enabled || typeof AudioContext === "undefined") return;
    try {
      const ctx = this.context ??= new AudioContext();
      if (ctx.state === "suspended") void ctx.resume().catch(() => {});
    } catch {
      // 浏览器禁止音频时仍可使用视觉监护。
    }
  }

  toggle(): boolean {
    this.enabled = !this.enabled;
    if (this.enabled) this.unlock();
    return this.enabled;
  }

  stop(): void {
    for (const voice of this.voices) voice.stop();
    this.voices.clear();
  }

  private play(frequencies: number[], duration: number, volume: number, sweepTo?: number): void {
    const ctx = this.context;
    if (!this.enabled || ctx?.state !== "running") return;
    const now = ctx.currentTime;
    for (const hz of frequencies) {
      const voice = ctx.createOscillator();
      const gain = ctx.createGain();
      voice.frequency.setValueAtTime(hz, now);
      if (sweepTo) voice.frequency.exponentialRampToValueAtTime(sweepTo, now + duration);
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(volume, now + 0.006);
      gain.gain.setValueAtTime(volume, now + duration * 0.7);
      gain.gain.linearRampToValueAtTime(0, now + duration);
      voice.connect(gain).connect(ctx.destination);
      this.voices.add(voice);
      voice.onended = () => {
        this.voices.delete(voice);
        voice.disconnect();
        gain.disconnect();
      };
      voice.start(now);
      voice.stop(now + duration);
    }
  }

  tap(): void {
    this.play([560], 0.045, 0.025);
  }

  scan(): void {
    this.play([240], 0.38, 0.025, 1240);
  }

  pickup(): void {
    this.play([784, 1174.66], 0.21, 0.03);
  }

  beat(): void {
    this.play([1050], 0.075, 0.035);
  }

  flatline(): void {
    this.play([880], 0.8, 0.045);
  }

  revive(): void {
    this.play([659.25, 987.77], 0.42, 0.035);
  }

  dispose(): void {
    this.stop();
    void this.context?.close().catch(() => {});
    this.context = undefined;
  }
}

export const sound = new Sound();
