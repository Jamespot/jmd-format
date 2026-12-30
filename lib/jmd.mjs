/* jmd service layer — the one implementation behind the CLI, the MCP server and (V3) the platform endpoint.
   lint(): static rules, pure Node.   lintDom(): + overflow measured in headless Chrome.
   build(): self-contained html.      pdf(): PDF buffer.      render(): one PNG per slide.      cover(): the first screen. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { buildHtml, resolveAssets, root, coreVersion, loadBrand, customBrand, parseBrand, deckBrand, markSymbol, brands, DEFAULT_BRAND, setBrandPaths, brandWarnings } from '../tools/build.mjs';
import { fontFaces, rasterMark, PNG_MAX, DECOR_READY, DECOR_SVG_MAX, decorSymbol, coverImage, COVER_IMAGE_MAX } from '../tools/safe.mjs';
import { officeFor } from '../tools/fonts.mjs';
import { banks, resolveImages, searchImages, vendor as vendorImages, withKept, keptUploads, keptImages } from '../tools/images.mjs';
export { withKept, keptUploads, keptImages }; // a stored deck's dropped pictures, kept past their box (tools/images.mjs)
import { stockOn, searchStock } from '../tools/stock.mjs';
import { fetchAt, requestOnce, assertPublicHost, isPrivateAddress } from '../tools/net.mjs';
import { pptxFromPage } from './pptx.mjs';
import { Browser } from '../tools/cdp.mjs';
import { takeTab, onShort } from './chrome-lane.mjs';

await import('../runtime/jmd-core.js'); // defines globalThis.JMD
const JMD = globalThis.JMD;

export const VERSION = coreVersion();
export { brands };
/* Hosted, a brand is an id, an https URL or the YAML itself — never a path (tools/build.mjs setBrandPaths). resolveBrand
   below is the door every hosted caller goes through, but the gate sits in loadBrand itself, because buildHtml falls back
   to the deck's own frontmatter `brand:` when no brand is passed: a caller that forgot to resolve would otherwise reopen it. */
export { setBrandPaths };

/** Resolve what a caller means by `brand` into a brand object: an id (themes/brands), a local .yaml path, the YAML text itself,
    or an https URL of a brand.yaml (whose `logo:` may be an SVG URL, absolute or relative to it). null → the deck's frontmatter
    `brand:`, resolved the same way, else DEFAULT_BRAND (`mono`, or what JMD_DEFAULT_BRAND says) — and this function is
    the single door every hosted path goes through: the tools, the room, a stored deck rebuilt, a cover rendered. Fetches are https-only, 200 KB, 10 s. */
/** `files.decorSvgs`: { element name → SVG text } given with a YAML text that names them by file, not kept anywhere yet — the
    drawings read from a PowerPoint (lib/pptx-drawings.mjs), drawn on a preview before anyone saves them. */
