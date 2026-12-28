import { describe, expect, it } from 'vitest';

import { Player } from '../site/src/player/player';
import { VideoFpsState } from '../site/src/studio/fpsState';
import { regionFor, studioMode } from '../site/src/studio/mode';

describe('video fps state', () => {
  it('prefers the pick, then the detected rate, then 24 for stepping', () => {
    const s = new VideoFpsState();
    expect([s.option, s.steps]).toEqual([null, 24]);
    s.detected = 23.976;
    expect([s.option, s.steps]).toEqual([23.976, 23.976]);
    s.picked = 30;
    expect([s.option, s.steps]).toEqual([30, 30]);
    s.picked = null;
    s.detected = null;
    expect([s.option, s.steps]).toEqual([null, 24]);
  });
});

describe('no-video mode', () => {
  it('names the four states and puts the region on the picture only with a video', () => {
    expect(studioMode(false, false)).toBe('card');
    expect(studioMode(false, true)).toBe('card+sub');
    expect(studioMode(true, false)).toBe('video');
    expect(studioMode(true, true)).toBe('video+sub');
    expect(regionFor(true)).toBe('video');
    expect(regionFor(false)).toBe('container');
  });

  it('the player starts on the test card (clock driven, no video) and returns to it when the video goes', () => {
    const stage = document.createElement('div');
    const video = document.createElement('video');
    video.pause = (): void => undefined;
    video.load = (): void => undefined;
    const player = new Player(stage, document.createElement('canvas'), video, '');
    expect(player.hasVideo).toBe(false);
    expect(player.transport).toBe(player.card);
    player.useVideo('blob:x');
    expect(player.hasVideo).toBe(true);
    expect(player.transport).not.toBe(player.card);
    expect(video.hidden).toBe(false);
    player.useCard();
    expect(player.hasVideo).toBe(false);
    expect(player.transport).toBe(player.card);
    expect(video.hidden).toBe(true);
  });

  it('the card clock drives PAR: seeking the card moves the rendered time with no video', () => {
    const player = new Player(document.createElement('div'), document.createElement('canvas'), document.createElement('video'), '');
    player.setSubtitle('[Script Info]\nPlayResX: 1280\nPlayResY: 720\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize\nStyle: Default,Arial,40\n[Events]\nFormat: Layer, Start, End, Style, Text\nDialogue: 0,0:00:01.00,0:00:02.00,Default,hi');
    player.card.seek(1.5);
    player.par.renderAt?.(player.card.time);
    expect(player.par.getMetrics().activeLines).toBe(1);
    player.card.seek(3);
    player.par.renderAt?.(player.card.time);
    expect(player.par.getMetrics().activeLines).toBe(0);
  });
});
