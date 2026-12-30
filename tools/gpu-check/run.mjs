// node tools/gpu-check/run.mjs [chromium|firefox] : plays the fixture through the built dist with the WebGL2 batch on and fails when
// any line was drawn outside it (`offGpu`), no sprite went through the batch, or the page threw.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import * as pw from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(process.env.PAR_DIST || path.join(HERE, '../../dist'));
const kind = process.argv[2] || 'chromium';
const srv = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  if (u === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<body style="margin:0"><div id="c" style="position:relative;width:1280px;height:720px;background:#445566"></div></body>'); }
  const f = u === '/fixture.ass' ? path.join(HERE, 'fixture.ass') : path.join(DIST, u.slice(1));
  if (!f.startsWith(DIST) && !f.endsWith('fixture.ass')) { res.writeHead(403); return res.end(); }
  if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'text/plain' }); fs.createReadStream(f).pipe(res);
}).listen(0);
// Headless Firefox on a GPU-less runner turns WebGL off unless asked; its software WebGL2 then runs the same path.
const prefs = kind === 'firefox' ? { firefoxUserPrefs: { 'webgl.force-enabled': true, 'webgl.disabled': false, 'gfx.webrender.software': true } } : {};
const browser = await pw[kind].launch({ ...prefs, ...(process.env.PW_EXE ? { executablePath: process.env.PW_EXE } : {}) });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`http://localhost:${srv.address().port}/`);
const r = await page.evaluate(async () => {
  globalThis.__PAR_GL = true;
  const P = await import('/par.js');
  const txt = await (await fetch('/fixture.ass')).text();
  let t = 0;
  const par = P.create({ container: document.getElementById('c'), subtitle: txt, region: 'container', layout: 'script', videoFps: 24000 / 1001, clock: () => t });
  await par.ready;
  const raf = () => new Promise((res) => requestAnimationFrame(res));
  let gpu = 0;
  for (t = 0; t <= 4; t += 1 / 30) { await raf(); await raf(); gpu = Math.max(gpu, par.getMetrics().render.gpuDrawn ?? 0); }
  const m = par.getMetrics().render;
  return { offGpu: m.offGpu, offGpuWhy: m.offGpuWhy, gpu, webgl2: !!document.createElement('canvas').getContext('webgl2') };
});
await browser.close(); srv.close();
console.log(kind, JSON.stringify(r), errors.length ? 'errors: ' + errors.join(' | ') : '');
const fail = errors.length > 0 || r.offGpu !== 0 || (r.webgl2 && r.gpu === 0);
process.exit(fail ? 1 : 0);
