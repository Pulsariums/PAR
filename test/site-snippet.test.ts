import { describe, expect, it } from 'vitest';

import { buildSnippet } from '../site/src/player/snippet';

describe('generated code', () => {
  const base = { hasVideo: true, fps: 'auto' as const, videoFps: null, timeOffset: 0, renderMode: 'auto' as const };

  it('omits defaults and names the video or the clock', () => {
    const v = buildSnippet(base);
    expect(v).toContain("video: document.querySelector('video')");
    expect(v).not.toMatch(/fps|timeOffset|renderMode/);
    expect(buildSnippet({ ...base, hasVideo: false })).toContain('clock: () => myPlayer.currentTime');
  });

  it('lists what the Studio changed', () => {
    const v = buildSnippet({ ...base, fps: 30, videoFps: 23.976, timeOffset: -0.5, renderMode: 'canvas' });
    expect(v).toContain('fps: 30,');
    expect(v).toContain('videoFps: 23.976,');
    expect(v).toContain('timeOffset: -0.5,');
    expect(v).toContain("renderMode: 'canvas',");
  });
});
