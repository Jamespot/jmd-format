#!/usr/bin/env node
/* End-to-end tests for james-jmd.html and the jmd CLI — drives headless Chrome over CDP, zero dependencies.
   usage: node tools/test.mjs                (builds first, then runs every scenario)
          REFERENCE_PDF=… node tools/test.mjs (+ pixel comparison with the private reference deck)
   Requires Google Chrome. Set CHROME to override the binary path. */
import { execSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, existsSync, symlinkSync, openSync, ftruncateSync, closeSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Browser, steadyEval } from './cdp.mjs';
steadyEval();
import { waitMyTurn } from './one-at-a-time.mjs';
import '../runtime/jmd-core.js'; // defines globalThis.JMD
// the bar as it shows: « online » (#hud-home) only on a copy that names its page online (spec/export.md, a copy that travels)
const HUD_SHOWN = '(h => { h = h.cloneNode(true); if (!document.body.classList.contains("has-home")) h.querySelector("#hud-home").remove(); return h.textContent; })(document.getElementById("hud")).replace(/\\s+/g, " ").trim()';
const JMD = globalThis.JMD;
await waitMyTurn('tools/test.mjs'); // fixed ports: one suite at a time on this machine, whichever worktree runs it

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const document_has_status = html => /id="status"/.test(html);
const tmp = mkdtempSync(join(tmpdir(), 'james-jmd-'));
let passed = 0, failed = 0;
const PART = process.env.JMD_TEST_PART || '';
if (PART && !['a', 'b'].includes(PART)) { console.log(`JMD_TEST_PART is a or b, not ${PART}`); process.exit(2); }
const inPart = x => !PART || PART === x;
function ok(cond, name, detail = '') {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

// ── fixtures ───────────────────────────────────────────────────────────
// The runtime tests use the neutral four-blocks sample. Four long bullets are appended to its compare
// slide to provoke a real overflow (past what the auto-fit absorbs); removing them is the fix an agent would apply.
// Two of them alone are a small overflow: the slide is fitted, a warning, the file is made (§1b).
const SMALL = "- A fifth commitment, long enough to wrap onto a second line inside the light column of the compare block.\n- A sixth commitment, also long enough to wrap onto a second line, so the columns run past the page edge.\n";
const EXTRA = SMALL + "- A seventh commitment, long enough to wrap onto a second line, so the columns run past the page edge.\n- An eighth commitment, long enough to wrap onto a second line, so the columns run past the page edge.\n";
const ANCHOR = '- The executive committee is set. You know today who decides, and on what.\n';
/* The runtime tests measure real type: a click's caret, a double-click's word, an overflow provoked past what the auto-fit
   absorbs. They were calibrated against the house face, so the fixtures are built in it wherever it is present, and in the
   tree's own default where it is not — the public tree ships no `jamespot` brand and no Garet (PUBLIC.md). The four
   assertions that read those pixels stand aside there rather than measure a face they were never calibrated on. */
/* JMD_NO_HOUSE=1 runs this suite as the public tree runs it, without leaving this one: the house brand is taken as absent.
   It is the only way to know that the public repo's `npm test` passes before that repo exists. */
const HOUSE = process.env.JMD_NO_HOUSE || !existsSync(join(root, 'themes/brands/jamespot.yaml')) ? null : 'jamespot';
const ANY_BRAND = HOUSE || 'mono'; // tests that just need *a* brand, not the house one
const houseMarker = HOUSE ? (/^card-marker:\s*(\w+)/m.exec(readFileSync(join(root, 'themes/brands/' + HOUSE + '.yaml'), 'utf8')) || [])[1] : null; // the house brand's card marker: icon since R3 (1.35.0)
const BUILD = { cwd: root, stdio: 'ignore', env: HOUSE ? { ...process.env, JMD_DEFAULT_BRAND: HOUSE } : process.env };

const fixed = readFileSync(join(root, 'decks/samples/four-blocks.jmd'), 'utf8');
const src = fixed.replace(ANCHOR, ANCHOR + EXTRA);
mkdirSync(join(root, 'build'), { recursive: true });
writeFileSync(join(root, 'build/four-blocks-overflow.jmd'), src);
execSync('node tools/build.mjs', BUILD);
execSync('node tools/build.mjs build/four-blocks-overflow.jmd', BUILD);
execSync('node tools/build.mjs decks/samples/four-blocks.jmd', BUILD); // the editor tests open build/four-blocks.james-jmd.html: built here, never a leftover
const EMPTY = join(root, 'build/james-jmd.html');
const DECK = join(root, 'build/four-blocks-overflow.james-jmd.html');

const browser = await Browser.launch();
const open = url => browser.page(url);
const cli = (args, expectOk = true) => {
  try { return execSync(`node bin/jmd.mjs ${args}`, { cwd: root, stdio: 'pipe' }).toString(); }
  catch (e) { if (expectOk) throw e; return { code: e.status, out: e.stdout.toString() }; }
};

try {
  /* Two halves (2026-12-05), as mcp/test.mjs has had since 2026-11-11: the CI runs them on two machines at once, and the
     public tree's run of this suite on two more. JMD_TEST_PART=a → sections 1 to 8b, b → 9 onwards; unset → everything, as
     on a laptop. Each section opens and closes its own pages; what the second half reads from the first is declared here. */
  let p; const tour = readFileSync(join(root, 'decks/samples/product-tour.jmd'), 'utf8');
  if (inPart('a')) { // sections 1 to 8b
  console.log('\n1. Self-contained deck (four-blocks + a provoked overflow)');
  p = await open('file://' + DECK);
  await p.settle();
  ok(src !== fixed, 'fixture: two bullets appended to the compare slide');
  ok(await p.eval('document.querySelectorAll(".slide").length') === 4, 'renders 4 slides');
  ok(await p.eval('document.querySelector(".slide.is-active .slide-tag").textContent') === '01', 'starts on slide 01');
  if (HOUSE) ok(await p.eval('[...document.fonts].filter(f => f.family.replace(/"/g, "") === "Garet" && f.status === "loaded").length === 2 && document.fonts.check("300 20px Garet") && document.fonts.check("900 20px Garet")'), 'embedded fonts are loaded: both Garet faces (Book 300–500, Heavy 600–900) declared and loaded');
  ok(!/(src|href)="https?:/.test(readFileSync(DECK, 'utf8')), 'no network resource in the file');
  await p.key('ArrowRight'); await p.key('ArrowRight');
  ok(await p.eval('document.querySelector(".slide.is-active .slide-tag").textContent') === '03', '→ → lands on slide 03');
  ok(await p.eval('document.querySelector(".slide.is-active .statement .q").textContent.startsWith("We are a product company")'), 'slide 03 is the statement');
  await p.key('N');
  ok(await p.eval('document.getElementById("notes").classList.contains("is-open") && document.getElementById("notes-txt").textContent.includes("landing point")'), 'N opens the speaker notes of the current slide');
  const L = JSON.parse(await p.eval('JSON.stringify(jamesJmd.state.lint)'));
  ok(L.length === 1 && L[0].rule === 'overflow' && L[0].slide === 4, 'linter: exactly one error, overflow on slide 4', JSON.stringify(L));
  ok(!(await p.eval('document.getElementById("info").classList.contains("is-open")')) && !document_has_status(await p.eval('document.body.innerHTML')), 'nothing opens by itself, no error badge on the slide');
  ok((await p.eval('document.getElementById("help").textContent')).includes('info:') && !(await p.eval('document.getElementById("hud").textContent')).includes('linter'), 'the help offers I info, not L linter');
  await p.key('I');
  const card = await p.eval('document.getElementById("info").textContent');
  ok(await p.eval('document.getElementById("info").classList.contains("is-open")') && card.includes('four-blocks') && card.includes('slides4') && card.includes(ANY_BRAND) && card.includes('jmd/3'), 'I opens the file card: name, slides, brand, format');
  ok(card.includes('1 error') && await p.eval('document.getElementById("info-lint").classList.contains("is-err")'), 'the card ends with the linter line: a red light, "1 error"');
  await p.eval('document.getElementById("info-lint").click(); true');
  ok(await p.eval('document.getElementById("info").classList.contains("is-report")') && (await p.eval('document.getElementById("info-report").textContent')).includes('content reaches') && (await p.eval('document.getElementById("info").textContent')).includes(ANY_BRAND), 'clicking the light unfolds the readable report under the card — the card stays');
  await p.eval('document.getElementById("info-lint").click(); true');
  ok(!(await p.eval('document.getElementById("info").classList.contains("is-report")')), 'clicking it again folds the report');
  ok(/size\d+ KB · source \d+ KB/.test(await p.eval('document.getElementById("info").textContent')), 'the card gives the file size and the source size');
  await p.key('Escape');
  ok(!(await p.eval('document.getElementById("info").classList.contains("is-open")')), 'Esc closes it');
  await p.eval('window.__printed = 0; window.print = () => window.__printed++; window.__alerted = 0; window.alert = () => window.__alerted++; true');
  await p.key('D'); await p.key('P');
  ok(await p.eval('window.__printed') === 0 && await p.eval('window.__alerted') === 0 && await p.eval('document.getElementById("info").classList.contains("is-open") && document.getElementById("info").classList.contains("is-report")') && (await p.eval('document.getElementById("info-report").textContent')).includes('The PDF waits'), 'P is refused while the linter has errors — Info opens on the report with one line, no alert');
  // the fix an agent would apply: remove the two items, reload through the runtime API
  await p.eval(`jamesJmd.load(${JSON.stringify(fixed)}, "fixed.jmd"); true`); await p.settle();
  ok(await p.eval('jamesJmd.state.lint.filter(x => x.level === "error").length') === 0, 'removing the two items clears the overflow', await p.eval('JSON.stringify(jamesJmd.state.lint)'));
  await p.key('P'); await p.settle(30);
  ok(await p.eval('window.__printed') === 0, 'P alone does nothing: a PDF is a download, and every file leaves through D (2026-10-07)');
  await p.key('D'); await p.key('P');
  ok(await p.eval('window.__printed') === 1, 'D then P: from disk, the print dialog (Save as PDF) once the deck is clean');
  // self-contained export: intercept the download, check the round-trip
  await p.eval('URL.createObjectURL = b => { window.__blob = b; return "blob:test"; }; HTMLAnchorElement.prototype.click = function(){ window.__dl = this.download; }; true');
  await p.key('S'); await p.settle(30);
  ok(await p.eval('window.__dl') === undefined, 'S alone downloads nothing: the page leaves through D (2026-10-07)');
  await p.key('D'); await p.key('S');
  const exported = await p.eval('window.__blob.text()');
  ok(await p.eval('window.__dl') === 'Northwind × Contoso — four blocks.james-jmd.html', 'D then S downloads the page under the deck\'s title, as the PDF and the PowerPoint are named', await p.eval('window.__dl'));
  /* One name, made in one place (runtime/jmd-core.js fileName): the title as a person reads it, what a file system refuses
     replaced, 80 characters at most; no title → the source's name, else "deck"; a version says its number. */
  const fname = (t, sfx, o) => JMD.fileName(t == null ? null : { meta: { title: t } }, sfx, o);
  ok(fname('Neoditel 25 ans — souveraineté', '.pptx') === 'Neoditel 25 ans — souveraineté.pptx' && fname('a/b\\c:d*e?"f<g>h|i\u0001j', '.pdf') === 'a b c d e f g h i j.pdf' && fname('', '.jmd', { fallback: 'kickoff.jmd' }) === 'kickoff.jmd' && fname(null, '') === 'deck' && fname('Q3', '.pptx', { version: 4 }) === 'Q3 (v4).pptx' && fname('x'.repeat(200), '').length === 80, 'fileName: the title kept (accents, dashes), forbidden characters out, a fallback, a version, 80 characters at most');
  const m = /<script type="text\/jmd" id="jmd"[^>]*>\n([\s\S]*?)\n<\/script>/.exec(exported);
  ok(m && m[1] === fixed, 'exported file embeds the current source byte-for-byte');
  ok(!/<section class="slide slide--\w+"/.test(exported), 'exported file carries no rendered DOM, only the source');
  await p.close();

  console.log('\n1b. Auto-fit: a slide a little over the limit is shown smaller, a warning, the file is made');
  {
    p = await open('file://' + EMPTY); await p.settle();
    await p.eval(`jamesJmd.load(${JSON.stringify(fixed.replace(ANCHOR, ANCHOR + SMALL))}, "small.jmd"); true`); await p.settle(400);
    const F = JSON.parse(await p.eval('JSON.stringify(jamesJmd.state.lint.filter(x => x.rule === "overflow" || x.rule === "fit"))'));
    ok(F.length === 1 && F[0].rule === 'fit' && F[0].level === 'warning' && F[0].slide === 4 && /shown at 9\d %/.test(F[0].message) && /shorten a text/.test(F[0].message), 'two extra bullets: no overflow error, a `fit` warning that says the zoom and what to do', JSON.stringify(F));
    const fitted = await p.eval('(() => { const s = document.querySelectorAll(".slide")[3], b = s.querySelector(".body-pad"), w0 = document.querySelectorAll(".slide")[0].querySelector(".body-pad").getBoundingClientRect().width; return { cls: s.classList.contains("is-fit"), fit: +s.dataset.fit, zoom: b.style.zoom, width: Math.round(b.getBoundingClientRect().width) === Math.round(w0), bottom: (b.lastElementChild.getBoundingClientRect().bottom - s.getBoundingClientRect().top) / (s.getBoundingClientRect().width / 1280) }; })()');
    ok(fitted.cls && fitted.fit >= 0.85 && fitted.fit < 1 && fitted.zoom === String(fitted.fit) && fitted.width && fitted.bottom <= 660, 'the body is zoomed to the fit, its rendered width kept, its content now above the limit (' + JSON.stringify(fitted) + ')');
    await p.eval('window.__printed = 0; window.print = () => window.__printed++; true');
    await p.key('D'); await p.key('P');
    ok(await p.eval('window.__printed') === 1, 'P prints: a fitted slide is not an error');
    await p.key('E'); await p.settle(100); await p.eval('jamesJmd.show(3); true'); await p.settle(100);
    const mark = await p.eval('(() => { const s = document.querySelector(".slide.is-active"); const cs = getComputedStyle(s, "::after"); return { line: cs.borderTopStyle, text: cs.content }; })()');
    ok(mark.line === 'dotted' && /fit/.test(mark.text), 'in edit mode the fitted slide shows a dotted line at the limit with the zoom (' + JSON.stringify(mark) + ')');
    await p.key('E'); await p.settle(50);
    await p.eval(`jamesJmd.load(${JSON.stringify(src)}, "over.jmd"); true`); await p.settle(400);
    ok(await p.eval('jamesJmd.state.lint.filter(x => x.rule === "fit").length') === 0 && await p.eval('jamesJmd.state.lint.filter(x => x.rule === "overflow" && x.level === "error").length') === 1 && await p.eval('document.querySelectorAll(".slide")[3].style.zoom || document.querySelectorAll(".slide")[3].querySelector(".body-pad").style.zoom') === '', 'four extra bullets: below ' + Math.round(0.85 * 100) + ' % the slide is not fitted, the overflow stays an error');
    await p.eval(`jamesJmd.load(${JSON.stringify(fixed)}, "fixed.jmd"); true`); await p.settle(300);
    ok(await p.eval('[...document.querySelectorAll(".slide")].every(s => !s.dataset.fit && !s.classList.contains("is-fit"))'), 'reloading a clean deck leaves no fit behind');
    await p.close();
  }

  console.log('\n2. Exported file reopens offline');
  const exp = join(tmp, 'fixed.james-jmd.html'); writeFileSync(exp, exported);
  p = await open('file://' + exp); await p.settle();
  ok(await p.eval('document.querySelectorAll(".slide").length') === 4, 'renders 4 slides');
  ok(await p.eval('jamesJmd.state.lint.filter(x => x.level === "error").length') === 0, 'no linter error');
  ok(await p.eval('document.title') === 'Northwind × Contoso — four blocks — james-jmd', 'document title comes from the deck');
  await p.close();

  console.log('\n3. Empty runtime');
  p = await open('file://' + EMPTY); await p.settle();
  ok(await p.eval('document.getElementById("open").classList.contains("is-open")'), 'shows the Open screen');
  ok(await p.eval('document.querySelectorAll(".slide").length') === 0, 'no slide rendered');
  await p.eval(`(() => { const f = new File([${JSON.stringify(fixed)}], "dropped.jmd", {type: "text/plain"}); const dt = new DataTransfer(); dt.items.add(f); document.dispatchEvent(new DragEvent("drop", {dataTransfer: dt, bubbles: true, cancelable: true})); return true; })()`);
  await new Promise(r => setTimeout(r, 300)); await p.settle();
  ok(await p.eval('document.querySelectorAll(".slide").length') === 4, 'dropping a .jmd renders it');
  ok(!(await p.eval('document.getElementById("open").classList.contains("is-open")')), 'Open screen closes');
  ok(await p.eval('jamesJmd.state.name') === 'dropped.jmd', 'file name is kept for the export');
  await p.close();

  console.log('\n4. ?src= loading (needs HTTP: Chrome blocks fetch() between file:// URLs)');
  writeFileSync(join(tmp, 'sib.jmd'), fixed); writeFileSync(join(tmp, 'james-jmd.html'), readFileSync(EMPTY));
  const srv = createServer((req, res) => { try { res.end(readFileSync(join(tmp, req.url.split('?')[0]))); } catch { res.statusCode = 404; res.end(); } }).listen(0);
  p = await open(`http://127.0.0.1:${srv.address().port}/james-jmd.html?src=sib.jmd`); await p.settle();
  await new Promise(r => setTimeout(r, 300));
  ok(await p.eval('document.querySelectorAll(".slide").length') === 4, 'james-jmd.html?src=sib.jmd renders the sibling file over HTTP');
  await p.close(); srv.close();
  p = await open('file://' + join(tmp, 'james-jmd.html') + '?src=sib.jmd'); await p.settle();
  await new Promise(r => setTimeout(r, 300));
  ok(await p.eval('document.getElementById("open").classList.contains("is-open")'), 'over file:// it falls back to the Open screen instead of a blank page');
  await p.close();

  console.log('\n4a. The page\'s own words follow the reader (1.34.0): French for a French browser, ?lang= first, English otherwise');
  {
    /* The deck's `lang:` says what the slides are written in; the page's words — the bar, the help, D, the notes, Info — say
       themselves in the reader's language, as every page of the site does. The suite's browser is English (tools/cdp.mjs);
       this one is French. The template a download starts from is taken before anything is translated. */
    const fr = await Browser.launch({ lang: 'fr-FR' });
    const q = await fr.page('file://' + exp, { network: false }); await q.settle(300);
    const hudFr = await q.eval(HUD_SHOWN);
    await q.key('D'); await q.settle(80);
    const dlFr = await q.eval('document.getElementById("dl-lbl").textContent + " | " + document.getElementById("dl-list").textContent');
    await q.key('Escape'); await q.key('?'); await q.settle(50);
    const helpFr = await q.eval('document.getElementById("help").textContent');
    await q.key('i'); await q.settle(50);
    const infoFr = await q.eval('document.getElementById("info").textContent');
    const notesFr = await q.eval('document.querySelector("#notes .lbl").textContent'), tplEn = await q.eval('jamesJmd.lang');
    await q.close();
    const q2 = await fr.page('file://' + exp + '?lang=en', { network: false }); await q2.settle(300);
    const hudForced = await q2.eval(HUD_SHOWN);
    await q2.close(); fr.close();
    ok(hudFr === '← → naviguer F présenter E modifier D télécharger O ouvrir ? toutes les touches' && /^Télécharger \| Page · \.html.*le deck en un fichier/.test(dlFr) && dlFr.includes('par la fenêtre d’impression')
      && helpFr.includes('Espace') && helpFr.includes('notes de l’orateur') && !helpFr.includes('speaker notes') && /fichier.*moteur.*langue/s.test(infoFr) && !/\bfile\b/.test(infoFr)
      && notesFr === 'Notes de l’orateur' && tplEn === 'fr' && hudForced === '← → navigate F present E edit D download O open ? all keys',
      'a French browser gets the bar, D, the help, Info and the notes in French; ?lang=en puts them back in English', [hudFr, dlFr.slice(0, 80), hudForced].join(' / '));
  }

  console.log('\n4b. Download (D): one menu for every way the deck leaves (spec/export.md)');
  {
    /* What a browser makes alone (the page, the PDF) is always offered; PowerPoint and images need the server, so only the
       deck's own page there offers them — a file from disk or a 24-hour link would offer a door nothing answers. */
    const items = async q => JSON.parse(await q.eval(`JSON.stringify([...document.querySelectorAll('#dl-list a, #dl-list button')].map(e => e.querySelector('b').textContent.split(' ')[0] + (e.getAttribute('href') ? ' ' + e.getAttribute('href') : '')))`));
    p = await open('file://' + exp); await p.settle();
    ok(await p.eval(HUD_SHOWN) === '← → navigate F present E edit D download O open ? all keys', 'the bar holds what one reaches for: navigate, present, edit, download, (open, from disk), all keys — no longer P and S apart', await p.eval(HUD_SHOWN));
    await p.key('D'); await p.settle(80);
    ok(await p.eval('document.getElementById("dl").classList.contains("is-open")') && JSON.stringify(await items(p)) === '["Page","PDF"]' && await p.eval('document.activeElement.matches("#dl-list button")'), 'from disk: D opens the menu on the page and the PDF, the first one focused');
    await p.key('Escape'); await p.settle(50);
    ok(!(await p.eval('document.getElementById("dl").classList.contains("is-open")')), 'Esc closes it');
    await p.eval('document.getElementById("hud-dl").click(); true'); await p.settle(50);
    ok(await p.eval('document.getElementById("dl").classList.contains("is-open")'), 'the hud\'s download is a button, for the mouse');
    await p.key('Escape'); await p.close();
    /* A copy that travels (spec/export.md, Pascal 2026-11-04): the file names its page online on the tag of its source; opened
       from disk, the bar says « online » and D offers it (L) — a link, nothing called; a data-url of any other shape is nothing. */
    const named = readFileSync(exp, 'utf8').replace('<script type="text/jmd" id="jmd" ', '<script type="text/jmd" id="jmd" data-url="https://slides.jamespot.io/deck/AbCdEfGhIjKlMnOp" ');
    writeFileSync(join(tmp, 'named.html'), named); writeFileSync(join(tmp, 'forged.html'), named.replace('https://slides.jamespot.io/deck/AbCdEfGhIjKlMnOp', 'javascript:alert(1)//deck/AbCdEfGhIjKlMnOp'));
    p = await open('file://' + join(tmp, 'named.html')); await p.settle();
    const hudNamed = await p.eval(HUD_SHOWN), homeHref = await p.eval('document.getElementById("hud-home").getAttribute("href")');
    await p.key('D'); await p.settle(80);
    const namedItems = await items(p), lHref = await p.eval('(document.querySelector("#dl-list [data-key=L]") || {}).href || ""'), namedLbl = await p.eval('document.getElementById("dl-lbl").textContent');
    await p.key('Escape'); await p.close();
    ok(hudNamed.endsWith('? all keys ↗ online') && homeHref === 'https://slides.jamespot.io/deck/AbCdEfGhIjKlMnOp' && namedItems[0] === 'Online https://slides.jamespot.io/deck/AbCdEfGhIjKlMnOp' && lHref === homeHref && namedLbl === 'Share or download', 'a copy that names its page: the bar says online, D offers its link first (L), the menu shares or downloads', JSON.stringify([hudNamed, namedItems, lHref]));
    p = await open('file://' + join(tmp, 'forged.html')); await p.settle();
    ok(await p.eval(HUD_SHOWN) === '← → navigate F present E edit D download O open ? all keys' && !(await p.eval('document.getElementById("hud-home").hasAttribute("href")')), 'a data-url of any other shape: no link, nothing said');
    await p.close();
    p = await open('file://' + exp); await p.settle();
    await p.eval('document.getElementById("hud-dl").click(); true'); await p.settle(50); // the menu open again, as it was
    await p.eval('document.getElementById("dl").click(); true'); await p.settle(50);
    ok(!(await p.eval('document.getElementById("dl").classList.contains("is-open")')), 'a click beside the box closes it');
    /* Without a mouse (2026-10-07): ↑ ↓ move round the list, the letters take a format, and while the menu is open its keys
       are its own — an arrow does not move the slides behind, Enter does not turn the page. */
    const focused = () => p.eval('document.activeElement.getAttribute("data-key")'), slideNow = () => p.eval('jamesJmd.state.index');
    const before = await slideNow();
    await p.key('D'); await p.settle(50); await p.key('ArrowDown'); const down = await focused(); await p.key('ArrowDown'); const wrapped = await focused(); await p.key('ArrowUp'); const up = await focused();
    await p.key('ArrowRight'); await p.key('Enter'); await p.settle(50);
    ok(down === 'P' && wrapped === 'S' && up === 'P' && await slideNow() === before && !(await p.eval('document.getElementById("dl").classList.contains("is-open")')), '↓ ↑ move round the list (S, P, S, P); an arrow and Enter in the menu never move the slides — Enter takes the one in focus', JSON.stringify([down, wrapped, up]));
    await p.eval('window.__dl = []; HTMLAnchorElement.prototype.click = function () { window.__dl.push(this.download); }; true'); // the runtime downloads through an <a download>: catch it
    await p.key('D'); await p.settle(50); await p.key('s'); await p.settle(50);
    ok(JSON.parse(await p.eval('JSON.stringify(window.__dl)')).some(n => /\.james-jmd\.html$/.test(n)) && !(await p.eval('document.getElementById("dl").classList.contains("is-open")')), 'D then S: the page leaves, the menu closes');
    await p.key('D'); await p.settle(50); await p.key('q'); await p.key('i'); await p.settle(50);
    ok(await p.eval('document.getElementById("dl").classList.contains("is-open") && !document.getElementById("info").classList.contains("is-open")') && await slideNow() === before, 'a letter the menu does not have does nothing — not the info card (I) behind it either');
    await p.key('D'); await p.settle(50);
    ok(!(await p.eval('document.getElementById("dl").classList.contains("is-open")')), 'D again closes it');
    await p.close();
    const jmdLib = await import('../lib/jmd.mjs');
    const pageHtml = await jmdLib.build('---\nformat: jmd/1\nlayout: webpage\ntitle: A page\n---\n\n# One page\n\nA line.\n', { brand: ANY_BRAND });
    const hosted = createServer((req, res) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(req.url.startsWith('/deck/WWWWWWWWWWWWWWWW') ? pageHtml : readFileSync(exp)); }).listen(0);
    const at = `http://127.0.0.1:${hosted.address().port}`, seen = {};
    for (const path of ['/deck/AAAAAAAAAAAAAAAA', '/deck/AAAAAAAAAAAAAAAA/v/3', '/deck/AAAAAAAAAAAAAAAA/edit/abcdefghijklmnopqrstuv/', '/d/BBBBBBBBBBBBBBBB/fixed.james-jmd.html', '/deck/WWWWWWWWWWWWWWWW']) {
      p = await open(at + path); await p.settle(); await p.key('D'); await p.settle(80); seen[path] = await items(p);
      if (path === '/deck/AAAAAAAAAAAAAAAA') { // X and I take the server's files: the link is clicked, the menu closes
        // the link is caught on its way out (after the menu put its token on it), the browser does not follow it here
        await p.eval('window.__href = []; window.addEventListener("click", e => { const a = e.target.closest && e.target.closest("a[download]"); if (a) { e.preventDefault(); window.__href.push(a.getAttribute("href")); } }); true');
        await p.key('x'); await p.settle(300);
        seen.drawing = await p.eval('document.getElementById("dl-toast").classList.contains("is-open") && document.querySelector("#dl-toast .t").textContent');
        const token = (await p.eval('window.__href[0] || ""')).split('?t=')[1] || '';
        await p.eval(`document.cookie = 'jmd-dl-${token}=ok; Path=/'; true`); await p.settle(400); // what the server says with the file
        seen.ready = await p.eval('document.querySelector("#dl-toast .t").textContent + "|" + document.getElementById("dl-toast").className + "|" + document.cookie.includes("jmd-dl-")');
        await p.key('D'); await p.settle(30); await p.key('I'); await p.settle(300);
        const token2 = (await p.eval('window.__href[1] || ""')).split('?t=')[1] || '';
        await p.eval(`document.cookie = 'jmd-dl-${token2}=busy; Path=/'; true`); await p.settle(400);
        seen.busy = await p.eval('document.querySelector("#dl-toast .t").textContent + "|" + document.getElementById("dl-toast").className');
        seen.keys = JSON.parse(await p.eval('JSON.stringify(window.__href)')).map(h => h.replace(/\?t=[a-z0-9]{8,32}$/, '?t=*'));
      }
      await p.close();
    }
    hosted.close();
    const atOrigin = l => JSON.stringify((l || []).map(x => x.replace(/url=http%3A%2F%2F127\.0\.0\.1%3A\d+%2F/, 'url=ORIGIN%2F'))); // the suite's port moves
    ok(atOrigin(seen['/deck/AAAAAAAAAAAAAAAA']) === '["Share https://www.linkedin.com/sharing/share-offsite/?url=ORIGIN%2Fdeck%2FAAAAAAAAAAAAAAAA","Page","PDF /deck/AAAAAAAAAAAAAAAA/deck.pdf","PowerPoint /deck/AAAAAAAAAAAAAAAA/deck.pptx","Images /deck/AAAAAAAAAAAAAAAA/images.zip"]', 'on /deck/<id>: Share on LinkedIn (the read address), then the PDF is a file the server draws (not a print dialog), PowerPoint and images too', JSON.stringify(seen['/deck/AAAAAAAAAAAAAAAA']));
    ok(JSON.stringify(seen.keys) === '["/deck/AAAAAAAAAAAAAAAA/deck.pptx?t=*","/deck/AAAAAAAAAAAAAAAA/images.zip?t=*"]', 'D then X: the PowerPoint; D then I: the images — no mouse, each link with the token the page waits on', JSON.stringify(seen.keys));
    /* The seconds a server draws a PowerPoint looked like a bug (2026-10-07): a strip says what is drawn and counts, then the
       outcome the server's cookie carries — the cookie read once and dropped. */
    ok(/^Drawing the PowerPoint · \d s$/.test(seen.drawing || '') && /^Ready — the PowerPoint is in your downloads\|is-open is-done\|false$/.test(seen.ready) && /^The server is drawing other files — try again in a few seconds\|is-open is-err$/.test(seen.busy), 'while the server draws: "Drawing the PowerPoint · n s" and a bar; then "Ready", or the reason in words (busy)', JSON.stringify([seen.drawing, seen.ready, seen.busy]));
    ok(seen['/deck/AAAAAAAAAAAAAAAA/v/3'].includes('PowerPoint /deck/AAAAAAAAAAAAAAAA/v/3/deck.pptx') && seen['/deck/AAAAAAAAAAAAAAAA/edit/abcdefghijklmnopqrstuv/'].includes('PowerPoint /deck/AAAAAAAAAAAAAAAA/deck.pptx'), 'a published version exports itself; the edit page exports the deck as stored — never a URL with the edit key in it');
    ok(JSON.stringify(seen['/d/BBBBBBBBBBBBBBBB/fixed.james-jmd.html']) === '["Page","PDF"]' && atOrigin(seen['/deck/WWWWWWWWWWWWWWWW']) === '["Share https://www.linkedin.com/sharing/share-offsite/?url=ORIGIN%2Fdeck%2FWWWWWWWWWWWWWWWW","Page","PDF /deck/WWWWWWWWWWWWWWWW/deck.pdf","Images /deck/WWWWWWWWWWWWWWWW/images.zip"]', 'a 24-hour link offers what the browser makes alone (no LinkedIn: it is no deck online); a Webpage has no PowerPoint', JSON.stringify([seen['/d/BBBBBBBBBBBBBBBB/fixed.james-jmd.html'], seen['/deck/WWWWWWWWWWWWWWWW']]));
  }

  console.log('\n5. Linter on a broken deck');
  const bad = `---\nformat: jmd/9\n---\n---\nbg: pink\n---\n::: foo\n- a\n:::\n---\n---\n## A title that is far too long to fit the sixty characters budget\n::: metrics\n- 1|a\n- 2|b\n- 3|c\n- 4|d\n- 5|e\n:::\n---\nnotes: x\n---\n## T\n::: metrics\n- 1|a\n::: cards\n:::\n:::\n`;
  p = await open('file://' + EMPTY); await p.settle();
  await p.eval(`jamesJmd.load(${JSON.stringify(bad)}, "bad.jmd"); true`); await p.settle();
  const rules = await p.eval('jamesJmd.state.lint.map(x => x.level[0] + ":" + x.rule).sort().join(" ")');
  for (const r of ['e:format', 'e:bg', 'e:unknown-block', 'e:no-title', 'e:max-items', 'e:nested', 'w:title-length', 'i:no-notes'])
    ok(rules.split(' ').includes(r), `reports ${r}`, rules);
  ok(await p.eval('jamesJmd.state.lint.every(x => typeof x.slide === "number" && "block" in x && "rule" in x && "message" in x)'), 'every finding has slide/block/rule/message');
  await p.close();

  // Seen in the field: a channel replaced every `:::` of the contract by a placeholder, the agent copied it, the deck built with
  // the cards printed as text and the lint said clean. The opener lands in the lead, the closer in the prose.
  const mangled = (fence) => `---\nformat: jmd/1\n---\n---\nnotes: x\n---\n## Cards\n\n${fence} cards\n### One\nText.\n\n### Two\nText.\n${fence}\n`;
  for (const fence of [':[ip 1]', '::', '::::']) {
    const f = JMD.lint(JMD.parse(mangled(fence))).filter(x => x.rule === 'stray-fence');
    ok(f.length === 2 && f[0].message.includes('write `::: cards`') && f[1].message.includes('write `:::`') && !JMD.lint(JMD.parse(mangled(fence))).some(x => x.rule === 'loose-heading'),
      `stray-fence: \`${fence} cards\` … \`${fence}\` → two errors naming the fix, and the headings under it are not reported twice`, JSON.stringify(f));
  }
  ok(JMD.lint(JMD.parse(mangled(':::'))).filter(x => x.rule === 'stray-fence' || x.rule === 'loose-heading').length === 0, 'the same deck with real fences is clean');
  const loose = JMD.lint(JMD.parse('---\nformat: jmd/1\n---\n---\nnotes: x\n---\n## T\n\nLead.\n\n### One\nText.\n\n### Two\nText.\n'));
  ok(loose.filter(x => x.rule === 'loose-heading').length === 1 && loose.find(x => x.rule === 'loose-heading').message.startsWith('2 `#` headings'), 'loose-heading: `###` outside a block is one error per slide, with the count');
  const bare = JMD.lint(JMD.parse('---\nformat: jmd/1\n---\n---\nnotes: x\n---\n## T\n:::\n\n::: cards\n- a | b\n:::\n'));
  ok(bare.some(x => x.rule === 'stray-fence' && x.message.includes('closes nothing')), 'a bare `:::` under the title closes nothing: said so');
  { // syntax printed as words: under the title, in the text, in a block; and what only looks like it stays a sentence
    const debris = body => JMD.lint(JMD.parse('---\nformat: jmd/3\nlayout: slide\n---\n## T\n' + body + '\n')).filter(x => x.rule === 'code-debris');
    for (const [body, says] of [['```html', 'no code block'], ['Text.\n\n```', 'no code block'], ['Text.\n{.right}', 'modifier'], ['Text.\n\n{.right}', 'modifier'], ['![A visual](img:jamespot/x {.right}', 'whole on one line'], ['intent: prove', 'above its title'], ['Text.\n\nBG: Sky', 'above its title'], ['notes: to say', 'above its title'], ['Text.\n\npage: yes', 'above its title'], ['<div class="card">Hello</div>', 'no HTML'], ['Text.\n\n</section>', 'no HTML'], ['::: cards\n### A\n- One\n{.plain}\n:::', 'modifier'], ['::: cards\n```\n### A\n- One\n:::', 'no code block']]) {
      const f = debris(body);
      ok(f.length >= 1 && f[0].level === 'error' && f[0].message.includes(says), 'code-debris: ' + JSON.stringify(body) + ' is an error that says ' + says, JSON.stringify(f));
    }
    ok(debris('Text.\n\n```\n').length && debris('Text.\n{.right}')[0].message.startsWith('line 7:') && debris('intent: prove')[0].message.startsWith('line 6:'), 'code-debris names the line of the source', JSON.stringify(debris('Text.\n{.right}')));
    for (const body of ['Page: 12 of the report', 'Notes : voir plus bas', 'Notes: see below', 'Intent: to reach the market', 'Layout: two rooms', 'Text with <b>bold</b> inside.', 'An {.aside} in a sentence.', 'See ![a](b.png) here.', '![Fine](b.png){.right}', '- A bullet {.x}', '> `code` in a line', '::: diagram\nflowchart LR\n  A[{x}] --> B\n:::'])
      ok(debris(body).length === 0, 'code-debris leaves alone: ' + JSON.stringify(body), JSON.stringify(debris(body)));
  }

  console.log('\n6. Every sample deck passes the linter (with its own brand and files)');
  for (const f of execSync('ls decks/samples/*.jmd', { cwd: root }).toString().trim().split('\n')) {
    const r = cli(`lint ${f} --dom --json`, false);
    const js = JSON.parse(typeof r === 'string' ? r : r.out);
    ok(js.ok === true, `${f} has no linter error`, JSON.stringify(js.findings.filter(x => x.level === 'error')));
  }

  // the pages of the site written as decks (/doc, /releases) obey the same linter; the newest release band is this VERSION (1.27.0)
  for (const f of existsSync(join(root, 'mcp/doc')) ? execSync('ls mcp/doc/*.jmd', { cwd: root }).toString().trim().split('\n') : []) {
    const r = cli(`lint ${f} --dom --json`, false);
    const js = JSON.parse(typeof r === 'string' ? r : r.out);
    ok(js.ok === true, `${f} has no linter error`, JSON.stringify(js.findings.filter(x => x.level === 'error')));
  }
  // /releases is the service's page (mcp/doc), which the public tree does not ship (PUBLIC.md): asserted where it is
  if (existsSync(join(root, 'mcp/doc'))) {
    const { checkReleases } = await import('./check-releases.mjs');
    const rel = checkReleases();
    ok(!rel.misses.length, `/releases opens on ${rel.version}, in French and in English (a bump without its band is refused by make deploy-prod too)`, rel.misses.join(' · '));
  } else console.log('  · no mcp/doc in this tree: the release notes are the service\'s, not checked here');

  console.log('\n7. V1 blocks, images, links, assets');
  execSync('node tools/build.mjs decks/samples/product-tour.jmd', BUILD); // brand from the deck's frontmatter
  p = await open('file://' + join(root, 'build/product-tour.james-jmd.html')); await p.settle();
  ok(await p.eval('document.querySelectorAll(".slide").length') === 12, 'product-tour renders 12 slides');
  ok(await p.eval('document.querySelectorAll(".slide--cover .cover-art img").length') === 2, 'level-1 titles make covers, with cover art');
  ok(await p.eval('document.querySelectorAll(".divider .slide-h1").length') === 1, 'section block renders a divider');
  ok(await p.eval('document.querySelectorAll(".slide--split .split-media img").length') === 4, 'images with .right make split slides');
  ok(await p.eval('document.querySelectorAll(".slide--split-block .split-block .cards").length') === 1, 'a block with .right sits in the right column');
  ok(await p.eval('document.querySelectorAll("a.cta").length') === 3 && await p.eval('document.querySelector("a.cta").getAttribute("href")') === 'https://example.com/inbox', 'links with .cta render as buttons');
  ok(await p.eval('document.querySelector(".cards .card--wide") !== null && document.querySelectorAll(".card ul li span").length > 6'), 'cards: wide card and bullets in the heading form');
  ok(await p.eval('document.querySelectorAll(".card .num").length && document.querySelector(".cards[style*=\'--n:5\'] .card .num").textContent') === '01', 'cards: numbered five-column form');
  ok(await p.eval('document.querySelectorAll(".pills .slide-pill").length') === 4, 'pills');
  ok(await p.eval('document.querySelectorAll(".logos .logo img").length') === 12 && await p.eval('document.querySelector(".logos .logo img").getBoundingClientRect().width') > 20, 'logos render with a real width');
  ok(await p.eval('document.querySelectorAll("img").length') > 0 && await p.eval('[...document.querySelectorAll("img")].every(i => i.src.startsWith("data:image/svg+xml"))'), 'every image is embedded as a data URI');
  ok(await p.eval('jamesJmd.state.lint.filter(x => x.level === "error").length') === 0, 'no linter error in the browser');
  ok(await p.eval(`(() => { const deep = document.querySelector(".slide--sky"), pale = document.querySelector(".slide--skylight"), c = el => getComputedStyle(el.querySelector(".slide-h2")).color; return deep ? c(deep) === 'rgb(255, 255, 255)' : !!pale && c(pale) !== 'rgb(255, 255, 255)'; })()`), 'bg: sky is white on a deep secondary, dark on a pale one');
  await p.close();
  // assets: missing file → error from the CLI (it sees the disk); not embedded → warning in the browser
  writeFileSync(join(tmp, 'noimg.jmd'), fixed.replace('## Northwind in three numbers.', '## Northwind in three numbers.\n\n![](nope.png){.right}'));
  const miss = cli(`lint ${join(tmp, 'noimg.jmd')}`, false);
  ok(miss.code === 1 && miss.out.includes('missing-asset') && miss.out.includes('nope.png'), 'jmd lint: missing-asset error for a file that does not exist');
  p = await open('file://' + EMPTY); await p.settle();
  await p.eval(`jamesJmd.load(${JSON.stringify(fixed.replace('## Northwind in three numbers.', '## Northwind in three numbers.\n\n![](nope.png){.right}'))}, "x.jmd"); true`); await p.settle();
  ok(await p.eval('jamesJmd.state.lint.some(x => x.rule === "asset-not-embedded" && x.level === "warning")'), 'runtime: asset-not-embedded warning when a dropped deck references files');
  ok(await p.eval('document.querySelector(".split-media .img-missing") !== null'), 'runtime: a missing image shows an empty frame, not a broken page');
  await p.close();
  // the self-contained export keeps the embedded assets
  p = await open('file://' + join(root, 'build/product-tour.james-jmd.html')); await p.settle();
  await p.eval('URL.createObjectURL = b => { window.__blob = b; return "blob:test"; }; HTMLAnchorElement.prototype.click = function(){}; true');
  await p.key('D'); await p.key('S');
  const exp2 = await p.eval('window.__blob.text()');
  ok(/<script type="application\/json" id="assets">\{"assets\/cover.svg":"data:image\/svg\+xml;base64,/.test(exp2), 'S export carries the embedded assets');
  await p.close();

  console.log('\n7c. Data: table and chart (spec/jmd.md → Blocks — data, spec/charts.md)');
  {
    const H = '---\nformat: jmd/1\nlayout: slide\n---\n\n---\nnotes: n\n---\n## Data\n';
    const one = (body, lang) => JMD.parse(H.replace('layout: slide', 'layout: slide' + (lang ? '\nlang: ' + lang : '')) + body);
    const errs = (body, rule) => JMD.lint(one(body)).filter(f => f.level === 'error' && (!rule || f.rule === rule));
    // the table: header, alignment by colons and by numbers, the hero row, a cell is inline
    const tsrc = '::: table\n| Offer | Users | Note |\n|---|---|:-:|\n| **Starter** | 1 240 | ok |\n| Pro | 3,5 | [x](https://e.x) | {.hero}\n:::\n';
    const th = JMD.render(one(tsrc), {});
    ok(/<thead><tr><th[^>]*>Offer<\/th>/.test(th) && (th.match(/<tr/g) || []).length === 3, 'table: the row above |---| is the header, two body rows', th.slice(0, 300));
    ok(/<td class="is-right"[^>]*>1 240<\/td>/.test(th) && /<td class="is-center"[^>]*>ok<\/td>/.test(th) && /<td data-line[^>]*><strong>Starter<\/strong><\/td>/.test(th), 'table: a column of numbers aligns right by itself, `:-:` centers, a cell is inline Markdown');
    ok(/<tr class="is-hero">/.test(th) && /data-line="\d+" data-col="1"/.test(th), 'table: `{.hero}` puts a row forward; a cell carries the column the editor counts (a leading pipe is column 0)');
    // Seen on staging (2026-12-05): a model writes the modifier before the closing pipe, and the cell printed « 111 600 € {.hero} »
    const tin = JMD.render(one('::: table\n| Deal | Amount |\n|---|---|\n| Val d\'Oust | 111 600 € {.hero} |\n| Other {.hero} | 9 € |\n| Third | 5 € | {.hero} |\n| `{.hero}` | 1 € |\n:::\n'), {});
    ok((tin.match(/<tr class="is-hero">/g) || []).length === 3 && (tin.match(/\{\.hero\}/g) || []).length === 1 && /<code>\{\.hero\}<\/code>/.test(tin) && /<td class="is-right"[^>]*>111 600 €<\/td>/.test(tin) && !/<td[^>]*><\/td>/.test(tin) && /--cols:2"/.test(tin),
      'table: `{.hero}` inside the row, before its closing pipe or at the end of a cell, puts the row forward and is never printed; in backticks it stays text', tin.slice(0, 900));
    ok(!errs(tsrc).length && errs('::: table\n| a | b | c | d | e | f | g |\n|---|---|---|---|---|---|---|\n| 1 | 2 | 3 | 4 | 5 | 6 | 7 |\n:::\n', 'table-columns').length === 1, 'lint: a clean table; seven columns is `table-columns`');
    const rows = (n, cells = '| a | 1 |') => '::: table\n| Name | N |\n|---|--:|\n' + Array.from({ length: n }, (_, k) => cells.replace('a', 'r' + k) + (k === 9 ? ' {.hero}' : '')).join('\n') + '\n:::\n';
    ok(errs('::: table\n- not a row\n:::\n', 'table-rows').length === 1 && errs(rows(25), 'max-items').length === 1, 'lint: no row is `table-rows`; twenty-five rows is `max-items`');
    // Seen in the field (2026-10-12): 14 companies made two hand-made pairs of columns, unequal, a hero lighting both halves — past 12 rows the table folds itself
    const sh = JMD.render(one(rows(14)), {});
    ok(!errs(rows(14)).length && /<div class="table-split">/.test(sh) && (sh.match(/<table /g) || []).length === 2 && (sh.match(/<thead>/g) || []).length === 2 && (sh.match(/is-hero/g) || []).length === 1, 'table: past 12 rows it folds in two tables side by side, the header repeated, the hero row lit alone');
    const odd = JMD.render(one(rows(13)), {});
    ok(sh.indexOf('>r6<') < sh.lastIndexOf('<table') && sh.indexOf('>r7<') > sh.lastIndexOf('<table') && odd.indexOf('>r6<') < odd.lastIndexOf('<table') && odd.indexOf('>r7<') > odd.lastIndexOf('<table'), 'table: the order runs down the first half then the second, the first the longer (13 rows: 7 and 6)');
    ok(errs(rows(14, '| a | 1 | 2 | 3 |'), 'max-items').length === 1 && errs(rows(6, '| a | 1 | 2 | 3 |').replace('::: table', '::: table {.split}'), 'table-columns').length === 1 && /table-split/.test(JMD.render(one(rows(6).replace('::: table', '::: table {.split}')), {})), 'lint: a folded half holds 3 columns at most; `{.split}` folds a shorter table on demand');
    // A planning seen in the field (2026-10-12): a timeline whose phases carry detail, cards without the theme's marker, an icon in a title
    const phases = '::: timeline\n### Janvier à juin — Cadrage\n- Kick Off\n- Atelier 1\n### Juillet — Pilote {.now}\nCible restreinte.\n### Septembre 2027 — Déploiement {.next}\n- Plan de formation\n:::\n';
    const tp = JMD.render(one(phases), {});
    ok(!errs(phases).length && /<div class="timeline timeline--phases"/.test(tp) && (tp.match(/class="tl-step/g) || []).length === 3 && (tp.match(/<div class="tl-card">/g) || []).length === 3 && /tl-step is-now/.test(tp) && /tl-step is-next/.test(tp), 'timeline: `###` opens a phase (`{.now}` `{.next}` on its heading), its detail in a card under the dot');
    ok(/<div class="tl-date"[^>]*>Janvier à juin<\/div>/.test(tp) && /<h4>Cadrage<\/h4>/.test(tp) && (tp.match(/<li>/g) || []).length === 3 && /<p data-line[^>]*>Cible restreinte\.<\/p>/.test(tp) && errs('::: timeline\n' + Array.from({ length: 7 }, (_, k) => '### P' + k).join('\n') + '\n:::\n', 'max-items').length === 1, 'timeline: `date — title`, bullets and text in a phase; seven phases is `max-items`');
    const plain = JMD.render(one('::: cards {.plain}\n- A | a\n- B | b\n:::\n'), { brand: { 'card-marker': 'glyphs', glyphs: 4 } });
    ok(!/class="num/.test(plain) && /class="num/.test(JMD.render(one('::: cards\n- A | a\n- B | b\n:::\n'), { brand: { 'card-marker': 'glyphs', glyphs: 4 } })), 'cards: `{.plain}` takes the theme\'s marker off, the deck\'s say without touching the theme');
    // a card keeps the author's order (1.38.3, Matthieu's cockpit: the closing message, written after the bullets, was drawn above them)
    const order = JMD.render(one('::: cards\n### Pipe\n**179 k€** en octobre\n- ColComIA 87 k€\n- Mail 92 k€\n*Leads stables.*\n- Last\n:::\n'), {});
    ok(order.indexOf('179 k€') < order.indexOf('ColComIA') && order.indexOf('Mail 92') < order.indexOf('Leads stables') && order.indexOf('Leads stables') < order.indexOf('Last') && (order.match(/<ul>/g) || []).length === 2 && (order.match(/<\/ul>/g) || []).length === 2, 'cards: text and bullets in the order written, bullets in a row share one list');
    // kpi (1.39.0, issue #33): the cockpit card — Matthieu's « Cockpit Intégration », written in the block it asked for
    const all = (body, rule) => JMD.lint(one(body)).filter(f => !rule || f.rule === rule);
    const cockpit = '::: kpi\n### 😁 Engagement\n4,3 / 5 | satisfaction\n- 28 réponses sur 68\nstack: Note 5 = 12 | Note 4 = 12 | Note 3 = 4\n> Attentes : rituels communs.\n\n' +
      '### 🙂 Rôles clés\n83 % | 10 rôles sur 12 | ↗ +8 pts vs septembre\ndots: Sécurisés = 10 | En cours = 1 {.partial} | Dev SB = 1 {.empty}\n> Désigner un backup.\n\n' +
      '### 😞 Pipe\n179 k€ | en octobre\nbars: J = 122 + 780 | F = 151 + 210 | O = 87 + 92 {.partial}\nseries: ColComIA | Mail\nunit: k€\ntarget: 400–550\n> Affaires plus petites.\n\n' +
      '### 😐 Churn\n4,5 % | du MRR\nhbars: ColCom = 6,1 | Sfb = 4,1 | Mail = 0,6\nunit: %\ntarget: 5\n- Projection : 6,3 %\n> Dans la cible à date.\n:::\n';
    const kh = JMD.render(one(cockpit, 'fr'), {});
    ok(!all(cockpit).filter(f => f.level !== 'info').length && (kh.match(/<div class="card kpi/g) || []).length === 4 && !/class="num/.test(kh) && (kh.match(/<span class="kpi-v"/g) || []).length === 4 && kh.includes('<span class="kpi-d"') && kh.includes('>↗ +8 pts vs septembre<'), 'kpi: four cards, the figure as value | label | delta, no theme marker (the title carries the mood), lint clean');
    const churn = kh.slice(kh.lastIndexOf('<div class="card kpi'));
    ok(churn.indexOf('kpi-vis--hbars') < churn.indexOf('Projection') && churn.indexOf('Projection') < churn.indexOf('kpi-msg') && (churn.match(/<ul>/g) || []).length === 1, 'kpi: the parts in the order written — the visual, the bullet under it, the message last');
    ok((kh.match(/class="kpi-seg chart-s/g) || []).length === 3 && (kh.match(/class="kpi-unit[ "]/g) || []).length === 12 && /kpi-units--dots" style="--cols:4"/.test(kh) && (kh.match(/kpi-unit is-empty/g) || []).length === 1 && (kh.match(/kpi-unit chart-s2 is-partial/g) || []).length === 1, 'kpi: a stack of three, twelve dots in a 4 × 3 grid, `{.empty}` drawn hollow, `{.partial}` half filled');
    ok(/kpi-band" style="bottom:/.test(kh) && (kh.match(/class="kpi-col[ "]/g) || []).length === 3 && /kpi-col is-partial/.test(kh) && kh.includes('>ColComIA<') && kh.includes('400–550 k€'), 'kpi: bars stacked by series, the target band, `{.partial}` hatched, the series and the band in the keys');
    ok((kh.match(/<i class="is-over"/g) || []).length === 1 && (kh.match(/class="kpi-mark"/g) || []).length === 3 && kh.includes('>6,1 %<'), 'kpi: hbars — only the bar past the target gets the part beyond it, the target marked on every row, the decimal mark of `lang:`');
    ok(all('::: kpi\n### A\n- only details\n:::\n', 'kpi-figure').length === 1 && all('::: kpi\n### A\n1\nstack: a = 1\ncells: b = 2\n:::\n', 'kpi-visual').length === 1 && all('::: kpi\n### A\n1\nstack: a = lots\n:::\n', 'kpi-visual').length === 1 &&
      all('::: kpi\n### A\n1\nstack: a = 1 + 2\n:::\n', 'kpi-visual').length === 1 && all('::: kpi\n### A\n1\ncells: a = 41\n:::\n', 'max-items').length === 1 && all('::: kpi\n### A\n1\n- a\n- b\n- c\n- d\n:::\n', 'kpi-details').length === 1 &&
      all('::: kpi\n### A\n1\nstack: a = 1\ntarget: soon\n:::\n', 'kpi-visual').length === 2 && all('::: kpi\n' + '### A\n1\n'.repeat(5) + ':::\n', 'max-items').length === 1, 'kpi lint: no figure, two visuals, a value or a target not a number, ` + ` outside bars, past 40 units, 4 details, 5 cards');
    // the field case: the same cockpit drawn in characters by a host model, before kpi existed
    ok(all('::: cards\n### Pipe\n**179 k€**\n🟩🟥🟩🟥🟥🟥🟥🟥🟩🟥\n:::\n', 'text-chart').length === 1 && all('::: cards\n### A\n█ ▃ ▄ ▂ ▁ ▃\n:::\n', 'text-chart').length === 1 && !all('::: cards\n### 😁 A\nUn texte, ● une puce.\n:::\n', 'text-chart').length, 'text-chart: a chart drawn in emoji squares or block characters is a warning naming kpi; a mood and a dot are not');
    const icon = '::: cards\n### ![](img:jamespot/logo-jamespot-icone) Cadrage\n- Kick Off\n:::\n';
    ok(errs(icon, 'inline-image').length === 1 && !/!\[|img:jamespot/.test(JMD.render(one(icon), {})) && /<h3[^>]*>Cadrage<\/h3>/.test(JMD.render(one(icon), {})) && !errs('::: logos\n- ![A](a.svg)\n:::\n', 'inline-image').length, 'an image inside a text is `inline-image` and never printed as `![…]`; a logo wall is not one');
    // the chart: the types, the values read as numbers, the series, the hero, the decimal mark of the deck's language
    const bar = '::: chart\nunit: k€\n- Q1 | 980\n- Q2 | 1 150 {.hero}\n- Q3 | 3,5\n:::\n';
    const bh = JMD.render(one(bar), {});
    ok(/<figure class="chart chart--bar"/.test(bh) && (bh.match(/<rect class="chart-bar/g) || []).length === 3 && /chart-bar chart-s1 is-hero/.test(bh) && /chart-bar chart-s1 is-quiet/.test(bh), 'chart: bar by default, one bar per item, the hero forward and the others quiet');
    ok(bh.includes('>1\u00A0150\u00A0k€</text>') && bh.includes('>3.5\u00A0k€</text>') && JMD.render(one(bar, 'fr'), {}).includes('>3,5\u00A0k€</text>'), 'chart: `1 150` and `3,5` read as numbers, drawn with the unit, the thousands spaced, the decimal mark of `lang:` (en . / fr ,)');
    ok(!errs(bar).length && errs(bar.replace('| 980', '| about a thousand'), 'chart-value').length === 1 && errs(bar.replace('- Q3 | 3,5', '- Q3'), 'chart-value').length === 1, 'lint: a clean chart; a value that is not a number, or no value, is `chart-value`');
    const pie = n => '::: chart {.pie}\n' + Array.from({ length: n }, (_, k) => `- P${k} | ${k + 1}`).join('\n') + '\n:::\n';
    ok(!errs(pie(6)).length && errs(pie(7), 'max-items').length === 1 && errs(pie(3).replace('| 2', '| -2'), 'chart-value').length === 1 && errs(pie(3).replace('| 2', '| 2 | 4'), 'chart-series').length === 1, 'lint: a pie holds six slices, positive, one series');
    ok(errs('::: chart\n- a | 1 | 2 | 3 | 4 | 5\n:::\n', 'chart-series').length === 1 && JMD.lint(one('::: chart {.radar}\n- a | 1\n:::\n')).some(f => f.rule === 'chart-type' && f.level === 'warning'), 'lint: five series is `chart-series`; an unknown type is a warning (drawn as bars)');
    const ph = JMD.render(one('::: chart {.donut}\n- A | 30\n- B | 70 {.hero}\n:::\n'), {});
    ok(/chart--pie/.test(ph) && (ph.match(/<path class="chart-slice/g) || []).length === 2 && /class="chart-total"[^>]*>70\u00A0%<\/text>/.test(ph) && /<span class="p">30\u00A0%<\/span>/.test(ph), '`{.donut}` is the pie: one slice per item, the hero\'s share in the hole, each share in the keys');
    const lh = JMD.render(one('::: chart {.line}\nseries: 2025 | 2026\n- Jan | 12 | 14\n- Feb | 13 | 36\n:::\n'), {});
    ok((lh.match(/<polyline class="chart-line/g) || []).length === 2 && /chart-legend[\s\S]*2025[\s\S]*2026/.test(lh) && />40<\/text>/.test(lh) && !/>50<\/text>/.test(lh), 'chart: a line per series, the series named in the legend, the top tick just above the data (40 for 36)');
    ok(/<table class="chart-data">/.test(lh) && /pathLength="1"/.test(lh) && /style="--k:\d+"/.test(lh), 'chart: the numbers are also in the page as text; the line and the dots carry what the motion needs');
    // stacked (1.69.0, the S15E01 deck): one pile per item in the order of `series:`, its total on top with the unit, the hero's whole bar forward
    const stk = '::: chart {.bar .stacked}\nunit: M€\nseries: Jamespot | Alinto\n- 2025 | 5,46 | 2,2\n- 2026 | 5,49 | 2,2 {.hero}\n:::\n', stkH = JMD.render(one(stk, 'fr'), {});
    ok(/<figure class="chart chart--bar chart--stacked"/.test(stkH) && (stkH.match(/<g class="chart-bar chart-stack/g) || []).length === 2 && (stkH.match(/<rect class="chart-seg chart-s/g) || []).length === 4 && /chart-stack is-hero/.test(stkH) && /chart-stack is-quiet/.test(stkH), 'chart {.stacked}: one bar per item, one segment per series, the hero\'s whole bar forward and the others quiet');
    ok(stkH.includes('>7,66\u00A0M€</text>') && stkH.includes('>7,69\u00A0M€</text>') && /class="chart-seg-value chart-s1[^>]*>5,46<\/text>/.test(stkH) && /chart-legend[\s\S]*Jamespot[\s\S]*Alinto/.test(stkH) && /<clipPath id="jc-1-k0">/.test(stkH), 'chart {.stacked}: the total on top with the unit and the deck\'s decimal mark (5,46 + 2,2 = 7,66), each segment its value, the series in the legend');
    const stkHb = JMD.render(one('::: chart {.hbar .stacked}\nseries: A | B\n- x | 1 | 0,5\n- y | 30 | -10\n:::\n'), {});
    ok(/chart--hbar chart--stacked/.test(stkHb) && (stkHb.match(/<rect class="chart-seg/g) || []).length === 4 && />20<\/text>/.test(stkHb), 'chart {.hbar .stacked}: horizontal piles; a negative value goes the other way and the total is the sum (30 − 10 = 20)');
    ok(!JMD.lint(one(stk)).some(f => f.level !== 'info' && /^chart/.test(f.rule)) && JMD.lint(one('::: chart {.bar .stacked}\n- a | 1\n:::\n')).some(f => f.rule === 'chart-stacked' && f.level === 'warning') && JMD.lint(one('::: chart {.line .stacked}\nseries: A | B\n- a | 1 | 2\n:::\n')).some(f => f.rule === 'chart-stacked' && f.level === 'warning') && !/chart--stacked/.test(JMD.render(one('::: chart {.bar .stacked}\n- a | 1\n:::\n'), {})), 'lint: `{.stacked}` is no chart type to warn about; with one series, or on a line or a pie, it is the warning `chart-stacked` (and nothing is piled)');
    // thousands in the deck's language (LAB-77: an English deck's « 1,020 » was read 1.02 and its pie drawn at 0 %)
    const vals = (body, lang) => { const f = JMD.lint(one('::: chart {.bar}\n' + body + '\n:::\n', lang)); return { f, v: JMD.render(one('::: chart {.pie}\n' + body + '\n:::\n', lang), {}) }; };
    const enT = vals('- A | 1,020\n- B | 980', 'en'), frT = vals('- A | 1,02\n- B | 0,98', 'fr');
    ok(/>A<\/span><span class="p">51[\s\u00A0\u202F]%</.test(enT.v), 'chart (lang: en): « 1,020 » is a thousand and twenty — the pie gives it 51 % next to 980, not 0 %', enT.v.match(/<ul class="chart-keys">[\s\S]*?<\/ul>/)?.[0] || '');
    ok(/>A<\/span><span class="p">51[\s\u00A0\u202F]%</.test(frT.v) && !frT.f.some(f => /^chart/.test(f.rule) && f.level !== 'info'), 'chart (lang: fr): « 1,02 » stays a decimal, read as before');
    const read = (x, lang) => { const h = JMD.render(one('::: chart {.bar}\n- a | ' + x + '\n:::\n', lang), {}); return [...h.matchAll(/>([^<>]*\d[^<>]*)<\/text>/g)].map(m => m[1]).join(' '); };
    ok(read('1,234,567', 'en').includes('1\u00A0234\u00A0567') && read('1,234.5', 'en').includes('1\u00A0234.5') && read('1.234,5', 'fr').includes('1\u00A0234,5') && read('1.020', 'fr').includes('1\u00A0020') && read('3.5', 'fr').includes('3,5') && read('2 500,5', 'fr').includes('2\u00A0500,5'), 'chart: both marks (the last is the decimal), a mark repeated (thousands), the other language\'s mark before three digits (thousands), a single mark otherwise (decimal)', [read('1,234,567', 'en'), read('1,234.5', 'en'), read('1.234,5', 'fr'), read('1.020', 'fr'), read('3.5', 'fr'), read('2 500,5', 'fr')].join(' / '));
    ok(JMD.lint(one('::: chart {.bar}\n- a | 1,2,3\n:::\n', 'en')).some(f => f.rule === 'chart-value'), 'chart: `1,2,3` is no number (groups of three or nothing)');
    const amb = JMD.lint(one('::: chart {.bar}\n- a | 1,020\n- b | 12,5\n:::\n')).filter(f => f.rule === 'chart-number');
    ok(amb.length === 1 && amb[0].level === 'warning' && /lang: en/.test(amb[0].message) && /1\.02/.test(amb[0].message) && !JMD.lint(one('::: chart {.bar}\n- a | 1,020\n:::\n', 'en')).some(f => f.rule === 'chart-number'), 'lint: in a deck without `lang:`, « 1,020 » is the warning `chart-number` (a thousand or a decimal?), not « 12,5 », and never once the language is said');
    const kT = JMD.lint(one('::: kpi\n## Users\n1 200 | users\nbars: Q1 = 1,020 | Q2 = 1,180\ntarget: 1,100\n:::\n', 'en'));
    ok(!kT.some(f => f.rule === 'kpi-visual'), 'kpi (lang: en): the visual\'s values and its target read the thousands too', JSON.stringify(kT.filter(f => f.level !== 'info')));
    // a unit in words is said once over the chart, a symbol stays on every value (LAB-68, the S15E01 deck's slide 31)
    const wu = JMD.render(one('::: chart {.line}\nunit: PR par ETP et par mois\n- T1 | 12,3\n- T2 | 22,7\n:::\n', 'fr'), {});
    ok(/<span class="chart-unit">PR par ETP et par mois<\/span>/.test(wu) && (wu.match(/PR par ETP/g) || []).length === 1 && />22,7<\/text>/.test(wu), 'chart: a unit in words is written once over the chart, not after each value and tick');
    const su = JMD.render(one('::: chart {.bar}\nunit: %\n- a | 40\n- b | 60\n:::\n'), {});
    ok(!/chart-unit/.test(su) && />60\u00A0%<\/text>/.test(su), 'chart: a symbol unit (%) stays on every value');
    // the podium (LAB-71): a ranking in order, the first three on steps (2nd left, 1st middle, 3rd right), the next ones on a line
    const pod = JMD.render(one('::: chart {.podium}\nunit: batailles\n- Jalios | 24\n- Wimi | 20\n- LumApps | 17\n- Interstis | 10\n- Talkspirit | 9\n:::\n', 'fr'), {});
    const steps = [...pod.matchAll(/<path class="chart-bar chart-podium-step[^"]*( is-hero)?"[^>]*d="M([\d.]+) /g)].map(m => +m[2]);
    const names = [...pod.matchAll(/class="chart-podium-name"[^>]*x="([\d.]+)"[^>]*>([^<]+)</g)].map(m => [+m[1], m[2]]).sort((a, b) => a[0] - b[0]).map(m => m[1]);
    ok(/chart--podium/.test(pod) && steps.length === 3 && (pod.match(/chart-podium-step[^"]*is-hero/g) || []).length === 1 && names.join(',') === 'Wimi,Jalios,LumApps' && />24<\/text>/.test(pod), 'chart {.podium}: three steps, the first in the middle and lit, the second on its left, the third on its right: ' + names.join(','));
    ok(/<p class="chart-rest"><span><b>4\.<\/b> Interstis 10<\/span> · <span><b>5\.<\/b> Talkspirit 9<\/span><\/p>/.test(pod), 'chart {.podium}: the ranks after the third on one line under it');
    ok(JMD.lint(one('::: chart {.podium}\n- a | 1\n- b | 2\n:::\n')).some(f => f.rule === 'chart-podium') && !JMD.lint(one('::: chart {.podium}\n- a | 3\n- b | 2\n- c | 1\n:::\n')).some(f => f.level !== 'info' && /^chart/.test(f.rule)) && JMD.lint(one('::: chart {.podium}\nseries: A | B\n- a | 3 | 1\n- b | 2 | 1\n- c | 1 | 1\n:::\n')).some(f => f.rule === 'chart-series'), 'chart {.podium}: a warning under three names, an error with two series');
    // the balance, the gauge, before → after (LAB-72, LAB-73, LAB-74)
    const bal = JMD.render(one('::: chart {.balance}\nunit: €\n- Dépensés | 112\n- Gagnés | 100\n:::\n', 'fr'), {});
    const beam = /<line class="chart-balance-beam" x1="[\d.]+" y1="([\d.]+)" x2="[\d.]+" y2="([\d.]+)"/.exec(bal);
    ok(beam && +beam[1] > +beam[2] && /chart-balance-pan[^"]*is-hero/.test(bal) && />112\u00A0€<\/text>/.test(bal), 'chart {.balance}: the heavier pan (112 against 100) goes down and is lit');
    const gau = JMD.render(one('::: chart {.gauge}\nunit: %\ntarget: 100\n- CA | 97\n- Dépenses | 103\n:::\n', 'fr'), {});
    ok((gau.match(/class="chart-gauge-track"/g) || []).length === 2 && (gau.match(/class="chart-gauge-target"/g) || []).length === 2 && />cible 100\u00A0%<\/text>/.test(gau) && />103\u00A0%<\/text>/.test(gau), 'chart {.gauge}: a dial per line, the target marked on each');
    const vs = JMD.render(one('::: chart {.versus}\nunit: jours\n- 2025 | 3 560\n- 2026 | 3 100\n:::\n', 'fr'), {});
    const vsp = JMD.render(one('::: chart {.versus}\nunit: %\n- 2025 | 12\n- 2026 | 17\n:::\n', 'fr'), {});
    ok(/chart-versus-delta[^>]*>\u2212460 · \u221213\u00A0%<\/text>/.test(vs) && /chart-versus-delta[^>]*>\+5\u00A0pts<\/text>/.test(vsp), 'chart {.versus}: the change over the arrow, with its % (in points when the unit is %)');
    ok(JMD.lint(one('::: chart {.balance}\n- a | 1\n- b | 2\n- c | 3\n:::\n')).some(f => f.rule === 'chart-items' || f.rule === 'max-items') && JMD.lint(one('::: chart {.versus}\n- a | 1\n:::\n')).some(f => f.rule === 'chart-items') && !JMD.lint(one('::: chart {.gauge}\nunit: %\ntarget: 100\n- a | 97\n:::\n')).some(f => f.level !== 'info' && /^chart/.test(f.rule)), 'chart {.balance} and {.versus} weigh two lines; a gauge with a target lints clean');
    // monotony (LAB-75): three data slides in a row in the same form, a carton between them does not break the row
    const monoBar = (l) => '---\n---\n## ' + l + '\n\n::: chart {.bar}\n- a | 1\n- b | 2\n:::\n\n';
    const mono = JMD.lint(JMD.parse('---\nformat: jmd/3\nlayout: slide\n---\n\n' + monoBar('A') + '---\n---\n## Carton\n\n' + monoBar('B').replace('{.bar}', '{.hbar}') + monoBar('C')));
    const mf = mono.filter(f => f.rule === 'monotony');
    ok(mf.length === 1 && mf[0].level === 'warning' && mf[0].slide === 4 && /podium[\s\S]*balance[\s\S]*gauge[\s\S]*versus/.test(mf[0].message), 'lint: the third bar chart in a row is a monotony warning that names the other forms');
    ok(!JMD.lint(JMD.parse('---\nformat: jmd/3\nlayout: slide\n---\n\n' + monoBar('A') + monoBar('B').replace('{.bar}', '{.pie}') + monoBar('C'))).some(f => f.rule === 'monotony'), 'lint: varied forms say nothing');
    // a page that turns to the next chapter carries no chapter name in its header (LAB-70)
    const turn = JMD.render(JMD.parse('---\nformat: jmd/3\nlayout: slide\n---\n\n---\nsection: 1. One\n---\n## A\n\n---\n---\n## Ask\n\n---\nsection: 2. Two\n---\n## B\n\n---\n---\n::: section\nThree?\n:::\n'), {});
    const metas = [...turn.matchAll(/<div class="chrome-meta">([^<]*)<\/div>/g)].map(m => m[1]);
    ok(metas.join('|') === '1. One||2. Two|', 'header: a section page, and the page just before a new chapter, carry no chapter name; the others keep theirs: ' + metas.join('|'));
    // the decorations are drawn, never a character the server's fonts may lack (LAB-69)
    ok(!/content:"[✓✔]"/.test(readFileSync(join(root, 'themes/engine/engine.css'), 'utf8')), 'engine.css draws its check marks, no « ✓ » character (the server printed a box)');
    // a figure never wraps (LAB-67): one line in the CSS, the row set smaller when it does not fit
    ok(/\.metric \.v\{[^}]*white-space:nowrap/.test(readFileSync(join(root, 'themes/engine/engine.css'), 'utf8')) && typeof JMD.fitMetrics === 'function' && /JMD\.fitMetrics\(track\)/.test(readFileSync(join(root, 'runtime/james-jmd.js'), 'utf8')), 'metrics: a figure stays on one line and the row is set smaller to fit');
    // the diagram: Mermaid's flowchart read by us — shapes, edges, labels, the hero, and what is ignored or refused
    const flow = '::: diagram\nflowchart LR\n  A([Start]) --> B{Choice?}\n  B -->|Yes| C[Do it]:::hero\n  B -- No --> D[(Store)]\n  D -.-> A\n  C ==> E((End))\n  C ~~~ D\n:::\n';
    const fh = JMD.render(one(flow), {});
    ok(/<figure class="diagram diagram--lr"/.test(fh) && (fh.match(/<g class="dg-node/g) || []).length === 5 && /dg-node dg-stadium/.test(fh) && /dg-node dg-diamond/.test(fh) && /dg-node dg-rect is-hero/.test(fh) && /dg-node dg-cylinder/.test(fh) && /dg-node dg-circle/.test(fh), 'diagram: one node per id, its shape from its brackets, `:::hero` forward', fh.slice(0, 300));
    ok((fh.match(/<path class="dg-edge/g) || []).length === 5 && /dg-edge dg-dotted/.test(fh) && /dg-edge dg-thick/.test(fh) && (fh.match(/<g class="dg-label/g) || []).length === 2 && />Yes<\/tspan>/.test(fh) && />No<\/tspan>/.test(fh), 'diagram: solid, dotted, thick; `|label|` and `-- label -->` both read; `~~~` places without drawing');
    const labelBoxes = src => [...JMD.render(one('::: diagram\n' + src + '\n:::\n'), {}).matchAll(/<g class="dg-(label|node)[^"]*"[^>]*><rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.-]+)" height="([\d.-]+)"/g)].map(m => ({ k: m[1], x: +m[2], y: +m[3], w: +m[4], h: +m[5] }));
    const onEachOther = bs => bs.some((a, i) => bs.some((b, j) => j > i && (a.k === 'label' || b.k === 'label') && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h));
    const crowded = ['flowchart LR\n  E[Eudonet] <-->|Synchronisation des comptes adhérents| J[Jamespot]\n  J -->|Inscrits aux événements| E\n  E2[Eudonet] -->|Droits d\'accès aux replays par utilisateur| U[Ubicast]', 'flowchart LR\n  E[Eudonet] <-->|Comptes adhérents / Inscrits aux événements| J[Jamespot]\n  E -->|Droits d\'accès aux replays par utilisateur| U[Ubicast]', 'flowchart TD\n  A[Source] -->|un libellé assez long| B[Cible un]\n  A -->|un autre libellé long| C[Cible deux]\n  A -->|troisième libellé long| D[Cible trois]', 'flowchart TD\n  A -->|aller simple| B\n  B -->|retour simple| A'];
    ok(crowded.every(c => labelBoxes(c).filter(b => b.k === 'label').length >= 2 && !onEachOther(labelBoxes(c))), 'diagram: the labels of two edges between the same boxes, or of a fan out of one box, sit side by side — never on each other nor on a box');
    // frames: `subgraph` … `end` around the boxes named inside, frames in frames — and nothing else inside a frame's rectangle
    const framed = src => { const h = JMD.render(one('::: diagram\n' + src + '\n:::\n'), {}); return { h, frames: [...h.matchAll(/<g class="dg-frame"><rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.-]+)" height="([\d.-]+)"/g)].map(m => ({ x: +m[1], y: +m[2], w: +m[3], h: +m[4] })), boxes: [...h.matchAll(/<g class="dg-(node|label)[^"]*"[^>]*><(?:rect|path|polygon)[^>]*?(?:x="([\d.-]+)" y="([\d.-]+)" width="([\d.-]+)" height="([\d.-]+)"|d="M([\d.-]+),([\d.-]+)a[\d.-]+,[\d.-]+ 0 0,0 ([\d.-]+),0)/g)].map(m => m[2] ? { k: m[1], x: +m[2], y: +m[3], w: +m[4], h: +m[5] } : { k: m[1], x: +m[6], y: +m[7], w: +m[8], h: 1 }), text: (h.match(/<ul class="chart-data">[\s\S]*?<\/ul>/) || [''])[0] }; };
    const within = (b, f) => b.x >= f.x && b.y >= f.y && b.x + b.w <= f.x + f.w && b.y + b.h <= f.y + f.h, meets = (b, f) => b.x < f.x + f.w && f.x < b.x + b.w && b.y < f.y + f.h && f.y < b.y + b.h;
    const julie = 'flowchart LR\n  subgraph SSO [Connexion des adhérents : Keylock ou SSO]\n    subgraph S1 [Synchronisation Eudonet / Jamespot]\n      E1[Eudonet] <-->|Comptes adhérents| J[Jamespot]\n      E1 -->|Inscrits aux événements| J\n    end\n    subgraph S2 [Synchronisation Eudonet / Ubicast]\n      E2[Eudonet] -->|Droits d\'accès aux replays| U[Ubicast]\n    end\n  end';
    const jf = framed(julie), [outer, ...inner] = jf.frames.slice().sort((p, q) => q.w * q.h - p.w * p.h), s1 = inner.find(f => within(jf.boxes[0], f)), s2 = inner.find(f => f !== s1);
    ok(jf.frames.length === 3 && />Connexion des adhérents : Keylock ou SSO</.test(jf.h) && jf.boxes.every(b => within(b, outer)) && jf.boxes.slice(0, 4).filter(b => within(b, s1)).length >= 2 && !meets(s1, s2) && within(s1, outer) && within(s2, outer) && !errs(julie).length && !JMD.lint(one('::: diagram\n' + julie + '\n:::\n')).some(f => f.rule === 'diagram-subgraph'), 'diagram: `subgraph id [Title]` … `end` frames its boxes, frames in frames, its title on top — the two syncs side by side under the login that covers both');
    ok(jf.boxes.filter(b => b.k === 'label').every(l => within(l, s1) || within(l, s2)), 'diagram: the labels of the arrows inside a frame stay inside it, under its title');
    const tdf = 'flowchart TD\n  U[Utilisateur] --> P[Portail]\n  subgraph SI [Système d\'information]\n    P --> A[API]\n    A --> D[(Base)]\n  end\n  A --> X[Partenaire]', tf = framed(tdf), lst = framed('flowchart LR\n  A[Collecte] --> B[Tri] --> C[Analyse] --> D[Rapport]\n  subgraph Traitement\n    B\n    C\n  end');
    ok(tf.frames.length === 1 && tf.boxes.filter(b => b.k === 'node').filter(b => meets(b, tf.frames[0])).length === 3 && lst.frames.length === 1 && lst.boxes.filter(b => b.k === 'node').filter(b => meets(b, lst.frames[0])).length === 2 && /Traitement : Tri, Analyse/.test(lst.text), 'diagram: a box that is not in a frame is pushed out of it; a frame may just list ids drawn elsewhere — and says what it holds in the page text');
    const toFrame = JMD.lint(one('::: diagram\nflowchart TD\n  A --> B\n  subgraph F [Cadre]\n    B\n  end\n  X --> F\n:::\n'));
    ok(toFrame.some(f => f.rule === 'diagram-subgraph' && /arrow to the frame `F`/.test(f.message)) && !toFrame.some(f => f.level === 'error'), 'lint: an arrow to a frame is not drawn, a warning says to point it at a box inside');
    ok(/<ul class="chart-data"><li>Start → Choice\?<\/li>/.test(fh) && /Choice\? → Do it \(Yes\)/.test(fh), 'diagram: what it says is also in the page as text');
    ok(!errs(flow).length && JMD.render(one('::: diagram\nflowchart TD\n  Q{"Two<br/>lines"} --> A\n:::\n'), {}).includes('>Two</tspan><tspan'), 'lint: a clean flowchart; `<br/>` in a label is a new line');
    ok(errs('::: diagram\npie title P\n  "a" : 1\n:::\n', 'diagram-type')[0]?.message.includes('::: chart {.pie}') && errs('::: diagram\nsequenceDiagram\n  A->>B: hi\n:::\n', 'diagram-type').length === 1 && errs('::: diagram\n:::\n', 'diagram-empty').length === 1, 'lint: another Mermaid family is routed to our block or refused; an empty diagram is `diagram-empty`');
    const styled = JMD.lint(one('::: diagram\n%%{init: {"theme":"dark"}}%%\nflowchart TD\n  A --> B\n  style A fill:#f00\n  classDef x fill:#0f0\n  B:::x\n  click A call alert()\n  A ?? B\n:::\n'));
    ok(styled.some(f => f.rule === 'diagram-style' && f.level === 'warning') && styled.filter(f => f.rule === 'diagram-click' && f.level === 'error').length === 1 && styled.filter(f => f.rule === 'diagram-syntax').length === 1, 'lint: colors in the source are ignored (a warning), `click` is an error, a line we cannot read is `diagram-syntax`');
    const chainOf = n => '::: diagram\nflowchart LR\n  ' + Array.from({ length: n }, (_, k) => 'N' + k).join(' --> ') + '\n:::\n';
    ok(!errs(chainOf(10), 'max-items').length && errs(chainOf(11), 'max-items').length === 1 && errs('::: diagram\nflowchart LR\n  ' + Array.from({ length: 9 }, (_, k) => `N${k}[A label long enough to need two lines ${k}]`).join(' --> ') + '\n:::\n', 'diagram-dense').length === 1, 'lint: ten nodes on a slide, not eleven; a diagram that fits only below 14 px is `diagram-dense`');
    ok(/diagram--td/.test(JMD.render(JMD.parse(H.replace('layout: slide', 'layout: story') + flow), {})), 'diagram: on a Story screen a left-to-right flow reads top-down');
    // the other grammar: a list given a form, the way a SmartArt is — the words are HTML, edited in place, the drawing is ours
    const cyc = '::: diagram {.cycle}\ncenter: One loop\n- Listen | what **customers** say\n- Decide\n- Ship | small {.hero}\n- Measure\n:::\n';
    const ch = JMD.render(one(cyc), {});
    ok(/diagram--cycle/.test(ch) && (ch.match(/<div class="dg-card/g) || []).length === 4 && /dg-card is-hero/.test(ch) && (ch.match(/<path class="dg-edge dg-arc/g) || []).length === 4 && /<strong>customers<\/strong>/.test(ch) && /class="dg-center"[^>]*>One loop</.test(ch) && /<b data-line="\d+" data-col="0">Listen<\/b>/.test(ch), 'cycle: a card per item on a ring, an arrow between each, the center, inline Markdown, the source line for the editor');
    const pyr = JMD.render(one('::: diagram {.pyramid}\n- Top {.hero}\n- Middle\n- Base | what it stands on\n:::\n'), {});
    ok((pyr.match(/<polygon class="dg-band/g) || []).length === 3 && /dg-band is-hero/.test(pyr) && (pyr.match(/<div class="dg-card/g) || []).length === 3, 'pyramid: a band per item, the first on top, its words beside it');
    const mx = JMD.render(one('::: diagram {.matrix}\nx: Low effort | High effort\ny: High value | Low value\n- A\n- B\n- C\n- D\n:::\n'), {});
    ok(/dg-matrix has-y has-x/.test(mx) && (mx.match(/<div class="dg-card/g) || []).length === 4 && />Low effort<\/span><span>High effort</.test(mx), 'matrix: four quadrants, the two axes named');
    ok(!errs(cyc).length && errs(cyc.replace('- Decide\n- Ship | small {.hero}\n', ''), 'max-items').length === 1 && errs('::: diagram {.matrix}\n- A\n- B\n- C\n:::\n', 'max-items').length === 1 && errs('::: diagram {.pyramid}\n' + '- x\n'.repeat(7) + ':::\n', 'max-items').length === 1, 'lint: a cycle holds 3 to 6, a matrix 4, a pyramid 2 to 6');
    ok(errs('::: diagram\n- a\n- b\n:::\n', 'diagram-form').length === 1 && JMD.lint(one('::: diagram {.wheel}\n- a\n:::\n')).length > 0 && JMD.lint(one('::: diagram {.cycle}\nflowchart TD\n- a\n- b\n- c\n:::\n')).some(f => f.rule === 'diagram-form' && f.level === 'warning'), 'lint: a list without a form is `diagram-form`; Mermaid under a form is a warning');
    const tr = '::: diagram {.tree}\n- Ops | COO\n  - Product | CPO\n    - Platform\n    - Mobile {.hero}\n  - Sales\n:::\n';
    const trh = JMD.render(one(tr), {});
    ok((trh.match(/<g class="dg-node/g) || []).length === 5 && (trh.match(/class="dg-node dg-rect dg-root/g) || []).length === 1 && /dg-rect is-hero/.test(trh) && /<tspan class="dg-sub"[^>]*>COO<\/tspan>/.test(trh), 'tree: a box per item, the first unindented one the root, the role under the name, `{.hero}` forward');
    ok((trh.match(/<path class="dg-edge/g) || []).length === 4 && !/dg-head/.test(trh) && /d="M[\d.,]+V[\d.]+H[\d.]+V[\d.]+"/.test(trh) && /<li>Ops — Product<\/li>/.test(trh) && /<li>Product — Mobile<\/li>/.test(trh), 'tree: each item hangs from the last one less indented, by an elbow, no arrowhead; the hierarchy is in the page as text');
    ok(!errs(tr).length && errs('::: diagram {.tree}\n- Alone\n:::\n', 'max-items').length === 1 && errs('::: diagram {.tree}\n- R\n' + '  - c\n'.repeat(10) + ':::\n', 'max-items').length === 1 && errs('::: diagram {.tree}\n- R\n' + Array.from({ length: 9 }, (_, k) => `  - A long name for a team ${k} | with a long role under it`).join('\n') + '\n:::\n', 'diagram-dense').length === 1, 'lint: a tree of 2 to 10 on a slide; nine long boxes on one level are `diagram-dense`');
    // the relation forms: a hub, sets that overlap, rings, a staircase, a funnel; the tree left to right, the matrix's center
    const form = (f, body) => JMD.render(one('::: diagram {.' + f + '}\n' + body + ':::\n'), {});
    const rad = form('radial', 'center: Hub\n- A\n- B {.hero}\n- C\n- D\n');
    ok(/class="dg-hub"[^>]*>Hub</.test(rad) && (rad.match(/<line class="dg-edge dg-spoke/g) || []).length === 4 && !/dg-arc/.test(rad) && (rad.match(/<div class="dg-card/g) || []).length === 4, 'radial: a hub named by `center:`, a spoke to each card, no arrow turning');
    const ven = form('venn', 'center: Both\n- Left\n- Right {.hero}\n');
    ok((ven.match(/<circle class="dg-set/g) || []).length === 2 && /dg-set dg-v2 is-hero/.test(ven) && /dg-center--venn[^>]*>Both</.test(ven) && (form('venn', '- a\n- b\n- c\n').match(/<circle class="dg-set/g) || []).length === 3, 'venn: two or three sets, the shared part named, the hero set fuller');
    const tgt = form('target', '- Core {.hero}\n- Ring\n- Outside\n');
    ok((tgt.match(/<circle class="dg-ring/g) || []).length === 3 && /dg-ring is-hero[^>]*r="[\d.]+"/.test(tgt) && (tgt.match(/<polyline class="dg-leader/g) || []).length === 3, 'target: a ring per item from the core out, each named by a leader');
    const stp = form('steps', '- One\n- Two\n- Three\n- Four {.hero}\n');
    const hs = [...stp.matchAll(/class="dg-card[^"]*" style="--k:\d+;height:(\d+)px/g)].map(m => +m[1]);
    ok(hs.length === 4 && hs.every((h, k) => !k || h > hs[k - 1]) && /dg-card is-deep is-hero/.test(stp), 'steps: each step higher than the one before, the words light on the deep ones');
    const fun = form('funnel', '- Wide\n- Mid\n- Narrow {.hero}\n');
    const widths = [...fun.matchAll(/<polygon class="dg-band[^"]*" style="[^"]*" points="([\d.]+),[\d.]+ ([\d.]+)/g)].map(m => m[2] - m[1]);
    ok(widths.length === 3 && widths[0] > widths[1] && widths[1] > widths[2], 'funnel: the bands narrow from the first item down');
    ok(/diagram--lr/.test(JMD.render(one('::: diagram {.tree .lr}\n- R\n  - a\n  - b\n:::\n'), {})) && /class="dg-grid-center"[^>]*>Pick</.test(form('matrix', 'center: Pick\n- a\n- b\n- c\n- d\n')), '`{.tree .lr}` grows left to right; a matrix names its center');
    ok(errs('::: diagram {.radial}\n- a\n- b\n- c\n:::\n', 'diagram-center').length === 1 && errs('::: diagram {.venn}\n- a\n- b\n- c\n- d\n:::\n', 'max-items').length === 1 && !JMD.lint(one('::: diagram {.tree .lr}\n- R\n  - a\n:::\n')).some(f => f.rule === 'diagram-form'), 'lint: a radial needs its hub; a venn holds two or three; `.lr` is a tree\'s option, not an unknown form');
    const heroOf = l => (JMD.render(one('::: diagram\nflowchart LR\n  ' + l + '\n:::\n'), {}).match(/dg-node dg-(\w+)[^"]*is-hero/) || [])[1];
    ok(heroOf('A[Ship]{.hero} --> B') === 'rect' && heroOf('A{.hero} --> B') === 'rect' && heroOf('A[Ship] {.hero}') === 'rect' && heroOf('A --> B{Go?}{.hero}') === 'diamond', '`{.hero}`, the format\'s own modifier, puts a node forward like `:::hero` — and `A{.hero}` is not a decision');
    ok((JMD.render(one(flow), {}).match(/<g class="dg-step">/g) || []).length === 5, 'a flowchart is one step per node — what an explain slide shows click by click');
    const hostile = JMD.render(one('::: diagram {.cycle .x" onload="alert(1)}\ncenter: <img src=x onerror=alert(2)>\n- <script>alert(3)</script> | [x](javascript:alert(4))\n- "><svg onload=alert(5)> {.hero" onclick="alert(6)}\n- c\n:::\n'), {});
    ok(!/<(script|img)\b|<[^>]*\son\w+\s*=|href="javascript:/i.test(hostile) && hostile.includes('&lt;script&gt;alert(3)&lt;/script&gt;'), 'forms: hostile words are text, a javascript: link becomes #, no attribute is reached', hostile.slice(0, 200));
    // in a real page: the diagrams sample builds clean, an explain slide steps its diagram, a reveal leaves only the hero lit
    execSync('node tools/build.mjs decks/samples/diagrams.jmd', BUILD);
    p = await open('file://' + join(root, 'build/diagrams.james-jmd.html')); await p.settle();
    ok(await p.eval('jamesJmd.state.lint.filter(x => x.level !== "info").length') === 0 && await p.eval('document.querySelectorAll(".diagram").length') === 9, 'diagrams.jmd: nine diagrams, no finding', JSON.stringify(await p.eval('jamesJmd.state.lint.filter(x => x.level !== "info")')));
    await p.eval('jamesJmd.motion("soft"); jamesJmd.show([...document.querySelectorAll(".slide")].findIndex(s => s.classList.contains("slide--explain"))); true'); await p.settle(100);
    const dstep = await p.eval('(() => { const s = document.querySelector(".slide--explain"); return { pending: s.querySelectorAll(".dg-card.is-pending").length, cards: s.querySelectorAll(".dg-card").length }; })()');
    await p.key('ArrowRight'); await p.settle(50);
    const dafter = await p.eval('document.querySelectorAll(".slide--explain .dg-card.is-pending").length');
    ok(dstep.cards === 4 && dstep.pending === 4 && dafter === 3, 'explain: a cycle\'s cards arrive one by one on →', JSON.stringify(dstep) + ' ' + dafter);
    // in the editor a box is drawn, not typed: a press on it opens the slide's source on the box's line
    await p.eval('jamesJmd.motion("none"); jamesJmd.show(1); jamesJmd.edit(); true'); await p.settle(80);
    await p.eval('(() => { const g = [...document.querySelectorAll(".slide.is-active .dg-node")].find(n => n.textContent === "Shipped"); g.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })); })(); true'); await p.settle(50);
    const picked = await p.eval('(() => { const t = document.getElementById("edit-src"); return t.value.slice(t.selectionStart, t.selectionEnd); })()');
    ok(picked === 'D ==> F([Shipped]){.hero}' && await p.eval('document.activeElement.id') === 'edit-src', 'editor: a press on a diagram box selects its line in the source', picked);
    await p.close();
    writeFileSync(join(root, 'build/reveal-diagram.jmd'), H.replace('notes: n', 'intent: reveal\nnotes: n') + '::: diagram {.cycle}\n- A\n- B {.hero}\n- C\n:::\n');
    execSync('node tools/build.mjs build/reveal-diagram.jmd', BUILD);
    p = await open('file://' + join(root, 'build/reveal-diagram.james-jmd.html')); await p.settle(1500);
    const rev = await p.eval('(() => { const c = [...document.querySelectorAll(".dg-card")]; return c.map(x => getComputedStyle(x).opacity); })()');
    ok(rev.length === 3 && +rev[1] === 1 && +rev[0] < 0.5 && +rev[2] < 0.5, 'reveal: the hero stays lit, the other cards go quiet (after their motion too)', rev.join(','));
    await p.close();
    // in a real page: the sample builds clean, the chart moves in a presented deck and stands still where motion is off
    execSync('node tools/build.mjs decks/samples/numbers.jmd', BUILD);
    p = await open('file://' + join(root, 'build/numbers.james-jmd.html')); await p.settle();
    ok(await p.eval('jamesJmd.state.lint.filter(x => x.level !== "info").length') === 0 && await p.eval('document.querySelectorAll(".chart .chart-svg").length') === 4 && await p.eval('document.querySelectorAll(".table tbody tr").length') === 3, 'numbers.jmd: four charts and a table, no finding');
    await p.eval('jamesJmd.show(2); true'); await new Promise(r => setTimeout(r, 120));
    ok(await p.eval('getComputedStyle(document.querySelector(".slide.is-active .chart-bar")).animationName') === 'jc-grow-y', 'presented, a bar grows from its axis (jc-grow-y)');
    await p.eval('jamesJmd.show(3); true'); await new Promise(r => setTimeout(r, 120));
    ok(await p.eval('getComputedStyle(document.querySelector(".slide.is-active .chart-line")).animationName') === 'jc-draw', 'presented, a line draws itself (jc-draw)');
    await p.eval('jamesJmd.motion("none"); jamesJmd.show(2); true'); await new Promise(r => setTimeout(r, 60));
    ok(await p.eval('getComputedStyle(document.querySelector(".slide.is-active .chart-bar")).animationName') === 'none', 'motion off: the chart stands still');
    // in place: a table cell is edited where it stands, its row keeps its edge pipes
    await p.eval('jamesJmd.show(1); jamesJmd.edit(); true'); await p.settle(50);
    await p.eval('document.querySelector(".slide.is-active .table tbody tr td").click(); true'); await p.settle(50);
    ok(await p.eval('document.activeElement.classList.contains("is-inline") && document.activeElement.textContent') === 'Starter', 'click on a table cell opens it in place with its source text');
    await p.eval('document.activeElement.textContent = "Solo"; document.activeElement.dispatchEvent(new Event("input", {bubbles: true})); true');
    await new Promise(r => setTimeout(r, 300));
    await p.eval('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); true'); await p.settle(100);
    const numbersSrc = readFileSync(join(root, 'decks/samples/numbers.jmd'), 'utf8');
    ok(await p.eval('jamesJmd.state.src') === numbersSrc.replace('| Starter | 1 240 |', '| Solo | 1 240 |'), 'Enter commits: that cell of that row changed, the edge pipes where they were, nothing else moved');
    await p.close();
    // the other layouts: the same source lints clean as a Story and as a Doc
    for (const lay of ['story', 'memo']) {
      const f = join(tmp, `numbers-${lay}.jmd`); writeFileSync(f, numbersSrc.replace('layout: slide', 'layout: ' + lay));
      const r = cli(`lint ${f} --dom --json`, false); const js = JSON.parse(typeof r === 'string' ? r : r.out);
      ok(js.ok === true && js.findings.every(x => x.level !== 'warning' || (lay === 'memo' && ['memo-intent', 'doc-bg'].includes(x.rule))), `numbers.jmd as a ${lay}: no error, no fit (a memo says which intents it does not draw)`, JSON.stringify(js.findings));
    }
  }

  console.log('\n7d. The contents page: agenda, built from the deck or written (#75)');
  {
    const H = '---\nformat: jmd/3\nlayout: slide\ntitle: Plan\n---\n';
    const sl = (body, meta = '') => '\n---\nnotes: n\n' + meta + '---\n' + body + '\n';
    const div = t => sl('::: section\n' + t + '\n:::');
    const deck = (agenda, rest) => H + sl('# Cover') + sl('## Contents\n\n' + agenda) + rest;
    const parts = div('Context') + sl('## Why now') + sl('## The market') + sl('## The market') + div('Offer') + sl('## Product');
    const agendaOf = html => (/<div class="agenda[^"]*"[\s\S]*?(?=<div class="slide-tag">)/.exec(html) || [''])[0];
    const words = html => [...agendaOf(html).matchAll(/<span class="agenda-(n|t|k|s)"[^>]*>([^<]*)<\/span>/g)].map(m => m[2]).join(' ').replace(/\s+/g, ' ').trim();
    const auto = deck('::: agenda\n:::', parts), ah = JMD.render(JMD.parse(auto), {});
    ok(words(ah) === '1. Context a. Why now b. The market 2. Offer a. Product', 'agenda, empty: the dividers are the parts, the slide titles under them the sub-parts, numbered 1. 2. and a. b. — the cover, the agenda\'s own slide, the dividers and a title repeated never listed', words(ah));
    ok(/agenda--auto/.test(ah) && !/data-line/.test(agendaOf(ah)) && !JMD.lint(JMD.parse(auto)).some(f => f.level !== 'info'), 'agenda, empty: built, not written — no source line to edit in place; the deck lints clean');
    const moved = deck('::: agenda\n:::', div('Context') + sl('## The market') + div('Offer') + sl('## Product') + sl('## Why now, renamed'));
    ok(words(JMD.render(JMD.parse(moved), {})) === '1. Context a. The market 2. Offer a. Product b. Why now, renamed', 'agenda, empty: a slide moved to another part and renamed — the contents follow at the next render, never out of date');
    const labels = H + sl('# Cover') + sl('## Contents\n\n::: agenda\n:::', 'section: Contents\n') + sl('## Why now', 'section: Context\n') + sl('## The market') + sl('## Product', 'section: Offer\n') + sl('## Pricing', 'section: Offer\n');
    ok(words(JMD.render(JMD.parse(labels), {})) === '1. Context a. Why now b. The market 2. Offer a. Product b. Pricing', 'agenda, empty, no divider: the `section:` labels are the parts (a part opens where the label changes); the label the agenda\'s own slide carries is no part');
    const flat = H + sl('# Cover') + sl('## Contents\n\n::: agenda\n:::') + sl('## One') + sl('## Two');
    ok(words(JMD.render(JMD.parse(flat), {})) === '1. One 2. Two', 'agenda, empty, a deck without parts: its slide titles are the parts');
    const inside = deck('::: agenda\n:::', div('Context') + sl('## Why now') + sl('## Where we are\n\n::: agenda {.parts}\n:::') + div('Offer') + sl('## Product'));
    const ih = JMD.render(JMD.parse(inside), {}), second = ih.split('<section').filter(x => /agenda--/.test(x))[1];
    ok(/agenda--lit/.test(second) && /agenda-part is-hero"><p class="agenda-h"><span class="agenda-n">1\.<\/span><span class="agenda-t">Context/.test(second) && !/agenda-subs/.test(second) && !/agenda--lit/.test(ih.split('<section').filter(x => /agenda--/.test(x))[0]) && words(ih).indexOf('Where we are') < 0, 'agenda inside a part lights that part, the one before the first part lights none; `{.parts}` keeps the parts alone; an agenda slide is never a sub-part', second && second.slice(0, 300));
    const written = deck('::: agenda\n- Results | Revenue ; Customers\n- Plan | Budget {.hero}\n- Decisions\n- Annex {.plain}\n:::', parts);
    const wh = JMD.render(JMD.parse(written), {});
    ok(words(wh) === '1. Results a. Revenue b. Customers 2. Plan a. Budget 3. Decisions Annex' && /is-hero"><p class="agenda-h"><span class="agenda-n">2\./.test(wh) && !/agenda--auto/.test(wh), 'agenda, written: `- Part | sub-part ; sub-part` says what the author wrote, not the deck; `{.hero}` lights a part, `{.plain}` leaves it unnumbered, a part without sub-parts is fine', words(wh));
    ok(/<span class="agenda-t" data-line="\d+" data-col="0">Results<\/span>/.test(wh) && /<span class="agenda-s" data-line="\d+" data-col="1">Budget<\/span>/.test(wh) && /<span class="agenda-s">Revenue<\/span>/.test(wh), 'agenda, written: a part is edited in place; a lone sub-part too, never one of several sharing a column');
    const cols = n => { const its = Array.from({ length: n }, (_, k) => '- Part ' + k + ' | a ; b').join('\n'); return (/agenda--c(\d)/.exec(JMD.render(JMD.parse(deck('::: agenda\n' + its + '\n:::', '')), {})) || [])[1]; };
    const story = /agenda--c(\d)/.exec(JMD.render(JMD.parse(deck('::: agenda\n' + Array.from({ length: 7 }, (_, k) => '- P' + k + ' | a ; b').join('\n') + '\n:::', '').replace('layout: slide', 'layout: story')), {}))[1];
    ok(cols(2) === '1' && cols(4) === '2' && cols(7) === '3' && story === '1', 'agenda: one to three columns by length (6, 12 and 21 lines), one on a Story screen', [cols(2), cols(4), cols(7), story].join(' '));
    const balanced = JMD.render(JMD.parse(deck('::: agenda\n- A | 1 ; 2 ; 3 ; 4 ; 5 ; 6 ; 7\n- B | 1\n- C | 1\n- D | 1\n:::', '')), {});
    ok(balanced.split('<div class="agenda-col">').slice(1).map(c => (c.match(/agenda-part/g) || []).length).join(',') === '1,3', 'agenda: a part never splits across columns, the columns balanced on their lines');
    const lintOf = src => JMD.lint(JMD.parse(src)).filter(f => f.block === 'agenda').map(f => f.level + ':' + f.rule);
    const nine = Array.from({ length: 9 }, (_, k) => '- Part ' + k).join('\n');
    ok(lintOf(deck('::: agenda\n' + nine + '\n:::', '')).join() === 'warning:agenda-long' && lintOf(deck('::: agenda {.parts}\n:::', Array.from({ length: 9 }, (_, k) => div('P' + k) + sl('## S' + k)).join(''))).join() === 'warning:agenda-long', 'lint: nine parts is `agenda-long`, a warning — written or found in the deck');
    ok(lintOf(H + sl('# Cover') + sl('## Contents\n\n::: agenda\n:::')).join() === 'warning:agenda-empty' && lintOf(deck('::: agenda\n- A | b\nnot an item\n:::', '')).join() === 'warning:agenda-line' && !lintOf(written).length, 'lint: an empty agenda with nothing to list is `agenda-empty`, a line that is no item `agenda-line`; a written agenda with a part without sub-parts is clean');
    const hostile = JMD.render(JMD.parse(deck('::: agenda\n:::', sl('## <img src=x onerror=alert(1)>', 'section: <script>alert(1)</script>\n'))), {});
    ok(!/<script>alert|<img src=x/.test(agendaOf(hostile)) && /&lt;script&gt;alert\(1\)&lt;\/script&gt;/.test(agendaOf(hostile)), 'agenda, empty: a label or a title it takes from another slide is text, escaped like every word of the deck (spec/security.md §1)');
    const dark = JMD.render(JMD.parse(deck('::: agenda\n:::', parts).replace('---\n## Contents', 'intent: problem\n---\n## Contents')), {});
    ok(/slide--indigo[^"]*"[\s\S]*agenda agenda--c1/.test(dark), 'agenda: on a dark intent the block is the same, its colors the slide\'s (engine.css)');
  }

  console.log('\n7b. Case: what the format names is read in lowercase');
  {
    const mixed = '---\nFORMAT: JMD/1\nLayout: Doc\nTitle: Case Does Not Matter\nBrand: Jamespot-Basic\n---\n\n---\nIntent: Hook\nSection: Mixed Case\nNotes: Notes Keep Their Case.\n---\n## A Title\nLead.\n\n::: Metrics\n- 1 | one | first {.Hero}\n- 2 | two | second\n:::\n\n---\nBG: Lavender\nnotes: n\n---\n::: Statement\nCase is not a rule.\n:::\n';
    const d = JMD.parse(mixed), s1 = d.slides[0];
    ok(d.meta.format === 'jmd/1' && d.meta.layout === 'memo' && d.meta.brand === 'jamespot-basic' && d.meta.title === 'Case Does Not Matter', 'header: keys and enumerated values lowercased, the title kept (a jmd/1 `Doc` read as the memo it meant)');
    ok(s1.meta.intent === 'hook' && s1.meta.section === 'Mixed Case' && s1.meta.notes === 'Notes Keep Their Case.' && d.slides[1].meta.bg === 'lavender', 'slide keys: intent and bg lowercased, section and notes kept');
    ok(s1.nodes.filter(n => n.type === 'block').map(n => n.name).join() === 'metrics' && JMD.lint(d).every(f => f.level !== 'error'), '`::: Metrics` is the metrics block; the deck lints clean');
    ok(/metric--hero/.test(JMD.render(d, { brand: {} })) && JMD.layout(d) === 'memo', '`{.Hero}` is the hero modifier; the layout is memo');
    const { loadBrand, deckBrand } = await import('./build.mjs');
    ok(deckBrand(mixed) === 'jamespot-basic' && loadBrand('PLUM').id === 'plum' && loadBrand('MoNo').id === 'mono', 'a brand id is case-insensitive, in the header and as an argument')
    if (HOUSE) ok(loadBrand('Jamespot-2026').id === 'jamespot' && loadBrand('JAMESPOT-BASIC').id === 'jamespot', 'the two merged looks still resolve, whatever the case');
    ok(deckBrand('---\nformat: jmd/1\nbrand: https://Example.com/Brand.yaml\n---\n') === 'https://Example.com/Brand.yaml', 'a brand URL keeps its case');
    const bad = JMD.lint(JMD.parse(mixed.replace('Layout: Doc', 'Layout: Poster')));
    ok(bad.some(f => f.rule === 'layout'), 'an unknown value is still an error, whatever its case');
  }

  console.log('\n8. Slide editor (V2): edit the slide source, nothing else moves');
  {
    const tour = readFileSync(join(root, 'decks/samples/product-tour.jmd'), 'utf8');
    p = await open('file://' + join(root, 'build/product-tour.james-jmd.html')); await p.settle();
    ok(await p.eval('jamesJmd.state.src') === tour, 'embedded source is byte-identical to the file');
    await p.key('ArrowRight'); await p.key('ArrowRight'); await p.key('E'); await p.settle(100);
    ok(await p.eval('document.getElementById("edit").classList.contains("is-open")') && (await p.eval('document.getElementById("edit-title").textContent')).startsWith('Slide 03'), 'E opens the editor on the current slide');
    ok((await p.eval('document.getElementById("edit-src").value')).startsWith('---\nintent: problem'), 'the textarea holds the slide own lines, frontmatter included');
    // the E keystroke that opened the panel must not be typed into it (keydown → keypress → input)
    await p.eval('document.dispatchEvent(new KeyboardEvent("keypress", { key: "e", bubbles: true })); true');
    await p.settle(50);
    ok(!(await p.eval('document.getElementById("edit-src").value')).startsWith('e') && await p.eval('jamesJmd.state.dirty') === false, 'the E that opens the editor is not typed into it');
    await p.eval('jamesJmd.applyEdit(); true');
    ok(await p.eval('jamesJmd.state.src') === tour, 'open, touch nothing, apply → source byte-identical');
    await p.eval('(() => { const t = document.getElementById("edit-src"); t.value = t.value.replace("Incidents don\'t wait", "Outages never wait"); t.dispatchEvent(new Event("input")); })(); true');
    await new Promise(r => setTimeout(r, 400)); await p.settle();
    const edited = await p.eval('jamesJmd.state.src');
    ok(edited.replace('Outages never wait', "Incidents don't wait") === tour, 'a word changed on slide 3 changes exactly that word in the source');
    ok((await p.eval('document.querySelector(".slide.is-active .slide-h2").textContent')) === 'Outages never wait for office hours' && await p.eval('jamesJmd.state.i') === 2, 'the slide re-renders live and stays current');
    ok(await p.eval('jamesJmd.state.dirty') === true && await p.eval('document.getElementById("edit").classList.contains("is-dirty")'), 'the editor marks the deck dirty');
    await p.eval('(() => { const t = document.getElementById("edit-src"); t.value = t.value.replace("::: cards {.right}", "::: foo"); t.dispatchEvent(new Event("input")); })(); true');
    await new Promise(r => setTimeout(r, 500)); await p.settle();
    ok(await p.eval('document.getElementById("edit-status").textContent') === '1 error' && !(await p.eval('document.getElementById("edit-lint").classList.contains("is-open")')), 'a structural mistake: the slide\'s light turns red, the list stays folded');
    await p.eval('{ const t = document.getElementById("edit-src"); t.selectionStart = t.selectionEnd = t.value.indexOf("::: foo") + 8; t.dispatchEvent(new Event("click")); } true');
    ok((await p.eval('document.getElementById("edit-ctx").textContent')).includes('not in the vocabulary') && await p.eval('document.getElementById("edit-ctx").classList.contains("is-err")'), 'with the caret in the bad block, the hint line carries the linter\'s message');
    await p.eval('document.getElementById("edit-status").click(); true');
    ok(await p.eval('document.getElementById("edit-lint").classList.contains("is-open")') && (await p.eval('document.getElementById("edit-lint").textContent')).includes('foo'), 'clicking the light unfolds the details');
    await p.eval('(() => { const t = document.getElementById("edit-src"); t.value = t.value.replace("::: foo", "::: cards {.right}"); t.dispatchEvent(new Event("input")); })(); true');
    await new Promise(r => setTimeout(r, 500)); await p.settle();
    ok((await p.eval('document.getElementById("edit-lint").textContent')).includes('is clean'), 'fixing it clears the panel');
    // ⌘S saves the .jmd (download path when the picker is not available)
    await p.eval('window.showSaveFilePicker = undefined; URL.createObjectURL = b => { window.__blob = b; return "blob:x"; }; HTMLAnchorElement.prototype.click = function(){ window.__dl = this.download; }; true');
    await p.eval('document.getElementById("edit-src").dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true })); true');
    await new Promise(r => setTimeout(r, 200));
    ok(await p.eval('window.__dl') === 'product-tour.jmd' && (await p.eval('window.__blob.text()')).includes('Outages never wait'), '⌘S saves the edited .jmd');
    ok(await p.eval('jamesJmd.state.dirty') === false, 'saving clears the dirty flag');
    await p.key('Escape'); await p.settle(50);
    ok(!(await p.eval('document.getElementById("edit").classList.contains("is-open")')), 'Esc closes the editor');
    await p.close();

    // in place: click a text in the slide, edit its source, it is written back to its line (and column)
    p = await open('file://' + EMPTY); await p.settle();
    await p.eval(`jamesJmd.load(${JSON.stringify(fixed)}, "four-blocks.jmd"); true`); await p.settle();
    await p.key('ArrowRight'); // slide 2: metrics
    await p.eval('jamesJmd.edit(); true'); await p.settle(50);
    await p.eval('document.querySelector(".slide.is-active .metric--hero .v").click(); true'); await p.settle(50);
    ok(await p.eval('document.activeElement.classList.contains("is-inline") && document.activeElement.textContent') === '250,000', 'click on a metric value opens it in place with its source text');
    await p.eval('document.activeElement.textContent = "300,000"; document.activeElement.dispatchEvent(new Event("input", {bubbles: true})); true');
    await new Promise(r => setTimeout(r, 300));
    ok((await p.eval('document.getElementById("edit-src").value')).includes('- 300,000 | users |'), 'the panel follows the in-place edit, column-aware');
    await p.eval('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); true'); await p.settle(100);
    const s2 = await p.eval('jamesJmd.state.src');
    ok(s2.replace('- 300,000 | users |', '- 250,000 | users |') === fixed, 'Enter commits: exactly that column of that line changed');
    ok(await p.eval('document.querySelector(".slide.is-active .metric--hero .v").textContent') === '300,000' && await p.eval('jamesJmd.state.i') === 1, 're-rendered, still on the slide');
    await p.eval('document.querySelector(".slide.is-active .slide-h2").click(); true'); await p.settle(50);
    ok(await p.eval('document.activeElement.textContent') === 'Northwind in three numbers.', 'click on the title opens the title line');
    await p.eval('document.activeElement.textContent = "Broken"; document.activeElement.dispatchEvent(new Event("input", {bubbles: true})); true');
    await new Promise(r => setTimeout(r, 300));
    await p.eval('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true'); await p.settle(100);
    ok(await p.eval('jamesJmd.state.src') === s2 && await p.eval('document.querySelector(".slide.is-active .slide-h2").textContent') === 'Northwind in three numbers.', 'Escape discards the in-place edit');
    await p.eval('document.querySelector(".slide.is-active .card, .slide.is-active .metric .s").click(); true'); await p.settle(50);
    ok(await p.eval('document.activeElement.dataset.col') === '2', 'the comment column of a metric maps to column 2');
    await p.eval('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true'); await p.settle(50);
    // a real mouse: the caret lands where the pointer is, mapped into the source (marks skipped); a double-click selects a word
    await p.eval(`jamesJmd.load(${JSON.stringify(fixed.replace('The hard early years.', 'The **hard** early years.'))}, "four-blocks.jmd"); jamesJmd.state.editing || jamesJmd.edit(); true`); await p.settle(50);
    await p.key('Home'); await p.settle(50); // slide 1: timeline, item 2 rendered "The hard early years. It takes time to find a market."
    const box = await p.eval('(() => { const el = document.querySelector(".slide.is-active .tl-step:nth-child(2) p"); const rendered = el.textContent; const tn = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const nodes = []; while (tn.nextNode()) nodes.push(tn.currentNode); const last = nodes[nodes.length - 1]; const r2 = document.createRange(); r2.setStart(last, last.length - 5); r2.setEnd(last, last.length - 4); const b = r2.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, rendered }; })()');
    await p.mouse(box.x, box.y); await p.settle(50);
    const car = await p.eval('(() => { const s = window.getSelection(); return { text: document.activeElement.textContent, inline: document.activeElement.classList.contains("is-inline"), at: s.anchorOffset, collapsed: s.isCollapsed }; })()');
    ok(car.inline && car.text.includes('**') && car.collapsed && car.text.slice(car.at, car.at + 5) === box.rendered.slice(-5), 'a real click opens the text with the caret under the pointer, offset by the markdown marks (' + JSON.stringify(car.text.slice(car.at, car.at + 5)) + ')');
    await p.mouse(box.x, box.y, 2); await p.settle(50);
    const dbl = await p.eval('(() => { const s = window.getSelection(); return { still: !!window.jamesJmd.state && document.activeElement.classList.contains("is-inline"), sel: s.toString() }; })()');
    if (HOUSE) ok(dbl.still && /^\S+\s?$/.test(dbl.sel) && dbl.sel.length > 1, 'a double-click on the open text selects a word, and keeps it open (' + JSON.stringify(dbl.sel) + ')');
    await p.eval('document.execCommand("insertText", false, "MARKET"); true'); await new Promise(r => setTimeout(r, 300)); // type over the selection
    const h2 = await p.eval('(() => { const b = document.querySelector(".slide.is-active .slide-h2").getBoundingClientRect(); return { x: b.left + 20, y: b.top + b.height / 2 }; })()');
    await p.mouse(h2.x, h2.y); await p.settle(100);
    if (HOUSE) ok((await p.eval('jamesJmd.state.src')).includes('find a MARKET.') && await p.eval('document.activeElement.classList.contains("is-inline") && document.activeElement.classList.contains("slide-h2")'), 'clicking another text commits the first and opens the second, on the re-rendered slide');
    ok(await p.eval('window.getSelection().anchorOffset') <= 4, 'its caret is near the start, where the pointer was');
    // the slide never runs under the panel (its right edge, where .right images live, was hidden on a 1440px screen)
    for (const w of [1440, 756]) {
      await p.send('Emulation.setDeviceMetricsOverride', { width: w, height: Math.round(w * 0.625), deviceScaleFactor: 1, mobile: false }); await p.settle(50);
      const g = await p.eval('(() => { const s = document.querySelector(".slide.is-active").getBoundingClientRect(); return { right: s.right, left: s.left, free: innerWidth - 480 }; })()');
      ok(g.right <= g.free + 1 && Math.abs(g.left - (g.free - (g.right - g.left))) < 2, 'editing at ' + w + 'px: the slide sits centered in the free area, none of it under the panel');
    }
    await p.eval('jamesJmd.edit(); true'); await p.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 640, deviceScaleFactor: 1, mobile: false }); await p.settle(50);
    const g2 = await p.eval('(() => { const s = document.querySelector(".slide.is-active").getBoundingClientRect(); return { left: s.left, right: s.right, iw: innerWidth }; })()');
    ok(Math.abs(g2.left) < 1 && Math.abs(g2.right - g2.iw) < 1, 'presenting in a 1024px window: the slide fills it edge to edge, nothing cut');
    await p.eval('jamesJmd.edit(); true');
    await p.send('Emulation.clearDeviceMetricsOverride'); await p.settle(50);
    // off a text (an image, a block background): no native selection runs into the panel, the open text is committed
    await p.eval('jamesJmd.load(' + JSON.stringify(readFileSync(join(root, 'decks/samples/product-tour.jmd'), 'utf8')) + ', "product-tour.jmd"); jamesJmd.state.editing || jamesJmd.edit(); jamesJmd.show(5); true'); await p.settle(100);
    const img = await p.eval('(() => { const b = document.querySelector(".slide.is-active .split-media").getBoundingClientRect(); const t = document.querySelector(".slide.is-active .slide-h2").getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, tx: t.left + 5, ty: t.top + 5 }; })()');
    await p.mouse(img.tx, img.ty); await p.settle(50);
    await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: img.x, y: img.y, button: 'left', clickCount: 1 });
    await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: img.tx, y: img.ty, button: 'left' });
    await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: img.tx, y: img.ty, button: 'left', clickCount: 1 }); await p.settle(100);
    const off = await p.eval('(() => ({ sel: window.getSelection().toString(), active: document.activeElement.id || document.activeElement.tagName, open: !!document.querySelector(".is-inline") }))()');
    ok(off.sel === '' && off.active !== 'edit-src' && !off.open, 'a press off a text selects nothing, leaves the panel alone and commits the open text (' + JSON.stringify(off) + ')');
    // a click on an image (or a logo, a block background) must never open the slide itself as a text (it used to carry data-line and showed '---')
    await p.eval('jamesJmd.show(5); true'); await p.settle(50);
    const im = await p.eval('(() => { const b = document.querySelector(".slide.is-active .split-media").getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()');
    await p.mouse(im.x, im.y); await p.settle(100);
    ok(!(await p.eval('document.querySelector(".slide.is-active").hasAttribute("contenteditable")')) && await p.eval('document.activeElement.tagName') !== 'SECTION' && !(await p.eval('document.querySelector(".slide.is-active").textContent.trim() === "---"')), 'a click on an image never turns the slide into an editable field');
    ok(await p.eval('document.querySelectorAll("[data-line]").length') > 0 && await p.eval('document.querySelectorAll("section.slide[data-line]").length') === 0, 'only text pieces carry data-line, never a slide');

    /* **The first slide of a deck whose body follows the front matter directly** (2026-09-27, found on a live deck). Every
       sample here opens its first slide with a `---`, and every in-place test above is on slide 2 or later — so the one
       shape that was broken was the one nothing drove: with no `---` to open it, that slide got no `bodyStart`, the base of
       every node's map fell back to 0, and its title claimed **line 0 of the document**. Clicking it and typing rewrote the
       front matter's own `---`: the title on screen did not move, the deck lost its header, and the mangled source was
       saved. It is read here at three levels — the map, the `data-line` in the markup, and the click — because the first
       is the cause, the second is what the editor reads, and the third is what a person does. */
    const bare = '---\nformat: jmd/1\ntitle: Held\n---\n# First title\nA lead line.\n\n---\n# Second\nMore.\n';
    const head = JMD.parse(bare).slides[0].nodes.find(n => n.type === 'title');
    ok(head.map[0] === 4 && JMD.parse(bare).slides[1].nodes.find(n => n.type === 'title').map[0] === 8,
      'a title on a first slide the front matter opens is counted from the document, not from the slide', String(head.map[0]));
    await p.eval('jamesJmd.load(' + JSON.stringify(bare) + ', "bare.jmd"); true'); await p.settle();
    await p.eval('jamesJmd.state.editing || jamesJmd.edit(); jamesJmd.show(0); true'); await p.settle(100); // 0-based: the first slide, the one that was broken
    ok(await p.eval('document.querySelector(".slide.is-active h1").dataset.line') === '4', 'and the markup says so: the editor writes back to the line the text came from', await p.eval('document.querySelector(".slide.is-active h1").dataset.line'));
    await p.eval('document.querySelector(".slide.is-active h1").click(); true'); await p.settle(50);
    await p.eval('document.activeElement.textContent = "Renamed"; document.activeElement.dispatchEvent(new Event("input", {bubbles: true})); true');
    await new Promise(r => setTimeout(r, 300));
    await p.eval('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); true'); await p.settle(100);
    const renamed = await p.eval('jamesJmd.state.src');
    ok(renamed === bare.replace('# First title', '# Renamed') && renamed.startsWith('---\nformat: jmd/1'),
      'clicking that title changes that title — and the front matter is still where it was', JSON.stringify(renamed.split('\n').slice(0, 6)));
    // help: the palette of shapes, the caret hint, the bg chip
    await p.eval('jamesJmd.load(' + JSON.stringify(fixed) + ', "four-blocks.jmd"); jamesJmd.state.editing || jamesJmd.edit(); jamesJmd.show(1); true'); await p.settle(100);
    const chips = await p.eval('Array.from(document.querySelectorAll("#edit-chips button")).map(b => b.textContent)');
    ok(chips.length === JMD.SHAPES.length + 1 && chips.includes('cards') && chips.includes('logos') && chips[chips.length - 1] === 'bg: white ▸', 'the panel shows a chip per shape plus the slide background (' + chips.length + ')');
    await p.eval('{ const t = document.getElementById("edit-src"); t.focus(); t.selectionStart = t.selectionEnd = 1; t.dispatchEvent(new Event("click")); } true');
    ok((await p.eval('document.getElementById("edit-ctx").textContent')).includes('bg: white'), 'caret in the frontmatter: the hint lists the backgrounds and keys');
    await p.eval('{ const t = document.getElementById("edit-src"); t.selectionStart = t.selectionEnd = t.value.indexOf("- 200+") + 3; t.dispatchEvent(new Event("click")); } true');
    ok((await p.eval('document.getElementById("edit-ctx").textContent')).startsWith('metrics '), 'caret inside ::: metrics: the hint is the metrics rule');
    await p.eval('{ const t = document.getElementById("edit-src"); t.selectionStart = t.selectionEnd = t.value.length; t.dispatchEvent(new Event("click")); document.querySelector("#edit-chips button[data-shape=pills]").click(); } true');
    await new Promise(r => setTimeout(r, 400)); await p.settle();
    ok((await p.eval('document.getElementById("edit-src").value')).includes('\n\n::: pills\n- One\n') && await p.eval('document.querySelectorAll(".slide.is-active .slide-pill").length') === 3, 'the pills chip inserts a valid block at the caret, on its own lines, rendered live');
    ok((await p.eval('document.getElementById("edit-lint").textContent')).includes('is clean') && await p.eval('document.activeElement.id') === 'edit-src', 'the inserted snippet lints clean and the caret stays in the textarea');
    await p.eval('document.querySelector("#edit-chips button.bg").click(); true'); await new Promise(r => setTimeout(r, 400)); await p.settle();
    ok((await p.eval('document.getElementById("edit-src").value')).startsWith('---\nbg: indigo\n') && await p.eval('document.querySelector(".slide.is-active").classList.contains("slide--indigo")') && await p.eval('document.querySelector("#edit-chips button.bg").textContent') === 'bg: indigo ▸', 'the bg chip cycles the slide background, live');
    // overflow shows on the slide itself, as a dashed line at the limit, in edit mode only
    await p.eval('jamesJmd.load(' + JSON.stringify(src) + ', "over.jmd"); jamesJmd.show(3); true'); await p.settle(300);
    const over = await p.eval('(() => { const s = document.querySelector(".slide.is-active"); const cs = getComputedStyle(s, "::after"); return { cls: s.classList.contains("is-over"), line: cs.borderTopStyle, top: cs.top, lint: jamesJmd.state.lint.filter(x => x.rule === "overflow").length }; })()');
    ok(over.lint > 0 && over.cls && over.line === 'dashed' && over.top === '660px', 'an overflowing slide draws a dashed line at 660px in edit mode (' + JSON.stringify(over) + ')');
    // decoration the theme applies on its own: the brand's watermark and card markers — the watermark asked for in the header
    // (`watermark: mark`), so the mechanism is tested whatever the brand chose (the house one has none since R3, 1.35.0)
    const withMark = f => JSON.stringify(readFileSync(join(root, f), 'utf8').replace(/^format: (jmd\/\d+)$/m, 'format: $1\nwatermark: mark'));
    await p.eval('jamesJmd.load(' + withMark('decks/samples/product-tour.jmd') + ', "product-tour.jmd"); true'); await p.settle(100);
    const deco = await p.eval('(() => { const wms = Array.from(document.querySelectorAll(".slide .wm")).map(w => w.className + " " + (w.querySelector("use") || {}).getAttribute("href")); const split = document.querySelector(".slide--split .wm"); const glyphs = Array.from(document.querySelectorAll(".card .num--glyph use")).map(u => u.getAttribute("href")); const vivid = document.querySelectorAll(".card--vivid").length; const offset = document.querySelectorAll(".cards--offset").length; const wmOpacity = getComputedStyle(document.querySelector(".slide:not(.slide--intent):not(.slide--indigo):not(.slide--accent):not(.slide--sky) .wm--mark .wm-g")).opacity; return { wms, split: !!split, glyphs, icons: document.querySelectorAll(".card .num--icon").length, vivid, offset, wmOpacity, marks: document.querySelectorAll("symbol[id^=brand-glyph-]").length }; })()');
    ok(deco.wms.length > 3 && deco.wms.every(c => c.includes('brand-glyph-1')) && deco.wms.some(c => c.includes('wm--a')) && deco.wms.some(c => c.includes('wm--b')), 'content slides carry the watermark: one glyph for the whole deck, side alternating (' + deco.wms.length + ')');
    ok(+deco.wmOpacity <= 0.04, 'the watermark is faint on a neutral slide (opacity ' + deco.wmOpacity + ')');
    // the glyph that travels: the intent poses it (engine.css), a measure places it where the pose hangs on the page (act),
    // the presenter flies it from one pose to the next, and on explain walks it under each step — motion only
    await p.eval('jamesJmd.load(' + withMark('decks/samples/team-update.jmd') + ', "team-update.jmd"); true'); await p.settle(400);
    const pose = await p.eval('(() => { const s = jamesJmd.state.slides, at = i => { const g = s[i].querySelector(".wm-g"), c = g && getComputedStyle(g); return c && { x: parseFloat(c.left), y: parseFloat(c.top), w: parseFloat(c.width), o: +c.opacity }; }; const idx = n => s.findIndex(x => x.dataset.intent === n); const act = s[idx("act")], cta = act.querySelector("a.cta").getBoundingClientRect(), r0 = act.getBoundingClientRect(), k = r0.width / 1280; return { hook: at(idx("hook")), prove: at(idx("prove")), act: at(idx("act")), ctaRight: (cta.right - r0.left) / k, ctaMid: (cta.top + cta.height / 2 - r0.top) / k }; })()');
    ok(Math.abs(pose.hook.x - 640) < 2 && pose.hook.w > 800, 'hook: the glyph is huge, centred behind the words (' + JSON.stringify(pose.hook) + ')');
    ok(pose.prove.w <= 40 && pose.prove.o === 1, 'prove: the glyph is a small full stamp (' + JSON.stringify(pose.prove) + ')');
    ok(pose.act.x > pose.ctaRight && pose.act.x - pose.ctaRight < 120 && Math.abs(pose.act.y - pose.ctaMid) < 2, 'act: the glyph is measured beside the button (' + JSON.stringify(pose.act) + ', button ends at ' + Math.round(pose.ctaRight) + ')');
    const wasEditing = await p.eval('(() => { const e = jamesJmd.state.editing; if (e) jamesJmd.edit(); return e; })()'); await p.settle(100);
    const flight = await p.eval('(() => { const s = jamesJmd.state.slides, h = s.findIndex(x => x.dataset.intent === "hook"); jamesJmd.motion("soft"); jamesJmd.show(h); jamesJmd.show(h + 1); const soft = s[h + 1].querySelector(".wm-g").getAnimations().length; jamesJmd.motion("none"); jamesJmd.show(h); jamesJmd.show(h + 1); const none = s[h + 1].querySelector(".wm-g").getAnimations().length; return { soft, none }; })()');
    ok(flight.soft === 1 && flight.none === 0, 'presenting, the glyph flies from one pose to the next — never with motion none (' + JSON.stringify(flight) + ')');
    const walk = await p.eval('(() => { const s = jamesJmd.state.slides, e = s.findIndex(x => x.dataset.intent === "explain"), g = s[e].querySelector(".wm-g"); jamesJmd.motion("soft"); jamesJmd.show(e); const x0 = g.style.getPropertyValue("--gx"); jamesJmd.next(); const x1 = g.style.getPropertyValue("--gx"); jamesJmd.next(); const x2 = g.style.getPropertyValue("--gx"); jamesJmd.prev(); jamesJmd.prev(); const back = g.style.getPropertyValue("--gx"); return { x0, x1, x2, back }; })()');
    await p.eval('(() => { jamesJmd.state.motion = null; ' + (wasEditing ? 'jamesJmd.edit(); ' : '') + 'return true; })()'); await p.settle(100); // the suite goes on as it was
    // the QR code a shared deck carries (mcp/qr.mjs): what the server draws must scan back to the link, at every length a
    // read link can have and well past it (versions 1 to 9), read by the browser's own detector where it has one
    // the QR code is drawn by the service, which the public tree does not ship (PUBLIC.md): asserted where mcp/ is
    const { qrSvg } = existsSync(join(root, 'mcp/qr.mjs')) ? await import('../mcp/qr.mjs') : {};
    if (!qrSvg) console.log('  · no mcp/ in this tree: the QR code the service draws is not scanned back here');
    else {
    const qrTexts = ['https://slides.jamespot.io/deck/S_vQ3uZK5U4RLw2N', 'x', 'https://example.org/deck/' + 'a'.repeat(16) + '?n=' + 'é'.repeat(30), 'https://example.com/' + 'b'.repeat(150)];
    const scanned = await p.eval('(async () => { if (!("BarcodeDetector" in window)) return null; const d = new BarcodeDetector({ formats: ["qr_code"] }), out = []; for (const svg of ' + JSON.stringify(qrTexts.map(t => qrSvg(t))) + ') { const img = new Image(); img.src = "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(svg.replace("currentColor", "#000")))); await img.decode(); const c = document.createElement("canvas"); c.width = c.height = 400; c.getContext("2d").drawImage(img, 0, 0, 400, 400); out.push(((await d.detect(c))[0] || {}).rawValue || ""); } return out; })()');
    if (scanned) ok(JSON.stringify(scanned) === JSON.stringify(qrTexts), 'the QR code scans back to its link, from 1 byte to 170 (' + scanned.map(x => x.length).join(', ') + ')');
    else console.log('  · no BarcodeDetector in this Chrome: the QR code is not scanned back here');
    }
    // Q shows the code where the page has one (a shared deck), and does nothing on a file that has none
    const q = await p.eval('(() => { const key = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "q" })); key(); const none = !document.getElementById("qr"); const d = document.createElement("div"); d.id = "qr"; document.body.appendChild(d); key(); const open = d.classList.contains("is-open"); key(); const shut = !d.classList.contains("is-open"); d.remove(); return { none, open, shut }; })()');
    ok(q.none && q.open && q.shut, 'Q opens and closes the QR code of a shared deck, and is nothing on a file that has none (' + JSON.stringify(q) + ')');
    // the driver itself: a page that moves under an eval, on purpose — the same thing that used to stop this suite by chance
    const moving = await open('file://' + EMPTY);
    const moves = 'setTimeout(() => location.reload(), 50), new Promise(() => {})';
    const second = await moving.eval('window.name === "again" ? "second" : (window.name = "again", ' + moves + ')');
    ok(second === 'second', 'an eval the page moved under runs once more on the page that replaced it (' + second + ')');
    const twice = await moving.eval('(' + moves + ')').catch(e => e.message);
    await moving.loaded();
    ok(/destroyed|navigated/.test(twice) && twice.includes('location.reload'), 'once only: a second loss fails, and names what it was running (' + twice.slice(0, 60) + ')');
    steadyEval(false);
    const unasked = await moving.eval('(' + moves + ')').catch(e => e.message);
    steadyEval();
    await moving.close();
    ok(/destroyed|navigated/.test(unasked) && !unasked.includes('location.reload'), 'without the suites asking, an eval is not run again and its error carries no source');
    // the click that brings the window back from another one wakes the deck, it does not turn the page (Damien, LAB-46)
    const desk = await browser.page('file://' + join(root, 'build/james-jmd.html'), { network: false });
    await desk.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false }); await desk.settle(400);
    await desk.eval('jamesJmd.load(' + JSON.stringify(readFileSync(join(root, 'decks/samples/team-update.jmd'), 'utf8')) + ', "team-update.jmd"); jamesJmd.show(0); true'); await desk.settle(300);
    const press = async () => { for (const type of ['mousePressed', 'mouseReleased']) await desk.send('Input.dispatchMouseEvent', { type, x: 900, y: 360, button: 'left', clickCount: 1 }); await desk.settle(150); return desk.eval('jamesJmd.state.i'); };
    const woken = await press(); await desk.settle(400); // a fresh window takes its focus on that very first click: it only wakes
    const firstClick = await press();
    await desk.eval('window.dispatchEvent(new FocusEvent("focus")); true');
    const back = await press();
    await desk.settle(400);
    const after = await press();
    await desk.close();
    ok(firstClick === woken + 1 && back === firstClick && after === back + 1, 'a click turns the page, but not the one that gives the window focus back; the next one does (' + [woken, firstClick, back, after].join(' ') + ')');
    // a phone held upright: the Slide deck is drawn as a Story, one screen at a time; turned sideways, the slides again
    const phone = await browser.page('file://' + join(root, 'build/james-jmd.html'), { network: false });
    await phone.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await phone.send('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' });
    await phone.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } });
    await phone.reload(); await phone.settle(600);
    await phone.eval('jamesJmd.load(' + JSON.stringify(readFileSync(join(root, 'decks/samples/team-update.jmd'), 'utf8')) + ', "team-update.jmd"); true'); await phone.settle(300);
    const upright = JSON.parse(await phone.eval('JSON.stringify({ layout: jamesJmd.state.layout, reflowed: jamesJmd.state.reflowed, src: /layout: slide/.test(jamesJmd.state.src), story: document.body.classList.contains("layout-story") })'));
    await phone.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 300, y: 400 }] });
    await phone.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 180, y: 410 }] });
    await phone.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await phone.settle(200);
    const swipedTo = await phone.eval('jamesJmd.state.i');
    const bar = JSON.parse(await phone.eval('JSON.stringify({ shown: getComputedStyle(document.getElementById("progress")).display, n: document.querySelectorAll("#progress button").length, done: document.querySelectorAll("#progress .is-done").length })'));
    await phone.eval('document.querySelectorAll("#progress button")[6].click(); true'); const jumped = await phone.eval('jamesJmd.state.i');
    await phone.eval('jamesJmd.show(1); true');
    ok(bar.shown === 'flex' && bar.n === 10 && bar.done === 2 && jumped === 6, 'on a touch screen, the story bar: one segment a screen, the seen ones filled, a tap goes there (' + JSON.stringify(bar) + ', tapped 7 → ' + (jumped + 1) + ')');
    // the bar takes the colour of what is under it: the dark band of a tall phone, or the screen itself on a 9:16 one
    const tint = async i => { await phone.eval('jamesJmd.show(' + i + '); true'); await phone.settle(100); return phone.eval('document.getElementById("progress").classList.contains("is-light")'); };
    const inBand = await tint(2);
    await phone.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 693, deviceScaleFactor: 1, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } }); await phone.settle(300);
    const onWhite = await tint(2), onDark = await tint(1);
    ok(!inBand && onWhite && !onDark, 'the story bar stays readable: white in the dark band, ink over a white screen, white over a dark one (' + [inBand, onWhite, onDark].join(' ') + ')');
    await phone.eval('jamesJmd.show(1); true');
    await phone.send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 1, mobile: true, screenOrientation: { type: 'landscapePrimary', angle: 90 } }); await phone.settle(500);
    const sideways = JSON.parse(await phone.eval('JSON.stringify({ layout: jamesJmd.state.layout, i: jamesJmd.state.i })'));
    phone.close && phone.close();
    ok(upright.layout === 'story' && upright.reflowed && upright.src && upright.story, 'a phone held upright reads a Slide deck as a Story — the source still says slide (' + JSON.stringify(upright) + ')');
    ok(swipedTo === 1, 'a swipe turns the page (' + swipedTo + ')');
    ok(sideways.layout === 'slide' && sideways.i === 1, 'turned sideways, the slides again, on the same screen (' + JSON.stringify(sideways) + ')');
    ok(walk.x0 === '' && walk.x1 && walk.x2 && walk.x2 !== walk.x1 && walk.back === '', 'explain: the glyph walks to each step as it arrives, and back to its corner (' + JSON.stringify(walk) + ')');
    ok(!deco.split, 'a split slide (already decorated) has no watermark');
    if (houseMarker && houseMarker !== 'glyphs') ok(deco.glyphs.length === 0 && deco.icons > 3, 'the house brand marks its cards with line icons, never the logo reshaped (' + deco.icons + ' icons)');
    else ok(deco.marks === 4 && [...new Set(deco.glyphs)].length >= 3 && deco.glyphs[0] === '#brand-glyph-1' && deco.glyphs[1] === '#brand-glyph-2', 'cards take one shape of the family each, rotating (' + [...new Set(deco.glyphs)].join(' ') + ')');
    const look2026 = JMD.render(JMD.parse(readFileSync(join(root, 'decks/samples/product-tour.jmd'), 'utf8')), { brand: { glyphs: 4, 'card-fill': 'alternate', 'card-shadow': 'offset' } });
    ok((look2026.match(/card--vivid/g) || []).length >= 3 && look2026.includes('cards--offset') && !/card--vivid[^>]*>(?:(?!<\/div>)[\s\S])*?<ul>/.test(look2026), 'the 2026 look: one-line cards alternate the vivid fill (never a bullet card), blocks carry the offset shadow');
    const tourSrc = readFileSync(join(root, 'decks/samples/product-tour.jmd'), 'utf8');
    const alt = JMD.render(JMD.parse(tourSrc), { brand: { name: 'X', watermark: 'none', 'card-marker': 'letter' } });
    ok(!alt.includes('class="wm') && alt.includes('num num--letter">P<') && !alt.includes('num--glyph'), 'brand watermark: none and card-marker: letter are honored');
    const icons = JMD.render(JMD.parse(tourSrc), { brand: { 'card-marker': 'icon' } });
    ok(icons.includes('data-icon="shield"') && icons.includes('data-icon="award"'), 'card-marker: icon picks a line icon from the title (Security → shield, Certification → award)');
    const plain = JMD.render(JMD.parse(tourSrc), { brand: {} });
    ok(plain.includes('<div class="num">01</div>') && plain.includes('#brand-mark"') && !plain.includes('card--vivid') && !plain.includes('cards--offset'), 'without glyphs the marker falls back to the mark; {.numbered} still numbers; no vivid/offset unless the brand says so');
    // motion: one global mode, brand default, M cycles, step reveals items one by one, print and render never animate
    await p.eval('localStorage.removeItem("james-jmd.motion"); jamesJmd.load(' + JSON.stringify(readFileSync(join(root, 'decks/samples/product-tour.jmd'), 'utf8')) + ', "product-tour.jmd"); jamesJmd.state.editing && jamesJmd.edit(); jamesJmd.show(3); true'); await p.settle(100);
    ok(await p.eval('jamesJmd.state.motion') === 'soft' && await p.eval('document.body.classList.contains("motion-soft")'), 'the deck opens in the brand\'s motion mode (soft)');
    ok((await p.eval('getComputedStyle(document.querySelector(".slide.is-active .card")).animationName')) === 'jp-rise' && (await p.eval('getComputedStyle(document.querySelector(".slide.is-active .card:nth-child(3)")).animationDelay')) === '0.24s', 'soft: the cards rise in cascade (third card 240 ms after the first)');
    await p.key('M'); await p.key('M'); await p.settle(50);
    ok(await p.eval('jamesJmd.state.motion') === 'zoom' && await p.eval('localStorage.getItem("james-jmd.motion")') === 'zoom', 'M cycles the mode and remembers it in this browser');
    await p.key('M'); await p.settle(50);
    ok(await p.eval('jamesJmd.state.motion') === 'step' && await p.eval('document.querySelectorAll(".slide.is-active .is-pending").length') === 3, 'step: the three cards of the slide wait');
    await p.key('ArrowRight'); await p.settle(30);
    ok(await p.eval('jamesJmd.state.i') === 3 && await p.eval('document.querySelectorAll(".slide.is-active .is-shown").length') === 1, '→ reveals the first card, the slide does not change');
    await p.key('ArrowRight'); await p.key('ArrowRight'); await p.key('ArrowRight'); await p.settle(30);
    ok(await p.eval('jamesJmd.state.i') === 4, 'once every item is shown, → goes to the next slide');
    await p.key('ArrowLeft'); await p.settle(30);
    ok(await p.eval('jamesJmd.state.i') === 3 && await p.eval('document.querySelectorAll(".slide.is-active .is-pending").length') === 3, '← comes back to the previous slide, its items waiting again');
    await p.key('M'); await p.settle(50);
    ok(await p.eval('jamesJmd.state.motion') === 'none' && await p.eval('document.querySelectorAll(".is-pending").length') === 0 && (await p.eval('getComputedStyle(document.querySelector(".slide.is-active .card")).animationName')) === 'none', 'none: nothing waits, nothing animates');
    await p.eval('localStorage.removeItem("james-jmd.motion"); jamesJmd.motion("soft"); true');
    // help on demand; card shapes start one further on each block
    await p.key('?'); ok(await p.eval('document.getElementById("help").classList.contains("is-open")') && (await p.eval('document.getElementById("help").textContent')).includes('motion'), '? opens the keys help');
    await p.key('Escape'); ok(!(await p.eval('document.getElementById("help").classList.contains("is-open")')), 'Esc closes it');
    const firsts = await p.eval('Array.from(document.querySelectorAll(".cards")).map(c => c.querySelector(".num--glyph use") && c.querySelector(".num--glyph use").getAttribute("href")).filter(Boolean)');
    if (!houseMarker || houseMarker === 'glyphs') ok(new Set(firsts).size >= 3, 'the first card of successive blocks takes a different shape each time (' + firsts.join(' ') + ')');
    ok(Object.keys(JMD.CONTEXT_HINTS).length === 5 && JMD.SHAPES.every(sh => sh.name && sh.hint && sh.snippet), 'the shapes table lives in the core: name, hint, snippet for each');
    await p.eval('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true'); await p.settle(50);
    await p.close();
  }

  console.log('\n8b. Intents: what the slide is for, turned into form');
  {
    const bad = JMD.lint(JMD.parse('---\nformat: jmd/1\ntitle: t\n---\n---\nintent: nope\n---\n## A\n---\nintent: reveal\nbg: indigo\n---\n## B\n---\nintent: problem\n---\n## C\n---\nintent: problem\n---\n## D\n'));
    ok(bad.some(f => f.level === 'error' && f.rule === 'intent' && f.message.includes('hook, problem, reveal')), 'an unknown intent is an error naming them all');
    ok(bad.some(f => f.level === 'info' && f.rule === 'intent-bg'), 'intent + bg: the bg is ignored, said as info');
    const story = bad.filter(f => f.rule.startsWith('story-')).map(f => f.rule).sort();
    ok(JSON.stringify(story) === JSON.stringify(['story-close', 'story-open', 'story-tension']), 'the story linter warns: no hook to open, no act/recap to close, two problems without a reveal (' + story.join(' ') + ')');
    // #145: the deck's name written as a quote never gets the theme's cover — said, with the `#` to write instead
    const quoted = r => JMD.lint(JMD.parse('---\nformat: jmd/3\nlayout: ' + r + '\ntitle: t\n---\n---\nnotes: n\n---\n::: statement\nThe Beatles story\nFour lads from Liverpool.\n:::\n---\n\n---\n## Next\nText.\n')).filter(f => f.rule === 'cover-quote');
    ok(quoted('slide').length === 1 && quoted('slide')[0].level === 'warning' && quoted('slide')[0].message.includes('# The Beatles story'), 'a deck that opens on a statement is told to open on a `#` cover, its words given back');
    ok(quoted('webpage').length === 0 && JMD.lint(JMD.parse('---\nformat: jmd/3\nlayout: slide\ntitle: t\n---\n# The Beatles\nLead.\n---\n::: statement\nA quote\n:::\n')).every(f => f.rule !== 'cover-quote'), 'a `#` cover, a statement further on, or a webpage: nothing said');
    const team = readFileSync(join(root, 'decks/samples/team-update.jmd'), 'utf8');
    ok(JMD.lint(JMD.parse(team)).filter(f => f.level !== 'info').length === 0, 'team-update (ten intents, one each) has no warning at all');
    // a statement never takes what else was written on its page (1.37.1: Circuit's cover lost its title, lead and cards)
    const fullOf = src => { const d = JMD.parse('---\nformat: jmd/1\ntitle: t\nlayout: doc\n---\n' + src); return { html: JMD.render(d, {}), lint: JMD.lint(d).filter(f => f.rule === 'full-alone') }; };
    const crowd = fullOf('---\nintent: hook\n---\n# The real title\nIts lead.\n\n::: cards\n- One | a\n- Two | b\n:::\n\n::: statement\nThe quote.\n— Someone\n:::\n');
    ok(/The real title/.test(crowd.html) && /Its lead/.test(crowd.html) && /One/.test(crowd.html) && /statement statement--in-page/.test(crowd.html) && !/mark-blob--statement/.test(crowd.html) && crowd.lint.length === 1 && crowd.lint[0].level === 'warning',
      'a statement beside a lead and cards: everything is drawn, the statement small inside the page, and the linter warns (full-alone)');
    const titled = fullOf('---\n## A title\n\n::: statement\nThe quote.\n:::\n'), alone = fullOf('---\n::: statement\nThe quote.\n:::\n');
    ok(/A title/.test(titled.html) && /class="statement"/.test(titled.html) && !titled.lint.length && /class="statement"/.test(alone.html) && !/body-pad/.test(alone.html.split('<section')[1] || '') && !alone.lint.length,
      'a statement under its title keeps its full form, the title heading it; alone it fills the page — no warning either way');
    const divided = fullOf('---\n## Part\n\n- a point\n\n::: section\nPart two\n:::\n');
    ok(/a point/.test(divided.html) && /divider divider--in-page/.test(divided.html) && divided.lint.length === 1, 'a section block beside other content is drawn inside the page too, and warned');
    const html = JMD.render(JMD.parse(team), {});
    const secs = html.match(/<section class="[^"]*"[^>]*>/g);
    const arc = ['hook', 'problem', 'reveal', 'prove', 'explain', 'decide', 'celebrate', 'fun', 'recap', 'act'];
    ok(secs.length === 10 && arc.every((it, i) => secs[i].includes('slide--' + it) && secs[i].includes('data-intent="' + it + '"') && secs[i].includes('slide--' + JMD.INTENT_BG[it])) && JMD.INTENTS.every(it => it === 'ask' || arc.includes(it)), 'each slide carries its intent class, data-intent and the background the intent sets');
    ok(html.includes('metric metric--hero is-hero') && html.includes('col col--dark is-hero'), '{.hero} marks the hero metric and the recommended compare column');
    execSync('node tools/build.mjs decks/samples/team-update.jmd', BUILD);
    p = await open('file://' + join(root, 'build/team-update.james-jmd.html')); await p.settle(300);
    const diff = await p.eval(`(() => { const px = (sel, prop, pseudo) => getComputedStyle(document.querySelector(sel), pseudo || null)[prop];
      return { hookTitle: parseFloat(px('.slide--hook .slide-h2', 'fontSize')), proveTitle: parseFloat(px('.slide--prove .slide-h2', 'fontSize')), revealHero: parseFloat(px('.slide--reveal .metric.is-hero .v', 'fontSize')), revealOther: parseFloat(px('.slide--reveal .metric:not(.is-hero) .v', 'fontSize')),
        recapTick: px('.slide--recap .prose li', 'background-image', '::before'), explainNum: px('.slide--explain .card .num', 'content', '::before'), decideTick: px('.slide--decide .col.is-hero', 'background-image', '::after'), decideDim: parseFloat(px('.slide--decide .col:not(.is-hero)', 'opacity')),
        funBg: px('.slide--fun', 'backgroundColor'), hookBg: px('.slide--hook', 'backgroundColor'), problemBg: px('.slide--problem', 'backgroundColor'), funTilt: px('.slide--fun .statement .q', 'transform'), celebrateConfetti: px('.slide--celebrate', 'backgroundImage', '::before').includes('radial-gradient'), actCta: parseFloat(px('.slide--act a.cta', 'height')) }; })()`);
    ok(diff.hookTitle > diff.proveTitle * 1.4, `hook titles are big, prove titles small (${diff.hookTitle} vs ${diff.proveTitle}px)`);
    ok(diff.revealHero >= 180 && diff.revealOther < 50, `reveal: one hero number (${diff.revealHero}px), the others recede (${diff.revealOther}px)`);
    ok(/linear-gradient/.test(diff.recapTick) && diff.explainNum.includes('counter(step'), 'recap lists are ticked (a drawn check, LAB-69), explain cards are numbered (' + diff.explainNum + ')');
    ok(/linear-gradient/.test(diff.decideTick) && diff.decideDim < 0.7, 'decide: the recommended column carries a tick, the other is dimmed (' + String(diff.decideTick).slice(0, 40) + ' ' + diff.decideDim + ')');
    // a vivid card brought forward goes white: its words must not stay white with it (#34)
    const vividHero = await p.eval(`(() => { const s = document.querySelector('.slide--decide'), d = document.createElement('div'); d.className = 'cards'; d.innerHTML = '<div class="card card--vivid is-hero"><h3>A</h3><p>a</p></div><div class="card"><h3>B</h3><p>b</p></div><div class="card card--vivid"><h3>C</h3><p>c</p></div>'; s.appendChild(d);
      const c = d.querySelector('.is-hero'), r = { bg: getComputedStyle(c).backgroundColor, h3: getComputedStyle(c.querySelector('h3')).color, p: getComputedStyle(c.querySelector('p')).color }; d.remove(); return r; })()`);
    ok(vividHero.bg === 'rgb(255, 255, 255)' && !/^rgba?\(255, 255, 255/.test(vividHero.h3) && !/^rgba?\(255, 255, 255/.test(vividHero.p), 'decide: a vivid card brought forward turns white and takes dark words (' + JSON.stringify(vividHero) + ')');
    ok(diff.funBg !== diff.hookBg && diff.hookBg !== diff.problemBg && diff.celebrateConfetti && diff.funTilt !== 'none' && diff.actCta >= 80, 'fun, hook and problem sit on three different backgrounds; celebrate has confetti, fun tilts, act has a big CTA');
    // the story arc in the Info card, and explain slides stepping their items whatever the motion mode
    await p.key('I'); await p.settle(50);
    const card = await p.eval('document.getElementById("info").textContent');
    ok(card.includes('hook › problem › reveal › prove › explain › decide › celebrate › fun › recap › act'), 'the Info card shows the story arc');
    await p.key('Escape');
    await p.eval('jamesJmd.motion("soft"); jamesJmd.show(4); true'); await p.settle(100);
    const step = await p.eval('(() => { const s = document.querySelector(".slide--explain"); return { pending: s.querySelectorAll(".is-pending").length, cards: s.querySelectorAll(".card").length }; })()');
    await p.key('ArrowRight'); await p.settle(50);
    const after = await p.eval('(() => { const s = document.querySelector(".slide--explain"); return { pending: s.querySelectorAll(".is-pending").length, active: s.classList.contains("is-active") }; })()');
    ok(step.pending === step.cards && step.cards === 4 && after.pending === 3 && after.active, 'an explain slide reveals its cards one by one on → in soft mode (the intent modulates the global motion)');
    await p.eval('jamesJmd.motion("none"); true'); await p.settle(50);
    ok(await p.eval('document.querySelector(".slide--explain .is-pending") === null'), 'motion none: nothing waits, even on explain');
    await p.close();
    // the differential: one content under every intent must still fit the slide, in the default brand and the densest one
    const meta = 'notes: n\n---\n## Incidents don\'t wait for office hours\n\nEvery team has a plan on paper. Few can run it at 3 am with the people they actually have.\n\n';
    const bodies = { metrics: '::: metrics\n- 73 % | of incidents happen outside office hours | Measured on twelve months of alerts. {.hero}\n- 4 min | target reaction time | From the first alert to the crisis cell.\n- 2 × | faster than last year | Same team, new playbooks.\n:::\n',
      cards: '::: cards\n- Prepare | Ready-made plans, tested. Drills on a schedule. One place for procedures.\n- React | Real-time coordination of the team. Secure channels: chat, video, alerts. {.hero}\n- Continue | Degraded mode in one switch. Critical data available 24/7.\n:::\n',
      list: '- **Enroll the crisis cell** — invite the people who will run the response.\n- **Load the playbooks** — procedures, checklists, key documents.\n- **Rehearse** — run a drill and fix what breaks.\n\n[Book the drill](https://example.com){.cta}\n' };
    for (const [name, body] of Object.entries(bodies)) for (const brand of [ANY_BRAND, 'slate']) {
      writeFileSync(join(root, `build/intents-${name}.jmd`), `---\nformat: jmd/1\ntitle: Intents\nbrand: ${brand}\n---\n` + JMD.INTENTS.map(it => `---\nintent: ${it}\n` + meta + body).join(''));
      const o = cli(`lint build/intents-${name}.jmd --dom --json`, false), r = JSON.parse(typeof o === 'string' ? o : o.out);
      ok(r.errors === 0, `${name} under every intent fits the slide with ${brand}`, JSON.stringify(r.findings.filter(f => f.level === 'error').map(f => f.slide + ': ' + f.message)));
    }
    // `ask`: a question to the room (spec/intents.md) — its rules, its form, its countdown
    const askOf = (meta, body, head = '') => '---\nformat: jmd/3\nlayout: slide\ntitle: t\n' + head + '---\n\n---\nintent: ask\nnotes: n\n' + meta + '---\n' + body + '\n';
    const askSays = (meta, body) => JMD.lint(JMD.parse(askOf(meta, body))).filter(f => f.level !== 'info').map(f => f.rule).join();
    ok(['## What would you stop?', '## On garde quoi ?', '## **Really**?', '## Is v1.71 enough?'].every(b => askSays('', b) === ''), 'ask: one question ending with ? is clean, with a space before it or not', ['## What would you stop?', '## On garde quoi ?', '## **Really**?', '## Is v1.71 enough?'].map(b => askSays('', b)).join(' / '));
    ok(askSays('', '## Tell us.') === 'ask-question' && askSays('', '## It is late. Who stays?') === 'ask-question' && askSays('', '## Who? And when?') === 'ask-question', 'ask: no question, or more than one sentence, is a warning');
    ok(askSays('', '## Who?\n\n::: pills\n- A\n- B\n:::') === 'ask-alone' && askSays('timer: soon\n', '## Who?') === 'ask-timer' && askSays('timer: 0\n', '## Who?') === 'ask-timer' && askSays('timer: 10 min\n', '## Who?') === '', 'ask: a block beside the question and a timer that is not minutes are said');
    const elsewhere = JMD.lint(JMD.parse(askOf('timer: 5\nanswers: here\n', '## Who?').replace('intent: ask', 'intent: act')));
    ok(elsewhere.filter(f => f.rule === 'ask-only' && f.level === 'info').length === 2 && !/ask-timer|ask-answers/.test(JMD.render(JMD.parse(askOf('timer: 5\nanswers: here\n', '## Who?').replace('intent: ask', 'intent: act')), {})), 'timer: and answers: belong to ask: elsewhere not drawn, and said');
    const { loadBrand } = await import('./build.mjs');
    const askHtml = (meta, body, head) => JMD.render(JMD.parse(askOf(meta, body, head)), { brand: { ...loadBrand(ANY_BRAND), watermark: 'none' } });
    ok(/slide--indigo/.test(askHtml('', '## Who?')) && /slide--highlight/.test(askHtml('bg: highlight\n', '## Who?')) && askSays('bg: highlight\n', '## Who?') === '' && /slide--indigo/.test(askHtml('bg: butter\n', '## Who?')) && JMD.lint(JMD.parse(askOf('bg: highlight\n', '## Who?').replace('intent: ask', 'intent: act'))).some(f => f.rule === 'bg' && f.level === 'error'), 'ask: the deep ground, or the highlight when asked; that bg: stays unknown everywhere else');
    ok(/class="wm-ask"/.test(askHtml('', '## Who?')) && /class="wm-g"/.test(askHtml('', '## Who?')), 'ask: the « ? » is the form of the slide, drawn even with watermark: none');
    ok(/Réponses →/.test(askHtml('answers: Le fil\n', '## Qui ?', 'lang: fr\n')) && /Answers →/.test(askHtml('answers: The thread\n', '## Who?', 'lang: en\n')), 'ask: where to answer, in the deck\'s language');
    const hostile = askHtml('answers: <img src=x onerror=alert(1)> [x](javascript:alert(1))\ntimer: 10"><script>alert(1)</script>\n', '## Who?');
    ok(!/<img src=x|<script|href="javascript:/i.test(hostile) && !/ask-timer/.test(hostile), 'adversarial: ask: answers: and timer: stay text, a timer that is not minutes is not drawn');
    writeFileSync(join(root, 'build/ask.jmd'), askOf('eyebrow: Your turn\ntimer: 1\nanswers: The thread\n', '## Who?') + '\n---\nnotes: n\n---\n## Next\n\nText.\n');
    execSync('node tools/build.mjs build/ask.jmd', BUILD);
    p = await open('file://' + join(root, 'build/ask.james-jmd.html')); await p.settle(200);
    const clock = () => p.eval('(e => e.textContent + (e.classList.contains("is-running") ? " on" : "") + (e.classList.contains("is-over") ? " over" : ""))(document.querySelector(".ask-timer"))');
    const c0 = await clock(); await p.key('t'); await p.settle(1200); const c1 = await clock(); await p.key('t'); const c2 = await clock(); await p.settle(1100); const c3 = await clock();
    ok(c0 === '01:00' && /^00:5[789] on$/.test(c1) && !/on/.test(c2) && c3 === c2, 'ask: the countdown waits, T starts it, T pauses it', [c0, c1, c2, c3].join(' / '));
    await p.eval('document.querySelector(".ask-timer").click(); true'); await p.settle(50);
    ok(/ on$/.test(await clock()) && await p.eval('jamesJmd.state.i') === 0, 'ask: a click on the countdown starts it and does not turn the page');
    await p.eval('document.querySelector(".ask-timer").dataset.end = Date.now() - 1; true'); await p.settle(400);
    const over = await clock(); await p.key('t');
    ok(over === '00:00 over' && await clock() === '01:00', 'ask: at zero it says so, and T puts it back', over);
    const dot = await p.eval('(() => { const r = q => document.querySelector(".slide--ask " + q).getBoundingClientRect(), h = r(".wm-ask"), g = r(".wm-g"), a = r(".ask-answers"); return { under: g.top + g.height / 2 > h.top + h.height * .75, centred: Math.abs((g.left + g.right) / 2 - (h.left + h.right) / 2) < h.width * .1, clear: g.bottom < a.top }; })()');
    ok(dot.under && dot.centred && dot.clear, 'ask: the brand\'s glyph is the dot of the « ? », clear of the answers line', JSON.stringify(dot));
    await p.close();
  }

  // the document header — layout, title, brand, language, date, author — is edited in the same panel, as its own lines
  {
    execSync('node tools/build.mjs decks/samples/four-blocks.jmd', BUILD);
    p = await open('file://' + join(root, 'build/four-blocks.james-jmd.html')); await p.settle(300);
    await p.key('ArrowRight'); await p.key('E'); await p.settle(100);
    ok(await p.eval('document.getElementById("edit-target").textContent') === 'document' && (await p.eval('document.getElementById("edit-title").textContent')).startsWith('Slide 02'), 'the editor opens on the slide, with a `document` button');
    await p.eval('document.getElementById("edit-target").click(); true'); await p.settle(100);
    const hdr = await p.eval('document.getElementById("edit-src").value');
    ok((await p.eval('document.getElementById("edit-title").textContent')).startsWith('Document · lines 1–') && hdr.startsWith('---\nformat: jmd/3\n') && hdr.includes('\nlayout: slide\n') && hdr.includes('\ntitle: ') && await p.eval('document.getElementById("edit-target").textContent') === 'slide', 'document: the header lines open in the editor, the button now reads `slide`');
    ok((await p.eval('document.getElementById("edit-chips").textContent')) === 'layout: slide ▸' && (await p.eval('document.getElementById("edit-ctx").textContent')).includes('layout: slide · memo · doc · story · webpage'), 'the header has one chip, `layout: slide ▸`, and its own hint');
    await p.eval('document.querySelector("#edit-chips .layout").click(); true'); await p.settle(400);
    ok(await p.eval('document.body.classList.contains("layout-doc")') && await p.eval('jamesJmd.state.layout') === 'doc' && await p.eval('document.getElementById("edit-chips").textContent') === 'layout: memo ▸' && (await p.eval('document.getElementById("edit-src").value')).split('\n')[2] === 'layout: memo' && await p.eval('jamesJmd.state.i') === 1 && await p.eval('document.querySelectorAll(".slide").length') === 4, 'clicking the chip inserts `layout: memo` under `format:` and the deck re-renders as A4 pages, on the same slide');
    await p.eval('document.querySelector("#edit-chips .layout").click(); true'); await p.settle(400);
    await p.eval('document.querySelector("#edit-chips .layout").click(); true'); await p.settle(400);
    await p.eval('document.querySelector("#edit-chips .layout").click(); true'); await p.settle(400);
    await p.eval('document.querySelector("#edit-chips .layout").click(); true'); await p.settle(400);
    ok(await p.eval('jamesJmd.state.layout') === 'slide' && await p.eval('document.body.classList.contains("layout-slide")') && !(await p.eval('document.body.classList.contains("layout-webpage")')) && await p.eval('jamesJmd.state.i') === 1 && (await p.eval('document.getElementById("edit-src").value')).includes('layout: slide'), 'the chip cycles memo → doc → story → webpage → slide: the Slide stage is back, still on slide 02');
    await p.eval('const t = document.getElementById("edit-src"); t.value = t.value.replace(/^title: .*$/m, "title: Renamed"); t.dispatchEvent(new Event("input")); true'); await p.settle(400);
    ok(await p.eval('document.title') === 'Renamed — james-jmd' && await p.eval('jamesJmd.state.dirty') === true && await p.eval('jamesJmd.state.src').then(s => s.split('\n').slice(-3).join('\n')) === fixed.split('\n').slice(-3).join('\n'), 'editing `title:` renames the deck; the slides below are untouched byte for byte');
    await p.eval('document.getElementById("edit-target").click(); true'); await p.settle(100);
    ok((await p.eval('document.getElementById("edit-title").textContent')).startsWith('Slide 02') && (await p.eval('document.getElementById("edit-src").value')).includes('Northwind in three numbers'), '`slide` brings the slide back into the editor');
    await p.key('Escape'); await p.key('I'); await p.settle(100);
    ok(await p.eval('document.querySelectorAll("#info [data-edit=header]").length') >= 4 && (await p.eval('document.querySelector("#info h2").textContent')) === 'Renamed', 'the Info card: the title and the header rows are links');
    await p.eval('document.querySelector("#info dd[data-edit]").click(); true'); await p.settle(100);
    ok(await p.eval('document.getElementById("edit").classList.contains("is-open")') && !(await p.eval('document.getElementById("info").classList.contains("is-open")')) && (await p.eval('document.getElementById("edit-title").textContent')).startsWith('Document'), 'clicking a header row in Info opens the editor on the header');
    await p.key('Escape'); await p.key('E'); await p.settle(100);
    ok((await p.eval('document.getElementById("edit-title").textContent')).startsWith('Slide 02'), 'E always opens on the slide');
    // a deck with no header at all: the editor offers a minimal one
    await p.eval(`jamesJmd.load(${JSON.stringify(fixed.replace(/^---\n[\s\S]*?\n---\n/, ''))}, "bare.jmd"); jamesJmd.editTarget("doc"); true`); await p.settle(200);
    ok((await p.eval('document.getElementById("edit-title").textContent')).includes('no header yet') && (await p.eval('document.getElementById("edit-src").value')) === '---\nformat: jmd/3\nlayout: slide\n---', 'a deck without a header: the editor offers `format` and `layout`, to be inserted at line 1');
    await p.eval('document.querySelector("#edit-chips .layout").click(); true'); await p.settle(400);
    ok(await p.eval('jamesJmd.state.layout') === 'doc' && (await p.eval('jamesJmd.state.src')).startsWith('---\nformat: jmd/3\nlayout: memo\n---\n') && JSON.parse(await p.eval('JSON.stringify(jamesJmd.state.lint)')).every(f => f.rule !== 'format'), 'the chip writes that header in, and the format error goes away');
    await p.close();
  }

  } // part a
  if (inPart('b')) { // sections 9 to 14 — not indented again, so that the history of each line stays readable
  console.log('\n9. ZIP reader and the .pptx importer');
  {
    const { readZip, writeZip } = await import('./zip.mjs');
    const zdir = join(tmp, 'z'); mkdirSync(join(zdir, 'ppt/slides'), { recursive: true });
    writeFileSync(join(zdir, 'ppt/slides/slide1.xml'), '<p:sld><a:t>Hello</a:t></p:sld>');
    writeFileSync(join(zdir, 'blob.bin'), Buffer.alloc(5000, 7));
    execSync('zip -q -r ../t.zip .', { cwd: zdir }); // deflate + a stored-or-deflated binary
    const z = readZip(readFileSync(join(tmp, 't.zip')));
    ok(z.has('ppt/slides/slide1.xml') && z.text('ppt/slides/slide1.xml').includes('Hello'), 'readZip: reads a deflated text entry');
    ok(z.read('blob.bin').length === 5000 && z.read('blob.bin')[4999] === 7, 'readZip: reads a binary entry intact');
    ok(z.read('nope') === null, 'readZip: missing entry → null');
    /* The writer (spec/export.md): store mode, no dependency — what it writes is read back by a reader that is not ours.
       A member's name is ours and plain: a path in it never becomes a folder on someone's disk. */
    const made = writeZip({ 'deck-01.png': Buffer.from('first'), 'deck-02.png': Buffer.alloc(5000, 9) });
    writeFileSync(join(tmp, 'made.zip'), made);
    let unzipSays = ''; try { unzipSays = execSync('unzip -t made.zip', { cwd: tmp, encoding: 'utf8' }); } catch (e) { unzipSays = String(e.stdout || e.message); }
    const back = readZip(made);
    let refused = ''; try { writeZip({ '../evil.png': Buffer.from('x') }); } catch (e) { refused = e.message; }
    ok(/No errors detected/.test(unzipSays) && back.text('deck-01.png') === 'first' && back.read('deck-02.png').length === 5000 && back.read('deck-02.png')[4999] === 9 && /plain name/.test(refused), 'writeZip: a real zip — unzip -t checks its CRCs, it reads back intact, and a path as a member name is refused', unzipSays.split('\n')[0]);
    writeFileSync(join(zdir, 'bomb.xml'), Buffer.alloc(40 * 1024 * 1024, 0x20)); // 40 MB of spaces: a few KB deflated
    execSync('zip -q ../bomb.zip bomb.xml', { cwd: zdir });
    const bomb = readZip(readFileSync(join(tmp, 'bomb.zip')));
    let bombErr = null; try { bomb.read('bomb.xml'); } catch (e) { bombErr = e; }
    ok(bombErr && bombErr.code === 'ZIP_TOO_LARGE' && /32 MB/.test(bombErr.message), 'readZip: an entry inflating above the cap throws with the cap, before the memory is spent', String(bombErr));
    let notZip = null; try { readZip(Buffer.from('PK\x03\x04 not really a zip, no directory')); } catch (e) { notZip = e; }
    ok(notZip && notZip.message === 'not a zip file', 'readZip: bytes without a directory are "not a zip file", nothing else');
    const { pixels } = await import('../lib/import-pptx.mjs');
    const ihdr = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]), Buffer.from('IHDR'), Buffer.from([0, 0, 0x75, 0x30, 0, 0, 0x75, 0x30, 8, 6, 0, 0, 0])]);
    const jpg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0000b080100020003011100', 'hex'); // JFIF, then SOF0: 256 high, 512 wide
    ok(pixels(ihdr) === 900_000_000 && pixels(jpg) === 512 * 256 && pixels(Buffer.from('nope')) === null, 'pixels(): the size a PNG or a JPEG claims in its header, without decoding it');
    /* A slide with one plain text box holding a list (« Attendees : » then a name per line) is no section divider: its first
       paragraph is the title, the others its bullets — the whole box on one line was what a copil deck came back as (2026-11-04).
       One box with one paragraph is still a section. */
    {
      const para = t => `<a:p><a:r><a:rPr sz="2400"/><a:t>${t}</a:t></a:r></a:p>`;
      const box = ps => `<p:sp><p:spPr><a:xfrm><a:off x="457200" y="457200"/><a:ext cx="8000000" cy="4000000"/></a:xfrm></p:spPr><p:txBody>${ps.map(para).join('')}</p:txBody></p:sp>`;
      const slide = ps => `<p:sld><p:cSld><p:spTree>${box(ps)}</p:spTree></p:cSld></p:sld>`;
      writeFileSync(join(tmp, 'listbox.pptx'), writeZip({
        'ppt/slides/slide1.xml': slide(['Kickoff']), 'ppt/slides/slide2.xml': slide(['Attendees : ', 'Ada Lovelace - CTO', 'Alan Turing - DevOps', 'Grace Hopper - CISO']),
        'ppt/slides/slide3.xml': slide(['Next steps']),
      }, { paths: true }));
      const { importPptx } = await import('../lib/import-pptx.mjs');
      const lb = await importPptx(join(tmp, 'listbox.pptx'), join(tmp, 'listbox'));
      const [, , s2, s3] = lb.draft.split(/\n---\nbg: \w+\n---\n/);
      ok(/^## Attendees\n\n- Ada Lovelace - CTO\n- Alan Turing - DevOps\n- Grace Hopper - CISO\n/.test(s2) && /^::: section\nNext steps\n:::/.test(s3), 'import: one text box holding a list is a title and its bullets, never a section of one long line; one short box is still a section', JSON.stringify([s2, s3]));
    }
    /* A contents page (#75): a slide titled « Sommaire » whose paragraphs are parts and, indented under them, sub-parts — the
       public-sector template of the issue — comes back as `::: agenda`, its numbers dropped (the block numbers by itself). */
    {
      const para = (t, lvl = 0, sz = 2400) => `<a:p>${lvl ? `<a:pPr lvl="${lvl}"/>` : ''}<a:r><a:rPr sz="${sz}"/><a:t>${t}</a:t></a:r></a:p>`;
      const box = (ps, x = 457200, ph = '') => `<p:sp><p:nvSpPr>${ph}</p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="1457200"/><a:ext cx="3000000" cy="4000000"/></a:xfrm></p:spPr><p:txBody>${ps.join('')}</p:txBody></p:sp>`;
      const titled = (t, boxes) => `<p:sld><p:cSld><p:spTree>${box([para(t, 0, 4000)], 457200, '<p:ph type="title"/>').replace('1457200', '200000')}${boxes.join('')}</p:spTree></p:cSld></p:sld>`;
      writeFileSync(join(tmp, 'contents.pptx'), writeZip({
        'ppt/slides/slide1.xml': titled('Le plan 2027', [box([para('Une année de pilotes')])]),
        'ppt/slides/slide2.xml': titled('Sommaire', [box([para('1. Le contexte'), para('a. Le marché', 1, 1800), para('b. Nos clients', 1, 1800), para('2. L’offre')]), box([para('3. La feuille de route'), para('a) Le pilote', 1, 1800), para('Annexe')], 5000000)]),
        'ppt/slides/slide3.xml': titled('Sommaire des risques', [box([para('Un'), para('Deux'), para('Trois')])]),
        'ppt/slides/slide4.xml': titled('Plan', [box([para('1. Cadrage'), para('2. Pilote'), para('3. Déploiement')])]),
      }, { paths: true }));
      const { importPptx } = await import('../lib/import-pptx.mjs');
      const ct = await importPptx(join(tmp, 'contents.pptx'), join(tmp, 'contents'));
      ok(/## Sommaire\n\n::: agenda\n- Le contexte \| Le marché ; Nos clients\n- L’offre\n- La feuille de route \| Le pilote\n- Annexe\n:::/.test(ct.draft) && /\| agenda \| Sommaire \|/.test(ct.report), 'import: a « Sommaire » slide becomes `::: agenda` — the parts and, indented under them, the sub-parts, column by column, their numbers dropped', ct.draft.slice(0, 900));
      ok(!/::: agenda[\s\S]*Un\n/.test(ct.draft.split('Sommaire des risques')[1] || '') && ct.draft.includes('## Sommaire des risques'), 'import: a slide that only starts like a contents page stays a title and its text');
      ok(!JMD.lint(JMD.parse(ct.draft)).some(f => f.level === 'error' && f.block === 'agenda'), 'import: the drafted agenda lints');
      const planSlide = ct.draft.split('## Plan\n')[1] || '';
      ok(ct.draft.includes('## Plan\n') && !/::: agenda/.test(planSlide) && /1\. Cadrage/.test(planSlide) && (ct.draft.match(/::: agenda/g) || []).length === 1, 'import: a slide titled « Plan » (a project plan as often as a contents page) stays an ordinary slide, never an agenda', planSlide.slice(0, 200));
    }
    /* Clara's webinar (#135): a line break between a name and a job came out glued (« Clara DienisAccount Executive », and the
       host wrote « Denis »); two columns came out as both headings then the bullets crossed; two one-column tables (before /
       after) were not read at all, and the host made up sentences for them. */
    {
      const run = t => `<a:r><a:rPr sz="2000"/><a:t>${t}</a:t></a:r>`;
      const at = (x, y, w, inner) => `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="600000"/></a:xfrm></p:spPr>${inner}`;
      const box = (x, y, w, ps) => `<p:sp>${at(x, y, w, `<p:txBody>${ps.join('')}</p:txBody>`)}</p:sp>`;
      const title = t => `<p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>${at(457200, 200000, 8000000, `<p:txBody><a:p><a:r><a:rPr sz="4000"/><a:t>${t}</a:t></a:r></a:p></p:txBody>`)}</p:sp>`;
      const bul = t => `<a:p><a:pPr><a:buChar char="•"/></a:pPr>${run(t)}</a:p>`;
      const cell = t => `<a:tc><a:txBody><a:bodyPr/><a:p><a:pPr><a:buChar char="•"/></a:pPr>${run(t)}</a:p></a:txBody></a:tc>`;
      const tbl = (x, y, rows, w = 4000000) => `<p:graphicFrame><p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="2000000"/></p:xfrm><a:graphic><a:graphicData><a:tbl><a:tblGrid/>${rows.map(r => `<a:tr h="1">${r.map(cell).join('')}</a:tr>`).join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
      const sld = inner => `<p:sld><p:cSld><p:spTree>${inner}</p:spTree></p:cSld></p:sld>`;
      writeFileSync(join(tmp, 'clara.pptx'), writeZip({
        'ppt/slides/slide1.xml': sld(title('Le webinaire') + box(457200, 1500000, 8000000, ['<a:p>' + run('Clara Dienis') + '<a:br><a:rPr sz="2000"/></a:br>' + run('Account Executive') + '</a:p>'])),
        'ppt/slides/slide2.xml': sld(title('Les enjeux') + box(457200, 1500000, 4000000, ['<a:p>' + run('En interne :') + '</a:p>']) + box(5000000, 1500000, 4000000, ['<a:p>' + run('L’État :') + '</a:p>'])
          + box(5000000, 2200000, 4000000, [bul('Diminuer votre budget')]) + box(457200, 2200000, 4000000, [bul('Des outils modernes'), bul('Mieux collaborer')])),
        'ppt/slides/slide3.xml': sld(title('Une journée') + box(457200, 1500000, 4000000, ['<a:p>' + run('Avant') + '</a:p>']) + box(5000000, 1500000, 4000000, ['<a:p>' + run('Après') + '</a:p>'])
          + tbl(457200, 2200000, [['Livret introuvable'], ['Procédures éparpillées']]) + tbl(5000000, 2200000, [['Espace onboarding'], ['Base unique']])
          + tbl(457200, 4500000, [['Offre', 'Prix'], ['Pro', '9 €']], 9000000)),
      }, { paths: true }));
      const { importPptx } = await import('../lib/import-pptx.mjs');
      const cl = (await importPptx(join(tmp, 'clara.pptx'), join(tmp, 'clara'))).draft;
      ok(/Clara Dienis\n/.test(cl) && /Account Executive/.test(cl) && !/DienisAccount/.test(cl), 'import: a line break inside a paragraph parts the two lines — a name never glued to the next word', cl.split('## Les enjeux')[0].slice(-200));
      ok(/En interne :\n\n- Des outils modernes\n- Mieux collaborer\n\nL’État :\n\n- Diminuer votre budget/.test(cl), 'import: two columns are read one after the other, each heading with its own bullets', (cl.split('## Les enjeux')[1] || '').slice(0, 300));
      ok(/Avant\n\n- Livret introuvable\n- Procédures éparpillées\n\nAprès\n\n- Espace onboarding\n- Base unique/.test(cl) && /::: table\n\| Offre \| Prix \|\n\|---\|---\|\n\| Pro \| 9 € \|\n:::/.test(cl), 'import: the text of a table is read — a one-column table as a list under its heading, a wider one as `::: table`', (cl.split('## Une journée')[1] || '').slice(0, 400));
      ok(!JMD.lint(JMD.parse(cl)).some(f => f.level === 'error'), 'import: that draft lints without an error', JSON.stringify(JMD.lint(JMD.parse(cl)).filter(f => f.level === 'error')));
    }
    if (process.env.JMD_TEST_PPTX && existsSync(process.env.JMD_TEST_PPTX)) {
      const out = execSync(`node bin/jmd.mjs import "${process.env.JMD_TEST_PPTX}" -o ${join(tmp, 'imp')}`, { cwd: root }).toString();
      ok(/\d+ slides, \d+ images/.test(out) && existsSync(join(tmp, 'imp/import-report.md')) && existsSync(join(tmp, 'imp/brand-draft.yaml')), 'jmd import: draft, media, brand draft and report written');
      const drafted = execSync(`ls ${join(tmp, 'imp')}/*.jmd`).toString().trim();
      const r = cli(`lint ${drafted} --json`, false); const js = JSON.parse(typeof r === 'string' ? r : r.out);
      ok(js.slides > 0 && !js.findings.some(f => f.rule === 'missing-asset' || f.rule === 'unknown-block' || f.rule === 'format'), 'jmd import: the draft parses, every referenced media exists', JSON.stringify(js.findings.filter(f => f.level === 'error')));
    } else console.log('  – JMD_TEST_PPTX not set, importer run skipped');
    /* An Office file is the one zip with folders in it (lib/pptx.mjs): `paths: true` takes `ppt/slides/slide1.xml` and
       `[Content_Types].xml`, never a `..`, and `deflate: true` is still read back by unzip and by us. */
    const office = writeZip({ '[Content_Types].xml': '<Types/>'.repeat(40), '_rels/.rels': '<R/>', 'ppt/media/a.png': Buffer.alloc(300, 1) }, { paths: true, deflate: true });
    writeFileSync(join(tmp, 'office.zip'), office);
    let officeSays = ''; try { officeSays = execSync('unzip -t office.zip', { cwd: tmp, encoding: 'utf8' }); } catch (e) { officeSays = String(e.stdout || e.message); }
    const refusedPaths = ['ppt/../x.xml', '/abs.xml', 'ppt//x.xml', '..'].filter(n => { try { writeZip({ [n]: 'x' }, { paths: true }); return false; } catch { return true; } });
    ok(/No errors detected/.test(officeSays) && readZip(office).text('_rels/.rels') === '<R/>' && refusedPaths.length === 4, 'writeZip paths: folders and brackets for an Office file, deflated and read back; `..`, a leading `/` or an empty segment refused', officeSays.split('\n')[0] + ' refused=' + refusedPaths.join(','));
  }

  console.log('\n9b. PowerPoint export (lib/pptx.mjs)');
  {
    /* The deck's words land in XML that PowerPoint, Keynote and OnlyOffice (Wedoc) parse: every character is escaped, a link
       leaves only as https/http/mailto, and the file opens in a reader that is not ours — our own importer reads it back. */
    const jmdLib = await import('../lib/jmd.mjs');
    const { readZip } = await import('./zip.mjs');
    const { importPptx } = await import('../lib/import-pptx.mjs');
    const evil = `---\nformat: jmd/1\nlayout: slide\ntitle: Export & co\nlang: en\n---\n\n---\nnotes: Say <b>this</b> & that.\n---\n# Tags <script>alert(1)</script> & "quotes" ]]>\nA [safe link](https://www.jamespot.com) and a [bad one](javascript:alert(1)).\n\n---\n\n## Second screen\n\n::: metrics\n- 42 | answers | and nothing else\n- 7 | days | a week\n:::\n`;
    const buf = await jmdLib.pptx(evil, { brand: ANY_BRAND });
    const z = readZip(buf), slide1 = z.text('ppt/slides/slide1.xml'), rels1 = z.text('ppt/slides/_rels/slide1.xml.rels');
    ok(buf.slice(0, 2).toString() === 'PK' && z.has('[Content_Types].xml') && z.has('ppt/presentation.xml') && z.has('ppt/slides/slide2.xml') && !z.has('ppt/slides/slide3.xml'), 'pptx: a zip with the Office parts, one slide per screen');
    ok(!/<script/i.test(slide1) && slide1.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot; ]]&gt;'), 'pptx: the deck\'s words are escaped in the slide XML — a tag in a title is text, never markup');
    ok(rels1.includes('https://www.jamespot.com') && !/javascript:/i.test(rels1) && !/javascript:/i.test(slide1.replace(/<a:t>[^<]*<\/a:t>/g, '')), 'pptx: an https link leaves as a link, a javascript: link never does', rels1.match(/Target="[^"]*"/g)?.join(' '));
    ok(z.has('ppt/notesSlides/notesSlide1.xml') && z.text('ppt/notesSlides/notesSlide1.xml').includes('Say &lt;b&gt;this&lt;/b&gt; &amp; that.'), 'pptx: the speaker notes travel, escaped');
    ok(/<a:t>42<\/a:t>/.test(z.text('ppt/slides/slide2.xml')) && /<a:t>answers<\/a:t>/.test(z.text('ppt/slides/slide2.xml')), 'pptx: a block\'s text is native text — a metric is a number someone can edit');
    ok(Object.keys(z).length >= 0 && [...z.names].filter(n => n.startsWith('ppt/media/')).every(n => z.read(n).slice(1, 4).toString() === 'PNG'), 'pptx: what is not text (the watermark, the drawing) is PNG pictures');
    writeFileSync(join(tmp, 'export.pptx'), buf);
    const back = await importPptx(join(tmp, 'export.pptx'), join(tmp, 'export-back'), { brand: ANY_BRAND });
    const backSrc = readFileSync(back.jmd, 'utf8');
    ok(back.slides === 2 && backSrc.includes('Second screen') && backSrc.includes('42'), 'pptx: our own importer opens the export and finds its screens and words', `${back.slides} slides`);
    // #75: a contents page leaves as native text, its numbers real characters — and our importer reads it back as an agenda
    const agendaBuf = await jmdLib.pptx(readFileSync(join(root, 'decks/samples/agenda.jmd'), 'utf8'), { brand: ANY_BRAND });
    const agendaTexts = [...readZip(agendaBuf).text('ppt/slides/slide2.xml').matchAll(/<a:t>([^<]*)<\/a:t>/g)].map(m => m[1]);
    ok(['1.', 'Where we stand', 'a.', 'Incidents don\'t wait for office hours', '3.', 'How we get there'].every(t => agendaTexts.includes(t.replace(/'/g, '&apos;')) || agendaTexts.includes(t)), 'pptx: the agenda is native text, its numbers and letters included', agendaTexts.join(' | '));
    writeFileSync(join(tmp, 'agenda.pptx'), agendaBuf);
    const agendaBack = readFileSync((await importPptx(join(tmp, 'agenda.pptx'), join(tmp, 'agenda-back'), { brand: ANY_BRAND })).jmd, 'utf8');
    ok(/::: agenda\n- Where we stand \| Incidents don.t wait for office hours ; What the teams asked for\n- What we offer \| Prepare, react, continue ; One price per team\n/.test(agendaBack), 'pptx: our importer reads the exported contents page back as an agenda, parts and sub-parts', (/::: agenda[\s\S]*?:::/.exec(agendaBack) || [agendaBack.slice(0, 400)])[0]);
    let refusedWeb = null; try { await jmdLib.pptx('---\nformat: jmd/1\nlayout: webpage\n---\n\n# One page\n'); } catch (e) { refusedWeb = e; }
    ok(refusedWeb && refusedWeb.code === 'JMD_NO_SCREEN', 'pptx: a webpage has no screens to give PowerPoint — refused in words', String(refusedWeb));
    /* The face (spec/export.md "Fonts"): the brand's own is embedded in a deck, never in an Office file — the brand names the
       face the reader's suite has (Jamespot: Arial, Arial Black for Garet Heavy), one name of its own shape, nothing else. */
    const faces = [...slide1.matchAll(/<a:rPr [^>]*?b="([01])"[^>]*>(?:(?!<\/a:rPr>).)*?<a:latin typeface="([^"]*)"/g)].map(m => m[2] + ':' + m[1]);
    if (!HOUSE) ok(faces.length && !faces.some(f => /Garet/.test(f)), 'pptx: every run names a face, and never a brand face the Office suite does not have', [...new Set(faces)].join(' '));
    else ok(faces.includes('Arial Black:0') && faces.some(f => f.startsWith('Arial:')) && faces.includes('Courier New:0') && !faces.some(f => /Garet/.test(f)) && z.text('ppt/theme/theme1.xml').includes('typeface="Arial"'), 'pptx: the Jamespot faces — Arial Black for the heaviest weights (no bold on top), Arial for the rest, Courier New for a mono, never Garet', [...new Set(faces)].join(' '));
    const { validateBrand } = await import('./safe.mjs');
    const officeBad = ['Arial, Verdana', '"Arial"', 'x</style><script>', 'A;b', ''.padEnd(70, 'a')].filter(v => { try { validateBrand({ primary: '#000', 'font-office': v }); return false; } catch (e) { return /font-office/.test(e.message); } });
    ok(officeBad.length === 5 && validateBrand({ primary: '#000', 'font-office': 'Arial', 'font-office-heavy': 'Arial Black' }), 'brand: font-office is one face (letters, digits, spaces) — a list, a quote, markup or 70 letters refused, the field named');
    const plainBrand = await jmdLib.pptx(evil, { brand: 'slate' });
    ok(!/typeface="(?!Arial"|Courier New")/.test(readZip(plainBrand).text('ppt/slides/slide2.xml')), 'pptx: a brand that names no office face gets Arial, which every suite has');
  }

  console.log('\n10. CLI and PDF pipeline');
  ok(cli('lint decks/samples/four-blocks.jmd').includes('0 errors'), 'jmd lint: static rules pass on the clean sample');
  const bad2 = cli('lint build/four-blocks-overflow.jmd --dom', false);
  ok(bad2.code === 1 && bad2.out.includes('overflow'), 'jmd lint --dom: exit 1 and the overflow finding on the provoked deck', JSON.stringify(bad2));
  const js = JSON.parse(cli('lint decks/samples/four-blocks.jmd --json'));
  ok(js.ok === true && js.slides === 4 && Array.isArray(js.findings), 'jmd lint --json: machine-readable shape');
  cli('pdf decks/samples/four-blocks.jmd -o build/four-blocks.pdf');
  const info = execSync('pdfinfo build/four-blocks.pdf', { cwd: root }).toString();
  ok(/Pages:\s+4/.test(info) && /960 x 540/.test(info), 'jmd pdf: 4 pages at 960×540 pt');
  const txt = execSync('pdftotext -layout build/four-blocks.pdf -', { cwd: root }).toString();
  ok(txt.includes('Northwind in three numbers.') && txt.includes('WHO NORTHWIND IS'), 'PDF text is selectable and complete');
  cli('render decks/samples/four-blocks.jmd -o build/four-blocks-slides');
  const pngs = execSync('ls build/four-blocks-slides', { cwd: root }).toString().trim().split('\n');
  ok(pngs.length === 4 && readFileSync(join(root, 'build/four-blocks-slides/slide-01.png')).subarray(1, 4).toString() === 'PNG', 'jmd render: one PNG per slide');

  console.log('\n10b. Brands: the shipped set, a .yaml path, YAML text');
  const { brands, loadBrand, markSymbol } = await import('../tools/build.mjs');
  const ids = brands().map(b => b.id);
  const wanted = ['slate', 'ocean', 'forest', 'terracotta', 'plum', 'mono'].concat(HOUSE ? [HOUSE] : []); // the house brand is not in every tree (PUBLIC.md)
  ok(ids.length >= wanted.length && !ids.includes('jamespot-basic') && !ids.includes('jamespot-2026') && wanted.every(x => ids.includes(x)) && brands().every(b => b.about.length > 10), 'brands(): six neutral looks' + (HOUSE ? ' and the house one' : '') + ', each with a one-line about (' + ids.join(' ') + ')');
  for (const id of ids) {
    const o = cli(`lint decks/samples/four-blocks.jmd --dom --json --brand ${id}`, false), r = JSON.parse(typeof o === 'string' ? o : o.out);
    ok(r.ok === true, `four-blocks lints clean with brand ${id}`, JSON.stringify((r.findings || []).filter(x => x.level === 'error')));
  }
  cli('build decks/samples/hello-jmd.jmd -o build/hello-ocean.html --brand ocean');
  const ocean = readFileSync(join(root, 'build/hello-ocean.html'), 'utf8');
  ok(ocean.includes('--brand-primary:#0b2545') && ocean.includes('neutral mark "dot"') && !ocean.includes('@font-face'), 'jmd build --brand ocean: navy palette, the dot mark family, no embedded font');
  writeFileSync(join(root, 'build/acme.yaml'), 'name: Acme\nprimary: "#123456"\nlogo: tri\n');
  const acme = loadBrand(join(root, 'build/acme.yaml'));
  ok(acme.id === 'acme' && acme.accent === '#123456' && acme.logo === 'tri' && acme['card-marker'] === 'glyphs' && acme.fonts === 'fonts/system.css', 'a .yaml path is a brand; blanks take the neutral defaults');
  const { deckBrand } = await import('../tools/build.mjs');
  ok(deckBrand('---\ntheme: ocean\n---\n') === 'ocean' && deckBrand('---\ntheme: jamespot\ntemplate: plum\n---\n') === 'plum' && deckBrand('---\ntheme: mono\n---\n') === 'mono', 'frontmatter: brand:, template: and theme: are one key, and brand: wins');
  { // `watermark:` in the header overrules the brand's for the whole deck; a value it does not know is an error (R3, 1.35.0)
    const wmDeck = w => '---\nformat: jmd/1\nlayout: slide\ntitle: t\n' + (w ? 'watermark: ' + w + '\n' : '') + '---\n---\n## A\n---\n---\nbg: accent\n---\n## B\n';
    const ob = loadBrand('ocean'), wm = w => (JMD.render(JMD.parse(wmDeck(w)), { brand: ob }).match(/class="wm /g) || []).length;
    ok(ob.watermark === 'mark' && wm('') === 2 && wm('None') === 0 && wm('mark') === 2 && JMD.render(JMD.parse(wmDeck('circles')), { brand: ob }).includes('wm--circles'), 'watermark: none takes the shape off every slide, mark and circles choose it, left out the brand decides');
    ok(JMD.render(JMD.parse(wmDeck('mark')), { brand: { ...ob, 'logo-kind': 'raster' } }).includes('wm--circles'), 'watermark: mark on a PNG logo is circles, as the brand\'s own would be');
    ok(JMD.lint(JMD.parse(wmDeck('flower'))).some(f => f.level === 'error' && f.rule === 'watermark'), 'an unknown watermark is an error naming the three');
  }
  const inline = loadBrand('primary: "#0B2545"\naccent: "#F18F01"');
  ok(inline.id === 'custom' && inline.accent === '#f18f01' && inline.name === '', 'YAML text is a brand too (custom)');
  let err = ''; try { loadBrand('primary: blue'); } catch (e) { err = e.message; } ok(err.includes('#rrggbb'), 'a brand without a #hex primary is refused');
  try { loadBrand('primary: "#000"\nlogo: nope'); } catch (e) { err = e.message; } ok(err.includes('not one of the marks'), 'an unknown mark is refused, the list given');
  const sym = markSymbol('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="x()"><script>evil()</script><circle cx="5" cy="5" r="4"/></svg>');
  ok(sym.startsWith('<symbol id="brand-mark" viewBox="0 0 10 10">') && sym.includes('<circle') && !sym.includes('script') && !sym.includes('onload'), 'a customer SVG becomes the brand-mark symbol, scripts and handlers dropped');

  console.log('\n10c. Brands: the page layout a charter decides (#73) — align, footer-band, cover-logo, table-head, chrome-label');
  {
    const { validateBrand } = await import('./safe.mjs');
    const { customBrand, parseBrand, buildHtml, tableHead, chromeLabel, logoRatio, contrast } = await import('../tools/build.mjs');
    const jmdLib = await import('../lib/jmd.mjs');
    const { readZip } = await import('./zip.mjs');
    const KEYS = { align: ['center', 'left', 'right'], 'footer-band': ['none', 'line'], 'cover-logo': ['small', 'large'], 'table-head': ['strong', 'light'], 'chrome-label': ['mono', 'body'], 'logo-place': ['left', 'right'] };
    // every value by shape: the two words of each key pass, anything else is refused with the key named — a CSS fragment, markup, another case
    const refusedAll = Object.keys(KEYS).every(k => ['middle', 'LEFT', 'left;}body{display:none', '</style><script>alert(1)</script>', 'line"'].every(v => { try { validateBrand({ primary: '#000', [k]: v }); return false; } catch (e) { return e.message.startsWith('brand ' + k + ':'); } }));
    ok(Object.entries(KEYS).every(([k, vs]) => vs.every(v => validateBrand({ primary: '#000', [k]: v }))) && refusedAll, 'brand layout keys: the words of each pass, a value out of the list (a CSS fragment, markup, LEFT) is refused naming the key');
    let yamlErr = ''; try { customBrand(parseBrand('primary: "#123456"\nfooter-band: </style>'), 'x'); } catch (e) { yamlErr = e.message; }
    ok(/^brand footer-band: .* is not one of none, line, fill$/.test(yamlErr), 'a brand.yaml with a footer-band out of the list is refused, nothing built', yamlErr);
    // defaults: a brand that says none of them draws the very same page, and its CSS has no new variable
    const four = readFileSync(join(root, 'decks/samples/four-blocks.jmd'), 'utf8');
    const same = ['ocean', 'slate', ANY_BRAND].every(id => { const b = loadBrand(id), d = { ...b, align: 'center', 'footer-band': 'none', 'cover-logo': 'small', 'table-head': 'strong', 'chrome-label': 'mono', 'cover-case': 'normal', 'cover-bg': 'intent', 'logo-place': 'left' }; const a = JMD.render(JMD.parse(four), { brand: b }); return a === JMD.render(JMD.parse(four), { brand: d }) && !/brand-(align|band|logo|thead|label|title|cover-upper)|slide-band|data-status/.test(a); });
    ok(same && !/--brand-thead-(bg|ink):|--brand-logo-ratio:|--brand-title:|--brand-chart-\d:|--brand-status-[a-z-]+:/.test(buildHtml({ jmd: four, brand: 'ocean' })), 'brand layout keys: left out or at their default, the page is the very same as before — no class, no band, no new CSS variable');
    // the sample charter (decks/samples/charter): a fictional public body, every key on, its logo beside its brand.yaml
    const cdir = join(root, 'decks/samples/charter');
    const charter = () => { const b = jmdLib.withSvgLogo(customBrand(parseBrand(readFileSync(join(cdir, 'charter.yaml'), 'utf8')), 'charter'), readFileSync(join(cdir, 'logo.svg'), 'utf8')); b.logo = 'custom'; return b; };
    const sample = n => readFileSync(join(cdir, n + '.jmd'), 'utf8');
    for (const n of [...Object.keys(KEYS).filter(k => k !== 'logo-place'), 'colours']) { // logo-place has no sample of its own: the VYV3 decor tests draw it
      const r = await jmdLib.lintDom(sample(n), { brand: charter() });
      ok(r.ok === true && !r.findings.some(f => f.rule === 'overflow' || f.rule === 'fit'), `charter/${n}.jmd lints clean in the charter brand, nothing pushed over the band`, JSON.stringify(r.findings.filter(f => f.level !== 'info')));
    }
    const cb = charter(), html = JMD.render(JMD.parse(sample('footer-band')), { brand: cb });
    ok((html.match(/<div class="slide-band">/g) || []).length === 3 && html.includes('<span class="band-l">Office national de l\'exemple · Direction des usages numériques</span>') && html.includes('<span class="band-date">9 novembre 2026</span>') && html.includes('data-px-field="slidenum">3</span>'),
      'footer-band: line — every slide gets the band: the brand\'s footer on the left, the deck\'s date and the page number on the right');
    const hostile = JMD.render(JMD.parse('---\nformat: jmd/3\nlayout: slide\ntitle: t\ndate: <img src=x onerror=alert(1)>\n---\n---\n## A\n'), { brand: { ...cb, footer: '</div><script>alert(2)</script>' } });
    ok(!/<script|<img/.test(hostile) && hostile.includes('&lt;/div&gt;&lt;script&gt;') && hostile.includes('&lt;img'), 'footer-band: the footer and the date are text in the band, never markup');
    const lay = l => JMD.render(JMD.parse(sample('footer-band').replace('layout: slide', 'layout: ' + l)), { brand: cb });
    ok(lay('story').includes('slide-band') && !lay('memo').includes('slide-band') && !lay('doc').includes('slide-band') && !lay('webpage').includes('slide-band'), 'footer-band: on a Slide and a Story; a Memo and a Doc keep their own footer, a webpage has no pages');
    // contrast, computed: the light head's words read on its tint (4.5:1), the brand's ink when it can, black otherwise
    const th = tableHead(cb), pale = tableHead({ primary: '#1F3A68', ink: '#BBBBBB' });
    const shipped = brands().map(b => tableHead(loadBrand(b.id)));
    ok(th.ink === '#161616' && th.ratio >= 4.5 && pale.ink === '#000000' && pale.ratio >= 4.5 && shipped.every(t => t.ratio >= 4.5) && Math.abs(contrast('#000000', '#FFFFFF') - 21) < 0.01,
      `table-head: light — the header's words read on its tint (charter ${th.ratio.toFixed(1)}:1; a pale ink gives way to black; every shipped brand ≥ 4.5:1)`, shipped.map(t => t.ratio.toFixed(1)).join(' '));
    ok(logoRatio(cb.markSvg) === 3 && logoRatio('<symbol id="brand-mark">') === 1 && logoRatio('<symbol id="brand-mark" viewBox="0 0 100000 1">') === 8, 'cover-logo: the logo\'s proportions come from its viewBox, bounded (a wide institutional block is 3:1 here)');
    const built = buildHtml({ jmd: sample('cover-logo'), brand: cb });
    ok(built.includes(`--brand-thead-bg:${th.bg};`) && built.includes('--brand-thead-ink:#161616;') && built.includes('--brand-logo-ratio:3;'), 'the charter\'s :root carries the computed head colours and the logo ratio, nothing of its words');
    // in the page: what each key does, read from the computed styles
    const cfile = join(tmp, 'charter.html'); writeFileSync(cfile, buildHtml({ jmd: sample('align') + '\n---\nsection: Données\n---\n## Un tableau\n\n::: table\n| a | b |\n|---|---|\n| 1 | 2 |\n:::\n', brand: cb }));
    const cp = await open('file://' + cfile); await cp.settle(300);
    const got = JSON.parse(await cp.eval(`(() => { const s = jamesJmd.state.slides, cs = (el, k) => el ? getComputedStyle(el)[k] : null;
      return JSON.stringify({ cover: cs(s[0].querySelector('.body-pad'), 'textAlign'), coverItems: cs(s[0].querySelector('.body-pad'), 'alignItems'), divider: cs(s[1].querySelector('.divider'), 'textAlign'),
        act: cs(s[3].querySelector('.body-pad'), 'textAlign'), logoW: s[0].querySelector('.lockup svg').getBoundingClientRect().width, logoH: s[0].querySelector('.lockup svg').getBoundingClientRect().height, smallH: s[1].querySelector('.lockup svg').getBoundingClientRect().height,
        tag: cs(s[0].querySelector('.slide-tag'), 'display'), band: cs(s[0].querySelector('.slide-band'), 'fontFamily') === cs(s[0], 'fontFamily'), bandBottom: s[0].querySelector('.slide-band').getBoundingClientRect().bottom - s[0].getBoundingClientRect().bottom,
        label: cs(s[1].querySelector('.chrome-meta'), 'textTransform'), labelInk: cs(s[1].querySelector('.chrome-meta'), 'color'), labelDark: cs(s[3].querySelector('.chrome-meta'), 'color'), labelFont: cs(s[1].querySelector('.chrome-meta'), 'fontFamily') === cs(s[0], 'fontFamily'),
        thBg: cs(s[4].querySelector('.table thead th'), 'backgroundColor'), thInk: cs(s[4].querySelector('.table thead th'), 'color') }); })()`));
    await cp.close();
    // Chrome 158 serialises `align-items: flex-start` as `flow-start` (2026-11-25, seen on the CI and a laptop alike): the same start
    const rgbHex = h => 'rgb(' + [1, 3, 5].map(i => parseInt(h.substr(i, 2), 16)).join(', ') + ')';
    ok(got.cover === 'left' && /^(flex|flow)-start$/.test(got.coverItems) && got.divider === 'left' && got.act === 'left', 'align: left — the cover, a divider and a centred intent (act) start on the left', JSON.stringify(got));
    ok(got.tag === 'none' && got.band && got.bandBottom < 0, 'footer-band: line — the band is in the body font, inside the page, and the corner number gives way to it', JSON.stringify(got));
    ok(Math.abs(got.logoW / got.logoH - 3) < 0.05 && Math.abs(got.logoH / got.smallH - 76 / 30) < 0.1, 'cover-logo: large — the block is 76 against 30 px high on the cover (the page is scaled to the window), at its own proportions, small in the other pages\' header', JSON.stringify(got));
    ok(got.thBg === rgbHex(th.bg) && got.thInk === rgbHex(th.ink), 'table-head: light — the header in the tint, its words in ink', JSON.stringify(got));
    const lab = chromeLabel(cb);
    ok(got.label === 'none' && got.labelFont && got.labelInk === rgbHex(lab.ink) && got.labelDark === rgbHex(lab.primary), 'chrome-label: body — the section name in the body font, as written, in the computed colour on a white and on a dark page', JSON.stringify(got));
    // its contrast, computed: 4.5:1 on every page it can sit on, for the charter and every shipped brand — ink or black on the light pages, white or black on the dark ones
    const labs = [['charter', lab], ...brands().map(b => [b.id, chromeLabel(loadBrand(b.id))])];
    ok(labs.every(([, l]) => Object.values(l.ratios).every(r => r >= 4.5)) && chromeLabel({ primary: '#1F3A68', accent: '#FFE14D', ink: '#AAAAAA' }).ink === '#000000' && chromeLabel({ primary: '#1F3A68', accent: '#FFE14D' }).accent === '#000000',
      'chrome-label: body — the label reads at 4.5:1 on the light pages and on the deep, accent and secondary ones; a pale ink gives way to black, a pale accent takes black words', labs.map(([id, l]) => id + ' ' + Object.values(l.ratios).map(r => r.toFixed(1)).join('/')).join(' · '));
    ok(!/--brand-label-/.test(buildHtml({ jmd: four, brand: { ...loadBrand('ocean'), 'chrome-label': 'mono' } }).split('</style>')[1]), 'chrome-label: mono — the default look gets no label colour of its own');
    // the exports: the PDF carries the band's words, the PNG is drawn, the PowerPoint writes the band once as a layout
    const pdfBuf = await jmdLib.pdf(sample('footer-band'), { brand: charter() }); writeFileSync(join(tmp, 'charter.pdf'), pdfBuf);
    const pdfTxt = execSync(`pdftotext -layout ${JSON.stringify(join(tmp, 'charter.pdf'))} -`).toString();
    ok(/Office national de l.exemple/.test(pdfTxt) && pdfTxt.includes('9 novembre 2026 · 3'), 'PDF: the band\'s words are there, page number included');
    const pngs = await jmdLib.render(sample('table-head'), { brand: charter() });
    ok(pngs.length === 1 && pngs[0].subarray(1, 4).toString() === 'PNG', 'PNG: the charter draws');
    const z = readZip(await jmdLib.pptx(sample('footer-band'), { brand: charter() }));
    const l2 = z.text('ppt/slideLayouts/slideLayout2.xml'), s1 = z.text('ppt/slides/slide1.xml');
    const layoutOf = n => /slideLayout(\d+)\.xml/.exec(z.text(`ppt/slides/_rels/slide${n}.xml.rels`))[1];
    ok(/Office national de l'exemple · Direction des usages numériques/.test(l2) && /<a:fld [^>]*type="slidenum"/.test(l2) && l2.includes('9 novembre 2026') && !s1.includes('Office national') && !s1.includes('9 novembre 2026'),
      'PPTX: the band is the slide layout\'s — the organisation, the date and PowerPoint\'s slide-number field — never repeated on each slide');
    ok(layoutOf(1) === '2' && layoutOf(2) === '2' && layoutOf(3) === '3' && z.has('ppt/slideLayouts/slideLayout3.xml') && (z.text('ppt/slideMasters/slideMaster1.xml').match(/<p:sldLayoutId /g) || []).length === 3,
      'PPTX: the white pages share one band layout, the dark page has its own in white words; the master lists the three');
    ok(/algn="l"/.test(z.text('ppt/slides/slide1.xml')) && !/algn="ctr"/.test(z.text('ppt/slides/slide1.xml')), 'PPTX: the cover keeps its left alignment');
    /* logo-size, cover-logo-size (Nicolas, 2026-11-16: the CISIRH block drawn at 4% and 10% of the page where its PowerPoint
       draws it at 13% and 37%): a share of a Slide's page, by shape only; the logo at that height on every page and on the cover,
       at its own proportions, the text stepping down below it; a Story keeps its header; the PowerPoint export carries the size. */
    const { logoSize } = await import('./safe.mjs');
    const badSizes = ['0%', '2%', '61%', '100%', '13%;}body{display:none', '13px', '-5%', 'large', '1e1%', '</style>'];
    ok(['13%', '37%', '13', '12.5%', '3%', '60%'].every(v => validateBrand({ primary: '#000', 'logo-size': v, 'cover-logo-size': v }))
      && ['logo-size', 'cover-logo-size'].every(k => badSizes.every(v => { try { validateBrand({ primary: '#000', [k]: v }); return false; } catch (e) { return e.message.startsWith('brand ' + k + ':'); } }))
      && logoSize('13%') === 0.13 && logoSize('12.5%') === 0.125 && logoSize('61%') === null,
      'logo-size, cover-logo-size: 3% to 60% of the page pass (with or without %), anything else is refused naming the key — a CSS fragment, pixels, a word');
    const sized = () => ({ ...charter(), 'logo-size': '13%', 'cover-logo-size': '37%' });
    const sizedCss = buildHtml({ jmd: sample('cover-logo'), brand: sized() });
    ok(sizedCss.includes('--brand-logo-size:0.13;') && sizedCss.includes('--brand-cover-logo-size:0.37;') && sizedCss.includes('--brand-logo-ratio:3;') && !buildHtml({ jmd: sample('cover-logo'), brand: cb }).includes('--brand-logo-size:'),
      'logo-size: the :root carries the shares of the page and the logo\'s proportions; a brand without them, nothing new');
    const sfile = join(tmp, 'charter-sized.html'); writeFileSync(sfile, buildHtml({ jmd: sample('align') + '\n---\n## Des cartes\n\n::: cards\n### Un\nA.\n### Deux\nB.\n:::\n', brand: sized() }));
    const sp = await open('file://' + sfile); await sp.settle(300);
    const sz = JSON.parse(await sp.eval(`(() => { const s = jamesJmd.state.slides, r = el => el.getBoundingClientRect();
      return JSON.stringify(s.map(x => { const lg = x.querySelector('.lockup svg'), head = x.querySelector('.slide-h1, .slide-h2, .divider'); return { cls: x.className, page: r(x).height, top: r(x).top, w: lg ? r(lg).width : 0, h: lg ? r(lg).height : 0, bottom: lg ? r(lg).bottom : 0, head: head ? r(head).top : null }; })); })()`));
    await sp.close();
    const near = (a, b) => Math.abs(a - b) < 0.006;
    ok(near(sz[0].h / sz[0].page, 0.37) && Math.abs(sz[0].w - Math.min(3 * sz[0].h, 0.6 * sz[0].page * 16 / 9)) < 2 && sz.slice(1).every(x => near(x.h / x.page, 0.13) && Math.abs(x.w / x.h - 3) < 0.05),
      'logo-size: the logo is 37% of the page high on the cover and 13% on every other page, at its own proportions (3:1 here), a block that wide held to 60% of the cover\'s width', JSON.stringify(sz.map(x => [(x.h / x.page).toFixed(3), (x.w / x.h).toFixed(2)])));
    ok(sz.every(x => x.head === null || x.head > x.bottom), 'logo-size: no title sits under the logo — the cover\'s, a divider\'s, a page\'s start below it', JSON.stringify(sz.map(x => [Math.round(x.bottom - x.top), x.head === null ? null : Math.round(x.head - x.top)])));
    for (const n of ['align', 'cover-logo', 'footer-band', 'table-head']) {
      const r = await jmdLib.lintDom(sample(n), { brand: sized() });
      ok(r.ok === true && !r.findings.some(f => f.rule === 'overflow' || f.rule === 'fit'), `charter/${n}.jmd with the logo at 13% / 37% still lints clean, nothing pushed out of the page`, JSON.stringify(r.findings.filter(f => f.level !== 'info')));
    }
    const storySized = JMD.render(JMD.parse(sample('align').replace('layout: slide', 'layout: story')), { brand: sized() });
    ok(!/brand-(cover-)?logo-sized/.test(storySized) && /brand-logo-sized/.test(JMD.render(JMD.parse(sample('align')), { brand: sized() })), 'logo-size: a Slide\'s, a Story keeps its header');
    /* The PowerPoint reads the drawn page back: what is not text leaves as one drawing the size of the slide, the logo in it — so
       the logo's height is measured in that drawing, its opaque rows in the top-left of a cover and of a divider, where nothing else is drawn; the two heights compared, the logo's own margins cancel out. */
    const zs = readZip(await jmdLib.pptx(sample('align'), { brand: sized() })); // a cover, then a divider: nothing drawn beside the logo but the rule at the foot
    const drawingOf = n => { const rels = zs.text(`ppt/slides/_rels/slide${n}.xml.rels`), id = (/<p:pic>[\s\S]*?r:embed="([^"]+)"/.exec(zs.text(`ppt/slides/slide${n}.xml`)) || [])[1]; const t = id && (new RegExp(`Id="${id}"[^>]*Target="\\.\\./media/([^"]+)"`).exec(rels) || new RegExp(`Target="\\.\\./media/([^"]+)"[^>]*Id="${id}"`).exec(rels) || [])[1]; return t ? zs.read('ppt/media/' + t) : null; };
    const inkRows = async png => { const pg = await open('about:blank'); try { return JSON.parse(await pg.eval(`new Promise(ok => { const im = new Image(); im.onload = () => { const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d'); g.drawImage(im, 0, 0); const w = Math.floor(im.width / 2), h = Math.floor(im.height * 0.7), d = g.getImageData(0, 0, w, h).data; let top = -1, bottom = -1; for (let y = 0; y < h; y++) { for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 40) { if (top < 0) top = y; bottom = y; break; } } ok(JSON.stringify((bottom - top + 1) / im.height)); }; im.src = 'data:image/png;base64,${png.toString('base64')}'; })`)); } finally { await pg.close(); } };
    const [d1, d2] = [drawingOf(1), drawingOf(2)];
    const [r1, r2] = d1 && d2 ? [await inkRows(d1), await inkRows(d2)] : [0, 0];
    ok(r1 > 0.2 && r2 > 0.05 && Math.abs(r1 / r2 - 37 / 13) < 0.25, 'PPTX: the logo leaves at the charter\'s heights — the cover\'s 37% against a divider\'s 13% (the logo\'s ink, measured in the drawing)', [r1, r2, r1 / r2].map(x => (+x).toFixed(3)).join(' '));
    const plain = readZip(await jmdLib.pptx(four, { brand: 'ocean' }));
    ok(!plain.has('ppt/slideLayouts/slideLayout2.xml'), 'PPTX: a brand without a band keeps the one blank layout');
  }

  console.log('\n10e. Brands: what a charter decides of its colours and its cover (2026-11-12) — title-color, chart-colors, status-*, cover-case');
  {
    const { validateBrand, chartColors } = await import('./safe.mjs');
    const { customBrand, parseBrand, buildHtml, titleColor, statusColors, brandWarnings, contrast } = await import('../tools/build.mjs');
    const jmdLib = await import('../lib/jmd.mjs');
    const { readZip } = await import('./zip.mjs');
    // every value by shape: a #hex, six at most, two words — anything else refused with the key named, nothing built
    const HOSTILE = ['red', '#12345G', '#000;}body{display:none', '</style><script>alert(1)</script>', '#000"', 'var(--x)', 'url(https://x.example/a)'];
    const refusedHex = ['title-color', 'status-ok', 'status-warn', 'status-error'].every(k => HOSTILE.every(v => { try { validateBrand({ primary: '#000', [k]: v }); return false; } catch (e) { return e.message.startsWith('brand ' + k + ':'); } }));
    const refusedChart = [...HOSTILE, '#111 #222 #333 #444 #555 #666 #777', '[]', '#111, red'].every(v => { try { validateBrand({ primary: '#000', 'chart-colors': v }); return false; } catch (e) { return e.message.startsWith('brand chart-colors:'); } });
    const refusedCase = ['UPPER', 'capitals', 'upper;}', '</style>'].every(v => { try { validateBrand({ primary: '#000', 'cover-case': v }); return false; } catch (e) { return e.message.startsWith('brand cover-case:'); } });
    ok(refusedHex && refusedChart && refusedCase && validateBrand({ primary: '#000', 'title-color': '#000000', 'status-warn': '#F59C00', 'cover-case': 'upper', 'chart-colors': '#111, #222' }),
      'brand colour keys: title-color and status-* are #hex, chart-colors six #hex at most, cover-case normal|upper — a CSS fragment, markup, a seventh colour or a word is refused naming the key');
    const flow = parseBrand('primary: "#123456"\nchart-colors: ["#1F3A68", "#2E7D9A", "#6A9F3B"]\n')['chart-colors'], quoted = parseBrand('primary: "#123456"\nchart-colors: "#1F3A68,#2E7D9A,#6A9F3B"\n')['chart-colors'];
    ok([flow, quoted, ['#1F3A68', '#2E7D9A', '#6A9F3B']].every(v => chartColors(v).join() === '#1F3A68,#2E7D9A,#6A9F3B'), 'chart-colors: a YAML flow list, one quoted string with commas, or a list — the same three colours', JSON.stringify([flow, quoted]));
    let yamlErr = ''; try { customBrand(parseBrand('primary: "#123456"\nchart-colors: ["#111", "</style>"]'), 'x'); } catch (e) { yamlErr = e.message; }
    ok(/^brand chart-colors: .* is not a #hex color$/.test(yamlErr), 'a brand.yaml with a chart colour out of shape is refused, nothing built', yamlErr);
    // contrast, computed: a title colour reads at 3:1 on every light page, else the titles keep the ink and the linter says why
    const cdir = join(root, 'decks/samples/charter');
    const charter = (extra = '') => { const b = jmdLib.withSvgLogo(customBrand(parseBrand(readFileSync(join(cdir, 'charter.yaml'), 'utf8') + extra), 'charter'), readFileSync(join(cdir, 'logo.svg'), 'utf8')); b.logo = 'custom'; return b; };
    const sample = readFileSync(join(cdir, 'colours.jmd'), 'utf8');
    const cb = charter(), pale = charter('title-color: "#B8CCE4"\n');
    const tc = titleColor(cb), tp = titleColor(pale);
    ok(tc.ok && tc.color === '#000000' && !tp.ok && tp.ratio < 3 && !brandWarnings(cb).length && /title-color #B8CCE4 reads 1\.\d\d:1 on the \w+ page/.test(brandWarnings(pale)[0] || '') && titleColor({ primary: '#000' }) === null,
      `title-color: black reads on every light page of the charter (${tc.ratio.toFixed(1)}:1 at worst); a pale blue does not (${tp.ratio.toFixed(2)}:1) and is said`, brandWarnings(pale).join(' '));
    const paleHtml = buildHtml({ jmd: sample, brand: pale });
    const paleJson = JSON.parse(/<script type="application\/json" id="brand">([^<]*)</.exec(paleHtml)[1]);
    ok(!paleHtml.includes('--brand-title:') && paleJson['title-color'] === undefined && paleJson['chart-colors'] && !JMD.render(JMD.parse(sample), { brand: paleJson }).includes('brand-title'),
      'title-color under 3:1: no title variable in :root, the key left out of the page\'s brand — the titles keep the ink');
    const told = await jmdLib.lintDom(sample, { brand: pale });
    ok(told.findings.some(f => f.rule === 'brand-contrast' && f.level === 'warning' && f.slide === 0 && /B8CCE4/.test(f.message)) && !(await jmdLib.lintDom(sample, { brand: cb })).findings.some(f => f.rule === 'brand-contrast'),
      'the linter says it: a warning `brand-contrast` on the deck for a title colour that does not read, none for one that does');
    // reading a PowerPoint into a brand is the service's (lib/brand-from-pptx.mjs), which the public tree does not ship (PUBLIC.md)
    if (existsSync(join(root, 'lib/brand-from-pptx.mjs'))) { /* Nicolas, 2026-11-16, Microsoft's templates: the text written as « light 2 at 25 % » (Contoso) came out light grey, a dark
         template's white text (Géométrique) came out white on white, and every drawing of theirs lives in the layouts. */
      const { proposeBrand, contrastOf } = await import('../lib/brand-from-pptx.mjs');
      const { writeZip } = await import('./zip.mjs');
      const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"', P = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ${A} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
      const R = (...t) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${t.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join('')}</Relationships>`;
      const shape = fill => `<p:sp><p:nvSpPr><p:cNvPr id="7" name="Forme"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="900000" cy="900000"/></a:xfrm><a:solidFill><a:schemeClr val="${fill}"/></a:solidFill></p:spPr></p:sp>`;
      const model = (bg, body, shapes) => writeZip({
        'ppt/presentation.xml': `<p:presentation ${P}><p:sldMasterIdLst><p:sldMasterId id="1" r:id="rId1"/></p:sldMasterIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
        'ppt/_rels/presentation.xml.rels': R(['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml']),
        'ppt/theme/theme1.xml': `<a:theme ${A} name="t"><a:themeElements><a:clrScheme name="x"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="E4E4E4"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>${[1, 2, 3, 4, 5, 6].map(i => `<a:accent${i}><a:srgbClr val="${['32B5DF', 'CD41B0', 'FF8B00', '34D8A7', 'C6FC15', '027EBF'][i - 1]}"/></a:accent${i}>`).join('')}</a:clrScheme></a:themeElements></a:theme>`,
        'ppt/slideMasters/slideMaster1.xml': `<p:sldMaster ${P}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="${bg}"/></a:solidFill></p:bgPr></p:bg><p:spTree/></p:cSld><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr><a:solidFill><a:schemeClr val="${body[0]}">${body[1]}</a:schemeClr></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr><a:solidFill><a:schemeClr val="${body[0]}">${body[1]}</a:schemeClr></a:solidFill></a:defRPr></a:lvl1pPr></p:bodyStyle></p:txStyles></p:sldMaster>`,
        'ppt/slideMasters/_rels/slideMaster1.xml.rels': R(['rId1', 'theme', '../theme/theme1.xml']),
        'ppt/slideLayouts/slideLayout1.xml': `<p:sldLayout ${P} type="title"><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sldLayout>`,
      }, { paths: true });
      const contoso = proposeBrand(model('bg1', ['bg2', '<a:lumMod val="25000"/>'], shape('accent1') + shape('accent2')));
      const geo = proposeBrand(model('tx1', ['bg1', ''], shape('accent3')));
      const val = (r, k) => (r.found.find(f => f.key === k) || {}).value;
      const fr = r => r.missing.map(m => m.fr).join(' ');
      ok(val(contoso, 'ink') === '#3b3838' && !val(contoso, 'title-color') && !/Ce modèle est sombre/.test(fr(contoso)),
        'PowerPoint → brand: the text « light 2 at 25 % » is read with its modifier — #3b3838, the grey PowerPoint draws, not the light grey under it', val(contoso, 'ink'));
      ok(val(geo, 'ink') === '#000000' && /Ce modèle est sombre \(fond #000000/.test(fr(geo)) && /This template is dark/.test(geo.missing.map(m => m.en).join(' ')),
        'PowerPoint → brand: a dark template\'s white text is not proposed for white pages — its text takes the template\'s dark colour, and the card says why', val(geo, 'ink'));
      ok([contoso, geo].every(r => contrastOf(val(r, 'ink'), '#ffffff') >= 4.5 && val(r, 'decor') === 'none' && /La couverture : \d formes? dessinées? d'une façon non lue/.test(fr(r))),
        'PowerPoint → brand: every proposed text reads at 4.5:1 on white, and shapes whose outline is not read are said, counted, and give no decoration', fr(contoso));
      /* GPSA (Nicolas, 2026-11-30): the master draws a thin vertical rule just left of the title (a connector), an L in the bottom-left
         corner (two rectangles painted by their style's fillRef, one turned a quarter), and numbers its pages — with no rule at the
         foot. Read: the rule as `title-mark: rule` (not a drawing pinned to the page), the L as one corner drawing, no footer band. */
      const styled = (name, x, y, cx, cy, rot = '') => `<p:sp><p:nvSpPr><p:cNvPr id="9" name="${name}"/><p:cNvSpPr/><p:nvPr userDrawn="1"/></p:nvSpPr><p:spPr><a:xfrm${rot}><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln><a:noFill/></a:ln></p:spPr><p:style><a:lnRef idx="2"><a:schemeClr val="accent1"/></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef></p:style><p:txBody><a:bodyPr/><a:p><a:endParaRPr/></a:p></p:txBody></p:sp>`;
      const gpsaMaster = `<p:sldMaster ${P}><p:cSld><p:spTree>`
        + `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title Placeholder 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="838200" y="198312"/><a:ext cx="9000000" cy="914400"/></a:xfrm></p:spPr></p:sp>`
        + `<p:sp><p:nvSpPr><p:cNvPr id="5" name="Slide Number"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum" sz="quarter" idx="4"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="11000000" y="6400000"/><a:ext cx="800000" cy="300000"/></a:xfrm></p:spPr></p:sp>`
        + `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="7" name="Straight Connector 6"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm flipV="1"><a:off x="762000" y="198312"/><a:ext cx="0" cy="914400"/></a:xfrm><a:prstGeom prst="line"><a:avLst/></a:prstGeom><a:ln w="19050"><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:ln></p:spPr></p:cxnSp>`
        + styled('Rectangle 8', -472134, 6098786, 1231349, 287080, ' rot="5400000"') + styled('Rectangle 9', 0, 6629927, 1036320, 228073)
        + `</p:spTree></p:cSld></p:sldMaster>`;
      const gpsa = proposeBrand(writeZip({
        'ppt/presentation.xml': `<p:presentation ${P}><p:sldMasterIdLst><p:sldMasterId id="1" r:id="rId1"/></p:sldMasterIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
        'ppt/_rels/presentation.xml.rels': R(['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml']),
        'ppt/theme/theme1.xml': `<a:theme ${A} name="t"><a:themeElements><a:clrScheme name="x"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="335B74"/></a:dk2><a:lt2><a:srgbClr val="DFE3E5"/></a:lt2>${['1CADE4', '2683C6', '27CED7', '42BA97', '3E8853', '62A39F'].map((c, i) => `<a:accent${i + 1}><a:srgbClr val="${c}"/></a:accent${i + 1}>`).join('')}</a:clrScheme></a:themeElements></a:theme>`,
        'ppt/slideMasters/slideMaster1.xml': gpsaMaster,
        'ppt/slideMasters/_rels/slideMaster1.xml.rels': R(['rId1', 'theme', '../theme/theme1.xml']),
        'ppt/slideLayouts/slideLayout1.xml': `<p:sldLayout ${P} type="title"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="4" name="Slide Number"/><p:cNvSpPr/><p:nvPr><p:ph type="sldNum" sz="quarter" idx="4"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp></p:spTree></p:cSld></p:sldLayout>`,
      }, { paths: true }));
      const gDecor = val(gpsa, 'decor') || [];
      ok(val(gpsa, 'title-mark') === 'rule' && !val(gpsa, 'footer-band') && gDecor.length === 1 && gDecor[0].place === 'corner-bl' && /^title-mark: rule$/m.test(gpsa.spec) && !/footer-band/.test(gpsa.spec),
        'PowerPoint → brand (GPSA): the rule beside the master\'s title is `title-mark: rule`, the L painted by its style is one bottom-left corner drawing, page numbers alone give no footer rule', JSON.stringify({ tm: val(gpsa, 'title-mark'), fb: val(gpsa, 'footer-band'), decor: gDecor }));
      /* VYV3 (Nicolas, 2026-11-17): level 1 of the text is a bold magenta heading and the running text is level 3; the cover is a
         violet rectangle over a white page; the footer is the template's instruction; the master draws a shape; the face is Aptos. */
      const lvl = (i, attrs, clr, bu = '<a:buNone/>') => `<a:lvl${i}pPr>${bu}<a:defRPr ${attrs}><a:solidFill><a:schemeClr val="${clr}"/></a:solidFill></a:defRPr></a:lvl${i}pPr>`;
      const ph = (type, text) => `<p:sp><p:nvSpPr><p:cNvPr id="3" name="${type}"/><p:cNvSpPr/><p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
      const free = '<p:sp><p:nvSpPr><p:cNvPr id="9" name="Forme libre"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="10870660" y="1"/><a:ext cx="1321340" cy="769919"/></a:xfrm><a:custGeom><a:pathLst><a:path w="10" h="10"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="10" y="10"/></a:lnTo></a:path></a:pathLst></a:custGeom><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></p:spPr></p:sp>';
      const page = '<p:sp><p:nvSpPr><p:cNvPr id="6" name="Rectangle 6"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="12192000" cy="6858000"/></a:xfrm><a:prstGeom prst="rect"/><a:solidFill><a:schemeClr val="tx2"/></a:solidFill></p:spPr></p:sp>';
      const vyv = proposeBrand(writeZip({
        'ppt/presentation.xml': `<p:presentation ${P}><p:sldMasterIdLst><p:sldMasterId id="1" r:id="rId1"/></p:sldMasterIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
        'ppt/_rels/presentation.xml.rels': R(['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml']),
        'ppt/theme/theme1.xml': `<a:theme ${A} name="t"><a:themeElements><a:clrScheme name="x"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="472583"/></a:dk2><a:lt2><a:srgbClr val="ECECEC"/></a:lt2>${['FFDD00', '009EC9', 'CE1052', 'E42312', '1D8839', 'A61680'].map((c, i) => `<a:accent${i + 1}><a:srgbClr val="${c}"/></a:accent${i + 1}>`).join('')}</a:clrScheme><a:fontScheme name="f"><a:majorFont><a:latin typeface="Aptos Display"/></a:majorFont><a:minorFont><a:latin typeface="Aptos"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`,
        'ppt/slideMasters/slideMaster1.xml': `<p:sldMaster ${P}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${free}${ph('title', 'Modifiez le style du titre')}${ph('ftr', 'Aller dans Insertion &gt; Pied de page pour compléter ce champ')}</p:spTree></p:cSld><p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:defRPr><a:solidFill><a:schemeClr val="tx2"/></a:solidFill></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle>${lvl(1, 'sz="2800" b="1"', 'accent6')}${lvl(2, 'sz="2200"', 'accent2', '<a:buChar char="&gt;"/>')}${lvl(3, 'sz="1900"', 'tx1')}${lvl(4, 'sz="1900"', 'tx1', '<a:buChar char="•"/>')}${lvl(5, 'sz="1500" i="1"', 'bg2')}</p:bodyStyle></p:txStyles></p:sldMaster>`,
        'ppt/slideMasters/_rels/slideMaster1.xml.rels': R(['rId1', 'theme', '../theme/theme1.xml']),
        'ppt/slideLayouts/slideLayout1.xml': `<p:sldLayout ${P} type="title"><p:cSld><p:spTree>${page}${ph('ctrTitle', 'Modifiez le style du titre')}</p:spTree></p:cSld></p:sldLayout>`,
      }, { paths: true }), { fonts: ['Arial', 'Open Sans', 'Lato'] });
      ok(val(vyv, 'ink') === '#000000' && val(vyv, 'cover-bg') === 'primary' && val(vyv, 'primary') === '#472583' && !val(vyv, 'footer') && !/Insertion/.test(vyv.spec) && Array.isArray(val(vyv, 'decor')) && val(vyv, 'decor').map(d => `${d.name}:${d.place}:${d.on}`).join() === 'page-tr:corner-tr:all',
        'PowerPoint → brand (VYV3): the text is the running level (3, black), not the bold magenta heading of level 1; a violet rectangle over the whole cover makes a cover in the main colour (and no drawing); the template\'s footer instruction is not a footer; the master\'s own shape becomes its element in the top-right corner', vyv.spec);
      /* the drawings themselves (lib/pptx-drawings.mjs): a path in the page's points, its flip baked in, a corner drawn for the
         bottom-right one; a white shape over a coloured one is a hole; only a page-sized drawing keeps a fade */
      const { drawingsOf } = await import('../lib/pptx-drawings.mjs');
      const sp = (x, y, w, h, fill, xf = '') => `<p:sp><p:nvSpPr><p:cNvPr id="1" name="s"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm${xf}><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:custGeom><a:pathLst><a:path w="10" h="10"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="10" y="0"/></a:lnTo><a:lnTo><a:pt x="10" y="10"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>${fill}</p:spPr></p:sp>`;
      const fillOf = c => `<a:solidFill><a:srgbClr val="${c}"/></a:solidFill>`, gradOf = `<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="0074B0"/></a:gs><a:gs pos="100000"><a:srgbClr val="A3D8E6"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>`;
      const colourOf = f => { const m = /val="([0-9A-Fa-f]{6})"/.exec(f); return m ? '#' + m[1].toLowerCase() : null; };
      const T = xml => `<p:sldLayout><p:cSld><p:spTree>${xml}</p:spTree></p:cSld></p:sldLayout>`;
      const dw = drawingsOf([
        { key: 'page', xml: T(sp(0, 0, 1270000, 635000, fillOf('E42312'), ' flipV="1"')), on: 'all', label: { en: 'm', fr: 'm' } },
        { key: 'chapter', xml: T(sp(0, 0, 12192000, 6858000, gradOf).replace('<a:custGeom><a:pathLst><a:path w="10" h="10"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="10" y="0"/></a:lnTo><a:lnTo><a:pt x="10" y="10"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>', '<a:prstGeom prst="rect"/>') + sp(2000000, 1000000, 6000000, 4000000, fillOf('FFFFFF')) + sp(5000000, 3000000, 500000, 500000, fillOf('009EC9'))), on: 'section', label: { en: 'c', fr: 'c' } },
      ], { colourOf, SW: 12192000, SH: 6858000, tints: { primary: '#472583', accent: '#009ec9', highlight: '#ffdd00' } });
      const [corner, frame] = dw.items;
      ok(corner && corner.place === 'corner-tl' && corner.size === 19 && corner.tint === 'highlight' && /viewBox="860 490 100 50"/.test(corner.svg) && /<path d="M960 490L860 490L860 540Z" fill="#000000"\/>/.test(corner.svg) && !/Gradient/.test(corner.svg),
        'PowerPoint drawings: a corner shape is drawn for the bottom-right corner (mirrored from the top-left, its flip baked in), in points, flat, its size the page\'s short side, its tint the nearest brand colour', corner && corner.svg);
      ok(frame && frame.place === 'full' && frame.tint === 'accent' && frame.on === 'section' && /fill-rule="evenodd"/.test(frame.svg) && /viewBox="0 0 960 540"/.test(frame.svg) && /stop-opacity="0\.6"/.test(frame.svg) && dw.said.some(n => /au milieu de la page/.test(n.fr)),
        'PowerPoint drawings: a painted page with a white shape over it is one frame, the white cut out by the even-odd rule, its gradient kept as a fade; a shape in the middle of the page is said, not taken', frame && frame.svg.slice(0, 300));
      const flower = drawingsOf([{ key: 'cover', xml: T(sp(0, 3600000, 5400000, 3258000, '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="E42312"/></a:gs><a:gs pos="100000"><a:srgbClr val="FFDD00"/></a:gs></a:gsLst><a:lin ang="0"/></a:gradFill>')), on: 'opening', label: { en: 'c', fr: 'c' } }],
        { colourOf, SW: 12192000, SH: 6858000, tints: { primary: '#472583', accent: '#009ec9', highlight: '#ffdd00', white: '#ffffff', 'chart-2': '#e42312' } }).items[0];
      ok(flower && flower.tint === 'chart-2' && flower.fade === 'highlight' && /stop-color="#000000"[\s\S]*stop-color="#ffffff"/.test(flower.svg) && frame.fade === undefined,
        'PowerPoint drawings: a red-to-yellow flower is drawn red to yellow — its own colour the tint, its other end the fade; a blue fading to white stays one colour with a transparency', flower && JSON.stringify({ tint: flower.tint, fade: flower.fade }));
      const { decorSymbol } = await import('./safe.mjs');
      ok(['corner-tl', 'corner-tr', 'corner-bl', 'corner-br'].every(pl => decorSymbol('x', '<svg viewBox="0 0 20 10"><path d="M0 0H20V10Z"/></svg>', pl).symbol.includes('preserveAspectRatio="xMaxYMax meet"')),
        'a corner element anchors bottom-right whatever its corner — the CSS mirrors the box, so a drawing wider than tall no longer floats off its edge');
      ok(val(vyv, 'font-display') === 'Open Sans' && val(vyv, 'font-office') === 'Aptos' && !/Aptos.*absente/.test(fr(vyv)),
        'PowerPoint → brand (VYV3): Aptos, Microsoft\'s, is worn as Open Sans in the deck and named Aptos in the .pptx it exports', vyv.spec);
    }
    {
      const { readableInk } = await import('../tools/build.mjs');
      const white = readableInk({ ink: '#ffffff' }), html = buildHtml({ jmd: sample, brand: customBrand(parseBrand('primary: "#1f3a5f"\nink: "#ffffff"\n'), 'w') });
      ok(!white.ok && contrast(white.color, '#FFFFFF') >= 4.5 && /--brand-ink:#737373;/.test(html) && readableInk({ ink: '#3b3838' }).color === '#3b3838'
        && /brand ink #FFFFFF reads 1\.00:1 on a white page/.test(brandWarnings({ primary: '#000', ink: '#ffffff' })[0] || ''),
        'a brand whose text colour does not read on white (a brand saved before) is drawn in that colour darkened to 4.5:1, and the linter says so', white.color);
    }
    const st = statusColors(cb), defaults = statusColors({});
    ok(st.warn.color === '#F59C00' && st.warn.ink !== '#F59C00' && Object.values(st).concat(Object.values(defaults)).every(x => contrast(x.ink, '#FFFFFF') >= 4.5) && Object.values(defaults).every(x => x.ink === x.color),
      'status colours: their words read at 4.5:1 on white — a pale orange is darkened for the delta, the defaults read as they are', JSON.stringify(st));
    const built = buildHtml({ jmd: sample, brand: cb });
    ok(built.includes('--brand-title:#000000;') && ['#1F3A68', '#2E7D9A', '#6A9F3B', '#C9A227', '#B5543C', '#7A5C99'].every((c, i) => built.includes(`--brand-chart-${i + 1}:${c};`)) && built.includes('--brand-status-warn:#F59C00;') && built.includes(`--brand-status-warn-ink:${st.warn.ink};`),
      'the charter\'s :root carries its title colour, its six chart colours and its statuses, each a validated #hex');
    // in the page: read from the computed styles — a hook page and a reveal page added keep their own titles
    const deck = sample + '\n---\nintent: hook\n---\n## Une page sombre\n\nSon titre reste blanc.\n\n---\nintent: reveal\n---\n## Un titre discret\n\n::: statement\nLa phrase qui compte.\n:::\n';
    const cfile = join(tmp, 'colours.html'); writeFileSync(cfile, buildHtml({ jmd: deck, brand: cb }));
    const cp = await open('file://' + cfile); await cp.settle(300);
    const got = JSON.parse(await cp.eval(`(() => { const s = jamesJmd.state.slides, cs = (el, k) => el ? getComputedStyle(el)[k] : null;
      return JSON.stringify({ coverCase: cs(s[0].querySelector('.slide-h1'), 'textTransform'), coverInk: cs(s[0].querySelector('.slide-h1'), 'color'),
        h2: cs(s[2].querySelector('.slide-h2'), 'color'), dark: cs(s[4].querySelector('.slide-h2'), 'color'), reveal: cs(s[5].querySelector('.slide-h2'), 'color'),
        slices: [...s[1].querySelectorAll('.chart-slice')].map(e => cs(e, 'fill')),
        cards: [...s[3].querySelectorAll('.card.kpi')].map(c => [c.dataset.status, cs(c, 'borderTopColor'), cs(c, 'borderTopWidth'), cs(c.querySelector('.kpi-d'), 'color')]) }); })()`));
    await cp.close();
    const rgb = h => 'rgb(' + [1, 3, 5].map(i => parseInt(h.substr(i, 2), 16)).join(', ') + ')';
    ok(got.coverCase === 'uppercase' && got.coverInk === rgb('#000000') && got.h2 === rgb('#000000') && got.dark === rgb('#FFFFFF') && got.reveal !== rgb('#000000'),
      'title-color and cover-case: the cover\'s title in capitals, the titles of the light pages black; a dark page\'s title stays white, the quiet title of reveal its own', JSON.stringify(got));
    ok(got.slices.join() === ['#1F3A68', '#2E7D9A', '#6A9F3B', '#C9A227', '#B5543C', '#7A5C99'].map(rgb).join(), 'chart-colors: the six slices of a pie in the charter\'s six colours, in their order', JSON.stringify(got.slices));
    ok(got.cards.map(c => c[0]).join() === 'ok,warn,error' && got.cards.every((c, i) => c[1] === rgb([st.ok, st.warn, st.error][i].color) && c[2] === '6px' && c[3] === rgb([st.ok, st.warn, st.error][i].ink)),
      'status: each kpi card says its status by its top edge in the brand\'s colour and its delta in the colour that reads', JSON.stringify(got.cards));
    const lay = l => JMD.render(JMD.parse(sample.replace('layout: slide', 'layout: ' + l)), { brand: cb });
    ok(lay('story').includes('brand-cover-upper') && lay('doc').includes('brand-cover-upper') && JMD.render(JMD.parse(sample), { brand: loadBrand('ocean') }).includes('data-status="warn"'),
      'cover-case: a Story\'s and a Doc\'s cover too; a kpi card\'s status is the deck\'s, drawn in any brand (the default green, orange, red)');
    // cover-bg (2026-11-12): a hook cover on a white page loses the hook's coloured form, keeps its intent; primary is the deep colour;
    // a hook that is not a cover, and a brand that leaves it out, keep the accent
    const hookDeck = '---\nformat: jmd/3\nlayout: slide\ntitle: T\n---\n\n---\nintent: hook\n---\n# The cover\nA lead.\n\n---\nintent: hook\n---\n## Not the cover\n';
    const coverOf = (k, l = 'slide') => { const h = JMD.render(JMD.parse(hookDeck.replace('layout: slide', 'layout: ' + l)), { brand: { ...loadBrand('ocean'), ...(k ? { 'cover-bg': k } : {}) } }); return [...h.matchAll(/<section class="([^"]*)"[^>]*data-intent="hook"/g)].map(m => m[1]); };
    const [w0, w1] = coverOf('white'), [p0] = coverOf('primary'), [d0, d1] = coverOf(null), [i0] = coverOf('intent'), [s0] = coverOf('white', 'story');
    ok(/slide--white/.test(w0) && !/slide--hook/.test(w0) && /slide--cover/.test(w0) && /slide--accent/.test(w1) && /slide--hook/.test(w1) && /slide--indigo/.test(p0) && /slide--hook/.test(p0)
      && /slide--accent/.test(d0) && /slide--hook/.test(d0) && d1 && i0 === d0 && /slide--white/.test(s0),
      'cover-bg: white makes the cover a white page (its intent kept, the hook\'s form dropped), primary the deep colour; another hook, a Story\'s cover too, and the default untouched', JSON.stringify({ w0, p0, d0 }));
    const refusedBg = ['WHITE', 'black', 'white;}', '</style>'].every(v => { try { validateBrand({ primary: '#000', 'cover-bg': v }); return false; } catch (e) { return /cover-bg/.test(e.message); } });
    ok(refusedBg && validateBrand({ primary: '#000', 'cover-bg': 'white' }), 'cover-bg: a word out of the list is refused, the key named');
    // the exports: the PowerPoint's theme accents are the chart colours, the cover written in capitals, the titles black
    const z = readZip(await jmdLib.pptx(sample, { brand: charter() }));
    const theme = z.text('ppt/theme/theme1.xml'), s1 = z.text('ppt/slides/slide1.xml'), s3 = z.text('ppt/slides/slide3.xml');
    ok(['1F3A68', '2E7D9A', '6A9F3B', 'C9A227', 'B5543C', '7A5C99'].every((c, i) => theme.includes(`<a:accent${i + 1}><a:srgbClr val="${c}"/>`)), 'PPTX: the six chart colours are the theme\'s six accents');
    ok(/cap="all"[^>]*><a:solidFill><a:srgbClr val="000000"(?:\/>|><\/a:srgbClr>)(?:(?!<a:t>)[\s\S])*<a:t>Bilan numérique du semestre<\/a:t>/.test(s1) && /<a:srgbClr val="000000"(?:\/>|><\/a:srgbClr>)(?:(?!<a:t>)[\s\S])*<a:t>Démarches traitées par trimestre<\/a:t>/.test(s3),
      'PPTX: the cover\'s title in capitals (cap="all", the words as written), the titles in the title colour');
    const plain = readZip(await jmdLib.pptx(readFileSync(join(root, 'decks/samples/four-blocks.jmd'), 'utf8'), { brand: 'ocean' })).text('ppt/theme/theme1.xml');
    ok(plain.includes('<a:accent3><a:srgbClr val="4CB8A4"/>'), 'PPTX: a brand without chart colours keeps the accents it had');
  }

  console.log('\n10f. Brands: a charter\'s chapter pages, cover picture and end page (2026-11-18) — section-pages, section-number, cover-image, end-page');
  {
    const { validateBrand, coverImage, jpegInfo, COVER_IMAGE_MAX, sectionPages } = await import('./safe.mjs');
    const { customBrand, parseBrand, buildHtml, loadBrand, sectionPagesOf, BRAND_COVER } = await import('../tools/build.mjs');
    const jmdLib = await import('../lib/jmd.mjs');
    const { readZip } = await import('./zip.mjs');
    const cdir = join(root, 'decks/samples/charter'), jpg = readFileSync(join(cdir, 'cover.jpg'));
    // by shape: each chapter page two or three #rrggbb joined by `/`, six at most; one line of words; a picture beside, never `..`
    const refused = (k, vals) => vals.every(v => { try { validateBrand({ primary: '#000', [k]: v }); return false; } catch (e) { return e.message.includes(k); } });
    ok(refused('section-pages', ['#163043', '#163043/#fff', 'red/#ffffff', '#163043/#f7baaa;}body{', '"#163043/#f7baaa/#000000/#ffffff"', '</style>/#ffffff', Array(7).fill('#000000/#ffffff').join(', ')])
      && refused('end-text', ['<script>alert(1)</script>', 'two\nlines', 'x'.repeat(201)]) && refused('cover-image', ['../cover.jpg', 'a/../../b.jpg', 'cover.svg', 'javascript:alert(1)', 'http://example.com/c.jpg', 'data:image/jpeg;base64,AAAA'])
      && refused('cover-image-size', ['10%', '120', 'big']) && refused('section-number', ['huge']) && refused('end-page', ['photo']) && refused('cover-image-place', ['top'])
      && validateBrand({ primary: '#000', 'section-pages': '["#163043/#f7baaa/#f7baaa", "#004d2d/#f6f1ee"]', 'end-text': 'Immeuble · 1 rue de l\'Exemple · 75000 Paris', 'cover-image': 'cover.jpg', 'cover-image-size': '45%', 'section-number': 'large', 'end-page': 'logo', 'cover-image-place': 'right' }),
      'the new keys by shape: a chapter page out of shape, a seventh page, markup in the end text, a cover picture outside the brand\'s folder or not a picture — each refused, the key named');
    // a picture is judged by its bytes: one JPEG (start, frame header, end last) or one PNG, 600 KB at most
    const notJpeg = [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), jpg.subarray(0, jpg.length - 2), Buffer.concat([jpg, Buffer.from('<script>alert(1)</script>')]), Buffer.concat([jpg.subarray(0, 2), Buffer.alloc(200, 0xff)]), Buffer.alloc(COVER_IMAGE_MAX + 1, 0xff)];
    ok(jpegInfo(jpg).width === 96 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(coverImage(jpg).uri) && notJpeg.every(b => { try { coverImage(b); return false; } catch { return true; } }),
      'cover picture: a JPEG is read for its size and carried as a data: URI; markup, a cut file, a JPEG with something after its end, a broken one and an oversized one are refused');
    // the build: each page's colours in :root, its words at 3:1 or black/white; the picture beside a local brand.yaml in the picture table
    const pages = sectionPagesOf({ 'section-pages': '["#163043/#f7baaa/#f7baaa", "#f7baaa/#ffffff"]' });
    ok(pages.length === 2 && pages[0].dark && pages[0].ink === '#f7baaa' && !pages[1].dark && pages[1].ink === '#000000' && !pages[1].inkOk,
      'section-pages: the words keep the charter\'s colour when it reads at 3:1, else take black or white; a page is dark when white reads on it', JSON.stringify(pages));
    const charter = (extra = '') => { const b = jmdLib.withSvgLogo(customBrand(parseBrand(readFileSync(join(cdir, 'charter.yaml'), 'utf8') + extra), 'charter'), readFileSync(join(cdir, 'logo.svg'), 'utf8')); b.logo = 'custom'; b.decorDir = cdir; return b; };
    const keys = '\nsection-pages: ["#163043/#f7baaa/#f7baaa", "#004d2d/#f6f1ee", "#f6f1ee/#163043/#163043"]\nsection-number: large\ncover-image: cover.jpg\ncover-image-place: right\ncover-image-size: 45%\nend-page: logo\nend-text: "Immeuble & Cie · 75000 Paris"\n';
    const deck = '---\nformat: jmd/3\nlayout: slide\ntitle: T\n---\n\n# La couverture\nUne ligne.\n\n---\n---\n::: section\nUn\n:::\n\n---\n---\n## Une page\n- a\n\n---\n---\n::: section\nDeux\n:::\n\n---\nbg: white\n---\n::: section\nÉcrit blanc\n:::\n\n---\n---\n::: section\nTrois\n:::\n\n---\n---\n::: section\nQuatre\n:::\n\n---\nintent: act\n---\n## Merci\nContactez-nous\n';
    const html = buildHtml({ jmd: deck, brand: charter(keys) });
    ok(html.includes('--brand-sec-1-bg:#163043;') && html.includes('--brand-sec-2-ink:#f6f1ee;') && html.includes('--brand-sec-2-mark:transparent;') && html.includes('--brand-cover-image-size:0.45;') && html.includes(`"${BRAND_COVER}":"data:image/jpeg;base64,`) && !html.includes('#163043/#f7baaa'),
      'build: the chapter pages\' colours are custom properties of :root, the picture beside the brand.yaml is in the deck\'s picture table — the page\'s brand says only how many pages and which are dark');
    const file = join(tmp, 'chapters.html'); writeFileSync(file, html);
    const pg = await open('file://' + file); await pg.settle(300);
    const got = JSON.parse(await pg.eval(`(() => { const s = jamesJmd.state.slides, cs = (el, k) => el ? getComputedStyle(el)[k] : null;
      return JSON.stringify(s.map(x => ({ c: x.className, bg: cs(x, 'backgroundColor'), h: cs(x.querySelector('.divider .slide-h1'), 'color'), n: (x.querySelector('.divider-n') || {}).textContent || '',
        mark: x.querySelector('.divider--big-n') ? cs(x.querySelector('.divider--big-n'), 'flexDirection') : '', art: !!x.querySelector('.brand-cover-art img[src^="data:image/jpeg"]'),
        end: !!x.querySelector('.end-mark svg use'), foot: (x.querySelector('.end-text') || {}).textContent || '' }))); })()`));
    await pg.close();
    const rgb = h => 'rgb(' + [1, 3, 5].map(i => parseInt(h.substr(i, 2), 16)).join(', ') + ')';
    const sec = got.filter(x => /brand-section\b/.test(x.c));
    ok(sec.length === 4 && sec.map(x => x.bg).join() === ['#163043', '#004d2d', '#f6f1ee', '#163043'].map(rgb).join() && sec[0].h === rgb('#f7baaa') && sec[1].h === rgb('#f6f1ee') && /brand-section-dark/.test(sec[0].c) && /brand-section-light/.test(sec[2].c) && /brand-section-mark/.test(sec[0].c) && !/brand-section-mark/.test(sec[1].c)
      && sec.map(x => x.n).join() === '01,02,04,05' && sec.every(x => x.mark === 'row') && !/brand-section/.test(got[4].c),
      'section-pages: the chapter pages take the charter\'s in turn — colour, words, mark — numbered large beside their title; a chapter whose slide writes its own bg keeps it', JSON.stringify(sec.map(x => [x.bg, x.h, x.n])));
    ok(got[0].art && got.filter(x => x.art).length === 1 && /brand-cover-image-right/.test(got[0].c),
      'cover-image: the charter\'s picture on the deck\'s first cover only, on its side');
    const last = got[got.length - 1];
    ok(/brand-end/.test(last.c) && /slide--white/.test(last.c) && !/slide--act/.test(last.c) && last.end && last.foot === 'Immeuble & Cie · 75000 Paris',
      'end-page: a deck ending on act ends on a white page, the logo large and the brand\'s end text at its foot — the text as words', JSON.stringify(last));
    const plain = JMD.render(JMD.parse(deck), { brand: loadBrand('ocean') });
    const noAct = JMD.render(JMD.parse(deck.replace('intent: act', 'intent: explain')), { brand: charter(keys) });
    ok(!/brand-section|brand-end|brand-cover-image|divider-n/.test(plain) && !/brand-end/.test(noAct),
      'a brand without the keys draws the very same pages; a last page that neither calls to act nor recaps keeps its own form');
    // the PowerPoint carries them: the chapter page's colour, the cover picture as a picture
    const z = readZip(await jmdLib.pptx(deck, { brand: charter(keys) }));
    ok(/<a:srgbClr val="163043"/i.test(z.text('ppt/slides/slide2.xml') || '') && z.names.some(n => /^ppt\/media\/.*\.(jpe?g|png)$/.test(n)) && /<p:pic>/.test(z.text('ppt/slides/slide1.xml') || ''),
      'PPTX: a chapter page keeps its colour, the cover its picture');
    /* SFIL's ordinary pages and chapter pages (Nicolas, 2026-11-19): a grey band across the foot with the logo at its left and none at
       the top; the chapter's mark an arrow, its logo at the bottom left, white on the dark pages, no band nor rule there */
    {
      const foot = keys + 'footer-band: fill\nfooter-band-color: "#f6f1ee"\nlogo-place: foot\nlogo-size: 6%\nsection-mark: arrow\n';
      ok(refused('footer-band', ['solid']) && refused('logo-place', ['bottom']) && refused('section-mark', ['triangle']) && refused('footer-band-color', ['grey', '#f6f1e']),
        'brand: footer-band fill, logo-place foot and section-mark arrow by name only; the band\'s colour a #hex');
      const html2 = buildHtml({ jmd: deck, brand: charter(foot) });
      ok(html2.includes('--brand-band-bg:#f6f1ee;') && /--brand-band-ink:#[0-9a-f]{6};/.test(html2), 'build: the band\'s colour and the words that read on it are custom properties of :root');
      const f2 = join(tmp, 'foot.html'); writeFileSync(f2, html2);
      const pg2 = await open('file://' + f2); await pg2.settle(300);
      const g = JSON.parse(await pg2.eval(`(() => { const s = jamesJmd.state.slides, r = el => el && el.getBoundingClientRect(), H = s[0].getBoundingClientRect().height;
        return JSON.stringify(s.map(x => { const band = x.querySelector('.slide-band'), logo = x.querySelector('.lockup svg'), bs = band && getComputedStyle(band), lb = r(logo), sb = r(x), bb = r(band);
          return { c: x.className, band: bs ? bs.display !== 'none' && bs.backgroundColor : null, rule: bs ? bs.borderTopWidth : null, logoBottom: lb && sb ? (lb.top - sb.top) / sb.height : null,
            inBand: lb && bb ? lb.top >= bb.top - 1 && lb.bottom <= bb.bottom + 1 : null, filter: logo ? getComputedStyle(logo).filter : '', clip: getComputedStyle(x.querySelector('.divider--big-n') || x, ':before').clipPath }; })); })()`));
      await pg2.close();
      const page = g.find(x => !/brand-section|slide--cover|brand-end/.test(x.c) && /brand-band-fill/.test(x.c)), secs = g.filter(x => /brand-section\b/.test(x.c));
      ok(page && page.band === 'rgb(246, 241, 238)' && page.rule === '0px' && page.inBand === true && page.logoBottom > 0.9 && /brand-logo-foot/.test(page.c),
        'footer-band: fill — the ordinary page wears a grey band across its foot, no rule, the logo inside it at the bottom left and none at the top', JSON.stringify(page));
      ok(secs.length === 4 && secs.every(x => x.band === 'rgba(0, 0, 0, 0)' && x.rule === '0px' && x.logoBottom > 0.9 && (/brand-section-mark/.test(x.c) ? /polygon/.test(x.clip) : x.clip === 'none')) && /invert/.test(secs[0].filter) && !/invert/.test(secs[2].filter)
        && g[0].band === false && g[g.length - 1].band === false,
        'chapter pages: the mark is the arrow (a page without a mark has none), the logo at the bottom left (all white on a dark page, as drawn on a light one), no band nor rule; the cover and the end page carry no band', JSON.stringify(secs.map(x => [x.band, x.clip, x.filter])));
    }
    /* Reading them from a PowerPoint (a fictional public lender's model, the shape of the one a customer sent on 2026-11-18): its
       dark 2 is black and its night blue is accent 1 and dark 1; its first slide lays a photograph on its right half; its chapter
       layouts are pages of one colour, each title in a colour of its own, a small square before a large « 01 »; its « Conclusion »
       layout has the logo large in the middle and the address below; its footer is the template's « Titre de la présentation ». */
    if (existsSync(join(root, 'lib/brand-from-pptx.mjs'))) {
      const { proposeBrand } = await import('../lib/brand-from-pptx.mjs');
      const { writeZip } = await import('./zip.mjs');
      const A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"', P = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" ${A} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
      const R = (...t) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${t.map(([id, type, target]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`).join('')}</Relationships>`;
      const xf = (x, y, w, h) => `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>`;
      const fill = c => `<a:solidFill><a:schemeClr val="${c}"/></a:solidFill>`;
      const ph = (type, text, at, extra = '', idx = '') => `<p:sp><p:nvSpPr><p:cNvPr id="3" name="${type}"/><p:cNvSpPr/><p:nvPr><p:ph type="${type}"${idx}/></p:nvPr></p:nvSpPr><p:spPr>${at || ''}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle>${extra}</a:lstStyle><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
      const pic = (rid, at) => `<p:pic><p:nvPicPr><p:cNvPr id="8" name="Image"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/><a:stretch/></p:blipFill><p:spPr>${at}</p:spPr></p:pic>`;
      /* SFIL's chapter mark (2026-11-19): an arrow pointing at the title — four corners, the right edge whole, the left a narrow tip */
      const arrow = '<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/><a:pathLst><a:path w="417739" h="302656"><a:moveTo><a:pt x="417739" y="0"/></a:moveTo><a:lnTo><a:pt x="417739" y="302656"/></a:lnTo><a:lnTo><a:pt x="0" y="177744"/></a:lnTo><a:lnTo><a:pt x="0" y="127779"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>';
      const chapter = (name, bg, ink, mark, geom = '') => `<p:sldLayout ${P}><p:cSld name="${name}"><p:bg><p:bgPr>${fill(bg)}</p:bgPr></p:bg><p:spTree>`
        + ph('title', 'Titre de la section', xf(2200275, 3025001, 9737726, 553998), `<a:lvl1pPr><a:defRPr sz="4000" b="1">${fill(ink)}</a:defRPr></a:lvl1pPr>`)
        + ph('body', '01', xf(1100049, 2958531, 692497, 747897), `<a:lvl1pPr><a:defRPr sz="5400">${fill(ink)}</a:defRPr></a:lvl1pPr>`, ' idx="13"')
        + `<p:sp><p:nvSpPr><p:cNvPr id="5" name="Carré"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="25"/></p:nvPr></p:nvSpPr><p:spPr>${xf(269965, 3063029, 659676, 477942)}${geom}${fill(mark)}</p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t> </a:t></a:r></a:p></p:txBody></p:sp>`
        + '</p:spTree></p:cSld></p:sldLayout>';
      const logoPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
      const lender = proposeBrand(writeZip({
        'ppt/presentation.xml': `<p:presentation ${P}><p:sldMasterIdLst><p:sldMasterId id="1" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
        'ppt/_rels/presentation.xml.rels': R(['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'slide', 'slides/slide1.xml'], ['rId3', 'slide', 'slides/slide2.xml']),
        'ppt/theme/theme1.xml': `<a:theme ${A} name="t"><a:themeElements><a:clrScheme name="x"><a:dk1><a:srgbClr val="1B3550"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="000000"/></a:dk2><a:lt2><a:srgbClr val="F4EFEC"/></a:lt2>${['1B3550', '0B5A3A', 'F2B8A6', 'CCD0D3', 'CCDCD6', 'FAE5DD'].map((c, i) => `<a:accent${i + 1}><a:srgbClr val="${c}"/></a:accent${i + 1}>`).join('')}</a:clrScheme><a:fontScheme name="f"><a:majorFont><a:latin typeface="Arial"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`,
        'ppt/slideMasters/slideMaster1.xml': `<p:sldMaster ${P}><p:cSld><p:spTree>${ph('title', 'Modifiez le style du titre')}${ph('ftr', 'Titre de la présentation')}</p:spTree></p:cSld><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr>${fill('tx1')}</a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800">${fill('tx1')}</a:defRPr></a:lvl1pPr></p:bodyStyle></p:txStyles></p:sldMaster>`,
        'ppt/slideMasters/_rels/slideMaster1.xml.rels': R(['rId1', 'theme', '../theme/theme1.xml']),
        'ppt/slideLayouts/slideLayout1.xml': `<p:sldLayout ${P} type="title"><p:cSld name="Titre"><p:spTree>${pic('rId2', xf(254000, 254000, 1100000, 1234000))}${ph('ctrTitle', 'Titre de la présentation', xf(254000, 3088323, 6087836, 2387600))}</p:spTree></p:cSld></p:sldLayout>`,
        'ppt/slideLayouts/_rels/slideLayout1.xml.rels': R(['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml'], ['rId2', 'image', '../media/logo.png']),
        'ppt/slideLayouts/slideLayout2.xml': chapter('Titre de section_Bleu', 'accent1', 'accent3', 'accent3', arrow),
        'ppt/slideLayouts/slideLayout3.xml': chapter('Titre de section_Vert', 'accent2', 'bg2', 'bg2'),
        'ppt/slideLayouts/slideLayout4.xml': `<p:sldLayout ${P}><p:cSld name="Conclusion_Blanc"><p:spTree>${pic('rId2', xf(4000000, 1300000, 4192000, 2600000))}<p:sp><p:nvSpPr><p:cNvPr id="4" name="Adresse"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xf(5077933, 5617277, 2036135, 859723)}</p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>Immeuble Exemple</a:t></a:r><a:br/><a:r><a:t>1 rue de l'Exemple</a:t></a:r></a:p><a:p><a:r><a:t>75000 Paris</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sldLayout>`,
        'ppt/slideLayouts/_rels/slideLayout4.xml.rels': R(['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml'], ['rId2', 'image', '../media/logo.png']),
        'ppt/slides/slide1.xml': `<p:sld ${P}><p:cSld><p:spTree>${pic('rId2', xf(6677313, 1270000, 5514687, 4549503))}${ph('ctrTitle', 'Titre de la présentation sur deux lignes')}</p:spTree></p:cSld></p:sld>`,
        'ppt/slides/_rels/slide1.xml.rels': R(['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'image', '../media/photo.jpeg']),
        /* the ordinary page (2026-11-19): a grey band of 40 pt across the foot, the logo small at its left, nothing at the top */
        'ppt/slideLayouts/slideLayout5.xml': `<p:sldLayout ${P}><p:cSld name="Titre et contenu"><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="9" name="Rectangle"/><p:cNvSpPr/><p:nvPr userDrawn="1"/></p:nvSpPr><p:spPr>${xf(0, 6350000, 12192000, 508000)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="F6F1EE"/></a:solidFill></p:spPr></p:sp>${ph('title', 'Titre principal', xf(254000, 254000, 11684000, 431800))}${pic('rId2', xf(190500, 6388100, 609600, 431800))}</p:spTree></p:cSld></p:sldLayout>`,
        'ppt/slideLayouts/_rels/slideLayout5.xml.rels': R(['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml'], ['rId2', 'image', '../media/logo.png']),
        'ppt/slides/slide2.xml': `<p:sld ${P}><p:cSld><p:spTree>${ph('title', 'Une page')}</p:spTree></p:cSld></p:sld>`,
        'ppt/slides/_rels/slide2.xml.rels': R(['rId1', 'slideLayout', '../slideLayouts/slideLayout5.xml']),
        'ppt/media/photo.jpeg': jpg, 'ppt/media/logo.png': logoPng,
      }, { paths: true }), { fonts: ['Arial'] });
      const val = k => (lender.found.find(f => f.key === k) || {}).value;
      ok(val('primary') === '#1b3550' && val('accent') === '#0b5a3a' && val('highlight') === '#f2b8a6' && !val('footer') && !/Titre de la présentation/.test(lender.spec),
        'PowerPoint → brand: a theme whose dark 2 is black takes its accent 1 as the main colour, its green as the accent, its light warm pink as the highlight; « Titre de la présentation » is the template\'s prompt, not a footer', lender.spec);
      ok(JSON.stringify(val('section-pages')) === JSON.stringify(['#1b3550/#f2b8a6/#f2b8a6', '#0b5a3a/#f4efec/#f4efec']) && val('section-number') === 'large' && /section-pages: \["#1b3550\/#f2b8a6\/#f2b8a6", "#0b5a3a\/#f4efec\/#f4efec"\]/.test(lender.spec) && sectionPages(/^section-pages: (.*)$/m.exec(lender.spec)[1]).length === 2,
        'PowerPoint → brand: each chapter layout\'s page colour, title colour and square become a chapter page, in order, and the large « 01 » beside the title says section-number: large — written as the brand reads it', JSON.stringify(val('section-pages')));
      ok(val('cover-image') === 'cover.jpg' && val('cover-image-place') === 'right' && val('cover-image-size') === '45%' && lender.cover && lender.cover.bytes.equals(jpg),
        'PowerPoint → brand: the photograph on the first slide becomes the cover picture, on the right, at its 45% of the width — its bytes handed over as they are, the logo not taken for it');
      ok(val('end-page') === 'logo' && val('end-text') === 'Immeuble Exemple · 1 rue de l\'Exemple · 75000 Paris' && !/Conclusion/.test(lender.missing.map(m => m.en).join(' ')),
        'PowerPoint → brand: the « Conclusion » layout gives the end page — its logo large in the middle, its address line by line under it', val('end-text'));
      ok(val('footer-band') === 'fill' && val('footer-band-color') === '#f6f1ee' && lender.found.filter(f => f.key === 'footer-band').length === 1 && val('logo-place') === 'foot' && val('logo-size') === '6%' && val('section-mark') === 'arrow'
        && /^footer-band: fill$/m.test(lender.spec) && /^footer-band-color: "#f6f1ee"$/m.test(lender.spec) && /^logo-place: foot$/m.test(lender.spec) && /^section-mark: arrow$/m.test(lender.spec) && validateBrand(parseBrand(lender.spec.replace(/^logo:.*$/m, ''))),
        'PowerPoint → brand: the grey rectangle across the foot of the ordinary layout is a band of colour, the small picture at its left is the logo at the foot, and the chapter\'s four-cornered tip an arrow (SFIL, Nicolas 2026-11-19)', lender.spec);
    }
  }

  console.log('\n10d. The typeface catalogue (#83): open-licence faces a brand names, carried by the deck');
  {
    const F = await import('./fonts.mjs'), { buildHtml, contentSecurityPolicy } = await import('./build.mjs');
    const cat = F.catalogue(), cdir = join(root, 'themes/brands/fonts/catalogue');
    let bytes = 0; const broken = [];
    for (const f of cat) {
      const lic = existsSync(join(cdir, f.id, 'LICENSE')) ? readFileSync(join(cdir, f.id, 'LICENSE'), 'utf8') : '';
      if (!/SIL Open Font License|Apache License/.test(lic) || !['OFL-1.1', 'Apache-2.0'].includes(f.licence)) broken.push(f.id + ': licence');
      if (!/^npm:@fontsource\/[a-z0-9-]+@\d+\.\d+\.\d+$/.test(f.source) || !/^sha512-/.test(f.integrity)) broken.push(f.id + ': source not pinned');
      if (!F.FONT_GROUPS.includes(f.group) || !['Arial', 'Georgia', 'Courier New'].includes(f.office) || !f.sample || !/^[MLQCZ0-9 .-]+$/.test(f.sample.d)) broken.push(f.id + ': group, office face or sample');
      if (!f.files.some(x => x.subset === 'latin') || !f.files.some(x => x.subset === 'latin-ext')) broken.push(f.id + ': subsets');
      for (const x of f.files) {
        const p = join(cdir, f.id, x.file), b = existsSync(p) ? readFileSync(p) : Buffer.alloc(0); bytes += b.length;
        if (b.subarray(0, 4).toString('latin1') !== 'wOF2' || createHash('sha256').update(b).digest('hex') !== x.sha256) broken.push(x.file + ': not the file the manifest names');
        if (!/^[\w.-]+\.woff2$/.test(x.file) || !/^\d{3} \d{3}$/.test(x.weight) || !/^U\+[0-9A-F?,U+-]+$/i.test(x.range)) broken.push(x.file + ': shape');
      }
    }
    ok(cat.length >= 20 && cat.length <= 30 && !broken.length && F.FONT_GROUPS.every(g => cat.some(f => f.group === g)),
      `the catalogue: ${cat.length} faces in four groups, each with its licence text, a pinned source, and every file the very bytes its sha256 names (${(bytes / 1048576).toFixed(2)} MB)`, broken.slice(0, 8).join(' · '));
    const deckOf = brand => buildHtml({ jmd: '---\nformat: jmd/1\nlayout: slide\ntitle: T\n---\n# Title\n', brand });
    const families = h => [...new Set([...h.matchAll(/@font-face\{font-family:'([^']+)'/g)].map(m => m[1]))];
    const bad = [];
    for (const f of cat) {
      let h = ''; try { h = deckOf(`primary: "#123456"\nfont-display: ${f.family}\nfont-body: ${f.family}\n`); } catch (e) { bad.push(f.family + ': ' + e.message); continue; }
      const fam = families(h);
      if (fam.length !== 1 || fam[0] !== f.family || (h.match(/@font-face\{/g) || []).length !== f.files.length || !h.includes(`--brand-font-display:"${f.family}"`)) bad.push(f.family + ': ' + fam.join(','));
    }
    ok(!bad.length, 'every face validates as a brand\'s typeface, and a deck in it carries that face — each of its files — and no other', bad.slice(0, 5).join(' · '));
    const two = deckOf('primary: "#123456"\nfont-display: playfair display\nfont-body: "Inter"\n');
    ok(families(two).sort().join() === 'Inter,Playfair Display' && two.includes('--brand-font-display:"Playfair Display"') && !/url\((?!data:font\/woff2;base64,)/.test(two.match(/@font-face[^}]*\}/g).join(''))
      && two.includes(contentSecurityPolicy('x').replace(/'sha256-x'/, '').split('; ').find(d => d.startsWith('font-src'))),
      'a title face and a text face: both carried, named in any case, as data URIs alone — the deck\'s policy is unchanged (font-src data:)');
    const unknown = deckOf('primary: "#123456"\nfont-display: Comic Neue\n');
    ok(families(unknown).length === 0 && unknown.includes('--brand-font-display:"Comic Neue"'), 'a face out of the catalogue embeds nothing: it shows only where it happens to be installed');
    ok(F.officeFor({ 'font-display': 'Lora' }) === 'Georgia' && F.officeFor({ 'font-display': 'JetBrains Mono' }) === 'Courier New' && F.officeFor({ 'font-display': 'Inter' }) === 'Arial' && F.officeFor({ 'font-display': 'Georgia' }) === null,
      'a PowerPoint names, for a catalogue face, a face every office suite has: Georgia for a serif, Courier New for a mono, Arial otherwise');
    writeFileSync(join(root, 'build/catalogue-lora.html'), deckOf('primary: "#123456"\nfont-display: Lora\nfont-body: Lora\n'));
    const lp = await open('file://' + join(root, 'build/catalogue-lora.html'));
    await lp.eval('Promise.all([document.fonts.load(\'400 20px "Lora"\', "Aé"), document.fonts.load(\'700 20px "Lora"\', "Aé")]).then(() => true)');
    ok(await lp.eval('document.fonts.check(\'400 20px "Lora"\') && document.fonts.check(\'700 20px "Lora"\') && [...document.fonts].some(f => f.family.replace(/"/g, "") === "Lora" && f.status === "loaded")'),
      'opened in Chrome, the deck in Lora has Lora loaded — from inside the file, Regular and Bold');
    await lp.close();
  }

  console.log('\n12. Security: the deck is data, never code (spec/security.md §1–§2)');
  {
    const { buildHtml, resolveAssets, contentSecurityPolicy } = await import('../tools/build.mjs');
    const { sanitizeSvg, cssStr, validateBrand } = await import('../tools/safe.mjs');
    const jmdLib = await import('../lib/jmd.mjs');
    // a deck folder with an image inside, a secret outside, a symlink pointing out, and a text file inside
    const sec = join(tmp, 'sec'), deckDir = join(sec, 'deck'); mkdirSync(join(deckDir, 'img'), { recursive: true });
    writeFileSync(join(deckDir, 'img/ok.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><rect width="2" height="2"/></svg>');
    writeFileSync(join(sec, 'secret.png'), 'SECRET-BYTES-OUTSIDE'); writeFileSync(join(deckDir, 'notes.txt'), 'not an image');
    symlinkSync(join(sec, 'secret.png'), join(deckDir, 'link.png'));
    // every text channel tries an injection; the paths try to leave the folder
    const adversarial = ['---', 'format: jmd/1', 'title: T <img src=x onerror=alert(1)>', `brand: ${ANY_BRAND}`, '---',
      '---', 'intent: hook', 'notes: <script>alert("notes")</script> and <b>bold</b>', 'section: </section><script>alert(2)</script>', '---',
      '# Title </section><script>alert(3)</script>', 'Lead with <svg onload=alert(4)> and [js](javascript:alert(5)) and [data](data:text/html,<script>alert(6)</script>){.cta}',
      '', '---', 'bg: white', '---', '## Slide {.x" onmouseover="alert(7)}', '![alt" onerror="alert(8)](../secret.png)', '![img](link.png)', '![txt](notes.txt)', '![ok](img/ok.svg)',
      '::: cards {.y" onclick="alert(9)}', '- <iframe src=javascript:alert(10)> | "><script>alert(11)</script>', '- `<script>alert(12)</script>` | **<b onmouseover=alert(13)>x</b>**', ':::',
      '', '---', 'bg: wash', '---', '## Table', '| a | b |', '|---|---|', '| <script>alert(14)</script> | </script><script>alert(15)</script> |',
      '', '---', 'bg: indigo', '---', '## Statement', '::: statement', 'One sentence </style><script>alert(16)</script>', '— <a href="javascript:alert(17)">who</a>', ':::', ''].join('\n');
    // a brand that tries every field
    const badBrand = (k, v) => { try { loadBrand(`primary: "#112233"\n${k}: ${v}`); return null; } catch (e) { return e.message; } };
    try { buildHtml({ jmd: adversarial, name: 'nofont.jmd', brand: 'primary: "#112233"\nfonts: fonts/private/nope.css', dir: deckDir }); ok(false, 'brand: a fonts file that is not there is a build error'); }
    catch (e) { ok(/brand fonts/.test(e.message) && /fontpack/.test(e.message), 'brand: a fonts file that is not there is a build error, not a silent fallback (the message says what to do)', e.message); }
    const fontAttack = 'x"; } </style><script>alert(1)</script><style>';
    ok((badBrand('font-display', fontAttack) || '').includes('font-display'), 'brand: a font name carrying </style><script> is refused, the field named (confirmed hole, closed)');
    ok((badBrand('accent', '"#123456; } </style>"') || '').includes('accent'), 'brand: a color carrying `;` is refused');
    /* A colour written bare (`ink: #000000`) was read as a comment and dropped in silence (Nicolas, 2026-11-12); colours as people
       write them are read as `#rrggbb`. What is read must still be a colour: the parse keeps a bare `#…` value whole, so what is
       not a colour reaches the shape check and is refused naming the field — never cut to a colour, never dropped. */
    const { normalColor } = await import('../tools/safe.mjs'), { customBrand, parseBrand } = await import('../tools/build.mjs');
    const bare = customBrand(parseBrand('name: T\nprimary: "#000091"\nink: #000000\naccent: #E1000F  # the red\nhighlight: #fd0\nsecondary: 000091'), 'x');
    ok(bare.ink === '#000000' && bare.accent === '#e1000f' && bare.highlight === '#ffdd00' && bare.secondary === '#000091' && (await jmdLib.resolveBrand('name: T\nprimary: "#000091"\nink: #000000')).ink === '#000000',
      'brand: an unquoted #hex is the colour, not a comment; a comment after it still goes; no #, capitals and three digits are read as #rrggbb', JSON.stringify([bare.ink, bare.accent, bare.highlight, bare.secondary]));
    const nested = parseBrand('primary: "#123456"\ndecor:\n  own:\n    svg: corner.svg  # beside\n    tint: accent\nimages:\n  pic: https://a.example/img/  # bank\nname: After');
    ok(nested.decor.own.svg === 'corner.svg' && nested.decor.own.tint === 'accent' && nested.images.pic === 'https://a.example/img/' && nested.name === 'After', 'brand: the decor and images blocks read as before, their comments stripped', JSON.stringify(nested));
    const colourAttacks = ['#000091;}body{', '#000091;}body{display:none}', '"#000091;}body{"', '#fff</style><script>alert(1)</script>', '000091;}', '#00009', 'fed', '"#0000911"', 'url(#a)', '#E1000Fz'];
    const colourRefused = colourAttacks.filter(v => (badBrand('ink', v) || '').startsWith('brand ink:'));
    const primaryAttack = (() => { try { loadBrand('primary: #000091;}body{'); return ''; } catch (e) { return e.message; } })();
    ok(colourRefused.length === colourAttacks.length && /primary/.test(primaryAttack),
      'brand: a bare colour carrying CSS (`primary: #000091;}body{`), markup, a typo or a word is refused, the field named — the tolerance reads a colour, nothing else', colourAttacks.filter(v => !colourRefused.includes(v)).join(' '));
    ok(['#ABC', 'abcdef', '#AbCdEf'].map(normalColor).join() === '#aabbcc,#abcdef,#abcdef' && normalColor('abc') === 'abc' && normalColor('#abcd') === '#abcd' && normalColor(' #ABCDEF;}') === ' #ABCDEF;}',
      'a colour as people write it → #rrggbb in lower case; three letters without # stay a word, and anything else is left for the shape check to refuse');
    const builtC = buildHtml({ jmd: fixed, brand: 'primary: 000091\nink: #000000\naccent: #E1000F' });
    ok(/--brand-primary:\s*#000091/.test(builtC) && !/#E1000F|:\s*000091/.test(builtC), 'and the colours read so reach the deck as #rrggbb', (/--brand-primary:[^;]*/.exec(builtC) || [''])[0]);
    ok((badBrand('type-scale', '"1</style>"') || '').includes('type-scale') && (badBrand('watermark', 'evil') || '').includes('watermark') && (badBrand('motion', 'x') || '').includes('motion'), 'brand: scale and enum fields are validated by shape');
    ok((badBrand('fonts', '../../../../etc/passwd') || '').includes('fonts') && badBrand('fonts', 'fonts/system.css') === null, 'brand: fonts must be a fonts/….css of the brands folder, nowhere else on the disk');
    /* `brand` was the last channel through which a caller's words reached the server's disk (confirmed hole, closed). `dir`
       has been confined under a scratch folder for the call since §2, but a brand naming a `.yaml` path went straight to
       readFileSync: on the hosted server that read any .yaml of the machine, quoted one of its lines back verbatim through
       the shape error that refused it, and — a file that is there failing differently from one that is not — told a caller
       which paths exist. Locally a path must keep working: `--brand=./ours.yaml` is the point of the flag. So the assertion
       is in two halves, and the second one is that hosted the answer is the *same sentence* either way: no oracle left. */
    const { setBrandPaths } = await import('../tools/build.mjs');
    const outside = join(tmp, 'outside-brand.yaml'), leaky = join(tmp, 'leaky-brand.yaml'), absent = join(tmp, 'no-such-brand.yaml');
    writeFileSync(outside, 'name: Read from outside the tree\nprimary: "#ff0000"\n');
    writeFileSync(leaky, 'accent: A-LINE-OF-A-FILE-NOBODY-ASKED-FOR\nprimary: "#00ff00"\n');
    ok(loadBrand(outside).name === 'Read from outside the tree', 'locally a brand may be a .yaml anywhere: the disk belongs to whoever typed the command');
    setBrandPaths(false); // what mcp/tools.mjs setHosted(true) does
    const hostedSays = p => { try { loadBrand(p); return '(read it)'; } catch (e) { return e.message; } };
    const there = hostedSays(outside), lineOf = hostedSays(leaky), notThere = hostedSays(absent);
    setBrandPaths(true);
    ok(/a path is not a brand/.test(there) && /a path is not a brand/.test(lineOf) && there === notThere && lineOf === notThere,
      'hosted a path is not a brand at all, and the refusal is one sentence whether the file is there or not: no file read, no line of it quoted back, no way to learn which paths exist', JSON.stringify([there.slice(0, 40), notThere === there]));
    ok(!lineOf.includes('A-LINE-OF-A-FILE-NOBODY-ASKED-FOR') && loadBrand('mono').id === 'mono' && loadBrand('primary: "#112233"').id === 'custom',
      'and what still works is what a caller is meant to name: an id, or the YAML itself', lineOf.slice(0, 60));
    /* A name that is not a `.yaml` was taken for an id and joined onto themes/brands as it came — `../../x` walked out of the
       folder and read x.yaml wherever it was, hosted too, since setBrandPaths only stopped names ending in `.yaml` (confirmed
       hole, closed: reproduced here first). An id is `[a-z0-9-]`, nothing else; every other shape gets the one sentence, in
       both modes, from every door: loadBrand, resolveBrand, buildHtml on a deck's `brand:` line, the CLI's --brand. */
    const { mkdirSync: mkd, rmSync: rmd } = await import('node:fs');
    const walkDir = join(root, 'build/brand-walk'); mkd(walkDir, { recursive: true });
    writeFileSync(join(walkDir, 'outside.yaml'), 'name: READ-FROM-DISK\nprimary: "#010203"\n');
    const walk = '../../build/brand-walk/outside', jl = await import('../lib/jmd.mjs');
    const shapes = [walk, '..\\..\\build\\brand-walk\\outside', '%2e%2e/%2e%2e/build/brand-walk/outside', join(walkDir, 'outside'), './outside', '.hidden', 'ocean/../ocean', 'ocean\0', 'marks/dot', 'legacy/jamespot-2025', 'a b'];
    const says = async (f, mode) => { setBrandPaths(mode); try { const b = await f(); return '(read it: ' + (b && (b.primary || b.length)) + ')'; } catch (e) { return e.message; } finally { setBrandPaths(true); } };
    const refusals = [];
    for (const mode of [true, false]) for (const sh of shapes) {
      refusals.push(await says(() => loadBrand(sh), mode), await says(() => jl.resolveBrand(sh), mode));
      if (sh.includes('\0')) continue; // a deck's line carries no NUL to test
      refusals.push(await says(() => jl.resolveBrand(null, `---\nformat: jmd/3\nbrand: ${sh}\n---\n# T\n`), mode), await says(() => buildHtml({ jmd: `---\nformat: jmd/3\nbrand: ${sh}\n---\n# T\n` }), mode));
    }
    const notAPath = refusals.every(r => r === refusals[0]) && /a path is not a brand/.test(refusals[0]) && !refusals.some(r => /READ-FROM-DISK|010203|read it/.test(r));
    ok(notAPath, 'adversarial: a brand that looks like a path (`../`, `\\`, `%2e`, absolute, a leading dot, NUL, a sub-folder) never reaches the disk — one refusal, local or hosted, as an argument or a deck\'s `brand:` line', JSON.stringify([...new Set(refusals)]).slice(0, 300));
    let cliSays = ''; try { execSync(`node bin/jmd.mjs build decks/samples/four-blocks.jmd -o ${join(tmp, 'walk.html')} --brand ${walk}`, { cwd: root, stdio: 'pipe' }); cliSays = '(built)'; } catch (e) { cliSays = e.stderr.toString(); }
    ok(/a path is not a brand/.test(cliSays) && !existsSync(join(tmp, 'walk.html')), 'adversarial: the CLI\'s --brand refuses a path that is not a .yaml, same sentence', cliSays.slice(0, 160));
    ok(loadBrand('Ocean').id === 'ocean' && (!HOUSE || loadBrand('jamespot-basic').id === 'jamespot') && loadBrand(join(walkDir, 'outside.yaml')).name === 'READ-FROM-DISK', // the house brand is not in the public tree
      'and the ids (any case, the old aliases) still resolve, and locally a .yaml path still does');
    rmd(walkDir, { recursive: true, force: true });
    ok(!/["<>{};]/.test(cssStr(fontAttack)) && cssStr('Helvetica Neue') === 'Helvetica Neue', 'interpolation escapes CSS anyway: nothing can close a string, a rule or the <style>');
    const built0 = buildHtml({ jmd: adversarial, name: 'x"><script>alert(0)</script>.jmd', brand: 'name: "Acme */</style><script>alert(0)</script>"\nprimary: "#112233"', dir: deckDir });
    ok(!built0.includes('<script>alert(0)') && built0.includes('data-name="x&quot;&gt;&lt;script&gt;'), 'the deck name and the brand name are escaped where they land (attribute, CSS comment)');
    ok(!buildHtml({ jmd: fixed, brand: 'name: "**//"\nprimary: "#112233"' }).includes('/* brand : */'), 'brand name: no `*` nor `/` survives in the CSS comment (a `**//` cannot assemble a closer)');
    ok(validateBrand({ primary: '#000', 'font-display': 'Söhne' }) && validateBrand({ primary: '#000', 'font-body': '游ゴシック' }), 'brand: font names in any script are accepted');
    let svgErr = ''; try { buildHtml({ jmd: fixed, brand: 'primary: "#000"\nlogo: logo.svg' }); } catch (e) { svgErr = e.message; }
    ok(svgErr.includes('logo.svg') && svgErr.includes('brand.yaml URL'), 'a local brand naming an SVG logo without a URL to fetch it from is an error, not silently the Jamespot mark');
    // a real-world logo (Illustrator export): class rules in a <style>, root attributes, a prolog — keeps its colors, warns about nothing
    const aiLogo = '<?xml version="1.0" encoding="utf-8"?><!-- Generator: Adobe Illustrator --><svg version="1.1" id="Calque_1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" x="0px" y="0px" viewBox="0 0 10 10" style="enable-background:new 0 0 10 10;" xml:space="preserve"><style type="text/css">.st0{fill:#E30613;} .st1{fill:#1D1D1B;stroke:#FFFFFF;stroke-width:0.5;}</style><rect class="st0" width="5" height="5"/><path class="st1" d="M5 5h5v5z"/></svg>';
    const ai = sanitizeSvg(aiLogo);
    ok(ai.dropped.length === 0 && ai.symbol.includes('<rect class="st0" width="5" height="5" style="fill:#E30613"/>') && ai.symbol.includes('style="fill:#1D1D1B;stroke:#FFFFFF;stroke-width:0.5"') && !ai.symbol.includes('<style'), 'an Illustrator logo keeps its colors (class rules inlined, the <style> itself never reaches the page) and triggers no warning', ai.symbol + ' ' + ai.dropped.join(','));
    const badStyle = sanitizeSvg('<svg viewBox="0 0 1 1"><style>#hud{display:none} .a{fill:url(https://x/y)} .b{fill:#123;background:url(https://t)}</style><rect class="a b" width="1" height="1"/></svg>');
    ok(badStyle.symbol.includes('style="fill:#123"') && !/hud|https|background/.test(badStyle.symbol) && badStyle.dropped.includes('style rules'), 'logo <style>: selectors by id, url(http) and non-paint properties are dropped, counted once');
    const voidTag = sanitizeSvg('<svg viewBox="0 0 1 1"><foreignObject><div>x<br>y<img src="x"></div></foreignObject><rect width="1" height="1"/></svg>');
    ok(voidTag.symbol.includes('<rect width="1" height="1"/>') && !voidTag.symbol.includes('div'), 'HTML void tags inside a dropped <foreignObject> do not swallow the shapes after it');
    const httpImg = resolveAssets('---\nformat: jmd/1\n---\n## x\n![a](http://example.com/p.png)\n![b](https://example.com/p.png)\n', deckDir);
    ok(!('http://example.com/p.png' in httpImg.assets) && !('https://example.com/p.png' in httpImg.assets) && !httpImg.missing.length, 'resolveAssets leaves URL images to the network door (tools/images.mjs): neither embedded from disk nor kept live');
    // the hostile logo: eight vectors
    const evilSvg = '<?xml version="1.0"?><!DOCTYPE svg><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10" onload=\'alert(1)\'><script>alert(2)</script><style>rect{fill:url(https://x/y)}</style><foreignObject><body onload=alert(3)></body></foreignObject><image href="https://x/p.png"/><set attributeName="onmouseover" to="alert(4)"/><animate attributeName="x"/><defs><linearGradient id="g"><stop offset="0" stop-color="#123"/></linearGradient></defs><g id="stage" OnClick="alert(5)"><rect width="10" height="10" fill="url(#g)"/><use xlink:href="#stage"/><use href="https://evil/x.svg#a"/><circle r="1" fill="url(https://evil/p)"/><path d="M0 0h10" fill="javascript:alert(7)"/></g></svg>';
    const { symbol, dropped } = sanitizeSvg(evilSvg);
    ok(!/script|style|foreignobject|image|<set|animate|on\w+=|https?:|javascript:/i.test(symbol) && symbol.includes('<rect width="10" height="10" fill="url(#lg-g)"/>') && symbol.includes('<linearGradient id="lg-g">'), 'logo SVG: parsed and rebuilt — shapes, paint and gradients kept, the eight vectors gone, ids prefixed', symbol);
    ok(dropped.includes('<script>') && dropped.includes('onload') && dropped.includes('onclick') && dropped.includes('<foreignobject>') && dropped.length >= 10, 'logo SVG: what was removed is counted for the jmd_brand warning (' + dropped.length + ')');
    ok(!symbol.includes('id="stage"') && sanitizeSvg('<svg viewBox="0 0 1 1"><g id="hud"/></svg>').symbol.includes('id="lg-hud"'), 'logo SVG: an id can never shadow a runtime id');
    // assets: real path under the real folder, images only
    const ra = resolveAssets(adversarial, deckDir);
    ok(Object.keys(ra.assets).length === 1 && ra.assets['img/ok.svg'].startsWith('data:image/svg+xml;base64,'), 'assets: only the image inside the folder is embedded');
    ok(ra.refused['../secret.png'] === 'outside the deck folder' && ra.refused['link.png'] === 'outside the deck folder' && ra.refused['notes.txt'].startsWith('not an image'), 'assets: `../`, a symlink pointing out, and a non-image are refused with their reason (confirmed hole, closed)', JSON.stringify(ra.refused));
    ok(resolveAssets('---\nformat: jmd/1\n---\n## x\n![e](etc/hosts)\n![p](etc/passwd.png)\n', '/').assets['etc/hosts'] === undefined && !JSON.stringify(resolveAssets(adversarial, sec).assets).includes('SECRET'), 'assets: dir "/" embeds nothing that is not an image, and the parent folder does not leak the secret through the symlink either');
    const lintOut = jmdLib.lint(adversarial, { dir: deckDir });
    ok(lintOut.findings.filter(f => f.rule === 'missing-asset').length === 3 && lintOut.findings.some(f => f.rule === 'missing-asset' && f.message.startsWith('outside the deck folder: ../secret.png')), 'lint: each refused asset is a missing-asset error saying why');
    ok(lintOut.findings.some(f => f.rule === 'literal-markup' && f.level === 'info' && f.slide === 1 && f.message.includes('</section>')) && lintOut.findings.filter(f => f.rule === 'literal-markup').length === 4, 'lint: HTML in a text is an info (literal-markup), once per slide — shown as-is, not formatting', JSON.stringify(lintOut.findings.filter(f => f.rule === 'literal-markup')));
    ok(JMD.lint(JMD.parse(fixed)).every(f => f.rule !== 'literal-markup') && JMD.lint(JMD.parse(tour)).every(f => f.rule !== 'literal-markup'), 'lint: the samples carry no literal-markup');
    // the built file: one script, ours, by hash — and the DOM once rendered
    const built = buildHtml({ jmd: adversarial, name: 'adversarial.jmd', brand: ANY_BRAND, dir: deckDir });
    const advPath = join(tmp, 'adversarial.james-jmd.html'); writeFileSync(advPath, built);
    const cspMeta = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(built);
    const runtimeHash = /script-src 'sha256-([^']+)'/.exec(cspMeta ? cspMeta[1] : '');
    ok(cspMeta && runtimeHash && cspMeta[1] === contentSecurityPolicy(runtimeHash[1]) && /object-src 'none'/.test(cspMeta[1]) && /base-uri 'none'/.test(cspMeta[1]), 'the built file carries a CSP: one script by hash, no object, no base, no form');
    const lastScript = /<script>\n([\s\S]*?)\n<\/script>\n<\/body>/.exec(built);
    ok(lastScript && createHash('sha256').update('\n' + lastScript[1] + '\n').digest('base64') === runtimeHash[1], 'the hash in the CSP is the hash of the runtime script in the file');
    const violations = [];
    p = await open('about:blank'); await p.send('Log.enable'); p.on('Log.entryAdded', e => { if (/Content Security Policy/.test(e.entry.text)) violations.push(e.entry.text.slice(0, 120)); });
    await p.navigate('file://' + advPath); await p.settle();
    const dom = await p.eval(`JSON.stringify({
      slides: document.querySelectorAll('.slide').length,
      scripts: [...document.scripts].filter(s => !['application/json', 'text/jmd'].includes(s.type)).length,
      handlers: [...document.querySelectorAll('*')].reduce((n, el) => n + [...el.attributes].filter(a => /^on/i.test(a.name)).length, 0),
      badUrls: [...document.querySelectorAll('[href],[src]')].filter(el => /^(javascript|data):/i.test(el.getAttribute('href') || el.getAttribute('src') || '') && !(el.tagName === 'IMG' && /^data:image/.test(el.getAttribute('src')))).length,
      iframes: document.querySelectorAll('iframe,object,embed,foreignObject').length,
      links: [...document.querySelectorAll('.slide a')].map(a => a.getAttribute('href')),
      literal: document.querySelector('.slide').textContent
    })`);
    const d = JSON.parse(dom);
    ok(d.slides === 4 && d.scripts === 1 && d.handlers === 0 && d.badUrls === 0 && d.iframes === 0, 'rendered DOM: one script (ours), zero on* attributes, zero javascript:/data: URLs, zero frames', dom);
    ok(d.links.length >= 2 && d.links.every(h => h === '#') && d.literal.includes('<script>alert(3)</script>'), 'every javascript:/data: link becomes #, raw HTML shows as literal text', dom);
    ok(violations.length === 0, 'no CSP violation while rendering the adversarial deck: nothing reaches the DOM as code', violations.join(' | '));
    await p.close();
    // the CSP itself: a script that slips into the file does not run
    const slipped = built.replace('</body>', '<script>window.__pwned = 1</script>\n</body>');
    const slipPath = join(tmp, 'slipped.james-jmd.html'); writeFileSync(slipPath, slipped);
    violations.length = 0;
    p = await open('about:blank'); await p.send('Log.enable'); p.on('Log.entryAdded', e => { if (/Content Security Policy/.test(e.entry.text)) violations.push(e.entry.text.slice(0, 120)); });
    await p.navigate('file://' + slipPath); await p.settle();
    ok(await p.eval('window.__pwned === undefined') && await p.eval('document.querySelectorAll(".slide").length') === 4 && violations.length === 1, 'CSP: a foreign <script> added to the file is blocked (one violation), the runtime still renders', violations.join(' | '));
    await p.close();
    // the samples render with zero CSP noise, and the editor, export and print still work under the policy
    for (const f of ['four-blocks', 'product-tour', 'team-update', 'numbers']) {
      violations.length = 0;
      execSync(`node tools/build.mjs decks/samples/${f}.jmd`, BUILD);
      p = await open('about:blank'); await p.send('Log.enable'); p.on('Log.entryAdded', e => { if (/Content Security Policy/.test(e.entry.text)) violations.push(e.entry.text.slice(0, 120)); });
      await p.navigate('file://' + join(root, 'build', f + '.james-jmd.html')); await p.settle();
      ok(violations.length === 0 && await p.eval('document.querySelectorAll(".slide").length') > 0, `${f}: renders under the CSP with no violation`, violations.join(' | '));
      await p.close();
    }
    // the data blocks: the first that draw SVG from what the author wrote — labels, values, unit, series and cells all try
    const advData = ['---', 'format: jmd/1', 'layout: slide', `brand: ${ANY_BRAND}`, '---', '', '---', 'notes: n', '---', '## Chart',
      '::: chart {.bar .x" onload="alert(1)}', 'unit: k€"/><script>alert(2)</script>', 'series: <svg onload=alert(3)> | </text><script>alert(4)</script>',
      '- <script>alert(5)</script> | 12 | 3', '- "><img src=x onerror=alert(6)> | 7 | 4 {.hero" onclick="alert(7)}', '- </svg><foreignObject><b>x</b></foreignObject> | 9 onmouseover=alert(8) | 2', ':::',
      '', '---', 'notes: n', '---', '## Pie', '::: chart {.pie}', '- <script>alert(9)</script> | 3 {.hero}', '- [js](javascript:alert(10)) | 4', ':::',
      '', '---', 'notes: n', '---', '## Table', '::: table', '| <script>alert(11)</script> | </td></tr></table><script>alert(12)</script> |', '|---|---|',
      '| <svg onload=alert(13)> | [x](javascript:alert(14)) | {.hero" onclick="alert(15)}', ':::',
      // kpi (1.39.0): every channel of the card — title, figure, detail, visual parts, series, unit, target, message
      '', '---', 'notes: n', '---', '## Kpi', '::: kpi', '### <img src=x onerror=alert(18)> {.z" onclick="alert(19)}', '1"><script>alert(20)</script> | <svg onload=alert(21)> | </span><script>alert(22)</script>',
      '- <iframe src=javascript:alert(23)>', 'bars: <b onmouseover=alert(24)>J</b> = 1 + 2 {.partial" onclick="alert(25)} | x" style="background:url(javascript:alert(26)) = 3', 'series: <script>alert(27)</script> | B',
      'unit: </i><script>alert(28)</script>', 'target: 1–2</span><script>alert(29)</script>', '> </p><script>alert(30)</script>',
      '', '### B', '2', 'hbars: <svg onload=alert(31)> = 4', 'target: 3', '', '### C', '3', 'dots: </i><script>alert(32)</script> = 2 {.empty}', ':::', ''].join('\n');
    const dataPath = join(tmp, 'adversarial-data.james-jmd.html'); writeFileSync(dataPath, buildHtml({ jmd: advData, name: 'adversarial-data.jmd', brand: ANY_BRAND }));
    violations.length = 0;
    p = await open('about:blank'); await p.send('Log.enable'); p.on('Log.entryAdded', e => { if (/Content Security Policy/.test(e.entry.text)) violations.push(e.entry.text.slice(0, 120)); });
    await p.navigate('file://' + dataPath); await p.settle();
    const dd = JSON.parse(await p.eval(`JSON.stringify({
      slides: document.querySelectorAll('.slide').length,
      scripts: [...document.scripts].filter(s => !['application/json', 'text/jmd'].includes(s.type)).length,
      handlers: [...document.querySelectorAll('*')].reduce((n, el) => n + [...el.attributes].filter(a => /^on/i.test(a.name)).length, 0),
      foreign: [...document.querySelectorAll('.chart-svg *')].map(el => el.tagName).filter(t => !['defs', 'linearGradient', 'stop', 'path', 'rect', 'text', 'line', 'polyline', 'polygon', 'circle'].includes(t)),
      svgs: document.querySelectorAll('.chart-svg').length, imgs: document.querySelectorAll('.slide img').length,
      kpiStyles: [...document.querySelectorAll('.kpis [style]')].map(el => el.getAttribute('style')).filter(s => !/^(?:(?:flex|width|height|bottom|left|--cols):[\\d.]+%?;?)+$/.test(s)),
      kpiTags: [...document.querySelectorAll('.kpis *')].map(el => el.tagName.toLowerCase()).filter(t => !['div', 'span', 'i', 'b', 'h3', 'p', 'ul', 'li', 'code', 'strong', 'em', 'svg', 'polyline', 'circle'].includes(t)),
      links: [...document.querySelectorAll('.slide a')].map(a => a.getAttribute('href')),
      text: [...document.querySelectorAll('.slide')].map(s => s.textContent).join(' ')
    })`));
    ok(dd.slides === 4 && dd.svgs === 2 && dd.scripts === 1 && dd.handlers === 0 && dd.foreign.length === 0 && dd.imgs === 0, 'data blocks: one script (ours), zero on* attributes, nothing in a chart but the drawing\'s own elements, no image smuggled in', JSON.stringify({ ...dd, text: '' }));
    ok(dd.text.includes('<script>alert(5)</script>') && dd.text.includes('<script>alert(11)</script>') && dd.links.every(h => h === '#'), 'labels and cells show as literal text, a javascript: link in a cell or a key becomes #');
    ok(!dd.kpiStyles.length && !dd.kpiTags.length && dd.text.includes('<script>alert(20)</script>') && dd.text.includes('<script>alert(27)</script>') && dd.text.includes('<script>alert(30)</script>'), 'kpi: a style carries computed numbers only, no element but the card\'s own, every channel shows as literal text', JSON.stringify({ s: dd.kpiStyles, t: dd.kpiTags }));
    ok(violations.length === 0, 'no CSP violation while rendering the hostile data blocks', violations.join(' | '));
    await p.close();
    // the diagram: labels, ids, classes, directives and links all try; a node's text is the only thing the author reaches
    const advDia = ['---', 'format: jmd/1', 'layout: slide', `brand: ${ANY_BRAND}`, '---', '', '---', 'notes: n', '---', '## Diagram', '::: diagram {.x" onload="alert(1)}',
      '%%{init: {"securityLevel": "loose", "theme": "base", "themeVariables": {"primaryColor": "url(javascript:alert(2))"}}}%%', 'flowchart TD',
      '  A["<img src=x onerror=alert(3)>"] -->|"</text><script>alert(4)</script>"| B{<svg onload=alert(5)>}', '  B --> C["</tspan></text></svg><foreignObject><b>x</b></foreignObject>"]:::hero" onclick="alert(6)',
      '  C --> D[["javascript:alert(7)"]]', '  click A href "javascript:alert(8)"', '  click B call alert(9)', '  style A fill:url(javascript:alert(10))', '  linkStyle 0 stroke:red', ':::', '',
      '---', 'notes: n', '---', '## Many', '::: diagram', 'graph LR', '  ' + Array.from({ length: 500 }, (_, k) => 'N' + k).join(' --> '), ':::', ''].join('\n');
    const diaPath = join(tmp, 'adversarial-diagram.james-jmd.html'); writeFileSync(diaPath, buildHtml({ jmd: advDia, name: 'adversarial-diagram.jmd', brand: ANY_BRAND }));
    violations.length = 0;
    p = await open('about:blank'); await p.send('Log.enable'); p.on('Log.entryAdded', e => { if (/Content Security Policy/.test(e.entry.text)) violations.push(e.entry.text.slice(0, 120)); });
    const t0 = Date.now(); await p.navigate('file://' + diaPath); await p.settle();
    const dg = JSON.parse(await p.eval(`JSON.stringify({
      slides: document.querySelectorAll('.slide').length,
      scripts: [...document.scripts].filter(s => !['application/json', 'text/jmd'].includes(s.type)).length,
      handlers: [...document.querySelectorAll('*')].reduce((n, el) => n + [...el.attributes].filter(a => /^on/i.test(a.name)).length, 0),
      foreign: [...document.querySelectorAll('.diagram-svg *')].map(el => el.tagName).filter(t => !['g', 'path', 'rect', 'text', 'tspan', 'polygon', 'circle'].includes(t)),
      svgs: document.querySelectorAll('.diagram-svg').length, imgs: document.querySelectorAll('.slide img').length, links: document.querySelectorAll('.slide a').length,
      hero: document.querySelectorAll('.dg-node.is-hero').length, js: document.querySelector('.diagram-svg').outerHTML.includes('javascript:') && [...document.querySelectorAll('.diagram-svg [href], .diagram-svg [style*="url"]')].length,
      text: document.querySelector('.diagram').textContent,
      lint: jamesJmd.state.lint.filter(f => f.level === 'error').map(f => f.rule)
    })`));
    ok(dg.slides === 2 && dg.svgs === 1 && dg.scripts === 1 && dg.handlers === 0 && dg.foreign.length === 0 && dg.imgs === 0 && dg.links === 0 && !dg.js && dg.hero === 1 && dg.lint.includes('diagram-syntax'), 'diagram: one script (ours), zero on* attributes, nothing in the drawing but its own elements, no link, no url(); `:::hero" onclick=…` is the hero class and a line not read, never an attribute', JSON.stringify({ ...dg, text: '' }));
    ok(dg.text.includes('<img src=x onerror=alert(3)>') && dg.text.includes('</text><script>alert(4)</script>') && dg.lint.filter(r => r === 'diagram-click').length === 2 && dg.lint.includes('max-items'), 'diagram: hostile labels show as text; both `click` lines are errors; 500 nodes is `max-items`, shown as its text, never laid out', dg.lint.join(','));
    ok(violations.length === 0 && Date.now() - t0 < 15000, 'no CSP violation, and a 500-node graph lays out without hanging the page', violations.join(' | ') + ' ' + (Date.now() - t0) + 'ms');
    await p.close();
    p = await open('file://' + join(root, 'build/four-blocks.james-jmd.html')); await p.settle();
    await p.eval('URL.createObjectURL = b => { window.__blob = b; return "blob:test"; }; HTMLAnchorElement.prototype.click = function(){ window.__dl = this.download; }; window.print = () => { window.__printed = 1; }; true');
    await p.key('E'); const editOpen = await p.eval('document.getElementById("edit").classList.contains("is-open")'); await p.key('Escape');
    await p.key('D'); await p.key('S'); const reExported = await p.eval('window.__blob.text()');
    await p.eval('window.print = () => { window.__printed = 1; window.__printedAs = document.title; }; true'); await p.key('D'); await p.key('P');
    ok(editOpen && /\.james-jmd\.html$/.test(await p.eval('window.__dl')) && await p.eval('window.__printed') === 1 && await p.eval('window.__printedAs') === (await p.eval('window.__dl')).replace(/\.james-jmd\.html$/, '') && /james-jmd$/.test(await p.eval('document.title')), 'under the CSP: the editor opens, D S exports, P prints — the PDF named like the page, the tab\'s title back after', JSON.stringify([await p.eval('window.__dl'), await p.eval('window.__printedAs')]));
    ok(/<meta http-equiv="Content-Security-Policy" content="[^"]*sha256-/.test(reExported) && new RegExp("sha256-" + runtimeHash[1].replace(/[+/=]/g, '\\$&')).test(reExported), 'the re-exported file keeps the CSP and the same runtime hash: it stays valid offline');
    await p.close();
  }

  console.log('\n12b. Brand decor: the charter\'s own elements, data never code (1.49.0, spec/jmd.md Brand decor)');
  {
    const { decorOf, decorSymbol, DECOR_SVG_ONLY } = await import('./safe.mjs');
    const { buildHtml: bh, setBrandPaths: sbp } = await import('./build.mjs');
    const jmdLib = await import('../lib/jmd.mjs');
    const lb = y => loadBrand('primary: "#112233"\n' + y);
    const refused = y => { try { lb(y); return null; } catch (e) { return e.message; } };
    // the old name: a brand that only says `watermark:` keeps its look, and every shipped brand keeps the one it had
    ok(lb('watermark: none').watermark === 'none' && lb('watermark: circles').watermark === 'circles' && lb('').watermark === 'mark' && lb('decor: none').watermark === 'none' && lb('decor: none').decorItems.length === 0,
      'decor: `watermark:` is its old name (none, mark, circles read as before), and a custom brand that says neither still gets the mark');
    const was = { mono: 'mark', ocean: 'mark', slate: 'mark', plum: 'mark', terracotta: 'mark', forest: 'mark', ...(HOUSE ? { jamespot: 'none', 'jamespot-tech': 'none', 'jamespot-sobre': 'none', 'jamespot-chaud': 'none' } : {}) };
    ok(Object.entries(was).every(([id, wm]) => loadBrand(id).watermark === wm && loadBrand(id).decorItems.length === 0), 'decor: every shipped brand, now written with `decor:`, draws exactly what its `watermark:` drew');
    const both = lb('watermark: mark\ndecor: quarter');
    ok(both.watermark === 'none' && both.decorItems.length === 1 && both.decorItems[0].place === 'corner-br' && both.decorItems[0].tint === 'lavender', 'decor: when both are written decor wins; a ready element comes with its designer\'s place and colour');
    const nested = lb('decor:\n  rule:\n    svg: band\n    place: edge-top\n    size: 3\n    tint: highlight\n    on: dark hook\n  mark:\n  glow-two:\n    svg: glow\n    place: full');
    ok(nested.watermark === 'mark' && nested.decorItems.length === 2 && nested.decorItems[0].place === 'edge-top' && nested.decorItems[0].on.join() === 'dark,hook' && nested.decorItems[1].layouts.indexOf('story') < 0 && nested.decorItems[0].layouts.indexOf('story') >= 0,
      'decor: named elements read from the brand.yaml, the engine\'s mark among them; a page-sized drawing leaves story out unless asked', JSON.stringify(nested.decorItems));
    // what is not an SVG, and what tries to be more than data — each refused with the field named
    const png = refused('decor:\n  photo:\n    svg: photo.png'), jpg = refused('decor: cover.jpg');
    ok(png && png.includes(DECOR_SVG_ONLY) && jpg && jpg.includes(DECOR_SVG_ONLY) && /must be an SVG file \(no PNG, no JPEG\): a drawing takes the brand's colours/.test(png), 'decor: a PNG or a JPEG is refused with the sentence that says why', png);
    const own = refused('decor:\n  x:\n    svg: band\n    tint: own'), hex = refused('decor:\n  x:\n    svg: band\n    tint: "#ff0000"');
    ok(own && /always drawn in the brand's colours/.test(own) && hex && /tint/.test(hex), 'decor: no `tint: own` and no colour of its own — an element is always drawn in a colour of the brand', own);
    ok(['place: corner-br" onload="alert(1)', 'size: 1e3', 'size: 0', 'opacity: 2', 'on: hook" x="', 'layouts: slide,print', 'svg: ../secret.svg', 'svg: javascript:alert(1).svg', 'svg: http://example.com/x.svg', 'svg: //evil.example/x.svg', 'colour: red']
      .every(f => /^brand decor x/.test(refused('decor:\n  x:\n    svg: band\n    ' + f) || '')), 'decor: a place, a size, an opacity, pages, layouts, a path or a field out of shape is refused, the element named');
    let named = null; try { decorOf({ decor: { 'a" onload="x': { svg: 'band' } } }); } catch (e) { named = e.message; }
    let seven = null; try { decorOf({ decor: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(i => ['e' + i, { svg: 'band' }])) }); } catch (e) { seven = e.message; }
    ok(named && /is not a name/.test(named) && seven && /10 at most/.test(seven), 'decor: a name that tries to leave its attribute is refused, and so is an eleventh element (ten since a charter\'s five chapter pages, 2026-11-17)');
    // the SVG: the logo's allowlist, then repainted in the brand's colours
    const hostile = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10" onload="alert(1)"><script>alert(2)</script><foreignObject><div>x</div></foreignObject><image href="https://evil.example/t.png"/><use xlink:href="https://evil.example/x.svg#a"/><defs><linearGradient id="g"><stop offset="0" stop-color="#ff0000" style="stop-opacity:.5"/><stop offset="1" style="stop-color:#00ff00"/></linearGradient></defs><rect width="10" height="10" fill="url(#g)" onclick="alert(3)"/><path d="M0 0L10 10" stroke="blue" style="fill:red;stroke-width:2"/><circle r="1" fill="none"/></svg>';
    const ds = decorSymbol('halo', hostile, 'corner-tl', 'secondary');
    ok(!/script|foreignobject|<image|evil|on\w+=|https?:|#ff0000|#00ff00|blue|red/i.test(ds.symbol) && ds.symbol.startsWith('<symbol id="brand-decor-halo" preserveAspectRatio="xMaxYMax meet"') && ds.dropped.includes('<script>') && ds.dropped.includes('onload'),
      'decor SVG: script, handlers, foreign content, pictures and links out are gone, as for a logo', ds.symbol.slice(0, 200));
    ok(ds.symbol.includes('fill="url(#dc-halo-g)"') && ds.symbol.includes('<linearGradient id="dc-halo-g">') && ds.symbol.includes('stroke="currentColor"') && /style="fill:currentColor;stroke-width:2"/.test(ds.symbol) && ds.symbol.includes('fill="none"')
      && (ds.symbol.match(/stop-color:var\(--decor-secondary\)/g) || []).length === 2 && ds.symbol.includes('stop-opacity:.5'),
      'decor SVG: every colour becomes the brand\'s — fills and strokes currentColor, gradient stops the tint\'s custom property — its ids prefixed per element, `none` and opacities kept', ds.symbol);
    let big = null; try { decorSymbol('x', '<svg viewBox="0 0 1 1">' + '<rect width="1" height="1"/>'.repeat(5000) + '</svg>', 'full'); } catch (e) { big = e.message; }
    ok(big && /100 KB at most/.test(big), 'decor SVG: more than 100 KB is refused');
    // a file beside a local brand.yaml: under that folder's real path, nowhere else
    const bdir = join(tmp, 'decor-brand'); mkdirSync(bdir, { recursive: true });
    writeFileSync(join(tmp, 'outside.svg'), '<svg viewBox="0 0 1 1"><rect width="1" height="1" fill="#abcdef"/></svg>');
    writeFileSync(join(bdir, 'mine.svg'), '<svg viewBox="0 0 10 10"><circle cx="10" cy="10" r="10" fill="#abcdef"/></svg>');
    try { symlinkSync(join(tmp, 'outside.svg'), join(bdir, 'link.svg')); } catch { }
    writeFileSync(join(bdir, 'brand.yaml'), 'primary: "#112233"\ndecor:\n  mine:\n    svg: mine.svg\n    place: corner-br\n');
    writeFileSync(join(bdir, 'leak.yaml'), 'primary: "#112233"\ndecor:\n  link:\n    svg: link.svg\n');
    const withMine = bh({ jmd: fixed, brand: join(bdir, 'brand.yaml') });
    let leak = null; try { bh({ jmd: fixed, brand: join(bdir, 'leak.yaml') }); } catch (e) { leak = e.message; }
    ok(withMine.includes('<symbol id="brand-decor-mine" preserveAspectRatio="xMaxYMax meet" viewBox="0 0 10 10"><circle cx="10" cy="10" r="10" fill="currentColor"/></symbol>') && leak && /outside the deck folder/.test(leak),
      'decor: an SVG beside a local brand.yaml is read and rebuilt; a symlink out of that folder is refused', leak || '');
    let noFolder = null; try { await jmdLib.resolveBrand('primary: "#112233"\ndecor:\n  mine:\n    svg: mine.svg'); } catch (e) { noFolder = e.message; }
    ok(noFolder && /no folder here/.test(noFolder), 'decor: YAML text naming a file beside it has no folder to read it from, and says so', noFolder || '');
    ok(/<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-[^']+'; style-src 'unsafe-inline'; img-src data: https:; font-src data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'">/.test(withMine),
      'decor: the page\'s policy is the one every deck has — nothing new is allowed for it');
    // where the elements go: cover, dark, light; every layout's rule; the deck's `decor: none`
    const DD = (lay, extra = '') => `---\nformat: jmd/3\nlayout: ${lay}\ntitle: t\n${extra}---\n\n---\nintent: hook\n---\n# Cover\n\n---\nintent: problem\n---\n## Dark page\n\nWords.\n\n---\n---\n## Light page\n\nWords.\n`;
    const qb = lb('decor: quarter waves band');
    const parts = (lay, extra, brand = qb) => JMD.render(JMD.parse(DD(lay, extra)), { brand }).split('<section').slice(1).map(x => (x.match(/decor--[a-z-]+/g) || []).join(' '));
    const sl = parts('slide');
    ok(sl[0] === 'decor--full' && sl[1] === 'decor--full' && sl[2] === 'decor--corner-br decor--edge-bottom', 'decor: on a slide, the dark pages (the hook on accent, the problem on indigo) get the curves, the light page the corner and the band', JSON.stringify(sl));
    const st = parts('story');
    ok(st[0] === '' && st[1] === '' && st[2] === 'decor--corner-br decor--edge-bottom' && parts('story', '', lb('decor:\n  waves:\n    layouts: story'))[1] === 'decor--full', 'decor: a story leaves out a page-sized drawing (a 16:9 drawing cropped to a phone) unless the brand asks for it', JSON.stringify(st));
    const mm = parts('memo', '', lb('decor:\n  quarter:\n    on: all\n  band:\n    on: all'));
    ok(mm[0] === 'decor--corner-br decor--edge-bottom' && mm[1] === 'decor--edge-bottom' && mm[2] === 'decor--edge-bottom', 'decor: a memo — one flow — has its corner on the first page only, its edges on every page', JSON.stringify(mm));
    ok(parts('slide', 'decor: none\n').every(x => x === '') && !JMD.render(JMD.parse(DD('slide', 'decor: None\n')), { brand: lb('decor: mark quarter') }).includes('class="wm') && JMD.lint(JMD.parse(DD('slide', 'decor: flowers\n'))).some(f => f.level === 'error' && f.rule === 'decor'),
      'decor: `decor: none` in a deck\'s header takes every element off, the mark included; any other value there is an error');
    /* iteration 2 (VYV3, 2026-11-17): drawings that take turns on the chapter pages, one kept off the opening and the chapters,
       the opening and the chapters alone, a chart colour as tint */
    const SEC = `---\nformat: jmd/3\nlayout: slide\ntitle: t\n---\n\n# Cover\n\n---\n\n::: section\nOne\n:::\n\n---\n\n## Light\n\nWords.\n\n---\n\n::: section\nTwo\n:::\n\n---\n\n::: section\nThree\n:::\n`;
    const turnBrand = lb('chart-colors: "#ce1052,#1d8839"\ndecor:\n  blot:\n    svg: band\n    place: corner-tr\n    on: all\n    tint: accent\n    off: opening section\n  flower:\n    svg: quarter\n    place: corner-bl\n    tint: accent\n    on: opening\n  ch-a:\n    svg: waves\n    on: section\n    turn: 1/2\n    tint: chart-1\n  ch-b:\n    svg: waves\n    on: section\n    turn: 2/2\n    tint: chart-2\n');
    const tp = JMD.render(JMD.parse(SEC), { brand: turnBrand }).split('<section').slice(1).map(x => (x.match(/decor--[a-z-]+ decor-tint--[a-z0-9-]+/g) || []).join(' '));
    ok(tp[0] === 'decor--corner-bl decor-tint--accent' && tp[1] === 'decor--full decor-tint--chart-1' && tp[2] === 'decor--corner-tr decor-tint--accent' && tp[3] === 'decor--full decor-tint--chart-2' && tp[4] === 'decor--full decor-tint--chart-1',
      'decor: `opening` is the cover alone, `section` the chapter pages alone; `off` keeps an element off pages it would go on; `turn: n/m` makes elements take turns on their pages, in the deck\'s order; a chart colour is a tint', JSON.stringify(tp));
    let badTurn = null; try { decorOf({ decor: { x: { svg: 'band', turn: '3/2' } } }); } catch (e) { badTurn = e.message; }
    let badOff = null; try { decorOf({ decor: { x: { svg: 'band', off: 'all' } } }); } catch (e) { badOff = e.message; }
    ok(badTurn && /turn is n\/m/.test(badTurn) && badOff && /off "all"/.test(badOff), 'decor: a turn out of shape and `off: all` are refused, naming the element', `${badTurn} / ${badOff}`);
    const lp = JMD.render(JMD.parse(SEC), { brand: lb('logo-place: right\nlogo-inset: 1.5%\nalign: right\n') });
    const lpHtml = bh({ jmd: SEC, brand: lb('logo-place: right\nlogo-inset: 1.5%\n') });
    let badInset = null; try { lb('logo-inset: 20%'); } catch (e) { badInset = e.message; }
    ok(/class="slide [^"]*brand-logo-right[^"]*brand-logo-inset/.test(lp) && /brand-align-right/.test(lp) && /--brand-logo-inset:0\.015;/.test(lpHtml) && badInset && /logo-inset/.test(badInset),
      'logo-place: right and logo-inset put the logo where the charter draws it (a class on each page, the distance a validated variable); align: right; an inset past 10% is refused', badInset || '');
    /* iteration 3 (VYV3, 2026-11-17): the cover's logo in a bottom corner, and a gradient in two brand colours */
    const cl = JMD.render(JMD.parse(SEC), { brand: lb('cover-logo-place: bottom-left\ncover-logo-inset: 4%\ncover-logo-size: 29%\n') });
    const clHtml = bh({ jmd: SEC, brand: lb('cover-logo-place: bottom-left\ncover-logo-inset: 4%\n') });
    let badPlace = null; try { lb('cover-logo-place: middle'); } catch (e) { badPlace = e.message; }
    ok(/class="slide [^"]*brand-cover-logo-bottom brand-cover-logo-bl/.test(cl) && /--brand-cover-logo-inset:0\.04;/.test(clHtml) && badPlace && /cover-logo-place/.test(badPlace),
      'cover-logo-place: bottom-left takes the cover\'s logo to its corner, at cover-logo-inset; another place is refused', badPlace || '');
    const two = decorSymbol('fl', '<svg viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0%" stop-color="#000000"/><stop offset="100%" stop-color="#ffffff"/></linearGradient></defs><path d="M0 0H10V10Z" fill="url(#g)"/></svg>', 'corner-bl', 'chart-2', 'highlight');
    const one = decorSymbol('fl', '<svg viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0%" stop-color="#000000"/><stop offset="100%" stop-color="#ffffff"/></linearGradient></defs><path d="M0 0H10V10Z" fill="url(#g)"/></svg>', 'corner-bl', 'chart-2');
    let badFade = null; try { decorOf({ decor: { x: { svg: 'band', fade: 'pink' } } }); } catch (e) { badFade = e.message; }
    ok(/stop-color:var\(--decor-chart-2\)"[\s\S]*stop-color:var\(--decor-highlight\)"/.test(two.symbol) && (one.symbol.match(/--decor-chart-2/g) || []).length === 2 && badFade && /fade "pink"/.test(badFade),
      'decor fade: a gradient goes from the tint (its dark stops) to the fade (its light ones), two colours of the brand; without one, every stop takes the tint; a fade that is no brand colour is refused', two.symbol.slice(0, 300));
    const cov = JMD.render(JMD.parse('---\nformat: jmd/3\nlayout: slide\n---\n\n---\n---\n## A photo\n\n![x](a.png){.cover}\n'), { brand: lb('decor:\n  quarter:\n    on: all') });
    ok(!cov.includes('decor-layer'), 'decor: never on a slide whose photo is its cover');
    const forged = JMD.render(JMD.parse(DD('slide')), { brand: { decorItems: [{ name: 'x', place: 'corner-br" onload="alert(1)', tint: 'accent', on: ['all'], layouts: ['slide'], size: 10, opacity: 1 }, { name: 'y"><script>', place: 'full', tint: 'accent', on: ['all'], layouts: ['slide'], size: 1, opacity: 1 }, { name: 'z', place: 'full', tint: 'accent', on: ['all'], layouts: ['slide'], size: '9;background:url(https://evil)', opacity: 1 }] } });
    ok(!/onload|<script>|evil/.test(forged) && /--ds:1;opacity:1/.test(forged), 'decor: the runtime draws only what the build validated — a forged place, name or size never reaches an attribute');
    // in the browser: the layer behind the words, the linter's `decor-crowds`, the PowerPoint's background picture
    const crowdBrand = lb('decor:\n  big:\n    svg: quarter\n    place: corner-tl\n    size: 90\n    on: all');
    const crowd = await jmdLib.lintDom(DD('slide'), { brand: crowdBrand }), calm = await jmdLib.lintDom(DD('slide'), { brand: qb });
    ok(crowd.findings.some(f => f.rule === 'decor-crowds' && f.level === 'warning' && /`big` lies under \d+ % of the words/.test(f.message)) && !calm.findings.some(f => f.rule === 'decor-crowds'),
      'decor-crowds: an element under more than a tenth of a page\'s words is a warning naming it; one in its corner says nothing', JSON.stringify(crowd.findings.filter(f => f.rule === 'decor-crowds')));
    const { readZip: rz } = await import('./zip.mjs');
    const deckPptx = rz(await jmdLib.pptx(DD('slide'), { brand: lb('decor: quarter') })), s3 = deckPptx.text('ppt/slides/slide3.xml');
    ok(/name="Watermark"/.test(s3) && /<a:t>Light page<\/a:t>/.test(s3) && !/name="Watermark"/.test(deckPptx.text('ppt/slides/slide1.xml')), 'pptx: the decor is the slide\'s background picture, behind the native text — only where it is drawn');
  }
  { // a logo drawn with a gradient was blank: the sprite was display:none, and Chrome paints no gradient defined in a hidden <svg>
    const gb = loadBrand('primary: "#222244"\nname: Grad');
    const { markSymbol: ms } = await import('./build.mjs');
    gb.markSvg = ms('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#ff0000"/></linearGradient></defs><rect width="100" height="100" fill="url(#g)"/></svg>');
    const gHtml = (await import('./build.mjs')).buildHtml({ jmd: fixed, brand: gb }), gPath = join(tmp, 'gradient-logo.html'); writeFileSync(gPath, gHtml);
    p = await open('file://' + gPath); await p.settle(200);
    const box = JSON.parse(await p.eval('JSON.stringify(document.querySelector(".slide.is-active .lockup svg, .lockup svg").getBoundingClientRect())'));
    const shot = await p.screenshot({ x: box.x + box.width / 4, y: box.y + box.height / 4, width: box.width / 2, height: box.height / 2 }); await p.close();
    const q = await open('about:blank');
    const rgb = await q.eval(`new Promise(r => { const i = new Image(); i.onload = () => { const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const x = c.getContext('2d'); x.drawImage(i, 0, 0); r([...x.getImageData(i.width >> 1, i.height >> 1, 1, 1).data].slice(0, 3)); }; i.src = 'data:image/png;base64,${shot.toString('base64')}'; })`);
    await q.close();
    ok(!/<svg style="display:none"/.test(gHtml) && rgb[0] > 200 && rgb[1] < 80 && rgb[2] < 80, 'a logo drawn with a gradient is painted (the sprite is hidden by its size, not display:none)', JSON.stringify(rgb));
  }

  console.log('\n13. Layouts: Memo (A4 pages), Story (9:16 screens), Webpage (one page) — the same blocks (spec/jmd.md)');
  {
    const onePager = readFileSync(join(root, 'decks/samples/one-pager.jmd'), 'utf8');
    const noLayout = fixed.replace('layout: slide\n', '');
    ok(JMD.layout(JMD.parse(onePager)) === 'memo' && JMD.layout(JMD.parse(fixed)) === 'slide' && JMD.layout(JMD.parse(noLayout)) === 'slide', 'layout: `memo`, `slide`, and no key = slide');
    /* The frozen fixture of jmd/1 (spec/jmd.md § Versioning): a past format reads exactly as it did. In jmd/1 `doc` was the A4
       page per `---`, which jmd/2 calls `memo`: the same file, written either way, draws the same pages — and the source is
       left as it was. A step missing from UPGRADES breaks this, not somebody's deck. */
    const asV1 = onePager.replace('format: jmd/3', 'format: jmd/1').replace('layout: memo', 'layout: doc'), v1 = JMD.parse(asV1);
    ok(JMD.layout(v1) === 'memo' && JMD.render(v1, { brand: {} }) === JMD.render(JMD.parse(onePager), { brand: {} }) && v1.lines.join('\n') === asV1.replace(/\r\n?/g, '\n'), 'jmd/1: `layout: doc` draws the memo it meant, page for page; the source untouched');
    ok(JMD.lint(v1).some(f => f.rule === 'format' && f.level === 'info' && /read as `memo`/.test(f.message)) && !JMD.lint(JMD.parse(onePager)).some(f => f.rule === 'format'), 'lint: the jmd/1 reading is said (info, never counted); a jmd/3 file says nothing');
    ok(JMD.layout(JMD.parse(asV1.replace('format: jmd/1', 'format: jmd/3'))) === 'doc', 'jmd/2 and after: `doc` is the long document');
    /* The frozen fixture of jmd/2: `memo` was the A4 page per `---`, which jmd/3 writes `pages: fixed`. The same file draws the same pages. */
    const noLines = h => h.replace(/ data-(?:line|start|node-line)="\d+"/g, ''); // `pages: fixed` is one line more in the header
    const asV2 = onePager.replace('format: jmd/3', 'format: jmd/2').replace('pages: fixed\n', ''), v2 = JMD.parse(asV2);
    ok(JMD.layout(v2) === 'memo' && !JMD.memoFlows(v2) && noLines(JMD.render(v2, { brand: {} })) === noLines(JMD.render(JMD.parse(onePager), { brand: {} })) && v2.lines.join('\n') === asV2.replace(/\r\n?/g, '\n'), 'jmd/2: `layout: memo` draws the fixed pages it meant; the source untouched');
    ok(JMD.lint(v2).some(f => f.rule === 'format' && f.level === 'info' && /pages: fixed/.test(f.message)), 'lint: the jmd/2 reading of a memo is said (info, never counted)');
    ok(JMD.lint(JMD.parse(noLayout)).some(f => f.rule === 'layout' && f.level === 'info' && /write `layout: slide`/.test(f.message)) && !JMD.lint(JMD.parse(fixed)).some(f => f.rule === 'layout'), 'lint: a header without `layout:` gets the advice to write it (info, never counted) — the samples all carry it');
    const badLayout = JMD.lint(JMD.parse(fixed.replace('layout: slide', 'layout: poster')));
    ok(badLayout.some(f => f.rule === 'layout' && f.level === 'error' && /slide, memo, doc, story, webpage/.test(f.message)), 'lint: an unknown layout is an error naming the five layouts', JSON.stringify(badLayout));
    ok(JMD.lint(JMD.parse(onePager)).every(f => f.level !== 'error'), 'lint: the one-pager sample is clean');
    execSync('node tools/build.mjs decks/samples/one-pager.jmd', BUILD);
    p = await open('file://' + join(root, 'build/one-pager.james-jmd.html')); await p.settle(300);
    ok(await p.eval('document.body.classList.contains("layout-memo")') && await p.eval('document.querySelectorAll(".slide").length') === 3, 'a Memo renders with the layout-memo class, 3 pages');
    ok(await p.eval('[...document.querySelectorAll(".slide")].every(s => getComputedStyle(s).opacity === "1")'), 'every page is visible at once: the pages stack, nothing hides');
    const rect = JSON.parse(await p.eval('(r => JSON.stringify({w: r.width, h: r.height}))(document.querySelector(".slide").getBoundingClientRect())'));
    ok(Math.abs(rect.h / rect.w - 297 / 210) < 0.01 && rect.w <= 794, `a page has the A4 ratio on screen (${Math.round(rect.w)}×${Math.round(rect.h)})`);
    ok(await p.eval('[...document.querySelectorAll("style")].some(s => /@page\\s*\\{\\s*size:\\s*210mm 297mm/.test(s.textContent))'), 'the runtime switched @page to A4 for print');
    ok(await p.eval('document.querySelector(".slide .slide-tag").textContent') === '01 / 03' && await p.eval('document.querySelector(".slide .slide-foot").textContent') === 'Northwind Ops — the one-pager', 'page chrome: `01 / 03` in the corner, the document title in the footer');
    ok(await p.eval('document.getElementById("counter").textContent') === '01 / 3' && await p.eval('document.body.classList.contains("motion-none")'), 'counter 01 / 3; no motion on a Doc');
    await p.key('ArrowRight'); await p.settle(200);
    ok(await p.eval('jamesJmd.state.i') === 1 && await p.eval('document.getElementById("stage").scrollTop') > 100 && await p.eval('document.querySelector(".slide.is-active .slide-tag").textContent') === '02 / 03', '→ scrolls the next page to the top of the window and makes it current');
    await p.eval('document.getElementById("stage").scrollTo(0, 0); true'); await p.settle(300);
    ok(await p.eval('jamesJmd.state.i') === 0, 'scrolling back up makes page 01 current again');
    await p.key('I');
    ok((await p.eval('document.getElementById("info").textContent')).includes('memo · A4 portrait, 3 pages'), 'the file card says the layout');
    await p.key('Escape');
    ok(JSON.parse(await p.eval('JSON.stringify(jamesJmd.state.lint)')).every(f => f.rule !== 'overflow'), 'no overflow on the sample pages (limit 1730 units)');
    // a page that runs past the paper: six metrics blocks, measured in the DOM against the page's own height
    const tall = onePager.replace(/\n---\nintent: decide[\s\S]*$/, '') + '\n---\nnotes: too much.\n---\n## Too much for one page\n' + Array(6).fill('::: metrics\n- 1 | one | a\n- 2 | two | b\n- 3 | three | c\n- 4 | four | d\n:::\n').join('\n');
    await p.eval(`jamesJmd.load(${JSON.stringify(tall)}, "tall.jmd"); true`); await p.settle(400);
    const over = JSON.parse(await p.eval('JSON.stringify(jamesJmd.state.lint)')).filter(f => f.rule === 'overflow');
    ok(over.length === 1 && over[0].slide === 3 && /limit 1730/.test(over[0].message) && /new page with `---`/.test(over[0].message), 'overflow on a Doc page: measured against the A4 page, the message suggests a new page', JSON.stringify(over));
    await p.eval('window.print = () => { window.__printed = (window.__printed || 0) + 1; }; true');
    await p.eval(`jamesJmd.load(${JSON.stringify(onePager)}, "one-pager.jmd"); true`); await p.settle(300);
    await p.key('D'); await p.key('P');
    ok(await p.eval('window.__printed') === 1, 'P prints a clean Doc');
    /* A memo flows (jmd/3, the RETEX test of 2026-11-05: eight half-empty pages, 7 pt in the cards, white on cyan, and a linter that saw none of it). */
    const memoSrc = readFileSync(join(root, 'decks/samples/note.jmd'), 'utf8'), memoDoc = JMD.parse(memoSrc);
    ok(JMD.memoFlows(memoDoc) && JMD.layout(memoDoc) === 'doc' && JMD.layoutWord(memoDoc) === 'memo' && JMD.layoutWord(JMD.parse(onePager)) === 'memo' && JMD.layout(JMD.parse(onePager)) === 'memo', 'memo: it flows on the long document\'s engine, its word stays `memo`; `pages: fixed` keeps the page per `---`');
    ok(JMD.lint(memoDoc).every(f => f.level === 'info'), 'lint: the memo sample is clean', JSON.stringify(JMD.lint(memoDoc)));
    const memoHtml = JMD.render(memoDoc, { brand: {} });
    ok(!/sheet--cover|sheet--toc/.test(memoHtml) && /memo-title/.test(memoHtml) && /memo-by/.test(memoHtml), 'memo: no cover and no contents, its head comes from the header');
    const memoOf = (head, body) => JMD.lint(JMD.parse('---\nformat: jmd/3\nlayout: memo\ntitle: M\n' + head + '---\n\n---\n' + body));
    ok(memoOf('', 'intent: hook\n---\n## T\n\nText.\n').some(f => f.rule === 'memo-intent') && !memoOf('', 'intent: hook\npage: yes\n---\n## T\n\nText.\n').some(f => f.rule === 'memo-intent') && !memoOf('', 'intent: recap\n---\n## T\n\nText.\n').some(f => f.rule === 'memo-intent'), 'lint: a dark intent on a section is said not to be drawn, unless the section is a page of its own');
    ok(memoOf('pages: free\n', '---\n## T\n\nText.\n').some(f => f.rule === 'pages' && f.level === 'error'), 'lint: `pages:` has one value');
    ok(memoOf('pages: fixed\n', 'bg: accent\n---\n## T\n\n::: cards\n- A | a\n- B | b\n:::\n').some(f => f.rule === 'memo-dark') && !memoOf('pages: fixed\n', 'bg: accent\n---\n## T\n\n::: metrics\n- 1 | a\n- 2 | b\n:::\n').some(f => f.rule === 'memo-dark'), 'lint: small text on a vivid page of a fixed memo is a warning, large figures are not');
    const skyOf = secondary => JMD.render(JMD.parse('---\nformat: jmd/3\nlayout: slide\n---\n\n---\nbg: sky\n---\n## T\n'), { brand: { secondary } });
    ok(/slide--skylight/.test(skyOf('#40BCD8')) && /slide--sky"/.test(skyOf('#1B2A6B').replace(/slide--sky /, 'slide--sky"')) && !/slide--skylight/.test(skyOf('#1B2A6B')), '`bg: sky`: the words stay dark on a pale secondary, white on a deep one');
    execSync('node tools/build.mjs decks/samples/note.jmd', BUILD);
    const pm = await open('file://' + join(root, 'build/note.james-jmd.html')); await pm.settle(400);
    const flowed = JSON.parse(await pm.eval(`JSON.stringify((() => { const sh = [...document.querySelectorAll('.sheet')], k = sh[0].getBoundingClientRect().width / 1280, s0 = sh[0];
      return { sheets: sh.length, sections: jamesJmd.state.slides.length, onFirst: new Set([...s0.querySelectorAll('[data-of]')].map(e => e.dataset.of)).size,
        tag: s0.querySelector('.slide-tag').textContent, meta: s0.querySelector('.chrome-meta').textContent,
        over: sh.some(s => { const r0 = s.getBoundingClientRect(), b = s.querySelector('.body-pad').lastElementChild; return (b.getBoundingClientRect().bottom - r0.top) / k > 1680.5; }),
        sizes: ['.metric .s', '.tl-step p', '.table td', '.prose--long p', '.prose--long li'].map(q => parseFloat(getComputedStyle(document.querySelector(q)).fontSize)) }; })())`));
    ok(flowed.sheets < flowed.sections && flowed.onFirst > 1 && !flowed.over && flowed.meta === '' && flowed.tag === '01 / 0' + flowed.sheets, 'memo: sections go on on the same sheet, nothing crosses the foot, the sheets are numbered', JSON.stringify(flowed));
    ok(flowed.sizes.every(px => px >= 21), 'memo: the blocks are at reading size (10 pt on the sheet), not a slide\'s', JSON.stringify(flowed.sizes));
    /* The editor: a section that starts on the last one's sheet is still its own */
    await pm.eval('jamesJmd.show(1); true');
    ok(await pm.eval(`(() => { const of = document.querySelector('[data-of="1"]'); return !!of && of.closest('.sheet') === document.querySelector('.sheet') && jamesJmd.state.i === 1; })()`), 'memo: a piece knows its section on another section\'s sheet');
    /* A table never runs past its frame (#119, Pascal's memo: `(trimestrielle/semestrielle` widened two columns, the frame cut the fourth) */
    const wideTable = (cell) => '---\nformat: jmd/3\nlayout: memo\ntitle: W\n---\n\n---\n## Billing\n\n::: table\n| Criterion | Us | Them | Watch |\n|---|---|---|---|\n| Frequency | ' + cell + ' | ' + cell + ' | Align the terms of payment |\n| Penalties | 3x the legal rate | 3x the legal rate | Same rate for all |\n:::\n';
    ok(/\(trimestrielle\/<wbr>semestrielle/.test(JMD.render(JMD.parse(wideTable('Annual (trimestrielle/semestrielle if > 500 €)')), { brand: {} })) && !/<wbr>/.test(JMD.render(JMD.parse(wideTable('[a](https://x.example/y) and / alone')), { brand: {} }).replace(/<a [^>]*>/g, '')), 'table: a cell may break after a `/` in its text, never inside a tag, never on a lone slash');
    const widths = async src => { await pm.eval(`jamesJmd.load(${JSON.stringify(src)}, "w.jmd"); true`); await pm.settle(400); return JSON.parse(await pm.eval(`JSON.stringify([...document.querySelectorAll('.table-wrap')].map(w => ({ over: w.querySelector('table').scrollWidth - w.clientWidth, tight: w.classList.contains('is-tight') })))`)); };
    const slashed = await widths(wideTable('Annual (trimestrielleannuelle/semestriellemensuelle if > 500 €)')), long = await widths(wideTable('Annual (trimestrielleannuellesemestriellemensuelleintergouvernementale if > 500 €)')), plain = await widths(wideTable('Annual'));
    ok(slashed.every(t => t.over <= 1 && !t.tight) && long.every(t => t.over <= 1 && t.tight) && plain.every(t => !t.tight), 'table: a long word breaks at its `/`; one with none breaks inside rather than push the last column off the page; a table that fits is left alone', JSON.stringify({ slashed, long, plain }));
    /* A card is never narrower than its longest word (#135, Clara's webinar: five cards beside a `.right` picture, « Pseudonymisation »
       across the next card). And the yellow column of a `problem` compare keeps its bullets (yellow dots on yellow, gone). */
    const fiveCards = (right) => '---\nformat: jmd/3\nlayout: slide\n---\n\n---\nintent: prove\n---\n## SafeBrain au service des collectivités\n\n::: cards\n### Souveraineté\nVos données restent en France.\n\n### Pseudonymisation\nVous respectez le RGPD.\n\n### Multi-LLM\nLa bonne IA pour le bon usage.\n\n### Agents dédiés\nVous automatisez les tâches répétitives de votre équipe.\n\n### Tableaux de bord\nVous pilotez les usages et maîtrisez les coûts.\n:::\n' + (right ? '\n![](shot.png){.right}\n' : '');
    const cardsOf = async src => { await pm.eval(`jamesJmd.load(${JSON.stringify(src)}, "c.jmd"); true`); await pm.settle(400); return JSON.parse(await pm.eval(`JSON.stringify({ over: [...document.querySelectorAll('.card :is(h3,p,li)')].filter(t => t.scrollWidth > t.clientWidth + 1).map(t => t.textContent), cols: getComputedStyle(document.querySelector('.cards')).gridTemplateColumns.split(' ').length, fit: jamesJmd.state.lint.filter(f => f.rule === 'fit' && f.block === 'cards').length })`)); };
    const narrow = await cardsOf(fiveCards(true)), roomy = await cardsOf(fiveCards(false).replace(/\n### Agents dédiés[\s\S]*?(?=:::)/, '\n'));
    ok(!narrow.over.length && narrow.cols < 5 && narrow.fit === 1 && roomy.cols === 3 && !roomy.fit, 'cards: beside a `.right` picture, five cards whose words do not fit are set on fewer columns, said as a fit warning; cards whose words fit are left alone', JSON.stringify({ narrow, roomy }));
    await pm.eval(`jamesJmd.load(${JSON.stringify('---\nformat: jmd/3\nlayout: slide\n---\n\n---\nintent: problem\n---\n## Les enjeux\n\n::: compare\n### En interne\n- Des outils modernes\n\n### L’État\n- Diminuer votre budget\n:::\n')}, "p.jmd"); true`); await pm.settle(300);
    const dots = JSON.parse(await pm.eval(`JSON.stringify([...document.querySelectorAll('.compare .col')].map(c => ({ bg: getComputedStyle(c).backgroundColor, dot: getComputedStyle(c.querySelector('li'), '::before').backgroundColor })))`));
    ok(dots.length === 2 && dots.every(d => d.dot !== d.bg), 'compare: on a `problem` slide each column\'s bullets stand out from its own background', JSON.stringify(dots));
    await pm.close();
    const emptyPage = '---\nformat: jmd/3\nlayout: memo\npages: fixed\ntitle: E\n---\n\n---\n---\n## Half a page\n\n- One line.\n';
    const pe = await open('file://' + join(root, 'build/note.james-jmd.html')); await pe.settle(200);
    await pe.eval(`jamesJmd.load(${JSON.stringify(emptyPage)}, "empty.jmd"); true`); await pe.settle(400);
    ok(await pe.eval(`jamesJmd.state.lint.some(f => f.rule === 'page-empty' && f.level === 'warning')`), 'lint: a designed page that stops halfway is a warning');
    await pe.close();
    // back to a Slide deck in the same window: the stage returns to the single-slide stage
    await p.eval(`jamesJmd.load(${JSON.stringify(fixed)}, "four-blocks.jmd"); true`); await p.settle(200);
    ok(!(await p.eval('document.body.classList.contains("layout-memo")')) && await p.eval('[...document.querySelectorAll("style")].every(s => !/210mm/.test(s.textContent))') && await p.eval('document.querySelector(".slide .slide-tag").textContent') === '01', 'loading a Slide deck after a Doc restores the Slide stage and print size');
    await p.close();
    // the CLI: an A4 PDF, A4 PNGs
    cli('pdf decks/samples/one-pager.jmd -o build/one-pager.pdf');
    const docInfo = execSync('pdfinfo build/one-pager.pdf', { cwd: root }).toString();
    ok(/Pages:\s+3/.test(docInfo) && /\(A4\)/.test(docInfo), 'jmd pdf: 3 pages, A4', docInfo);
    cli('render decks/samples/one-pager.jmd -o build/one-pager-pages');
    const png = readFileSync(join(root, 'build/one-pager-pages/slide-02.png'));
    ok(png.readUInt32BE(16) === 794 && png.readUInt32BE(20) === 1122, 'jmd render: each page is a 794×1122 PNG (A4 at 96 dpi, whole pixels whatever Chrome rounds)', png.readUInt32BE(16) + '×' + png.readUInt32BE(20));
    ok(JSON.parse(cli('lint decks/samples/one-pager.jmd --dom --json')).ok === true, 'jmd lint --dom: the sample passes the DOM overflow check');

    // a screen to show (Pascal, #38): a title and one `.wide` image, nothing else — the image takes the height left, whole;
    // beside anything else `.wide` stays a band, cropped, and the linter says so. The screenshots are the PNGs rendered above.
    const shots = join(tmp, 'shots'); mkdirSync(shots, { recursive: true });
    writeFileSync(join(shots, 'screen.png'), readFileSync(join(root, 'build/four-blocks-slides/slide-01.png')));
    writeFileSync(join(shots, 'phone.png'), png);
    const shotDeck = '---\nformat: jmd/3\nlayout: slide\nbrand: mono\ntitle: t\n---\n## The dashboard\n![](screen.png){.wide}\n\n---\nbg: indigo\n---\n## A phone\nIts lead.\n\n![Its caption](phone.png){.wide}\n\n---\n## A band\n- a point beside it\n\n![](screen.png){.wide}\n';
    writeFileSync(join(shots, 'shots.jmd'), shotDeck);
    const shotLint = JMD.lint(JMD.parse(shotDeck)).filter(f => f.rule === 'wide-crop');
    ok(shotLint.length === 1 && shotLint[0].slide === 3 && shotLint[0].level === 'warning' && !JMD.lint(JMD.parse(shotDeck.replace('layout: slide', 'layout: doc'))).some(f => f.rule === 'wide-crop'),
      'wide-crop: a `.wide` image beside a list is warned, one alone under its title is not, nor anything in a doc');
    execSync(`node tools/build.mjs ${join(shots, 'shots.jmd')}`, BUILD);
    p = await open('file://' + join(root, 'build/shots.james-jmd.html')); await p.settle();
    const shotBoxes = JSON.parse(await p.eval(`JSON.stringify([...document.querySelectorAll('.slide')].map(s => { const r = s.getBoundingClientRect(), i = s.querySelector('img'), b = i.getBoundingClientRect(), k = r.width / 1280;
      return { shot: s.classList.contains('slide--shot'), h: b.height / k, ratio: b.width / b.height, natural: i.naturalWidth / i.naturalHeight, fit: getComputedStyle(i).objectFit, bottom: (b.bottom - r.top) / k }; }))`));
    const [wide, phone, band] = shotBoxes;
    ok(wide.shot && phone.shot && !band.shot, 'a title (and a lead) with one `.wide` image makes a screen slide; beside a list it does not', JSON.stringify(shotBoxes));
    ok(wide.h > 400 && Math.abs(wide.ratio - wide.natural) < 0.01 && phone.h > 300 && Math.abs(phone.ratio - phone.natural) < 0.01 && wide.bottom <= 660 && phone.bottom <= 660,
      `the screen takes the height left, whole and in its own proportions, within the slide (${Math.round(wide.h)} px, phone ${Math.round(phone.h)} px; a band was 340)`, JSON.stringify(shotBoxes));
    ok(band.fit === 'cover' && band.h <= 340, 'beside a list, `.wide` stays a band (cropped to 340 px)', JSON.stringify(band));
    await p.close();

    // Doc, the long document (spec/doc.md): a `---` is a chapter, the browser lays its text out on as many A4 sheets as it takes
    const paper = readFileSync(join(root, 'decks/samples/white-paper.jmd'), 'utf8');
    ok(JMD.layout(JMD.parse(paper)) === 'doc' && JMD.lint(JMD.parse(paper)).every(f => f.level !== 'error'), 'doc: the white paper sample is clean — its `##` and `###` are headings, not loose ones');
    ok(JMD.lint(JMD.parse(paper.replace('layout: doc', 'layout: memo\npages: fixed'))).some(f => f.rule === 'loose-heading'), 'the same `##` in a fixed memo is still a loose heading');
    const pull = paper.replace('### What to measure', '::: statement\nA view, not a document.\n:::\n\n### What to measure');
    ok(!JMD.lint(JMD.parse(pull)).some(f => f.rule === 'full-alone') && JMD.lint(JMD.parse(pull.replace('layout: doc', 'layout: memo\npages: fixed'))).some(f => f.rule === 'full-alone'), 'a statement in a chapter is a pull quote, not a misplaced page (full-alone stays for the fixed memo)');
    const ring = d => +/class="dg-stage" style="width:[\d.]+px;height:([\d.]+)px/.exec(JMD.render(JMD.parse(paper.replace('layout: doc', 'layout: ' + d).replace('::: timeline', '::: diagram {.cycle}\n- Ask\n- Decide\n- Ship\n- Learn\n:::\n\n::: timeline')), { brand: {} }))[1];
    ok(ring('doc') <= 520 && ring('memo\npages: fixed') > 520, `a figure in running text takes a third of a page, not half (cycle: ${ring('doc')}px in a doc, ${ring('memo\npages: fixed')}px in a fixed memo)`);
    const longHtml = JMD.render(JMD.parse(paper), { brand: {} });
    /* A bullet is a flex row — the dot beside the words — so the words are one span, or every bold and link of the line
       becomes a column of its own, centred: Pascal's meeting minutes (#44). Plain lists, as cards and columns already did. */
    const minutes = JMD.render(JMD.parse('---\nformat: jmd/3\ntitle: t\nlayout: slide\n---\n# CR\n\n- **Netbox** : à supprimer — **PBA**\n- OCS : RAS\n'), { brand: {} });
    ok(/<li data-line="\d+"><span><strong>Netbox<\/strong> : à supprimer — <strong>PBA<\/strong><\/span><\/li>/.test(minutes) && /<li data-line="\d+"><span>OCS : RAS<\/span><\/li>/.test(minutes),
      'a bullet\'s words are one block beside its dot — bold, text and bold again stay one sentence, never three columns (#44)');
    /* Who owns it (#45): `@names` at the very end of a bullet leave the sentence and become pills — in a plain list as in a
       card; an address inside a sentence is text, an item that is only `@names` stays words, four at most. */
    const owned = JMD.render(JMD.parse('---\nformat: jmd/3\ntitle: t\nlayout: slide\n---\n# CR\n\n- **Stoïk** : affiner @FPI @GDE\n- Écrire à alain@jamespot.com pour la suite\n- @jamespot\n- Trop @a @b @c @d @e\n- Avec <b> @x<y\n\n---\n## Cartes\n\n::: cards\n### Suivi\n- Relancer Jean @PBA\n:::\n'), { brand: {} });
    const pills = [...owned.matchAll(/<span class="who">(.*?)<\/span>/g)].map(m => m[1]);
    ok(/<span><strong>Stoïk<\/strong> : affiner<\/span><span class="who"><i>FPI<\/i><i>GDE<\/i><\/span>/.test(owned)
      && owned.includes('<span>Écrire à alain@jamespot.com pour la suite</span></li>') && owned.includes('<span>@jamespot</span></li>')
      && pills.length === 3 && pills[1] === '<i>a</i><i>b</i><i>c</i><i>d</i>' && !owned.includes('<i>e</i>') && !owned.includes('<b>') && !/<i>x<y/.test(owned)
      && pills[2] === '<i>PBA</i>' && /<span data-line="\d+">Relancer Jean<\/span><span class="who">/.test(owned),
      'an owner at the end of a bullet — `@FPI @GDE` — becomes a pill, in a list as in a card; an address in a sentence is text, a bullet of nothing but a handle stays words, four at most, nothing unescaped (#45)', JSON.stringify(pills));
    ok(/<h3 class="doc-h3"[^>]*>Where the time goes<\/h3>/.test(longHtml) && /<h4 class="doc-h4"/.test(longHtml) && /<ol><li data-line="\d+"><span>When a request/.test(longHtml) && /<blockquote data-line="\d+">The work was never/.test(longHtml) && !/slide--cover/.test(longHtml),
      'doc prose: `##` → h3, `###` → h4, `1.` → a numbered list, `>` → a quote, one line each with its source line; a `#` is a chapter title, not a cover');
    const noted = t => JMD.lint(JMD.parse('---\nformat: jmd/3\nlayout: doc\ntitle: N\n---\n# T\nThe lead.\n\n' + t)).filter(f => /^note-/.test(f.rule)).map(f => f.level + ':' + f.rule);
    ok(!noted('A claim.[^a]\n\n[^a]: Its source.\n').length && noted('A claim.[^a]\n').join() === 'error:note-missing' && noted('A claim.\n\n[^a]: Its source.\n').join() === 'warning:note-unused', 'notes: a call with no text is an error, a text never called a warning');
    const bare = JMD.render(JMD.parse(paper.replace('author:', 'cover: none\ncontents: none\nauthor:')), { brand: {} });
    ok(!/sheet--cover|sheet--toc/.test(bare) && /sheet--cover/.test(longHtml) && /sheet--toc/.test(longHtml), '`cover: none` and `contents: none` leave the front out');
    ok(!/sheet--toc/.test(JMD.render(JMD.parse(paper.split('\n---\nnotes: A second chapter')[0]), { brand: {} })), 'a document of one chapter has no contents');
    ok(/>A \[\^x\] here\.<\/p>/.test(JMD.render(JMD.parse('---\nformat: jmd/3\nlayout: webpage\n---\n## T\n\nA [^x] here.\n'), {}).replace(/ data-line="\d+"/g, '')), 'outside a doc, `[^x]` is text');
    const docOf = (meta, body) => JMD.parse('---\nformat: jmd/3\nlayout: doc\ntitle: D\n---\n\n---\n' + meta + '\n---\n# Chapter\nThe lead.\n\n' + body + '\n');
    const hooked = docOf('intent: hook\nbg: indigo', 'Text.'), decided = docOf('intent: decide', '::: cards\n- A | a\n- B | b {.hero}\n:::');
    const hookHtml = JMD.render(hooked, {});
    ok(/<section class="slide slide--white"/.test(hookHtml) && /<div class="sheet sheet--opener slide--accent slide--hook slide--intent" data-intent="hook">.*<h2 class="slide-h2 doc-title" id="ch-1"[^>]*>Chapter<\/h2>.*The lead\..*<\/div><div class="sheet">/.test(hookHtml) && !/<div class="sheet">.*The lead/.test(hookHtml),
      'a dark intent on a chapter gives it an opening page in that form — its title and lead — and the reading goes on on white pages');
    ok(/slide--decide/.test(JMD.render(decided, {})) && !/slide--lavender|sheet--opener/.test(JMD.render(decided, {})), 'a light intent shapes the chapter\'s blocks, on white');
    const paged = JMD.parse('---\nformat: jmd/3\nlayout: doc\ntitle: D\n---\n\n---\n---\n# One\nThe lead.\n\nText.\n\n---\npage: yes\nintent: reveal\n---\n## The number\n\n::: metrics\n- 38 % | reopened {.hero}\n- 4 | tools\n:::\n\n---\npage: yes\nbg: indigo\n---\n::: statement\nOne sentence.\n:::\n\n---\n---\n# Two\nThe lead.\n\nText.\n');
    const pagedHtml = JMD.render(paged, {});
    ok(/<section class="slide slide--page"[^>]*><div class="sheet sheet--page slide--white slide--reveal slide--intent">/.test(pagedHtml) && /<div class="sheet sheet--page slide--indigo">/.test(pagedHtml) && /<div class="chrome-meta">One<\/div>/.test(pagedHtml.split('sheet--page')[1]),
      '`page: yes`: a page of its own in the flow, any intent and any bg, its running head the chapter it sits in');
    ok(JSON.stringify((pagedHtml.match(/class="toc-ch"><a href="#ch-\d+"/g) || []).map(x => x.slice(-6, -1))) === '["#ch-1","#ch-4"]' && !JMD.lint(paged).some(f => f.level === 'error' || /^doc-/.test(f.rule)),
      'a page is not a chapter: the contents skip it; the linter has nothing to say of its intent or its bg');
    ok(JSON.stringify(JMD.lint(hooked).filter(f => /^doc-/.test(f.rule)).map(f => f.rule)) === '["doc-bg"]', 'a chapter\'s bg is not drawn, and the linter says where a colored page goes (doc-bg)');
    const pics = JMD.render(docOf('notes: n', 'Text.\n\n![Beside](a.png){.right}\n\nMore.\n\n![Across](b.png){.cover}\n'), {});
    ok(/<div class="prose prose--long"><figure class="figure figure--right">/.test(pics) && /<figure class="figure figure--wide">/.test(pics) && !/split-media|cover-art/.test(pics), 'in a doc a `.right` image floats in the text, a `.cover` one spans the column — nothing beside or behind the page');
    ok(/<div class="doc-cols">/.test(JMD.render(docOf('columns: 2', 'Text.'), {})) && JMD.lint(docOf('columns: 3', 'Text.')).some(f => f.rule === 'columns' && f.level === 'error'), '`columns: 2` sets a chapter in two columns; 3 is an error');
    const reHead = JMD.withHeader(paper, '---\nformat: jmd/3\nlayout: doc\ntitle: New title\nsubtitle: New subtitle\n---');
    ok(reHead.startsWith('---\nformat: jmd/3\nlayout: doc\ntitle: New title\nsubtitle: New subtitle\n---\n\n---\nnotes: A chapter opens') && JMD.parse(reHead).slides.length === 2 && JMD.parse(reHead).lines.slice(-20).join('\n') === JMD.parse(paper).lines.slice(-20).join('\n'), 'withHeader: the header replaced, the chapters kept as they were');
    let headErr = ''; try { JMD.withHeader(paper, '---\nformat: jmd/3\nlayout: doc\n---\n# A chapter\n'); } catch (e) { headErr = e.message; }
    ok(/nothing after/.test(headErr), 'withHeader refuses a header followed by a chapter');
    // a slide taken out (1.40.0): the others byte for byte, a first slide written straight after the header included; never the last one
    const deck3 = '---\nformat: jmd/3\nlayout: slide\ntitle: T\n---\n\n# One\n\nA.\n\n---\nbg: dark\n---\n## Two\n\nB.\n\n---\n\n## Three\n\nC.\n';
    const heads = s => JMD.parse(s).slides.map(x => x.lines.find(l => /^#/.test(l))).join(' | ');
    let lastErr = ''; try { JMD.withoutChapter('---\nlayout: slide\n---\n# Only\n', 1); } catch (e) { lastErr = e.message; }
    let noErr = ''; try { JMD.withoutChapter(deck3, 4); } catch (e) { noErr = e.message; }
    ok(heads(JMD.withoutChapter(deck3, 1)) === '## Two | ## Three' && JMD.parse(JMD.withoutChapter(deck3, 1)).slides[0].meta.bg === 'dark' && heads(JMD.withoutChapter(deck3, 2)) === '# One | ## Three' && JMD.withoutChapter(deck3, 3).endsWith('## Two\n\nB.\n')
      && /only part left/.test(lastErr) && /no part 4: there are 3/.test(noErr), 'withoutChapter takes one slide out, the others kept; refuses the last one and a number past the end');
    const wrapped = JMD.render(JMD.parse('---\nformat: jmd/3\nlayout: doc\n---\n# T\nThe lead.\n\nOne sentence\nwritten on two lines.\n'), { brand: {} });
    ok(/<p data-line="\d+" data-span="2">One sentence written on two lines\.<\/p>/.test(wrapped), 'doc prose: a paragraph written over several lines is one paragraph, its first line and its span kept for the editor');
    execSync('node tools/build.mjs decks/samples/white-paper.jmd', BUILD);
    p = await open('file://' + join(root, 'build/white-paper.james-jmd.html')); await p.settle(300);
    const sheets = JSON.parse(await p.eval(`JSON.stringify([...document.querySelectorAll('.sheet')].map(s => ({ ch: [...document.querySelectorAll('.slide')].indexOf(s.closest('.slide')), tag: (s.querySelector('.slide-tag') || {}).textContent || '', front: s.classList.contains('sheet--cover') ? 'cover' : s.classList.contains('sheet--toc') ? 'toc' : '', head: s.querySelector('.chrome-meta').textContent, h: Math.round(s.getBoundingClientRect().height), w: Math.round(s.getBoundingClientRect().width) })))`));
    ok(await p.eval('document.body.classList.contains("layout-doc")') && await p.eval('jamesJmd.state.slides.length') === 2 && sheets.length === 5 && sheets[0].front === 'cover' && sheets[1].front === 'toc' && sheets[0].ch === 0 && sheets[1].ch === 0, `a Doc renders a cover, its contents and 2 chapters on 3 sheets — the front inside the first chapter, which stays slide 1 (${JSON.stringify(sheets)})`);
    ok(sheets[0].tag === '' && sheets.slice(1).every((s, i) => s.tag === String(i + 2).padStart(2, '0') + ' / 05') && sheets.every(s => Math.abs(s.h / s.w - 297 / 210) < 0.01), 'every sheet is A4 and numbered over the whole document, the cover counted and unmarked: 02 / 05 … 05 / 05');
    ok(sheets[2].head === 'Why operations teams lose a day a week' && sheets[3].ch === 0 && sheets[4].ch === 1 && sheets[4].head === 'Rolling it out without stopping the service', 'the running head is the chapter; a chapter starts on a new sheet');
    const front = JSON.parse(await p.eval(`JSON.stringify({ cover: [...document.querySelectorAll('.sheet--cover :is(h1,p)')].map(e => e.textContent),
      toc: [...document.querySelectorAll('.toc a')].map(a => [a.querySelector('.toc-t').textContent, a.querySelector('.toc-n').textContent, a.getAttribute('href'), String([...document.querySelectorAll('.sheet')].indexOf(document.querySelector(a.getAttribute('href')).closest('.sheet')) + 1)]),
      calls: [...document.querySelectorAll('sup.fn a')].map(a => a.textContent + a.getAttribute('href')), notes: [...document.querySelectorAll('.doc-notes > li')].map(li => li.id + ' ' + li.closest('.sheet').querySelector('.slide-tag').textContent) })`));
    ok(front.cover[0] === 'Northwind Ops — the operations white paper' && /^What a day a week/.test(front.cover[1]) && front.cover[2] === 'Northwind Research · 2026-10-27', 'the cover is drawn from the header: title, subtitle, author · date', JSON.stringify(front.cover));
    // the page each line names is the sheet its heading landed on — read, not written down: the fonts of the tree decide where it lands
    ok(JSON.stringify(front.toc.map(t => t.slice(0, 3))) === JSON.stringify([['Why operations teams lose a day a week', '3', '#ch-1'], ['Where the time goes', '3', '#ch-1-1'], ['What a gathered workspace changes', front.toc[2][3], '#ch-1-2'], ['Rolling it out without stopping the service', '5', '#ch-2'], ['Start with one queue', '5', '#ch-2-1'], ['Bring the rota in', '5', '#ch-2-2'], ['Let the report write itself', '5', '#ch-2-3']]) && front.toc.every(t => t[1] === t[3]),
      'the contents list the chapters and their `##`, each with the page it landed on and a link to it', JSON.stringify(front.toc));
    ok(JSON.stringify(front.calls) === '["1#ch-1-n1","2#ch-1-n2"]' && JSON.stringify(front.notes) === '["ch-1-n1 04 / 05","ch-1-n2 04 / 05"]', 'notes: numbered in the order called, gathered at the end of their chapter', JSON.stringify(front));
    ok(JSON.parse(await p.eval('JSON.stringify(jamesJmd.state.lint)')).every(f => f.rule !== 'overflow'), 'no piece crosses the foot of a sheet');
    // a chapter far longer than a page: forty paragraphs, a heading near every page break, a list longer than a page
    const many = Array.from({ length: 40 }, (_, i) => (i % 7 === 6 ? '## Section ' + i + '\n\n' : '') + 'Paragraph ' + i + ' — ' + 'the text runs on and on so that a page holds only a dozen of these. '.repeat(3)).join('\n\n');
    const steps = Array.from({ length: 45 }, (_, i) => (i + 1) + '. Step ' + (i + 1) + ' of a procedure that does not fit on one page.').join('\n');
    await p.eval(`jamesJmd.load(${JSON.stringify('---\nformat: jmd/3\nlayout: doc\ntitle: Long\n---\n# A long chapter\n\n' + many + '\n\n' + steps + '\n')}, "long.jmd"); true`); await p.settle(400);
    const flow = JSON.parse(await p.eval(`JSON.stringify((() => { const sh = [...document.querySelectorAll('.sheet:not(.sheet--front)')]; const k = sh[0].getBoundingClientRect().width / 1280;
      return { n: sh.length, last: sh.map(s => { const b = s.querySelector('.body-pad'); const prose = b.lastElementChild; const el = prose && (prose.lastElementChild || prose); return el ? el.tagName : ''; }),
        bottoms: sh.map(s => { const r0 = s.getBoundingClientRect(); return Math.max(0, ...[...s.querySelectorAll('.body-pad p, .body-pad li, .body-pad h3')].map(e => (e.getBoundingClientRect().bottom - r0.top) / k)); }),
        paras: document.querySelectorAll('.sheet p').length, items: document.querySelectorAll('.sheet ol > li').length, lists: document.querySelectorAll('.sheet ol').length,
        starts: [...document.querySelectorAll('.sheet ol')].map(o => o.style.getPropertyValue('--ol-start') || '1') }; })())`));
    ok(flow.n >= 4 && flow.paras === 40 && flow.items === 45, `a long chapter flows onto ${flow.n} sheets, nothing lost: 40 paragraphs, 45 steps`);
    ok(flow.bottoms.every(b => b <= 1680), 'every sheet stops above its limit', JSON.stringify(flow.bottoms.map(Math.round)));
    ok(flow.last.every(t => t !== 'H3'), 'a heading never ends a sheet: it goes over with what it heads', JSON.stringify(flow.last));
    ok(flow.lists >= 2 && flow.starts[1] !== '1', 'a numbered list longer than a page is cut between two items and its numbering goes on', JSON.stringify(flow.starts));
    // a paragraph longer than a page is cut between two lines, never lost, never orphaned; two columns fill and balance
    const runOn = 'This paragraph runs over several pages without a single break, as a dense report sometimes does. '.repeat(70).trim();
    const colsDoc = '---\nformat: jmd/3\nlayout: doc\ntitle: Cut\ncontents: none\ncover: none\n---\n# One paragraph\nIts lead.\n\n' + runOn + '\n\n---\ncolumns: 2\n---\n# Two columns\nThe lead spans both.\n\n' + Array.from({ length: 14 }, (_, i) => 'Column paragraph ' + i + ' — ' + 'set in two columns, it reads like a journal and fills them one after the other. '.repeat(3)).join('\n\n') + '\n';
    await p.eval(`jamesJmd.load(${JSON.stringify(colsDoc)}, "cut.jmd"); true`); await p.settle(400);
    const cutOf = JSON.parse(await p.eval(`JSON.stringify((() => { const parts = [...document.querySelectorAll('.slide:first-child p[data-part]')]; const sh = [...document.querySelectorAll('.sheet')]; const k = sh[0].getBoundingClientRect().width / 1280;
      const lines = parts.map(p => new Set([...p.getClientRects()].length ? (() => { const r = document.createRange(); r.selectNodeContents(p); return [...r.getClientRects()].map(x => Math.round(x.top)); })() : []).size);
      const cols = [...document.querySelectorAll('.doc-cols')];
      return { n: parts.length, text: parts.map(p => p.textContent).join(''), line: [...new Set(parts.map(p => p.dataset.line))], sheets: parts.map(p => sh.indexOf(p.closest('.sheet'))), lines,
        bottoms: sh.map(s => { const r0 = s.getBoundingClientRect(); return Math.max(0, ...[...s.querySelectorAll('.body-pad p')].map(e => ([...e.getClientRects()].pop() || { bottom: r0.top }).bottom - r0.top)) / k; }),
        cols: cols.map(c => ({ end: c.classList.contains('doc-cols--end'), past: [...c.querySelectorAll('p')].some(p => [...p.getClientRects()].some(r => r.left > c.getBoundingClientRect().right - 1)) })),
        colParas: document.querySelectorAll('.doc-cols p').length, colTexts: [...document.querySelectorAll('.doc-cols p')].map(p => p.textContent).join('|').split('Column paragraph').length - 1 }; })())`));
    ok(cutOf.n >= 2 && cutOf.text.replace(/\s+/g, ' ').trim() === runOn && cutOf.line.length === 1 && cutOf.sheets.every((s, i) => i === 0 || s === cutOf.sheets[i - 1] + 1), `a paragraph longer than a page is cut between two lines over ${cutOf.n} sheets, not a word lost, every part its source line`, JSON.stringify(cutOf.sheets));
    ok(cutOf.lines.every(l => l >= 2) && cutOf.bottoms.every(b => b <= 1680.5), 'no part shorter than two lines, none past the foot', JSON.stringify({ lines: cutOf.lines, bottoms: cutOf.bottoms.map(Math.round) }));
    ok(cutOf.cols.length >= 2 && cutOf.cols.every(c => !c.past) && cutOf.cols.slice(0, -1).every(c => !c.end) && cutOf.cols[cutOf.cols.length - 1].end && cutOf.colTexts === 14, `two columns: ${cutOf.cols.length} sheets filled column after column, nothing pushed past the second, the last balanced, all 14 paragraphs there`, JSON.stringify(cutOf.cols));
    // the editor: a part of the cut paragraph, on a page of the second chapter's neighbour, opens the whole paragraph in place
    await p.eval('jamesJmd.show(1); jamesJmd.state.editing || jamesJmd.edit(); true'); await p.settle(80);
    await p.eval('document.querySelectorAll(".slide:first-child p[data-part]")[1].click(); true'); await p.settle(80);
    const ed = JSON.parse(await p.eval('JSON.stringify({ i: jamesJmd.state.i, text: document.activeElement.classList.contains("is-inline") && document.activeElement.textContent, hidden: [...document.querySelectorAll(".slide:first-child p[data-part]")].filter(p => p.hidden).length })'));
    ok(ed.i === 0 && ed.text === runOn && ed.hidden === cutOf.n - 1, 'a click on the second part of a cut paragraph, from another chapter: that chapter becomes current, the whole paragraph opens in place in its first part', JSON.stringify({ i: ed.i, hidden: ed.hidden, len: ed.text && ed.text.length }));
    await p.eval('document.activeElement.textContent = "A short paragraph now."; document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); true'); await p.settle(200);
    ok((await p.eval('jamesJmd.state.src')).includes('Its lead.\n\nA short paragraph now.\n\n---\ncolumns: 2') && await p.eval('document.querySelectorAll(".slide:first-child p[data-part]").length') === 0, 'committed: the paragraph is written back on its line, its other parts gone with it');
    const spread = '---\nformat: jmd/3\nlayout: doc\ntitle: S\n---\n# T\nThe lead.\n\nA paragraph written\nover three lines\nof source.\n\nAfter.\n';
    await p.eval(`jamesJmd.load(${JSON.stringify(spread)}, "spread.jmd"); jamesJmd.state.editing || jamesJmd.edit(); true`); await p.settle(200);
    await p.eval('document.querySelector("p[data-span]").click(); true'); await p.settle(60);
    const spreadText = await p.eval('document.activeElement.textContent');
    await p.eval('document.activeElement.textContent = "One line now."; document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); true'); await p.settle(150);
    ok(spreadText === 'A paragraph written over three lines of source.' && (await p.eval('jamesJmd.state.src')).endsWith('# T\nThe lead.\n\nOne line now.\n\nAfter.\n'), 'a paragraph written over several lines is edited in place as one text and written back on one line');
    await p.eval('jamesJmd.edit(); true');
    await p.close();
    cli('pdf decks/samples/white-paper.jmd -o build/white-paper.pdf');
    const paperInfo = execSync('pdfinfo build/white-paper.pdf', { cwd: root }).toString();
    ok(/Pages:\s+5/.test(paperInfo) && /\(A4\)/.test(paperInfo), 'jmd pdf: the white paper prints on 5 A4 pages, its sheets — cover and contents included', paperInfo);
    cli('render decks/samples/white-paper.jmd -o build/white-paper-pages');
    ok(existsSync(join(root, 'build/white-paper-pages/slide-05.png')) && readFileSync(join(root, 'build/white-paper-pages/slide-05.png')).readUInt32BE(20) === 1122, 'jmd render: one 794×1122 PNG per sheet, not per chapter');

    // Story: 9:16, one screen per `---`, presented like slides, posted as 1080×1920 images or a carousel PDF
    const carousel = readFileSync(join(root, 'decks/samples/carousel.jmd'), 'utf8');
    ok(JMD.layout(JMD.parse(carousel)) === 'story' && JMD.lint(JMD.parse(carousel)).every(f => f.level !== 'error'), 'story: the carousel sample is clean');
    execSync('node tools/build.mjs decks/samples/carousel.jmd', BUILD);
    p = await open('file://' + join(root, 'build/carousel.james-jmd.html')); await p.settle(300);
    ok(await p.eval('document.body.classList.contains("layout-story")') && await p.eval('document.querySelectorAll(".slide").length') === 6 && await p.eval('document.querySelectorAll(".slide.is-active").length') === 1, 'a Story renders 6 screens, one active at a time');
    const srect = JSON.parse(await p.eval('(r => JSON.stringify({w: r.width, h: r.height}))(document.querySelector(".slide").getBoundingClientRect())'));
    ok(Math.abs(srect.h / srect.w - 16 / 9) < 0.01, `a screen has the 9:16 ratio (${Math.round(srect.w)}×${Math.round(srect.h)})`);
    ok(await p.eval('[...document.querySelectorAll("style")].some(s => /@page\\s*\\{\\s*size:\\s*1080px 1920px/.test(s.textContent))'), 'the runtime switched @page to 1080×1920 px');
    await p.key('ArrowRight');
    ok(await p.eval('document.querySelector(".slide.is-active .slide-tag").textContent') === '02 / 06' && !(await p.eval('document.body.classList.contains("motion-none")')), '→ moves to screen 02 / 06; motion stays on (a story is presented)');
    ok(JSON.parse(await p.eval('JSON.stringify(jamesJmd.state.lint)')).every(f => f.rule !== 'overflow'), 'no overflow on the sample screens (limit 1060 units)');
    const tallStory = carousel.replace(/\n---\nintent: act[\s\S]*$/, '') + '\n---\nnotes: too much.\n---\n## Too much for one screen\n' + Array(3).fill('::: cards\n- One | a line of text\n- Two | a line of text\n- Three | a line of text\n:::\n').join('\n');
    await p.eval(`jamesJmd.load(${JSON.stringify(tallStory)}, "tall.jmd"); true`); await p.settle(400);
    const sover = JSON.parse(await p.eval('JSON.stringify(jamesJmd.state.lint)')).filter(f => f.rule === 'overflow' && !f.block);
    ok(sover.length === 1 && sover[0].slide === 6 && /limit 1060/.test(sover[0].message) && /split the screen/.test(sover[0].message), 'overflow on a Story screen: measured against the 9:16 screen, the message says to split it', JSON.stringify(sover));
    await p.close();
    cli('pdf decks/samples/carousel.jmd -o build/carousel.pdf');
    const carInfo = execSync('pdfinfo build/carousel.pdf', { cwd: root }).toString();
    ok(/Pages:\s+6/.test(carInfo) && /810 x 1440 pts/.test(carInfo), 'jmd pdf: 6 pages of 1080×1920 px (810×1440 pt) — a carousel', carInfo);
    cli('render decks/samples/carousel.jmd -o build/carousel-screens');
    const spng = readFileSync(join(root, 'build/carousel-screens/slide-03.png'));
    ok(spng.readUInt32BE(16) === 1080 && spng.readUInt32BE(20) === 1920, 'jmd render: each screen is a 1080×1920 PNG', spng.readUInt32BE(16) + '×' + spng.readUInt32BE(20));

    // Webpage: one continuous page, `---` opens a section as tall as its content
    const landing = readFileSync(join(root, 'decks/samples/landing.jmd'), 'utf8');
    ok(JMD.layout(JMD.parse(landing)) === 'webpage' && JMD.lint(JMD.parse(landing)).every(f => f.level !== 'error'), 'webpage: the landing sample is clean');
    execSync('node tools/build.mjs decks/samples/landing.jmd', BUILD);
    p = await open('file://' + join(root, 'build/landing.james-jmd.html')); await p.settle(300);
    const heights = JSON.parse(await p.eval('JSON.stringify([...document.querySelectorAll(".slide")].map(s => Math.round(s.getBoundingClientRect().height)))'));
    ok(await p.eval('document.body.classList.contains("layout-webpage")') && heights.length === 6 && new Set(heights).size > 2 && heights.every(h => h > 100), `a Webpage renders 6 sections, each as tall as its content (${heights.join(', ')})`);
    ok(await p.eval('[...document.querySelectorAll(".slide")].every(s => getComputedStyle(s).opacity === "1")') && await p.eval('[...document.querySelectorAll(".slide-chrome")].filter(c => getComputedStyle(c).display !== "none").length') === 1 && await p.eval('[...document.querySelectorAll(".slide-tag")].every(t => getComputedStyle(t).display === "none")'), 'every section is visible; the brand chrome once, at the top; no page numbers');
    ok(await p.eval('[...document.querySelectorAll("style")].some(s => /210mm 297mm/.test(s.textContent))'), 'printed, a Webpage flows onto A4');
    const tallWeb = landing + '\n---\nnotes: long.\n---\n## A long section\n' + Array(6).fill('::: metrics\n- 1 | one | a\n- 2 | two | b\n- 3 | three | c\n- 4 | four | d\n:::\n').join('\n');
    await p.eval(`jamesJmd.load(${JSON.stringify(tallWeb)}, "tall.jmd"); true`); await p.settle(400);
    ok(JSON.parse(await p.eval('JSON.stringify(jamesJmd.state.lint)')).every(f => f.rule !== 'overflow') && await p.eval('document.querySelectorAll(".slide").length') === 7, 'a Webpage section has no bottom: six blocks in a row is not an overflow');
    await p.close();
    cli('pdf decks/samples/landing.jmd -o build/landing.pdf');
    const landInfo = execSync('pdfinfo build/landing.pdf', { cwd: root }).toString();
    ok(/Pages:\s+[12]\b/.test(landInfo) && /\(A4\)/.test(landInfo), 'jmd pdf: a Webpage prints onto one or two A4 sheets', landInfo);
    cli('render decks/samples/landing.jmd -o build/landing-sections');
    const wpng = readFileSync(join(root, 'build/landing-sections/slide-02.png')), wpng3 = readFileSync(join(root, 'build/landing-sections/slide-03.png'));
    ok(wpng.readUInt32BE(16) === 1280 && wpng.readUInt32BE(20) > 300 && wpng3.readUInt32BE(16) === 1280 && wpng3.readUInt32BE(20) !== wpng.readUInt32BE(20), `jmd render: a section is a 1280 × its-own-height PNG (${wpng.readUInt32BE(20)}, ${wpng3.readUInt32BE(20)})`);
  }

  console.log('\n14. Security: Chromium renders hostile content (spec/security.md §3)');
  {
    const { assertPublicHost, isPrivateAddress, requestOnce, guard, LIMITS } = await import('../lib/jmd.mjs');
    const { BLOCKED_URLS, sweep } = await import('./cdp.mjs');
    const { resolveAssets } = await import('./build.mjs');
    // a page that tries to reach a local server four ways; the render page (network: false) reaches nothing
    let hits = []; const pixel = createServer((q, r) => { hits.push(q.url); r.end('x'); }).listen(8797);
    const netPath = join(tmp, 'net.html');
    writeFileSync(netPath, '<!doctype html><html><body><img src="http://127.0.0.1:8797/img"><link rel="stylesheet" href="http://127.0.0.1:8797/css"><script>fetch("http://127.0.0.1:8797/fetch").catch(()=>{}); new Image().src="http://127.0.0.1:8797/beacon"; document.body.append("rendered")</script></body></html>');
    const failed = [];
    p = await browser.page('file://' + netPath, { network: false }); p.on('Network.loadingFailed', e => failed.push(e.blockedReason)); await p.settle(300);
    ok(hits.length === 0 && (await p.eval('document.body.lastChild.textContent')) === 'rendered', 'a render page reaches no host: image, stylesheet, fetch and beacon all blocked, the page still renders', hits.join(','));
    await p.close();
    p = await browser.page('file://' + netPath); await p.settle(300);
    ok(hits.length >= 3, 'the same page with the network on hits the server (the block above was the block, not a test artefact)', hits.join(','));
    await p.close(); pixel.close();
    ok(BLOCKED_URLS.includes('http://*') && BLOCKED_URLS.includes('https://*') && BLOCKED_URLS.includes('ws://*') && !BLOCKED_URLS.some(u => /^(file:|data:)/.test(u)), 'the block covers every scheme but file:// and data:');
    // the browser dies with its process: a node ended by SIGTERM (a client closing an MCP server) or Ctrl-C leaves no Chrome behind
    {
      const child = spawn(process.execPath, ['-e', 'import("./tools/cdp.mjs").then(async ({ Browser }) => { const b = await Browser.launch(); console.log(b.proc.pid + " " + b.profile); setInterval(() => {}, 1000); })'], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
      const [pid, profile] = (await new Promise(r => child.stdout.once('data', d => r(String(d).trim())))).split(' ');
      const isAlive = p => { try { process.kill(+p, 0); return true; } catch { return false; } };
      child.kill('SIGTERM');
      for (let i = 0; i < 30 && isAlive(pid); i++) await new Promise(r => setTimeout(r, 100));
      ok(!isAlive(pid) && !isAlive(child.pid), 'SIGTERM on the node that launched Chrome ends Chrome too (no orphan reparented to init)');
      sweep(); // the parent quit before Chrome had left its profile: the next launch's sweep takes the folder
      ok(!existsSync(profile) || Date.now() - statSync(profile).mtimeMs < 60_000, 'its profile is removed, or younger than the minute a launch in progress is granted');
    }
    // the sweep: a profile whose Chrome is gone leaves; one just created, without a lock yet, stays
    {
      const dead = mkdtempSync(join(tmpdir(), 'jmd-chrome-')); symlinkSync('host-2147483000', join(dead, 'SingletonLock'));
      const fresh = mkdtempSync(join(tmpdir(), 'jmd-chrome-'));
      sweep();
      ok(!existsSync(dead) && existsSync(fresh), 'sweep: a profile locked by a dead pid is removed, a fresh one without a lock is kept');
      rmSync(fresh, { recursive: true, force: true });
    }
    // the deck the samples build: a deck with an https image renders and lints without a request (lib goes through network: false)
    const jmdLib = await import('../lib/jmd.mjs');
    hits = []; const tracker = createServer((q, r) => { hits.push(q.url); r.end('x'); }).listen(8798);
    const tracked = fixed.replace('::: metrics', '![pixel](http://127.0.0.1:8798/t.png)\n\n::: metrics');
    const rl = await jmdLib.lintDom(tracked);
    ok(hits.length === 0 && rl.slides === 4, 'jmd lint (dom) on a deck pointing at a tracker: zero outgoing request', hits.join(','));
    tracker.close(); jmdLib.closeBrowser();
    // a flowchart takes the height its slide has left: two nested frames under a title on two lines and a lead used to run
    // 129 px past the limit; now the drawing gives way first, its type kept at 14 px or more, and the slide is neither cut nor zoomed
    // (a public brand: the format's own repo has no house brand, and this test runs there too)
    const roomy = '---\nformat: jmd/1\nlayout: slide\nbrand: mono\ntitle: t\n---\n# Des données adhérents sans ressaisie\nDeux synchronisations, une seule connexion pour les adhérents.\n\n::: diagram\nflowchart LR\n  subgraph SSO [Connexion des adhérents : Keylock ou SSO]\n    subgraph S1 [Synchronisation Eudonet / Jamespot]\n      E1[Eudonet] <-->|Comptes adhérents| J[Jamespot]\n      E1 -->|Inscrits aux événements| J\n    end\n    subgraph S2 [Synchronisation Eudonet / Ubicast]\n      E2[Eudonet] -->|Droits d\'accès aux replays par utilisateur| U[Ubicast]\n    end\n  end\n:::\n';
    const roomed = await jmdLib.lintDom(roomy);
    ok(!roomed.findings.some(f => f.rule === 'overflow' || f.rule === 'fit'), 'a flowchart shrinks into the height its slide has left before the slide is zoomed or refused', roomed.findings.map(f => f.rule + ' ' + f.message).join(' | '));
    // SSRF: the fetch of a brand or a logo never joins the inside
    const refused = async u => { try { await assertPublicHost(u); return null; } catch (e) { return e.message; } };
    ok((await refused('https://127.0.0.1/brand.yaml') || '').includes('private address') && (await refused('https://169.254.169.254/latest/meta-data') || '').includes('private address') && (await refused('https://localhost/x') || '').includes('private address') && (await refused('https://10.0.0.1/x')) && (await refused('https://[::1]/x')), 'brand fetch: loopback, the metadata endpoint, localhost, RFC 1918 and ::1 are refused');
    ok(['0.0.0.0', '100.64.1.1', '172.16.0.1', '172.31.255.255', '192.168.0.1', '::ffff:10.0.0.1', 'fd12::1', 'fe80::1'].every(isPrivateAddress) && ['8.8.8.8', '172.32.0.1', '2606:4700::1111', '::ffff:1.1.1.1'].every(a => !isPrivateAddress(a)), 'private ranges: v4, v4-mapped v6, unique-local, link-local — and public ones pass');
    ok((await refused('https://example.com/brand.yaml')) === null, 'a public host passes');
    // the IPv6 forms that carry an IPv4 — what the URL parser hands the guard: `[::ffff:127.0.0.1]` arrives as `[::ffff:7f00:1]`
    const hex = ['https://[::ffff:7f00:1]/x', 'https://[::ffff:a9fe:a9fe]/x', 'https://[::ffff:127.0.0.1]/x', 'https://[64:ff9b::7f00:1]/x', 'https://[64:ff9b:1::a9fe:a9fe]/x', 'https://[2002:7f00:1::]/x', 'https://[2001:0:1234::1]/x', 'https://[::]/x', 'https://[::ffff:0:0]/x'];
    const hexVerdicts = await Promise.all(hex.map(refused));
    ok(hexVerdicts.every(v => (v || '').includes('private address')), 'IPv4 inside IPv6 — mapped (hex and dotted), NAT64, 6to4, Teredo — is read and refused', hex.filter((_, i) => !hexVerdicts[i]).join(' '));
    ok(['::ffff:808:808', '::ffff:1.1.1.1', '2606:4700::1111', '2002:808:808::', '64:ff9b::808:808'].every(a => !isPrivateAddress(a)) && isPrivateAddress('not-an-address'), 'public IPv6 forms pass, an unreadable address is refused');
    // one resolution: the socket goes to the address the guard vetted, whatever DNS says next (a rebinding answer changes nothing)
    const pinHost = createServer((q, r) => r.end('pinned: yes')).listen(8798);
    const pinnedBody = await requestOnce('http://never-resolves.invalid:8798/brand.yaml', [{ address: '127.0.0.1', family: 4 }], 10_000).then(r => r.body.toString(), e => 'error: ' + e.message);
    pinHost.close();
    ok(pinnedBody === 'pinned: yes', 'the fetch connects to the vetted address, not to a second DNS resolution (a host that does not resolve is reached through its pinned address)', pinnedBody);
    const bigHost = createServer((q, r) => { r.write('x'.repeat(4000)); r.end('x'.repeat(4000)); }).listen(8799);
    const capped = await requestOnce('http://never-resolves.invalid:8799/big', [{ address: '127.0.0.1', family: 4 }], 5000).then(() => 'read it all', e => e.message);
    bigHost.close();
    ok(/larger than 5000/.test(capped), 'a body above the cap is cut while it streams, not after it was read', capped);
    // ceilings before the browser
    const many = '---\nformat: jmd/1\n---\n' + '---\nbg: white\n---\n## Slide\n'.repeat(LIMITS.slides + 1);
    let gErr = ''; try { guard(many); } catch (e) { gErr = e.message; } ok(gErr.includes(String(LIMITS.slides)), 'more than 200 slides is refused with the limit in the message');
    gErr = ''; try { guard('x'.repeat(LIMITS.sourceBytes + 1)); } catch (e) { gErr = e.message; } ok(gErr.includes('2 MB'), 'a source above 2 MB is refused with the limit in the message');
    gErr = ''; try { await jmdLib.build(many); } catch (e) { gErr = e.message; } ok(gErr.includes('200'), 'build refuses too, before touching anything');
    const heavy = join(tmp, 'heavy'); mkdirSync(heavy, { recursive: true });
    for (let i = 0; i < 3; i++) writeFileSync(join(heavy, `big${i}.png`), Buffer.alloc(7 * 1024 * 1024, i));
    gErr = ''; try { resolveAssets('---\nformat: jmd/1\n---\n## x\n![a](big0.png)\n![b](big1.png)\n![c](big2.png)\n', heavy); } catch (e) { gErr = e.message; }
    ok(gErr.includes('20 MB'), 'images above 20 MB together are refused with the limit in the message');
    { // the ceiling is checked on sizes: a sparse 3 GB file is refused without being read (reading it would take seconds and gigabytes)
      const sparse = join(heavy, 'sparse.png'); const fd = openSync(sparse, 'w'); ftruncateSync(fd, 3 * 1024 * 1024 * 1024); closeSync(fd);
      const t0 = Date.now(); gErr = ''; try { resolveAssets('---\nformat: jmd/1\n---\n## x\n![a](sparse.png)\n', heavy); } catch (e) { gErr = e.message; }
      ok(gErr.includes('20 MB') && Date.now() - t0 < 500, 'a 3 GB file is refused by its size, before it is read', `${Date.now() - t0} ms`);
    }
    { // a source with a header and no slide renders to a small image, not to a 0×0 canvas or a rejected viewport
      const empty = await jmdLib.render('---\nformat: jmd/1\nlayout: webpage\n---\n', { scale: 0.5 });
      const sheet = await jmdLib.render('---\nformat: jmd/1\n---\n', { scale: 0.5, sheet: true });
      ok(Array.isArray(empty) && empty.length === 0 && Buffer.isBuffer(sheet) && sheet.length > 60, 'render with zero slides: no per-slide image, and a sheet that is a valid PNG', `${empty && empty.length} / ${sheet && sheet.length}`);
    }
    ok(readFileSync(join(root, 'tools/cdp.mjs'), 'utf8').includes("'--disable-extensions'"), 'Chromium opens with the hardening flags');
    /* The container is the service's, not the format's: this file ships without mcp/ (PUBLIC.md), so the assertion is made
       where the Dockerfile is and skipped where it is not — never dropped, never a failure for the absence. */
    if (existsSync(join(root, 'mcp/Dockerfile'))) {
      const dockerfile = readFileSync(join(root, 'mcp/Dockerfile'), 'utf8');
      ok(!dockerfile.includes('\nUSER root') && /\nUSER jmd\n/.test(dockerfile), 'the container runs as jmd');
    }
  }

  // §15 — image banks (spec/images.md): a brand declares them, a deck says img:<bank>/<slug>, the build fetches and embeds; refusals are linter errors
  {
    const jmdLib = await import('../lib/jmd.mjs'); const im = await import('../tools/images.mjs');
    process.env.JMD_BRAND_HTTP = '1'; process.env.JMD_CACHE_DIR = join(tmp, 'imgcache');
    const png = readFileSync(join(root, 'decks/samples/assets', readdirSync(join(root, 'decks/samples/assets')).find(f => /\.(png|svg)$/.test(f))));
    const isSvg = png.slice(0, 5).toString() === '<?xml' || png.slice(0, 4).toString() === '<svg';
    const ext = isSvg ? 'svg' : 'png', mime = isSvg ? 'image/svg+xml' : 'image/png';
    let indexHits = 0, fileHits = 0;
    const index = `# test bank\n- slug: hero-team\n  file: photos/hero-team.${ext}\n  caption: L'équipe au complet, bras levés, en extérieur\n  tags: [équipe, joie, extérieur]\n  kind: photo\n  fit: [cover, wide]\n  status: approved\n  source: test\n  added: 2026-09-19\n\n- slug: old-logo\n  file: logos/old-logo.${ext}\n  caption: Ancien logo\n  tags: [logo]\n  kind: logo\n  fit: [inline]\n  status: retired\n  source: test\n  added: 2026-01-01\n\n- slug: sketch\n  file: illustrations/sketch.${ext}\n  caption: Un croquis pas encore validé, réunion d'équipe\n  tags: [croquis, réunion]\n  kind: illustration\n  fit: [right]\n  status: draft\n  source: test\n  added: 2026-09-19\n\n- slug: not-an-image\n  file: photos/not-an-image.${ext}\n  caption: Un fichier qui ment sur son type\n  tags: [piège]\n  kind: photo\n  fit: [right]\n  status: approved\n  source: test\n  added: 2026-09-19\n`;
    const bank = createServer((q, r) => {
      if (q.url === '/bank/images.yaml') { indexHits++; r.setHeader('content-type', 'text/yaml'); r.end(index); }
      else if (q.url === `/bank/photos/not-an-image.${ext}`) { r.setHeader('content-type', 'text/html'); r.end('<html>nope</html>'); }
      else if (/^\/bank\/(photos|logos|illustrations)\//.test(q.url)) { fileHits++; r.setHeader('content-type', mime); r.end(png); }
      else if (q.url === '/pic/ok.png') { r.setHeader('content-type', 'application/octet-stream'); r.end(png); } // the server's word is not trusted: the bytes are
      else if (q.url === '/pic/page.png') { r.setHeader('content-type', 'image/png'); r.end('<html>nope</html>'); }
      else { r.statusCode = 404; r.end(); }
    }).listen(8796);
    const brandYaml = 'name: Bank\nprimary: "#112233"\nimages:\n  test: http://127.0.0.1:8796/bank/\n';
    const brand = await jmdLib.resolveBrand(brandYaml);
    ok(brand.banks && brand.banks.test === 'http://127.0.0.1:8796/bank/', 'a brand declares its banks: images: { prefix: folder } parsed and normalized with a trailing slash');
    const deck = (refs) => '---\nformat: jmd/1\ntitle: Bank\n---\n# Bank\n\n' + refs.map((r, i) => `---\n---\n## Slide ${i + 1}\n\n![x](${r}){.right}`).join('\n\n') + '\n'; // one image per slide (one .right each)
    // lint: every kind of refusal is a missing-asset error that says why; a draft is a warning; a good one passes
    const l = jmdLib.lint(deck(['img:test/hero-team', 'img:test/nope', 'img:test/old-logo', 'img:test/sketch', 'img:other/x', 'img:test/not-an-image']), { images: await jmdLib.bankImages(deck(['img:test/hero-team', 'img:test/nope', 'img:test/old-logo', 'img:test/sketch', 'img:other/x', 'img:test/not-an-image']), brand) });
    const msg = rule => l.findings.filter(f => f.rule === rule).map(f => f.message);
    ok(l.errors === 3 && msg('missing-asset').some(m => /no image "nope"/.test(m)) && msg('missing-asset').some(m => /unknown bank "other"/.test(m)) && msg('missing-asset').some(m => /not an image/.test(m)), 'lint: an unknown slug, an unknown bank, a file that is not an image — three missing-asset errors that say why', JSON.stringify(msg('missing-asset')));
    ok(l.warnings === 2 && msg('image-draft')[0].includes('draft') && msg('image-retired')[0].includes('retired') && !msg('missing-asset').some(m => /retired/.test(m)), 'lint: a draft image passes with a warning; a retired one still builds, with a warning (an old deck must find it — spec/images.md, decision 5)');
    ok(!l.findings.some(f => f.level === 'error' && /hero-team/.test(f.message)), 'lint: an approved image is not an error');
    const noBank = jmdLib.lint(deck(['img:test/hero-team']), { images: await jmdLib.bankImages(deck(['img:test/hero-team']), 'slate') });
    ok(noBank.errors === 1 && noBank.findings.find(f => f.level === 'error').message.includes('no image bank declared'), 'a brand without banks: img: is an error naming the cause (slate declares none)');
    // build: the image is embedded as a data URI, the deck depends on nothing
    const html = await jmdLib.build(deck(['img:test/hero-team']), { brand, name: 'bank.jmd' });
    ok(html.includes(`"img:test/hero-team":"data:${mime};base64,`) && !html.includes('127.0.0.1:8796/bank/photos'), 'build: the bank image is embedded as a data URI, no URL left in the page');
    // cache: a second build reads the index and the file from disk, not from the bank
    const before = { i: indexHits, f: fileHits };
    await jmdLib.build(deck(['img:test/hero-team']), { brand, name: 'bank.jmd' });
    ok(indexHits === before.i && fileHits === before.f && existsSync(process.env.JMD_CACHE_DIR), 'cache: the second build touches neither the index nor the file on the bank');
    // search: words against caption and tags, accents ignored, kind narrows, retired never shown
    const s1 = await jmdLib.imageSearch(brand, 'equipe exterieur');
    ok(s1.hits.length >= 1 && s1.hits[0].ref === 'img:test/hero-team' && s1.hits[0].url.endsWith(`/bank/photos/hero-team.${ext}`), 'search: "equipe exterieur" finds the team photo first, with its img: reference and file URL', JSON.stringify(s1.hits.map(h => h.ref)));
    const s2 = await jmdLib.imageSearch(brand, 'logo');
    ok(!s2.hits.some(h => h.ref === 'img:test/old-logo'), 'search: a retired image is never proposed');
    const s3 = await jmdLib.imageSearch(brand, 'réunion', { kind: 'illustration' });
    ok(s3.hits.length === 1 && s3.hits[0].status === 'draft', 'search: kind narrows, a draft is shown with its status');
    // vendor: the images copied next to the deck, the source rewritten, the deck then builds from the folder alone
    const vdir = join(tmp, 'vendor'); mkdirSync(vdir, { recursive: true });
    const v = await jmdLib.vendor(deck(['img:test/hero-team', 'img:test/nope']), brand, vdir);
    ok(v.written.length === 1 && v.written[0] === `assets/test/hero-team.${ext}` && existsSync(join(vdir, v.written[0])) && v.jmd.includes(`(assets/test/hero-team.${ext})`) && !v.jmd.includes('(img:test/hero-team)') && v.refused['img:test/nope'], 'vendor: the resolvable image copied to assets/<bank>/<slug>.<ext>, the reference rewritten, the unresolvable one reported');
    const vlint = jmdLib.lint(v.jmd.replace(/!\[x\]\(img:test\/nope\)\{\.right\}\n\n?/, ''), { dir: vdir });
    ok(vlint.errors === 0, 'a vendored deck lints from its folder alone, no bank needed', JSON.stringify(vlint.findings.filter(f => f.level === 'error')));
    const byKindWord = await jmdLib.imageSearch(brand, 'photos', {});
    ok(byKindWord.hits.length >= 1 && byKindWord.hits.every(h => h.kind === 'photo'), 'search: the kind as a word of the query ("photos", "logo client") finds that kind without the kind argument', JSON.stringify(byKindWord.hits.map(h => h.slug + ':' + h.kind)));
    // the reference form is strict
    ok(!im.REF.test('img:test/Hero') && !im.REF.test('img:test/hero.png') && !im.REF.test('img:hero') && im.REF.test('img:test/hero-team'), 'img:<bank>/<slug>: lowercase, dashes, no extension, no shortcut');
    // fetchBytes: https only, a body above the cap refused
    ok(await im.fetchBytes('http://example.com/x').then(() => false, e => /https only/.test(e.message)), 'fetchBytes refuses plain http outside tests\' loopback');
    // an image by URL (spec/images.md): fetched through the door, checked by its bytes, embedded; every refusal says why
    const U = 'http://127.0.0.1:8796/pic/';
    const urlLint = await jmdLib.lintDom(deck([U + 'ok.png', U + 'page.png', U + 'missing.png', 'http://example.com/p.png', 'https://10.0.0.1/p.png']), { brand });
    const why = Object.fromEntries(urlLint.findings.filter(f => f.rule === 'missing-asset').map(f => [f.slide, f.message]));
    ok(urlLint.errors === 4 && !why[2] && /not an image/.test(why[3]) && /HTTP 404/.test(why[4]) && /https only/.test(why[5]) && /private address/.test(why[6]), 'URL images: a good one passes; a page, a 404, plain http and a private host are missing-asset errors with the reason', JSON.stringify(why));
    const urlHtml = await jmdLib.build(deck([U + 'ok.png']), { brand });
    ok(urlHtml.includes(`"${U}ok.png":"data:${mime};base64,`) && !urlHtml.includes(`src="${U}`), 'build: the URL image is embedded as a data URI — the deck never loads it live');
    const urlVendor = await jmdLib.vendor(deck([U + 'ok.png']), brand, vdir);
    ok(urlVendor.written.length === 1 && /^assets\/url\/ok-[0-9a-f]{8}\.(png|svg)$/.test(urlVendor.written[0]) && existsSync(join(vdir, urlVendor.written[0])) && urlVendor.jmd.includes('(' + urlVendor.written[0] + ')'), 'vendor: a URL image lands in assets/url/, the source rewritten', JSON.stringify(urlVendor.written));
    ok(im.sniff(Buffer.from('\x89PNG\r\n\x1a\n' + 'x'.repeat(8), 'latin1')) === 'image/png' && im.sniff(Buffer.from('<?xml version="1.0"?>\n<!-- c -->\n<svg xmlns="x">')) === 'image/svg+xml' && im.sniff(Buffer.from('<html><body>not an image</body></html>')) === null && im.sniff(Buffer.from('RIFF....WEBPVP8 ')) === 'image/webp', 'sniff: png, svg (after a prolog and a comment), webp by their bytes; html is not an image');
    bank.close();
  }

  // Pixel comparison against the internal reference deck, kept out of the repo (decks/private/, gitignored).
  const REF = join(root, 'decks/private/reference.jmd');
  if (existsSync(REF) && process.env.REFERENCE_PDF && existsSync(process.env.REFERENCE_PDF)) {
    console.log('\n11. Pixel comparison with the private reference deck');
    cli('pdf decks/private/reference.jmd -o build/reference.pdf');
    const cmp = execSync(`python3 tools/compare.py build/reference.pdf "${process.env.REFERENCE_PDF}" ${process.env.REFERENCE_PAGES || '4,5,6,16'}`, { cwd: root }).toString();
    const pct = [...cmp.matchAll(/^\s+\d+\s+\d+\s+([\d.]+)/gm)].map(x => +x[1]);
    ok(pct[0] < 0.05 && pct[2] < 0.05 && pct[3] < 0.05, 'timeline, statement, compare identical to the reference', cmp);
    ok(pct[1] < 11, 'metrics within the known 16/48 px eyebrow gap (decision 1)', cmp);
  } else console.log('\n  – no private reference deck / REFERENCE_PDF, pixel comparison skipped');
  if (!HOUSE) console.log('  – no house brand in this tree, the three type-calibrated assertions skipped (the two Garet faces, two click-to-edit gestures)');
  } // part b
} catch (e) {
  failed++; console.log('  ✗ crashed: ' + e.stack);
} finally {
  browser.close();
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
