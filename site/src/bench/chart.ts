import type { Series } from './summary';

const css = (name: string, fallback: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/**
 * One run over time on a canvas: frame time as bars (left axis, ms, a line at 33 ms) and memory as two lines
 * (right axis, MB: JS heap and PAR's sprite cache). Pure drawing; sizes to the canvas' CSS width.
 */
export const drawSeries = (canvas: HTMLCanvasElement, s: Series): void => {
  const dpr = devicePixelRatio || 1;
  const w = Math.max(200, canvas.clientWidth), h = canvas.clientHeight || 180;
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  const x = canvas.getContext('2d')!;
  x.scale(dpr, dpr);
  x.clearRect(0, 0, w, h);
  const n = s.at.length;
  if (!n) return;
  const padL = 34, padR = 40, padT = 8, padB = 18;
  const W = w - padL - padR, H = h - padT - padB;
  const t0 = s.at[0]!, t1 = Math.max(t0 + 1, s.at[n - 1]!);
  const msMax = Math.max(50, ...s.frameMs) * 1.05;
  const mem = [...s.heapMB.filter((v): v is number => v !== null), ...s.spriteMB];
  const mbMax = Math.max(1, ...mem) * 1.1;
  const px = (t: number): number => padL + ((t - t0) / (t1 - t0)) * W;
  const pyMs = (v: number): number => padT + H - (Math.min(v, msMax) / msMax) * H;
  const pyMb = (v: number): number => padT + H - (v / mbMax) * H;
  const line = css('--line', '#ccc'), muted = css('--muted', '#666'), bad = css('--bad', '#b00');
  x.font = '10px system-ui, sans-serif';
  x.fillStyle = muted;
  x.strokeStyle = line;
  x.lineWidth = 1;
  for (const v of [16.7, 33.4, 50]) {
    if (v > msMax) continue;
    x.beginPath(); x.moveTo(padL, pyMs(v)); x.lineTo(padL + W, pyMs(v)); x.stroke();
    x.fillText(`${Math.round(v)}`, 4, pyMs(v) + 3);
  }
  x.fillText(`${Math.round(mbMax)} MB`, w - padR + 4, padT + 8);
  x.fillText(`${((t1 - t0) / 1000).toFixed(1)} s`, padL + W - 30, h - 4);
  const bw = Math.max(1, W / n - 0.5);
  for (let i = 0; i < n; i++) {
    const v = s.frameMs[i]!;
    x.fillStyle = v > 50 ? bad : v > 33.4 ? css('--b-reg', '#a35b00') : css('--b-in', '#1d5fd1');
    const y = pyMs(v);
    x.fillRect(px(s.at[i]!), y, bw, padT + H - y);
  }
  const path = (vals: Array<number | null>, color: string): void => {
    x.strokeStyle = color; x.lineWidth = 2; x.beginPath();
    let started = false;
    vals.forEach((v, i) => { if (v === null) return; const X = px(s.at[i]!), Y = pyMb(v); if (started) x.lineTo(X, Y); else { x.moveTo(X, Y); started = true; } });
    x.stroke();
  };
  path(s.heapMB, css('--b-res', '#11743f'));
  path(s.spriteMB, css('--accent', '#5b3df5'));
};