export async function resolveBrand(spec, jmd = '', files = {}) {
  spec = spec || deckBrand(jmd) || DEFAULT_BRAND;
  if (typeof spec === 'object') return spec;
  let b;
  const isUrl = u => typeof u === 'string' && (/^https:\/\//.test(u) || (process.env.JMD_BRAND_HTTP && /^http:\/\//.test(u))); // http only for tests
  let base = null; // the brand file's final URL (after its one allowed redirect): what a relative `logo:` or `fonts:` resolves against
  let ownFonts = false; // a brand.yaml by URL that names no `fonts:` gets the default (fonts/system.css, ours, on disk) — never looked for beside it
  if (isUrl(spec)) { const got = await fetchAt(spec, 200_000); base = got.url; const raw = parseBrand(got.text); ownFonts = !!raw.fonts; b = customBrand(raw, spec); }
  else if (/^https?:\/\//.test(spec)) throw new Error('brand URL: https only');
  else b = loadBrand(spec);
  if (b.logo && (/^https?:/.test(b.logo) || (/\.(svg|png)$/.test(b.logo) && base))) {
    const url = new URL(b.logo, base || undefined).href;
    if (!isUrl(url)) throw new Error('brand logo: https URLs only');
    if (/\.png$/i.test(new URL(url).pathname)) withRasterLogo(b, (await fetchAt(url, PNG_MAX)).body); // a PNG: the lockup's picture, nothing more (1.31.0)
    else withSvgLogo(b, await fetchText(url, 500_000));
    b.logo = 'custom'; b.logoUrl = url; // remembered so jmd_brand's YAML round-trips (logo: <url>)
  }
  // `fonts:` next to a brand.yaml URL (or an https URL): fetched, rebuilt from an allowlist (@font-face with data URIs only), embedded
  if (b.fonts && b.fonts !== 'custom' && (/^https?:/.test(b.fonts) || (base && ownFonts))) {
    const url = new URL(b.fonts, base || undefined).href; // relative to the brand file's final URL, like the logo
    b.fontsUrl = url; // remembered so jmd_brand's YAML round-trips (fonts: <url>)
    if (!isUrl(url)) throw new Error('brand fonts: https URLs only');
    let css; try { css = await fetchText(url, 4_000_000); } catch (e) { throw new Error(`brand fonts ${url}: ${e.message.replace(url + ': ', '')} — a fonts CSS (@font-face rules with woff2 data URIs) is expected next to the brand.yaml`); }
    b.fontsCss = fontFaces(css); b.fonts = 'custom';
    if (!b.fontsCss) throw new Error(`brand fonts ${url}: no usable @font-face (a fonts CSS is @font-face rules with woff2 data URIs, as tools/fontpack.py writes them)`);
    if (fontFaces.dropped.length) b.fontsDropped = fontFaces.dropped;
  }
  // the brand's own decor elements (1.49.0): an https SVG, or one beside a brand.yaml URL — fetched through the same door as the logo,
  // rebuilt by the same allowlist (checked here, so jmd_brand can say what it dropped); a ready element is ours, on disk
  const given = files && files.decorSvgs || {};
  for (const it of b.decorItems || []) {
    if (typeof given[it.name] === 'string' && !DECOR_READY.includes(it.svg) && !/^https?:/.test(it.svg)) {
      const r = decorSymbol(it.name, given[it.name], it.place, it.tint, it.fade); // throws on what is not an SVG at all
      (b.decorSvgs = b.decorSvgs || {})[it.name] = given[it.name];
      if (r.dropped.length) (b.decorDropped = b.decorDropped || []).push(it.name + ': ' + r.dropped.join(' '));
      continue;
    }
    if (DECOR_READY.includes(it.svg) || (!/^https?:/.test(it.svg) && !base)) continue; // a ready one, or a file beside a local brand.yaml (tools/build.mjs)
    const url = new URL(it.svg, base || undefined).href;
    if (!isUrl(url)) throw new Error(`brand decor ${it.name}: https URLs only`);
    let svg; try { svg = await fetchText(url, DECOR_SVG_MAX); } catch (e) { throw new Error(`brand decor ${it.name}: ${url}: ${e.message.replace(url + ': ', '')}`); }
    const r = decorSymbol(it.name, svg, it.place, it.tint, it.fade); // throws on what is not an SVG at all
    (b.decorSvgs = b.decorSvgs || {})[it.name] = svg; (b.decorUrls = b.decorUrls || {})[it.name] = url; it.svg = url; // by its absolute URL from here on, as the logo
    if (r.dropped.length) (b.decorDropped = b.decorDropped || []).push(it.name + ': ' + r.dropped.join(' '));
  }
  /* the charter's cover picture (`cover-image`, 2026-11-18): bytes given with a YAML text that names it (a preview of a proposal,
     never kept), else an https address — absolute, or beside a brand.yaml URL — fetched through the same door as the logo and
     judged by its bytes (a JPEG or a PNG, 600 KB at most); a file beside a local brand.yaml is read by the build */
  const ci = b['cover-image'];
  if (ci && ci !== 'custom') {
    if (files && files.coverImage) b.coverImageUri = coverImage(files.coverImage).uri;
    else if (/^https?:/.test(ci) || base) {
      const url = new URL(ci, base || undefined).href;
      if (!isUrl(url)) throw new Error('brand cover-image: https URLs only');
      let bytes; try { bytes = (await fetchAt(url, COVER_IMAGE_MAX)).body; } catch (e) { throw new Error(`brand cover-image ${url}: ${e.message.replace(url + ': ', '')}`); }
      try { b.coverImageUri = coverImage(bytes).uri; } catch (e) { throw new Error(`brand cover-image ${url}: ${e.message}`); }
      b.coverImageUrl = url; b['cover-image'] = url; // by its absolute URL from here on, as the logo
    } else if (!b.decorDir) throw new Error(`brand cover-image: ${ci} is a file beside a brand file, and this brand has no folder here — give the https URL of the picture, or the URL of the brand.yaml it sits beside`);
  }
  if (!base && !b.decorDir) for (const it of b.decorItems || []) if (!DECOR_READY.includes(it.svg) && !/^https?:/.test(it.svg) && !(b.decorSvgs && typeof b.decorSvgs[it.name] === 'string'))
    throw new Error(`brand decor ${it.name}: ${it.svg} is a file beside a brand file, and this brand has no folder here — give the https URL of the SVG, or the URL of the brand.yaml it sits beside`);
  b.banks = banks(b, base); // { prefix → https folder }: what `img:` references resolve against (spec/images.md)
  return b;
}
/** A logo SVG → the brand-mark symbol, rebuilt from the allowlist (tools/safe.mjs); what the sanitizer removed is kept for jmd_brand to say. */
export function withSvgLogo(b, svg) {
  b.markSvg = markSymbol(svg); b['logo-kind'] = 'vector';
  if (markSymbol.dropped.length) b.logoDropped = markSymbol.dropped; // scripts, handlers, external refs, unknown elements
  return b;
}
/** A PNG logo (1.31.0) → the brand-mark symbol as one picture. A picture is not a shape, so every decoration that draws the mark
    as a shape steps aside: the watermark becomes circles, a card's marker a letter, and the statement drops its blob (the
    runtime reads `logo-kind`). A brand that already chose a decoration that needs no mark keeps it. */
export function withRasterLogo(b, bytes) {
  b.markSvg = rasterMark(bytes).symbol; b['logo-kind'] = 'raster'; b.glyphs = '0';
  if (!b.watermark || b.watermark === 'mark') b.watermark = 'circles';
  if (!b['card-marker'] || b['card-marker'] === 'mark' || b['card-marker'] === 'glyphs') b['card-marker'] = 'letter';
  return b;
}
/** The network door is tools/net.mjs (spec/security.md §3): the guard, the pinned connection, one same-origin redirect, a capped body. */
const fetchText = async (url, max) => (await fetchAt(url, max)).text;
export { requestOnce, assertPublicHost, isPrivateAddress };
export const FORMAT = 'jmd/' + JMD.FORMAT_MAX;

/** Ceilings, checked before anything touches the disk or the browser (spec/security.md §3): a 5 000-slide deck is a memory bomb on an XS instance. */
export const LIMITS = { slides: 200, sourceBytes: 2 * 1024 * 1024, assetBytes: 20 * 1024 * 1024 };
export function guard(jmd) {
  const bytes = Buffer.byteLength(jmd || '');
  if (bytes > LIMITS.sourceBytes) throw new Error(`source is ${(bytes / 1048576).toFixed(1)} MB, the limit is ${LIMITS.sourceBytes / 1048576} MB`);
  const n = (jmd.match(/^---\s*$/gm) || []).length; // an upper bound on the slide count, before parsing
  if (n > LIMITS.slides * 2 + 2 || JMD.parse(jmd).slides.length > LIMITS.slides) throw new Error(`more than ${LIMITS.slides} slides, the limit — split the deck`);
}

/** Static lint, no browser. `dir`: where the deck's files live (default: no file check).
    Returns { ok, errors, warnings, findings, slides }. */
export function lint(jmd, { dir = null, images = null } = {}) {
  guard(jmd);
  const doc = JMD.parse(jmd);
  const local = dir ? pick(resolveAssets(jmd, dir), 'assets', 'refused') : { assets: {}, refused: {} };
  // bank and URL images (spec/images.md): resolved upstream by bankImages(); a refused one is an error whether or not the disk is known
  const ctx = dir || images ? { assets: { ...local.assets, ...(images?.assets || {}) }, refused: { ...local.refused, ...(images?.refused || {}) }, assetsAuthoritative: !!dir } : null;
  const findings = JMD.lint(doc, ctx);
  for (const w of images?.warnings || []) { const ref = JMD.assets(doc).find(a => a.src === w.ref); findings.push({ slide: ref ? ref.slide : 1, block: null, rule: w.rule || 'image-draft', level: 'warning', message: w.message }); }
  return shape(findings, doc);
}
/** The brand's banks for a deck: `brand` an object from resolveBrand, or an id / YAML resolved locally (https banks only then). */
function banksOf(jmd, brand) {
  if (brand && typeof brand === 'object') return brand.banks || banks(brand);
  return banks(loadBrand(brand || deckBrand(jmd) || DEFAULT_BRAND));
}
/** Every `img:` reference of the deck fetched from the brand's banks, every `https://` image fetched from where it is, every `up:` file read from its drop box (spec/images.md):
    { assets, refused, warnings } — null when the deck names neither. */
export async function bankImages(jmd, brand) {
  const refs = JMD.assets(JMD.parse(jmd)).filter(r => /^(img:|up:|https?:\/\/)/.test(r.src));
  if (!refs.length) return null;
  return resolveImages(refs, banksOf(jmd, brand), { stock: stockAllowed(jmd, brand) });
}
/** The look of a deck as an object, for what `banksOf` does not carry (whether it takes stock photos). */
function brandOf(jmd, brand) {
  if (brand && typeof brand === 'object') return brand;
  try { return loadBrand(brand || deckBrand(jmd) || DEFAULT_BRAND); } catch { return null; }
}
/* A stock photo a deck already names is built whether or not the server has a key today (its bytes may be cached); only the
   brand's `stock: off` refuses it. Searching asks for the key too (stockOn). */
function stockAllowed(jmd, brand) { const v = brandOf(jmd, brand)?.images?.stock; return !(v !== undefined && /^(off|no|false|0)$/i.test(String(v).trim())); }
/** Search the brand's banks — what an agent reads before pinning a slug (spec/images.md). */
export async function imageSearch(brand, query, opts) { return searchImages(banksOf('', brand), query, opts); }
/** Stock photos for what the banks lack (tools/stock.mjs): on for the look, or [] — `{ on, hits, error }`. */
export async function stockSearch(brand, query, opts) {
  if (!stockOn(brandOf('', brand))) return { on: false, hits: [] };
  try { return { on: true, hits: await searchStock(query, opts) }; } catch (e) { return { on: true, hits: [], error: e.message }; }
}
/** `jmd vendor`: the deck's bank images copied next to it, the source rewritten to those paths. */
export async function vendor(jmd, brand, dir) { return vendorImages(jmd, JMD.assets(JMD.parse(jmd)), banksOf(jmd, brand), dir, { stock: stockAllowed(jmd, brand) }); }
const pick = (o, ...keys) => Object.fromEntries(keys.map(k => [k, o[k]]));
function shape(findings, doc) {
  const errors = findings.filter(f => f.level === 'error'), warnings = findings.filter(f => f.level === 'warning');
  return { ok: errors.length === 0, errors: errors.length, warnings: warnings.length, slides: doc.slides.length, findings };
}

/** One shared headless Chrome, launched on first use, closed after 60 s with no page open — launching costs ~1 s per call otherwise.
    The launch itself is shared: two calls arriving together on a cold start (a host that lints and renders at once) used
    to launch two, and the one overwritten was never closed — one Chrome left running per cold start, until the prod crawled. */
let shared = null, idleTimer = null, open = 0;
const end = p => p.then(b => b.close(), () => { });
function browser() { // → the promise itself: whoever holds it knows whether the shared Chrome is still theirs
  if (shared) return shared;
  const mine = shared = Browser.launch(), forget = () => { if (shared === mine) shared = null; };
  mine.then(b => b.proc.once('exit', forget), forget); // a Chrome that died, or was killed: the next call launches one
  return mine;
}
function idle() { // counted from the last page closed: counted from its opening, a page drawn for more than 60 s lost its Chrome
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (!open) closeBrowser(); }, 60_000);
  idleTimer.unref?.();
}
export function closeBrowser() { clearTimeout(idleTimer); if (shared) end(shared); shared = null; }
onShort(() => { if (!open) closeBrowser(); });

