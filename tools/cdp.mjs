/* Minimal headless-Chrome driver over the DevTools protocol — node's native WebSocket, zero dependencies.
   Used by the test suite, the CLI (overflow lint, screenshots, PDF) and the MCP server. */
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readdirSync, readlinkSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir, constants as osConstants } from 'node:os';

export const CHROME = process.env.CHROME || (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  : (process.platform === 'win32' ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : 'google-chrome'));

/* The browser renders hostile content (spec/security.md §3): no extensions, no plugins, no remote fonts, no background traffic.
   `--no-sandbox` only where Chromium's sandbox cannot run — as root, or in a container whose seccomp profile refuses user namespaces
   (CHROME_NO_SANDBOX=1, set by mcp/Dockerfile); on a workstation the sandbox stays on. */
/* In a container (CHROME_NO_SANDBOX is its sign), --disable-dev-shm-usage too: Docker gives /dev/shm 64 MB, and a page of 1.7 MB
   with its photographs crawled there — one slide measured in 17 to 34 s on the server, 0.45 s on a laptop (LAB-76). */
const HARDENING = ['--disable-extensions', '--disable-plugins', '--no-remote-fonts', '--disable-background-networking', '--disable-sync', '--disable-default-apps', '--disable-component-update', '--no-pings', '--disable-features=Translate,OptimizationHints,MediaRouter', '--noerrdialogs'];
const noSandbox = () => process.env.CHROME_NO_SANDBOX === '1' || (typeof process.getuid === 'function' && process.getuid() === 0);
/** Everything a page may not reach: every scheme but the deck's own file:// and data:. */
export const BLOCKED_URLS = ['http://*', 'https://*', 'ws://*', 'wss://*', 'ftp://*', 'blob:*', 'filesystem:*'];

/* A headless Chrome outlives the node that spawned it. Every browser this process launched is closed when the process
   ends — on 'exit', and on the signals that end it without one: SIGTERM from Claude Code or Claude Desktop closing an
   MCP server, Ctrl-C on the CLI. Node quits on those without running 'exit' handlers; left alone, each session leaves a
   Chrome behind, reparented to init, until the desktop browser cannot open a tab any more. */
const live = new Set();
let hooked = false;
function hook() {
  if (hooked) return; hooked = true;
  process.on('exit', () => { for (const b of live) b.close(); });
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => {
    for (const b of live) b.close();
    // nobody else handles the signal: quit as node would have (the HTTP server has its own graceful stop and exits itself)
    if (process.listenerCount(sig) === 1) process.exit(128 + osConstants.signals[sig]);
  });
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function parentOf(pid) {
  try {
    if (process.platform === 'linux') return +readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop().split(' ')[1];
    if (process.platform !== 'win32') return +execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' });
  } catch { }
  return null;
}
/** What earlier runs left in the temp dir, cleared before a launch: the profile of a Chrome that is gone (close() removes it,
    but Chrome rewrites a few files while it shuts down, and a killed parent removed nothing), and a Chrome still running
    with no parent — its node died by signal — which is ended here. A profile with no lock yet may be a launch in progress
    in another process: it stays for a minute. Never from PID 1 (a container without init): there every child looks orphaned. */
export function sweep() {
  let names = []; try { names = readdirSync(tmpdir()).filter(n => n.startsWith('jmd-chrome-')); } catch { return; }
  for (const n of names) {
    const dir = join(tmpdir(), n);
    if ([...live].some(b => b.profile === dir)) continue;
    let pid = 0; try { pid = +readlinkSync(join(dir, 'SingletonLock')).split('-').pop(); } catch { }
    if (pid && alive(pid)) {
      if (process.pid === 1 || parentOf(pid) !== 1) continue;
      try { process.kill(pid); } catch { }
    } else if (!pid) { try { if (Date.now() - statSync(dir).mtimeMs < 60_000) continue; } catch { continue; } }
    try { rmSync(dir, { recursive: true, force: true }); } catch { }
  }
}

/* A page that navigates while an eval waits on it kills that eval: Chrome answers with one of these two messages, the suite
   stops on a line that says nothing (cdp.mjs itself), and the next run passes. For the test suites only, which ask for it:
   such an eval runs once more on the page that replaced it, and says so, and any eval that fails names what it was running.
   Everything else keeps the plain behaviour: the service renders hostile decks, and a deck's source has no place in an error. */
