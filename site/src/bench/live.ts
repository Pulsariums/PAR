import type { Frame } from './sampler';

const WINDOW_MS = 1000;

/** The live numbers under the picture: rolling frame rate over the last second and the newest frame's values. */
export class LivePanel {
  private recent: Frame[] = [];
  private shown = 0;
  constructor(private readonly host: HTMLElement, private readonly fps: () => number) {}

  reset(): void {
    this.recent = [];
    this.host.querySelectorAll<HTMLElement>('[data-live]').forEach((d) => { d.textContent = '–'; d.className = 'mono'; });
  }

  push(f: Frame): void {
    this.recent.push(f);
    while (this.recent.length && this.recent[0]!.at < f.at - WINDOW_MS) this.recent.shift();
    const now = performance.now();
    if (now - this.shown < 200) return;
    this.shown = now;
    const span = this.recent.reduce((s, x) => s + x.gap, 0);
    const worst = this.recent.reduce((m, x) => Math.max(m, x.gap), 0);
    const par = this.recent.map((x) => x.parMs).filter((x): x is number => x !== null);
    const fps = this.fps();
    const lag = f.parMedia === null ? 0 : Math.max(0, Math.floor(f.videoMedia * fps + 1e-6) - Math.floor(f.parMedia * fps + 1e-6));
    this.set('fps', span > 0 ? (this.recent.length * 1000 / span).toFixed(1) : '–', span > 0 && this.recent.length * 1000 / span < fps - 1);
    this.set('frame', `${worst.toFixed(1)} ms`, worst > 33.4);
    this.set('par', par.length ? `${Math.max(...par).toFixed(1)} ms` : '0', par.some((x) => x > 8));
    this.set('behind', lag ? `${lag} · ${Math.round(lag * 1000 / fps)} ms` : '0', lag > 0);
    this.set('pending', `${f.pending}${f.missing ? ` / ${f.missing}` : ''}`, f.missing > 0);
    this.set('comp', `${f.compositeMs.toFixed(1)} ms`, f.compositeMs > 8);
    this.set('cpu', f.busyPct === null ? '–' : `${f.busyPct}%`, (f.busyPct ?? 0) > 50);
    this.set('ready', `${f.readyS} s`, f.readyS < 0.5);
    this.set('lines', `${f.domLines} / ${f.canvasLines}`, false);
    this.set('sprite', `${f.spriteMB} MB`, false);
    this.set('heap', f.heapMB === null ? '–' : `${f.heapMB} MB`, false);
  }

  private set(k: string, v: string, bad: boolean): void {
    const d = this.host.querySelector<HTMLElement>(`[data-live="${k}"]`);
    if (!d) return;
    d.textContent = v;
    d.className = bad ? 'mono bad' : 'mono';
  }
}
