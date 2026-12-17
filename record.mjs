#!/usr/bin/env node
/*
  Record the lily as a smooth vertical video (default 1080x1920, 30 fps), frame by frame.
  Every frame is rendered exactly with window.__lily.frameAt(t), so the video never lags,
  however slow the computer is.

  Needs: Node 22+ (built-in WebSocket), Google Chrome or Microsoft Edge, ffmpeg in PATH.
  No npm packages.

  node record.mjs --to Малика --from Азиз --msg "С днём рождения!" --theme red
  node record.mjs --theme gold --fps 60 --dur 15 --out gold.mp4
  node record.mjs --to Mama --audio music/1.mp3 --lang uz

  Options:
    --to, --from, --msg   gift text (no --to: plain lily, no text)
    --theme               red | white | purple | gold      (default red)
    --lang                ru | uz                           (default ru)
    --fps                 frames per second                 (default 30)
    --dur                 seconds (default: until the whole text is shown + 2.5 s)
    --w, --h              video size                        (default 1080 x 1920)
    --audio               optional music file mixed in (cut to the video length)
    --out                 output file                       (default lily-<name>-<theme>.mp4)
    --chrome              path to chrome.exe / msedge.exe if not found automatically
    --png                 lossless frames (slower; default high-quality JPEG)
*/
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/* ---------- arguments ---------- */
const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith('--')) continue;
  const k = a.slice(2), v = process.argv[i + 1];
  if (v === undefined || v.startsWith('--')) args[k] = true; else { args[k] = v; i++; }
}
const fps = +args.fps || 30, Wd = +args.w || 1080, Hd = +args.h || 1920;
const theme = String(args.theme || 'red');
const slug = s => String(s).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 30);
const out = path.resolve(String(args.out || `lily-${slug(args.to || 'flower') || 'gift'}-${theme}.mp4`));

const gift = { c: theme };
if (args.to) gift.t = String(args.to);
if (args.from) gift.f = String(args.from);
if (args.msg) gift.s = String(args.msg);
if (args.lang) gift.l = String(args.lang);
const d = Buffer.from(JSON.stringify(gift)).toString('base64url');
const url = `${pathToFileURL(path.join(here, 'index.html')).href}?reel=1&d=${d}`;

/* ---------- find a browser ---------- */
function findChrome() {
  const c = [args.chrome, process.env.CHROME_PATH];
  if (process.platform === 'win32') {
    for (const base of [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA])
      if (base) c.push(path.join(base, 'Google/Chrome/Application/chrome.exe'), path.join(base, 'Microsoft/Edge/Application/msedge.exe'));
  } else if (process.platform === 'darwin') {
    c.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  } else {
    c.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge');
  }
  return c.find(p => p && fs.existsSync(p));
}
const chromePath = findChrome();
if (!chromePath) { console.error('Chrome/Edge not found: pass --chrome "C:\\path\\to\\chrome.exe"'); process.exit(1); }

/* ---------- start headless Chrome, talk DevTools protocol over WebSocket ---------- */
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lily-rec-'));
const chrome = spawn(chromePath, [
  '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', '--mute-audio', '--force-device-scale-factor=1', '--allow-file-access-from-files', `--window-size=${Wd},${Hd}`, 'about:blank'
], { stdio: ['ignore', 'ignore', 'pipe'] });

const port = await new Promise((res, rej) => {
  let buf = '';
  const t = setTimeout(() => rej(new Error('Chrome did not start')), 20000);
  chrome.stderr.on('data', b => {
    buf += b;
    const m = buf.match(/DevTools listening on ws:\/\/[^:]+:(\d+)\//);
    if (m) { clearTimeout(t); res(+m[1]); }
  });
  chrome.on('exit', c => rej(new Error('Chrome exited: ' + c)));
});
let pageWs;
for (let i = 0; i < 50 && !pageWs; i++) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  pageWs = list.find(t => t.type === 'page')?.webSocketDebuggerUrl;
  if (!pageWs) await new Promise(r => setTimeout(r, 100));
}
const ws = new WebSocket(pageWs);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0;
const pending = new Map(), waiters = [];
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id); pending.delete(m.id);
    m.error ? p.rej(new Error(m.error.message)) : p.res(m.result);
  } else if (m.method) {
    for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i].method === m.method) { waiters[i].res(m.params); waiters.splice(i, 1); }
  }
};
const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
const once = method => new Promise(res => waiters.push({ method, res }));
const evaluate = async expr => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};

let ff;
const cleanup = () => {
  try { ws.close(); } catch {}
  try { chrome.kill(); } catch {}
  setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch {} }, 500);
};
process.on('SIGINT', () => { cleanup(); ff?.kill(); process.exit(130); });

try {
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: Wd, height: Hd, deviceScaleFactor: 1, mobile: false });
  const loaded = once('Page.loadEventFired');
  await send('Page.navigate', { url });
  await loaded;
  await evaluate(`new Promise(r => { const t = () => window.__lily ? r(1) : setTimeout(t, 50); t(); })`);
  await evaluate('document.fonts.ready.then(() => 1)');

  const dur = +args.dur || await evaluate('window.__lily.duration');
  const frames = Math.round(dur * fps);
  console.log(`recording ${frames} frames (${dur.toFixed(1)} s @ ${fps} fps, ${Wd}x${Hd}) -> ${out}`);

  /* ---------- ffmpeg: frames on stdin -> H.264 mp4 (plays on phones and in Instagram) ---------- */
  const ffArgs = ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-i', '-'];
  if (args.audio) ffArgs.push('-i', path.resolve(String(args.audio)));
  ffArgs.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-r', String(fps), '-movflags', '+faststart');
  if (args.audio) ffArgs.push('-c:a', 'aac', '-b:a', '192k', '-shortest', '-af', `afade=t=out:st=${Math.max(0, dur - 1.5)}:d=1.5`);
  ffArgs.push(out);
  ff = spawn('ffmpeg', ffArgs, { stdio: ['pipe', 'inherit', 'inherit'] });
  const ffDone = new Promise((res, rej) => { ff.on('exit', c => c === 0 ? res() : rej(new Error('ffmpeg exit code ' + c))); ff.on('error', rej); });

  const shot = args.png ? { format: 'png' } : { format: 'jpeg', quality: 95 };
  const t0 = Date.now();
  for (let i = 0; i < frames; i++) {
    await evaluate(`window.__lily.frameAt(${i / fps})`);
    const { data } = await send('Page.captureScreenshot', { ...shot, fromSurface: true, captureBeyondViewport: false });
    if (!ff.stdin.write(Buffer.from(data, 'base64'))) await new Promise(r => ff.stdin.once('drain', r));
    if (i % fps === 0 || i === frames - 1) {
      const el = (Date.now() - t0) / 1000, left = el / (i + 1) * (frames - i - 1);
      process.stdout.write(`\r  ${i + 1}/${frames} frames, ~${Math.ceil(left)} s left   `);
    }
  }
  ff.stdin.end();
  await ffDone;
  console.log(`\ndone: ${out}`);
} catch (e) {
  console.error('\nfailed:', e.message);
  process.exitCode = 1;
  ff?.stdin.end();
} finally {
  cleanup();
}
