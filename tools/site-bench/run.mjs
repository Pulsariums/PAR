#!/usr/bin/env node
/**
 * Runs the PAR measurement bench in headless Chrome and writes its JSON result.
 *
 *   npm i --prefix tools/site-bench            (once: installs puppeteer-core)
 *   node tools/site-bench/run.mjs --ass ep.ass [--video ep.mp4] [--fonts dir|file.zip|a.ttf,b.otf]
 *        [--regions auto|auto:3|40-62,1330-1391] [--variants default,gl-off] [--repeat 3] [--compare 4]
 *        [--base old.json] [--out result.json] [--shot bench.png] [--url https://pulsariums.github.io/PAR/] [--chrome /path/to/chrome] [--gpu] [--headful]
 *
 * Files go in through the page's own file inputs (no server, no CORS). The libass comparison reads PAR's pixels with a
 * screenshot of the stage, which the page asks for through window.__parBenchGrab.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return acc;
}, []));
if (!args.ass) { console.error('usage: node tools/site-bench/run.mjs --ass file.ass [--video ...] [--fonts ...] (see the header of this file)'); process.exit(2); }

const FONT = /\.(ttf|otf|ttc|otc|woff2?|zip)$/i;
const fontFiles = (spec) => String(spec).split(',').flatMap((p) => {
  const abs = resolve(p);
  return statSync(abs).isDirectory() ? readdirSync(abs).filter((n) => FONT.test(n)).map((n) => join(abs, n)) : [abs];
});
const chrome = args.chrome || process.env.CHROME || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
if (!chrome) { console.error('Chrome not found: pass --chrome or set CHROME'); process.exit(2); }

// --gpu: hardware WebGL in headless Chrome (Linux + NVIDIA needs the Vulkan ICD and EGL vendor files, see docs/bench.md).
const gpuFlags = ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-zero-copy', '--use-angle=vulkan', '--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan', '--disable-vulkan-surface'];
const browser = await puppeteer.launch({
  executablePath: chrome, headless: args.headful ? false : 'new',
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--window-size=1600,1000', ...(args.gpu ? gpuFlags : [])],
  defaultViewport: { width: 1600, height: 1000, deviceScaleFactor: 1 },
});
try {
  const page = await browser.newPage();
  page.on('console', (m) => { const t = m.text(); if (!t.startsWith('PAR-BENCH-RESULT')) console.error(`[page] ${t}`); });
  page.on('pageerror', (e) => console.error(`[page error] ${e.message}`));
  await page.exposeFunction('__parBenchGrab', async (r) => {
    const shot = await page.screenshot({ clip: { x: r.x, y: r.y, width: r.width, height: r.height }, encoding: 'base64', captureBeyondViewport: false });
    return shot;
  });
  const url = new URL(args.url || 'https://pulsariums.github.io/PAR/');
  await page.goto(url.href + '#bench-root', { waitUntil: 'networkidle2', timeout: 120000 });
  await page.waitForFunction(() => !!window.__parBench, { timeout: 60000 });
  const upload = async (id, files) => { const el = await page.$(`#${id}`); await el.uploadFile(...files); };
  if (args.fonts) await upload('bFonts', fontFiles(args.fonts));
  if (args.video) await upload('bVid', [resolve(args.video)]);
  await upload('bSub', [resolve(args.ass)]);
  await new Promise((r) => setTimeout(r, 300));
  await page.evaluate(() => window.__parBench.whenReady());
  if (args.base) await page.evaluate((j) => window.__parBench.setBaseline(j), readFileSync(resolve(args.base), 'utf8'));
  // Keep the stage in view: the screenshot of the stage is the PAR picture of the comparison.
  await page.evaluate(() => document.getElementById('bStage').scrollIntoView({ block: 'center' }));
  const cfg = { regions: args.regions || 'auto', variants: args.variants, repeat: args.repeat ? Number(args.repeat) : undefined, compare: args.compare !== undefined ? Number(args.compare) : undefined };
  const result = await page.evaluate((c) => window.__parBench.run(c), cfg);
  const text = JSON.stringify(result, null, 1);
  if (args.out) writeFileSync(resolve(args.out), text); else console.log(text);
  const summary = await page.evaluate(() => document.getElementById('bTable').innerText);
  console.error(summary);
  if (args.shot) { const el = await page.$('#bench-root'); await el.screenshot({ path: resolve(args.shot) }); }
} finally {
  await browser.close();
}
