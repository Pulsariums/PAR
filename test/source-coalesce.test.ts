// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { attachSourceHost } from '../src/source/workerHost';
import type { FromWorker, ToWorker } from '../src/source/protocol';

const HEAD = [
  '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 640', 'PlayResY: 360', '',
  '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  'Style: Default,Arial,20,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,10,10,10,1', '',
  '[Events]',
  'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
].join('\n');

const strips = (n: number): string => {
  let out = HEAD + '\n';
  for (let i = 0; i < n; i++) {
    out += `Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,{\\pos(10,10)\\clip(m ${10 + i} 0 l ${11 + i} 0 ${11 + i} 100 ${10 + i} 100)\\p1}m 0 0 l 100 0 100 100 0 100\n`;
  }
  return out;
};

const host = () => {
  let onMessage: ((e: { data: ToWorker }) => void) | null = null;
  const inbox: FromWorker[] = [];
  const scope = {
    postMessage: (m: FromWorker) => inbox.push(m),
    addEventListener: (_t: 'message', fn: (e: { data: ToWorker }) => void) => { onMessage = fn; },
  };
  attachSourceHost(scope);
  const send = (m: ToWorker): void => onMessage!({ data: m });
  const wait = async (op: FromWorker['op'], id: number): Promise<FromWorker> => {
    for (let i = 0; i < 400; i++) {
      const hit = inbox.find((m) => m.op === op && m.id === id);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`timeout waiting for ${op} ${id}`);
  };
  return { send, wait };
};

const quads = (n: number): string => {
  let out = HEAD + '\n';
  for (let i = 0; i < n; i++) {
    const x1 = 369.206 + i * 1.019;
    out += `Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,{\\pos(10,10)\\clip(m ${x1} 385.514 l ${x1 + 1.019} 385.514 ${x1 + 0.956} 914.365 ${x1 - 0.063} 914.365)\\p1}m 0 0 l 100 0 100 100 0 100\n`;
  }
  return out;
};

describe('worker host coalescing', () => {
  it('merges dense strip clips when coalesce is requested and leaves raw reads unchanged otherwise', async () => {
    const h = host();
    const blob = new Blob([strips(64)], { type: 'text/plain' });
    h.send({ op: 'open', id: 1, blob, kind: 'ass' });
    await h.wait('opened', 1);

    h.send({ op: 'read', id: 2, t0: 0, t1: 1 });
    const raw = await h.wait('window', 2);
    expect(raw.op === 'window' && raw.events).toHaveLength(64);

    h.send({ op: 'read', id: 3, t0: 0, t1: 1, coalesce: true });
    const merged = await h.wait('window', 3);
    expect(merged.op).toBe('window');
    if (merged.op !== 'window') return;
    expect(merged.events).toHaveLength(1);
    expect(merged.events[0].clip).toEqual([10, 0, 74, 100]);
    expect(merged.events[0].id.startsWith('coalesced:')).toBe(true);
  });

  it('carries the exact quad mask of slanted strips across the worker boundary', async () => {
    const h = host();
    const blob = new Blob([quads(64)], { type: 'text/plain' });
    h.send({ op: 'open', id: 1, blob, kind: 'ass' });
    await h.wait('opened', 1);

    h.send({ op: 'read', id: 2, t0: 0, t1: 1, coalesce: true });
    const merged = await h.wait('window', 2);
    expect(merged.op).toBe('window');
    if (merged.op !== 'window') return;
    expect(merged.events).toHaveLength(1);
    expect(merged.events[0].clip).toBeUndefined();
    expect(merged.events[0].vclip).toBeUndefined();
    const q = Array.from(merged.events[0].quads ?? []);
    expect(q).toHaveLength(64 * 8);
    expect(q.slice(0, 8).map((n) => Math.round(n * 1000) / 1000)).toEqual([
      369.206, 385.514, 370.225, 385.514, 370.162, 914.365, 369.143, 914.365,
    ]);
  });
});