/** Open a self-contained build in a fresh tab and hand the page to `fn`; always cleans up. */
async function withPage(jmd, { brand = null, name = 'deck.jmd', dir: assetDir = null, images = undefined, lap = () => { } } = {}, fn) {
  guard(jmd);
  if (images === undefined) images = await bankImages(jmd, brand);
  const tab = await takeTab(); lap('chrome_wait'); // its turn, and the memory for it (lib/chrome-lane.mjs)
  open++;
  let page, mine, dir; // LAB-76: `lap` says where the browser's time goes
  try {
    dir = mkdtempSync(join(tmpdir(), 'jmd-'));
    const file = join(dir, 'deck.james-jmd.html');
    writeFileSync(file, buildHtml({ jmd, name, brand, dir: assetDir, assets: images?.assets, credits: images?.credits }));
    mine = browser();
    const b = tab.use(await mine); lap('chrome_launch');
    page = await b.page('file://' + file, { network: false }); // the render page has no network (spec/security.md §3)
    await page.settle(250); lap('chrome_page');
    const out = await fn(page); lap('chrome_measure');
    return out;
  } catch (e) {
    if (mine && shared === mine && /ECONNREFUSED|fetch failed|closed/i.test(String(e))) { closeBrowser(); } // a dead browser: next call relaunches
    throw tab.explain(e);
  } finally {
    try { await page?.close(); } catch { }
    open--; idle(); tab.release();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

/* LAB-76 (2026-12-27): the screens of a deck as a deck of their own — its header and slides [from, to) — so that the browser
   measures only what changed. A one-slide edit of a 36-slide deck spent 46 s in Chrome on the server measuring the 35 others.
   Null when a smaller deck would not measure the same: a layout whose text flows from one page into the next (memo, doc,
   webpage), or an empty agenda, which lists the whole deck's sections. */
export function screensOf(jmd, from, to) {
  const doc = JMD.parse(jmd), sl = doc.slides, lay = JMD.layout(doc);
  if (!(lay === 'slide' || lay === 'story') || !sl.length || from < 0 || to > sl.length || from >= to) return null;
  const lines = jmd.split('\n'), part = lines.slice(sl[from].map[0], sl[to - 1].map[1]);
  if (part.some(l => /^:::\s*agenda\b/i.test(l.trim()))) return null;
  return lines.slice(0, sl[0].map[0]).concat(part).join('\n');
}

/** Full lint: static rules plus overflow measured in the DOM (what the runtime itself reports). `screens: [from, to)` (0-based)
    measures only those screens in the browser — the static rules still read the whole deck (screensOf, LAB-76). */
export async function lintDom(jmd, opts = {}) {
  guard(jmd);
  const images = opts.images !== undefined ? opts.images : await bankImages(jmd, opts.brand); // given: what the build will embed, fetched once (LAB-44)
  const stat = lint(jmd, { dir: opts.dir || null, images });
  const some = opts.screens ? screensOf(jmd, opts.screens[0], opts.screens[1]) : null, shift = some ? opts.screens[0] : 0;
  // the screens measured carry their own pictures only: the page of one slide held the 1.7 MB of the deck's ten photographs,
  // and opening it took 8 to 16 s on the server (LAB-76)
  let seen = images;
  if (some && images) { const used = new Set(JMD.assets(JMD.parse(some)).map(r => r.src)), only = o => o && Object.fromEntries(Object.entries(o).filter(([k]) => used.has(k))); seen = { ...images, assets: only(images.assets), credits: only(images.credits) }; }
  return withPage(some || jmd, { ...opts, images: seen }, async page => {
    // static rules from Node (they know the disk), overflow and fit (a slide shown smaller so that it fits) from the DOM
    const dom = JSON.parse(await page.eval('JSON.stringify(jamesJmd.state.lint)')).filter(f => f.rule === 'overflow' || f.rule === 'fit' || f.rule === 'decor-crowds')
      .map(f => shift && typeof f.slide === 'number' && f.slide > 0 ? { ...f, slide: f.slide + shift } : f);
    // what the brand asked that the page could not give (a title colour that does not read): the deck's whole, slide 0
    const told = brandWarnings(loadBrand(opts.brand || deckBrand(jmd) || DEFAULT_BRAND)).map(message => ({ slide: 0, block: null, rule: 'brand-contrast', level: 'warning', message }));
    return shape(stat.findings.concat(dom, told), { slides: Array(stat.slides) });
  });
}

/** Self-contained html string. `images`: the deck's images already fetched (bankImages), so that the page holds exactly what
    the check saw — two fetches could disagree, and a page was saved without photos the check had found (LAB-44). */
export async function build(jmd, { brand = null, name = 'deck.jmd', dir = null, edit = false, images } = {}) {
  guard(jmd);
  if (images === undefined) images = await bankImages(jmd, brand);
  return buildHtml({ jmd, name, brand, dir, edit, assets: images?.assets, credits: images?.credits });
}

/** The deck's layout — spec/jmd.md: 'slide' (16:9 screens), 'memo' (A4 portrait pages, one per `---`), 'doc' (the long document on A4), 'story' (9:16 screens), 'webpage' (one continuous page). */
export function layout(jmd) { return JMD.layout(JMD.parse(jmd)); }
export function parse(jmd) { return JMD.parse(jmd); } // the runtime's parser: slides with their line ranges (`map`), the front matter
/** The page of a layout in CSS px on screen, from the runtime's table: Slide 1280×720, Memo and Doc 794×1122 (A4 at 96 dpi), Story 1080×1920, Webpage 1280 × as tall as its content (height 0). */
export function pageSize(lay) { const p = JMD.PAGES[lay] || JMD.PAGES.slide; return { width: Math.round(p.w * p.zoom), height: Math.round(p.h * p.zoom), flow: p.flow }; }

/** PDF buffer, same as the runtime's P key: Slide 1280×720 px pages (960×540 pt), Memo and Doc A4 portrait pages, Story 1080×1920 px pages, Webpage flowed onto A4. */
export async function pdf(jmd, opts) {
  return withPage(jmd, opts, page => page.pdf());
}

/** One PNG buffer per slide (the page size × scale: 1280×720 for Slide, 794×1122 for Memo and Doc, 1080×1920 for Story, 1280 × its own height for a Webpage section), chrome (HUD, counter, panels) hidden.
    `slides`: 1-based numbers to capture (default all).
    `sheet: true`: a single PNG contact sheet instead — every slide in a grid of `columns` (default 3), each `scale`-sized. */
export async function render(jmd, { scale = 1, slides, sheet = false, columns = 3, ...opts } = {}) {
  const lay = layout(jmd), pg = pageSize(lay), doc = pg.flow === 'scroll', sheets = !!(JMD.PAGES[lay] || {}).sheets;
  return withPage(jmd, opts, async page => {
    // scroll layouts (Doc, Webpage): the viewport is wider than the page so it renders at full size, and each page is clipped out of the scroll;
    // a Webpage section is as tall as its content, so the viewport takes the tallest one
    let tallest = pg.height;
    if (!tallest) { // measured at full width (the runtime shrinks the pages to a narrow window)
      await page.send('Emulation.setDeviceMetricsOverride', { width: pg.width + 48, height: 1200, deviceScaleFactor: scale, mobile: false });
      await page.eval('window.dispatchEvent(new Event("resize")); true'); await page.settle(60);
      tallest = Math.min(8000, Math.ceil(await page.eval('Math.max(720, ...jamesJmd.state.slides.map(s => s.getBoundingClientRect().height))'))); // no slide at all: a viewport, never -Infinity
    }
    await page.send('Emulation.setDeviceMetricsOverride', { width: pg.width + (doc ? 48 : 0), height: tallest + (doc ? 48 : 0), deviceScaleFactor: scale, mobile: false });
    await page.eval(`['hud','counter','notes','info','open'].forEach(id => document.getElementById(id).style.display = 'none');
      const st = document.createElement('style'); st.textContent = '.slide,.slide *{transition:none!important;animation:none!important}'; document.head.appendChild(st); jamesJmd.motion && jamesJmd.motion('none');
      jamesJmd.state.notesOpen = false; window.dispatchEvent(new Event('resize')); true`);
    await page.settle(100);
    // a long document's pages are the sheets its chapters were laid out on, not its chapters
    const n = await page.eval(sheets ? 'document.querySelectorAll(".sheet").length' : 'jamesJmd.state.slides.length');
    const wanted = (slides && slides.length ? slides : Array.from({ length: n }, (_, i) => i + 1)).filter(i => i >= 1 && i <= n);
    const shots = [];
    for (const i of wanted) {
      await page.eval(sheets ? `document.querySelectorAll('.sheet')[${i - 1}].scrollIntoView({ block: 'start' }); true` : `jamesJmd.show(${i - 1}); true`);
      await page.settle(60);
      // whole pixels: a Doc page is 793.6 px wide, and how a fractional clip rounds changed with Chrome 156 (793 → 794) — the page is 794×1122, as said above
      const clip = doc ? JSON.parse(await page.eval(`(r => JSON.stringify({ x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }))(${sheets ? `document.querySelectorAll('.sheet')[${i - 1}]` : `jamesJmd.state.slides[${i - 1}]`}.getBoundingClientRect())`)) : null;
      shots.push(await page.screenshot(clip));
    }
    if (!sheet) return shots;
    // stitch in-page with a canvas: no image library needed; the cell is the largest shot (a Webpage's sections differ in height)
    const gap = Math.round(12 * scale) || 4;
    const dataUrl = await page.eval(`(async () => {
      const srcs = ${JSON.stringify(shots.map(b => 'data:image/png;base64,' + b.toString('base64')))};
      const labels = ${JSON.stringify(wanted)};
      const imgs = []; for (const s of srcs) { const img = new Image(); img.src = s; await img.decode(); imgs.push(img); }
      const cols = ${columns}, gap = ${gap}, rows = Math.ceil(srcs.length / cols);
      const w = Math.max(1, ...imgs.map(i => i.width)), h = Math.max(1, ...imgs.map(i => i.height)); // no slide at all: a 1×1 sheet, never a 0×0 canvas
      const c = document.createElement('canvas'); c.width = cols * w + (cols + 1) * gap; c.height = rows * h + (rows + 1) * gap;
      const g = c.getContext('2d'); g.fillStyle = '#2a2a3a'; g.fillRect(0, 0, c.width, c.height);
      for (let k = 0; k < srcs.length; k++) {
        const img = imgs[k];
        const x = gap + (k % cols) * (w + gap), y = gap + Math.floor(k / cols) * (h + gap);
        g.drawImage(img, x, y);
        g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(x, y, ${Math.round(34 * scale) + 8}, ${Math.round(16 * scale) + 6});
        g.fillStyle = '#fff'; g.font = 'bold ' + ${Math.max(10, Math.round(12 * scale))} + 'px system-ui'; g.fillText(String(labels[k]), x + 4, y + ${Math.round(12 * scale) + 3});
      }
      return c.toDataURL('image/png');
    })()`);
    return Buffer.from(dataUrl.split(',')[1], 'base64');
  });
}

/** Ceiling on a cover: a card on a list page, never a payload. A PNG is a poor photo codec — a full-bleed photo
    on the first screen can weigh several megabytes at 1280×720 — and this one is written to the deck's folder at every
    save and served to every visitor of that page. */
export const COVER_MAX = 2 * 1024 * 1024;
/** The deck's cover: its FIRST screen as a PNG at the layout's own size (Slide 1280×720, Doc A4, Story 1080×1920,
    a Webpage its first section), through the same render() as everything else — chrome hidden, no network in the page.
    Over `max`, it is rendered once more at half the size rather than dropped: a deck of photographs is exactly the deck
    whose cover is worth showing. Returns null when there is nothing to show (a deck with no slide — front matter alone)
    or when even the half-size shot is too heavy; throws only what the render itself throws. */
export async function cover(jmd, { max = COVER_MAX, ...opts } = {}) {
  guard(jmd); // the ceilings first, as everywhere else: nothing is parsed or drawn for a source over them
  if (!parse(jmd).slides.length) return null; // no first screen: not even a browser is launched for it
  for (const scale of [1, 0.5]) {
    const [png] = await render(jmd, { ...opts, slides: [1], scale });
    if (!png) return null;
    if (png.length <= max) return png;
  }
  return null;
}

/* Exporting the screens as images (spec/export.md). A Story goes to Instagram and TikTok, which take images and not a PDF;
   a Slide goes into a post or a mail as one picture. The size is the layout's own, not a number someone picks: a Story page
   is already 1080×1920 (640 × 1138 × 1.687), so it leaves at scale 1, exactly what Instagram wants; a Slide and a Doc page
   leave at twice their CSS size, sharp on a retina screen and in print; a Webpage section stays at 1, because a section can
   be eight thousand pixels tall and twice that is a picture nobody can open. */
export const PNG_SCALE = { slide: 2, memo: 2, doc: 2, story: 1, webpage: 1 };
/** Ceilings on one export: sixty screens (a 200-screen deck is a book, and each screen is a browser shot), and what the set
    may weigh all together — a zip of photographs is a download, never a surprise. */
export const PNG_SCREENS_MAX = 60, PNG_SET_MAX = 60 * 1024 * 1024;

/** One PNG per screen at the layout's own size, in the deck's order: [{ n, png }]. `slides` picks some (1-based) — the Slide
    case, one image to paste somewhere. Refuses a screen the deck does not have, and refuses by count and by weight before
    handing back anything. Throws what render() throws; the caller lints first, as the PDF does — an overflow shows on a
    picture and cannot be fixed after the fact. */
export async function images(jmd, { slides, scale, ...opts } = {}) {
  guard(jmd);
  const lay = layout(jmd), count = parse(jmd).slides.length;
  if (!count) throw Object.assign(new Error('this deck has no screen to export'), { code: 'JMD_NO_SCREEN' });
  const want = slides && slides.length ? slides.map(Number) : Array.from({ length: count }, (_, i) => i + 1);
  const missing = [...new Set(want.filter(n => !Number.isInteger(n) || n < 1 || n > count))];
  if (missing.length && lay !== 'doc') throw Object.assign(new Error(`no screen ${missing.join(', ')} in this deck: it has ${count}`), { code: 'JMD_NO_SCREEN' });
  if (want.length > PNG_SCREENS_MAX) throw Object.assign(new Error(`${want.length} screens is more than one export carries (${PNG_SCREENS_MAX} at most): ask for the screens you need with slides`), { code: 'JMD_TOO_MANY' });
  // a long document has as many pages as its text takes, known only once laid out: all of them, unless some are asked for
  const pngs = await render(jmd, { ...opts, slides: lay === 'doc' && !(slides && slides.length) ? undefined : want, scale: scale || PNG_SCALE[lay] || 1 });
  const total = pngs.reduce((n, p) => n + (p ? p.length : 0), 0);
  if (total > PNG_SET_MAX) throw Object.assign(new Error(`the images weigh ${Math.round(total / 1048576)} MB together, more than one export carries (${PNG_SET_MAX >> 20} MB): ask for fewer screens`), { code: 'JMD_TOO_HEAVY' });
  return (lay === 'doc' && !(slides && slides.length) ? pngs.map((_, i) => i + 1) : want).map((n, i) => ({ n, png: pngs[i] })).filter(x => x.png);
}

/* PowerPoint, native (spec/export.md, lib/pptx.mjs): the runtime draws the deck, each screen is read back and written again as
   PowerPoint text boxes, shapes and pictures. A Webpage has no screens to give PowerPoint (one page as tall as its content). */
export const PPTX_SLIDES_MAX = 200;
/** The pictures' density: twice the page, sharp when projected — the screen's own scale, never a clip's (a clip's scale and a CSS zoom disagree). */
const PPTX_SCALE = 2;
export async function pptx(jmd, { title, lang, ...opts } = {}) {
  guard(jmd);
  const lay = layout(jmd), pg = pageSize(lay), doc = pg.flow === 'scroll', head = parse(jmd);
  if (lay === 'webpage') throw Object.assign(new Error('a webpage is one continuous page, not screens: export it as PDF, or switch the deck to layout: slide or memo'), { code: 'JMD_NO_SCREEN' });
  if (lay === 'doc') throw Object.assign(new Error('a long document is text laid out on pages, not slides: export it as PDF, or switch it to layout: memo or slide'), { code: 'JMD_NO_SCREEN' });
  if (!head.slides.length) throw Object.assign(new Error('this deck has no screen to export'), { code: 'JMD_NO_SCREEN' });
  // the face the file names (spec/export.md, "Fonts"): the brand's own is embedded in the deck, never in a .pptx — so the brand
  // says which face the reader's office suite has (Wedoc's OnlyOffice, PowerPoint); none said → the stand-in of its catalogue
  // face (#83: Georgia for a serif, Courier New for a mono), else Arial, which every one has
  const brand = await resolveBrand(opts.brand, jmd);
  const office = { face: brand['font-office'] || officeFor(brand) || 'Arial', heavy: brand['font-office-heavy'] || null };
  return withPage(jmd, { ...opts, brand }, async page => {
    await page.send('Emulation.setDeviceMetricsOverride', { width: pg.width + (doc ? 48 : 0), height: pg.height + (doc ? 48 : 0), deviceScaleFactor: PPTX_SCALE, mobile: false });
    await page.eval(`['hud','counter','notes','info','open'].forEach(id => document.getElementById(id).style.display = 'none');
      const st = document.createElement('style'); st.textContent = '.slide,.slide *{transition:none!important;animation:none!important}'; document.head.appendChild(st); jamesJmd.motion && jamesJmd.motion('none');
      jamesJmd.state.notesOpen = false; window.dispatchEvent(new Event('resize')); true`);
    await page.settle(100);
    const meta = head.meta || head.front || {};
    return pptxFromPage(page, { title: title || meta.title || '', lang: lang || meta.lang || 'fr', office });
  });
}

/** The contract and the grammar, for agents. */
export function spec(name = 'agents') {
  return readFileSync(join(root, 'spec', name + '.md'), 'utf8');
}

/** What the deck's own header names as its brand, or null — so a caller can tell `nobody said` from `the deck said`
    before offering a default of its own (spec/brand.md). The parsing itself stays in one place, tools/build.mjs. */
export { deckBrand, brandWarnings };
