import { isZip, readZip } from '../../../src/fonts/zip';
import { isMkv, remuxMkv } from '../watch/mkv';

export const SUB_FILE = /\.(ass|ssa)$/i;
export const FONT_FILE = /\.(ttf|otf|ttc|otc|woff2?)$/i;
const ZIP_FILE = /\.zip$/i;
const VIDEO_FILE = /\.(mp4|m4v|webm|mkv|mov)$/i;

export interface FontFile { name: string; bytes: Uint8Array }
export type Kind = 'sub' | 'video' | 'font' | 'zip' | null;

export const kindOf = (f: File): Kind => {
  if (SUB_FILE.test(f.name)) return 'sub';
  if (FONT_FILE.test(f.name)) return 'font';
  if (ZIP_FILE.test(f.name)) return 'zip';
  if (f.type.startsWith('video/') || VIDEO_FILE.test(f.name)) return 'video';
  return null;
};

/** Font files as bytes: plain fonts as they are, zips opened (both renderers get the same faces). */
export const fontBytes = async (files: readonly File[]): Promise<FontFile[]> => {
  const out: FontFile[] = [];
  for (const f of files) {
    const b = new Uint8Array(await f.arrayBuffer());
    if (isZip(b)) {
      for (const e of await readZip(b, (n) => FONT_FILE.test(n))) out.push({ name: e.name.split('/').pop() || e.name, bytes: e.data });
    } else out.push({ name: f.name, bytes: b });
  }
  return out;
};

/** A playable URL for a video file: MKV is remuxed to MP4 in the browser first. */
export const videoUrl = async (f: File, progress: (p: number) => void): Promise<string> =>
  URL.createObjectURL(isMkv(f) ? await remuxMkv(f, progress) : f);

/** First 12 hex digits of the script's SHA-256: two results are compared only when they measured the same file. */
export const shortHash = async (text: string): Promise<string> => {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d).slice(0, 6)].map((x) => x.toString(16).padStart(2, '0')).join('');
};

/** Loads a file given by URL (automation): the name is the last path part. */
export const fetchFile = async (url: string): Promise<File> => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return new File([await r.blob()], decodeURIComponent(new URL(url, location.href).pathname.split('/').pop() || 'file'));
};