const LOST = /Execution context was destroyed|Inspected target navigated or closed/;
let steady = false;
export const steadyEval = (on = true) => { steady = on; };

export class Browser {
  /* `lang` (1.34.0): the language the browser says it reads — what a deck page now follows for its own words (navigator)
     and what our pages read from Accept-Language. English by default, whatever the machine's own, so a check of a page's
     words and a drawn export come out the same on a French laptop and on the CI; a test that wants French asks for it. */
  /* A Chrome that never says it listens (no « DevTools listening » within 15 s) gets one more try: on a loaded machine — a CI
     runner, two suites side by side — the first start sometimes hangs and the next one comes up at once. That was 1 red
     run in 8 on main (2026-11-13), each one a whole suite run again. A Chrome that exits is not retried: it is missing. */
  static async launch(opts = {}) {
    try { return await Browser.#launchOnce(opts); }
    catch (e) {
      if (e.message !== 'Chrome did not start') throw e;
      process.stderr.write('⚠️  Chrome did not start within 15 s: trying once more\n');
      return Browser.#launchOnce(opts);
    }
  }
  static async #launchOnce({ port = 0, lang = 'en-US' } = {}) {
    hook(); sweep();
    const b = new Browser();
    b.profile = mkdtempSync(join(tmpdir(), 'jmd-chrome-'));
    b.proc = spawn(CHROME, ['--headless=new', '--disable-gpu', ...(noSandbox() ? ['--no-sandbox', '--disable-dev-shm-usage'] : []), ...HARDENING, `--remote-debugging-port=${port}`, `--user-data-dir=${b.profile}`, '--no-first-run', `--lang=${lang}`, `--accept-lang=${lang}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    live.add(b);
    try {
      b.port = await new Promise((res, rej) => {
        let buf = '';
        b.proc.stderr.on('data', d => { buf += d; const m = /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(buf); if (m) res(+m[1]); });
        b.proc.on('exit', () => rej(new Error('Chrome exited — is it installed? Set CHROME to its path.')));
        setTimeout(() => rej(new Error('Chrome did not start')), 15000).unref();
      });
    } catch (e) { b.close(); throw e; }
    return b;
  }
  /** A new tab on `url`. `network: false` — the page reaches nothing but file:// and data: (the deck is self-contained by design):
      the tab opens blank, the block is set, then it navigates, so the block covers the document's own loads too. */
  async page(url, { network = true } = {}) {
    const t = await (await fetch(`http://127.0.0.1:${this.port}/json/new?${network ? url : 'about:blank'}`, { method: 'PUT' })).json();
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res); for (const ev of ['error', 'close']) ws.addEventListener(ev, () => rej(new Error('Chrome closed the page'))); });
    const p = new Page(ws, t.id, this.port);
    await p.send('Page.enable'); await p.send('Runtime.enable');
    if (!network) { await p.send('Network.enable'); await p.send('Network.setBlockedURLs', { urls: BLOCKED_URLS }); await p.navigate(url); }
    else if (url !== 'about:blank') await p.arrived(); // /json/new answers before the tab has left about:blank (2026-11-11)
    return p;
  }
  /** End Chrome and remove its profile — once Chrome has left it (it writes there while it shuts down); when the process is
      itself exiting that event never comes, and the next launch's sweep removes the folder. */
  close() {
    live.delete(this);
    const rm = () => { try { rmSync(this.profile, { recursive: true, force: true }); } catch { } };
    if (this.proc.exitCode !== null || this.proc.signalCode !== null) return rm();
    this.proc.once('exit', rm);
    try { this.proc.kill(); } catch { rm(); }
  }
  /** End Chrome at once, whatever it is doing (lib/chrome-lane.mjs: the machine is short of memory, or a page hangs). */
  kill() { this.close(); try { this.proc.kill('SIGKILL'); } catch { } }
}

