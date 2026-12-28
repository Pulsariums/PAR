/** The virtual video's clock: plays from a time at rate 1, or stands still. PAR reads it through its `clock` option. */
export class VirtualClock {
  private base = 0;
  private t0 = 0;
  playing = false;

  get time(): number { return this.playing ? this.base + (performance.now() - this.t0) / 1000 : this.base; }
  play(): void { if (!this.playing) { this.t0 = performance.now(); this.playing = true; } }
  pause(): void { this.base = this.time; this.playing = false; }
  seek(t: number): void { this.base = t; this.t0 = performance.now(); }
}
