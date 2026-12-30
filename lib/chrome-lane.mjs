/* The one way in to headless Chrome for the service (2026-12-30). That day the prod froze for 20 minutes: an assistant changed
   a deck seven times in a minute on a 1 GB instance, 123 MB were left with a page open, and the whole machine went silent, the
   watchdog with it. Nothing bounded how many pages were open at once, and nobody looked at the memory. So a page (or a browser
   of its own, lib/import-pptx.mjs) takes a place here first:

   - JMD_CHROME_TABS places (2), JMD_CHROME_QUEUE callers waiting at most (8), JMD_CHROME_WAIT_MS each (90 s);
   - a place opens nothing while less than JMD_CHROME_MIN_MB (200) are available: the idle Chrome is closed first (it keeps
     what it drew), then the pages under way are waited for; still short → refused;
   - while a page is open the memory is read every JMD_CHROME_WATCH_MS (500 ms): under JMD_CHROME_FLOOR_MB (90), Chrome is killed.
     The calls that were drawing fail, the machine does not;
   - a page open for JMD_CHROME_MAX_MS (180 s) is hung: its Chrome is killed, or two of them would close the lane for good.

   Every refusal is an Error with code CHROME_BUSY, whose words are for the agent or the person that reads them. The memory is
   MemAvailable in /proc/meminfo (what the watchdog's pulse shows); off Linux there is none to read and only the places count.
   The numbers are read at each call: a test sets them, and JMD_MEMINFO names another file to read. */
import { readFileSync } from 'node:fs';

export const CHROME_BUSY = 'CHROME_BUSY';
const num = (name, d) => { const v = process.env[name]; return v !== undefined && v !== '' && Number.isFinite(+v) && +v >= 0 ? +v : d; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function availableMb() {
  if (process.platform !== 'linux' && !process.env.JMD_MEMINFO) return null;
  try { const m = /MemAvailable:\s+(\d+)/.exec(readFileSync(process.env.JMD_MEMINFO || '/proc/meminfo', 'utf8')); return m ? Math.round(+m[1] / 1024) : null; } catch { return null; }
}

const WORDS = {
  queue: 'The server is drawing other presentations and its line is full. Nothing was done by this call: wait a minute, then make the same call once.',
  wait: 'The server is drawing other presentations and this one waited too long for its turn. Nothing was done by this call: wait a minute, then make the same call once.',
  memory: 'The server is short of memory and opened no page. Nothing was done by this call: wait a minute, then make the same call once.',
  killed: 'The server ran short of memory while it drew this presentation and stopped. Nothing was done by this call: wait a minute, then make the same call once; if it stops again, the presentation is too heavy to draw here (fewer or lighter pictures).',
  hung: 'The presentation took too long to draw and was stopped. Nothing was done by this call: if it happens again, the presentation is too heavy to draw here (fewer screens or lighter pictures).',
};
let tell = () => { };
/** Who writes the lane's lines (the server's journal): refusals and kills, with the numbers, never a deck. */
export function onLane(fn) { tell = fn; }
let relieve = () => { };
/** How the idle shared Chrome is closed (lib/jmd.mjs), when memory is short and nothing is being drawn. */
export function onShort(fn) { relieve = fn; }

function busy(why, more = {}) {
  tell({ level: 'warn', chrome_lane: why, available_mb: availableMb() ?? undefined, open: taken, waiting: line.length, ...more });
  return Object.assign(new Error(WORDS[why]), { code: CHROME_BUSY, why });
}

let taken = 0, watch = null;
const line = [], drawing = new Set();

function look() {
  const floor = num('JMD_CHROME_FLOOR_MB', 90), max = num('JMD_CHROME_MAX_MS', 180_000), mb = availableMb();
  if (mb !== null && mb < floor) return stop([...drawing], 'killed');
  for (const t of drawing) if (Date.now() - t.since > max) stop([t], 'hung');
}
/** Kill the Chromes these places draw in. A Chrome is shared: whoever else draws in it stops for the same reason. */
function stop(tabs, why) {
  const dead = new Set(tabs.map(t => t.browser).filter(Boolean)), hit = [...drawing].filter(t => dead.has(t.browser) && !t.error);
  if (!hit.length) return;
  const error = busy(why, { stopped: hit.length });
  for (const t of hit) t.error = error;
  for (const b of dead) b.kill();
}

/** A place in the lane: { use(browser), explain(error), release() }. Throws CHROME_BUSY. `release` is always to be called. */
export async function takeTab() {
  const end = Date.now() + num('JMD_CHROME_WAIT_MS', 90_000);
  if (taken >= num('JMD_CHROME_TABS', 2) || line.length) {
    if (line.length >= num('JMD_CHROME_QUEUE', 8)) throw busy('queue');
    await new Promise((res, rej) => {
      const me = { go: () => { clearTimeout(timer); res(); } };
      const timer = setTimeout(() => { line.splice(line.indexOf(me), 1); rej(busy('wait')); }, end - Date.now());
      line.push(me);
    }); // the place was handed over by release(): `taken` already counts it
  } else taken++;
  const tab = { since: 0, browser: null, error: null };
  let released = false;
  const release = () => {
    if (released) return; released = true;
    drawing.delete(tab);
    if (!drawing.size) { clearInterval(watch); watch = null; }
    const next = line.shift();
    if (next) next.go(); else taken--;
  };
  // memory: with nothing drawing, only the idle Chrome can give some back, and it does within seconds
  const min = num('JMD_CHROME_MIN_MB', 200);
  let alone = 0;
  for (let mb; (mb = availableMb()) !== null && mb < min;) {
    if (!drawing.size) { if (!alone) { alone = Date.now() + Math.min(5000, num('JMD_CHROME_WAIT_MS', 90_000)); relieve(); } } else alone = 0;
    if (Date.now() >= end || (alone && Date.now() >= alone)) { release(); throw busy('memory'); }
    await sleep(100);
  }
  tab.since = Date.now(); drawing.add(tab);
  if (!watch) { watch = setInterval(look, num('JMD_CHROME_WATCH_MS', 500)); watch.unref(); }
  return {
    use(browser) { tab.browser = browser; return browser; },
    /** What to throw for an error met while drawing: why Chrome was killed, when it was. */
    explain: e => tab.error || e,
    release,
  };
}