export class Page {
  constructor(ws, targetId, port) {
    this.ws = ws; this.targetId = targetId; this.port = port; this.id = 0; this.pending = new Map(); this.listeners = new Map();
    ws.addEventListener('message', ev => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) { this.pending.get(m.id)(m); this.pending.delete(m.id); }
      else if (m.method && this.listeners.has(m.method)) for (const fn of this.listeners.get(m.method)) fn(m.params);
    });
    // a Chrome that dies answers nothing: what was asked of it fails, or its caller would wait for ever (2026-12-30)
    this.gone = new Promise((_, rej) => ws.addEventListener('close', () => {
      const e = new Error('Chrome closed the page'); rej(e);
      for (const fn of this.pending.values()) fn({ error: e }); this.pending.clear();
    }));
    this.gone.catch(() => { });
  }
  /** subscribe to a CDP event (after the matching `.enable`) */
  on(method, fn) { if (!this.listeners.has(method)) this.listeners.set(method, []); this.listeners.get(method).push(fn); }
  /** navigate this tab and wait for its load event — open on about:blank first to catch what happens at load (console, CSP reports) */
  async navigate(url) {
    const loaded = new Promise(r => this.on('Page.loadEventFired', r));
    await this.send('Page.navigate', { url }); await Promise.race([loaded, this.gone]);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      if (this.ws.readyState > 1) return rej(new Error(`${method}: Chrome closed the page`));
      this.pending.set(id, m => m.error ? rej(new Error(`${method}: ${m.error.message}`)) : res(m.result));
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  /** reload this tab and wait for its load event — an eval sent before that may die with the page it started on */
  async reload() {
    const loaded = new Promise(r => this.on('Page.loadEventFired', r));
    await this.send('Page.reload'); await Promise.race([loaded, this.gone]);
  }
  /** wait until the page in this tab has loaded, whichever page that now is */
  async loaded(ms = 10000) {
    for (const end = Date.now() + ms; Date.now() < end && this.ws.readyState === 1; await new Promise(r => setTimeout(r, 50))) {
      try { if ((await this.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true })).result.value === 'complete') return; } catch { }
    }
  }
  /** wait until the tab has left the about:blank it was opened on and its page has loaded. `/json/new?<url>` answers while the
      tab still holds about:blank, itself "complete": an eval sent then read an empty document — `getElementById(…)` null on a
      cold CI runner, a red main that a rerun turned green (2026-11-11). */
  async arrived(ms = 10000) {
    const expression = `location.href !== 'about:blank' && document.readyState === 'complete'`;
    for (const end = Date.now() + ms; Date.now() < end && this.ws.readyState === 1; await new Promise(r => setTimeout(r, 50))) {
      try { if ((await this.send('Runtime.evaluate', { expression, returnByValue: true })).result.value === true) return; } catch { }
    }
  }
  async eval(expression) {
    const run = () => this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    const named = e => { e.message += ` — in: ${expression.slice(0, 160)}`; throw e; };
    const r = !steady ? await run() : await run().catch(async e => {
      if (!LOST.test(e.message)) named(e);
      console.log(`  · the page changed under an eval, running it once more: ${expression.slice(0, 80)}`);
      await this.loaded();
      return run().catch(named);
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'evaluation error');
    return r.result.value;
  }
  /** wait for fonts and a layout pass */
  settle(ms = 150) { return this.eval(`document.fonts.ready.then(() => new Promise(r => setTimeout(r, ${ms})))`); }
  /** a real mouse click at viewport coordinates (count 2 = double-click) */
  async mouse(x, y, count = 1) {
    for (let c = 1; c <= count; c++) {
      await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: c });
      await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: c });
    }
  }
  key(key) { return this.eval(`document.dispatchEvent(new KeyboardEvent('keydown', {key: ${JSON.stringify(key)}, bubbles: true})); true`); }
  /** PNG screenshot of the viewport, as a Buffer — or of `clip` {x, y, width, height} in CSS px (scale: device pixels per CSS px) */
  async screenshot(clip) { return Buffer.from((await this.send('Page.captureScreenshot', clip ? { format: 'png', clip: { scale: 1, ...clip }, captureBeyondViewport: true } : { format: 'png' })).data, 'base64'); }
  /** PDF of the page, honoring @page, as a Buffer */
  async pdf() { return Buffer.from((await this.send('Page.printToPDF', { preferCSSPageSize: true, printBackground: true, displayHeaderFooter: false, marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0 })).data, 'base64'); }
  async close() { try { await fetch(`http://127.0.0.1:${this.port}/json/close/${this.targetId}`); } catch { } this.ws.close(); }
}
