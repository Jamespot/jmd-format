/* jmd core — parser, blocks, string renderer, linter. Shared by the browser runtime and Node (CLI, MCP).
   Plain script: no import/export, it defines globalThis.JMD. Zero dependencies.
   Every node keeps its source line range (map) for V2 in-place editing. */
globalThis.JMD = (function () {
  'use strict';

  var VERSION = '1.72.0';
  var FORMAT_MAX = 3;
  /* What the words of a past format meant (spec/jmd.md § Versioning). A word that changes meaning moves the format up and
     leaves a step here: parse() brings a document up to the current meaning, step after step, so a deck written in an older
     format reads exactly as it did — on disk the source is never rewritten. Adding a word never moves the format.
     Each step returns what it changed, in words the linter shows; tools/test.mjs keeps a frozen fixture per past version. */
  var UPGRADES = {
    // jmd/2 (1.38.0): `doc` became the long document; the A4 page per `---` of jmd/1 is `memo`
    1: function (doc) { if (doc.meta.layout === 'doc') { doc.meta.layout = 'memo'; return ['`layout: doc` read as `memo` (the A4 page per `---`); in jmd/2 `doc` is the long document']; } return []; },
    // jmd/3 (RETEX test, 2026-11-05): a `memo` flows over its A4 pages; the A4 page per `---` of jmd/2 is `memo` with `pages: fixed`
    2: function (doc) { if (doc.meta.layout === 'memo' && !doc.meta.pages) { doc.meta.pages = 'fixed'; return ['`layout: memo` read with `pages: fixed` (one A4 page per `---`); in jmd/3 a memo flows over its pages']; } return []; }
  };
  function formatOf(doc) { var m = /^jmd\/(\d+)$/.exec((doc && doc.meta && doc.meta.format) || ''); return m ? +m[1] : null; }
  function upgrade(doc) {
    var v = formatOf(doc), notes = [];
    if (v == null || v > FORMAT_MAX) return notes;
    for (; v < FORMAT_MAX; v++) if (UPGRADES[v]) notes = notes.concat(UPGRADES[v](doc));
    return notes;
  }
  // layouts (spec/jmd.md): the page the deck is made of — one table, the runtime and the CSS read it.
  //   w, h   the page in design units (the slide's px: every block's CSS is written in them); h 0 = as tall as its content
  //   zoom   design units → screen/paper px (engine.css applies the same figure): Memo and Doc 1280 × .62 = 794 = A4 wide; Story 640 × 1.687 = 1080 (× 1138 = 1919.8: under the 1920 of the paper, never a blank sheet)
  //   limit  where content must stop (overflow), in design units; 0 = no limit
  //   flow   screen: one page at a time (← →, motion) · scroll: the pages stack and scroll
  //   sheets a `---` is a chapter, not a page: the browser lays its text out on as many A4 sheets as it takes (paginate)
  var LAYOUTS = ['slide', 'memo', 'doc', 'story', 'webpage'];
  var PAGES = {
    slide: { w: 1280, h: 720, limit: 660, zoom: 1, flow: 'screen' },
    memo: { w: 1280, h: 1810, limit: 1730, zoom: 0.62, flow: 'scroll' },
    doc: { w: 1280, h: 1810, limit: 1680, zoom: 0.62, flow: 'scroll', sheets: true },
    story: { w: 640, h: 1138, limit: 1060, zoom: 1.687, flow: 'screen' },
    webpage: { w: 1280, h: 0, limit: 0, zoom: 1, flow: 'scroll' }
  };
  /* The name every file of a deck leaves under — the page, the PDF, the PowerPoint, the images, in the browser and on the
     server alike (2026-10-07: one name, made in one place): its title as a person reads it, accents and spaces kept,
     only what a file system refuses replaced, 80 characters at most; no title → the source's own name, else "deck".
     `suffix` is what follows it (".pptx", ".james-jmd.html", " (images).zip"); `version` a published version's number. */
  function fileName(doc, suffix, opts) {
    opts = opts || {};
    var clean = function (s) { return String(s || '').normalize('NFC').replace(/[\/\\:*?"<>|\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).trim(); };
    var stem = clean(doc && doc.meta && doc.meta.title) || clean(String(opts.fallback || '').replace(/\.(jmd|md)$/i, '')) || 'deck';
    return stem + (opts.version ? ' (v' + opts.version + ')' : '') + (suffix || '');
  }

  /* A memo flows (jmd/3): the long document's engine, its pages laid out for it, with no cover and no contents, and a `---` that
     opens a section on the same sheet. So it draws as `doc`; only the word it was written with stays `memo` (the store, the
     labels). `pages: fixed` keeps one designed A4 page per `---`: the leaflet, the one-pager. */
  function memoFlows(doc) { return !!(doc && doc.meta) && doc.meta.layout === 'memo' && String(doc.meta.pages || '').toLowerCase() !== 'fixed'; }
  function layout(doc) { if (memoFlows(doc)) return 'doc'; var l = doc && doc.meta && doc.meta.layout; return PAGES[l] ? l : 'slide'; }
  function layoutWord(doc) { return memoFlows(doc) ? 'memo' : layout(doc); }

  /* Renaming a deck is **an edit of its source**, because that is where its name lives — `title:` in the document header,
     and `meta.title` is only what the store measured from it. One function, so the editor's Rename and `/me`'s make the
     same edit: the header's own `title:` line if it has one, a line added to the header if it has none, and a header if the
     deck has none at all. The name goes on a `key: value` line, so everything that would end that line early or rewrite the
     ones around it is taken out first — newlines, control characters, bidi overrides, zero-widths — and it is cut, like
     every deck value this codebase lets a person set. An empty name changes nothing: a deck with no title is a case the
     whole chain already handles, and losing a name by wiping a field is not a gesture anybody means to make. */
  function withTitle(src, title) {
    var t = String(title == null ? '' : title)
      .replace(/[\r\n]+/g, ' ')
      .replace(/[\u0000-\u001F\u007F\u200B-\u200D\u2060\u202A-\u202E\uFEFF]/g, '')
      .trim().slice(0, 200).trim();
    if (!t) return src;
    var lines = String(src == null ? '' : src).replace(/\r\n?/g, '\n').split('\n');
    if (lines[0] !== '---') return '---\ntitle: ' + t + '\n---\n' + lines.join('\n');
    var j = 1;
    while (j < lines.length && lines[j] !== '---') j++;
    for (var i = 1; i < j; i++) if (/^title\s*:/i.test(lines[i])) { lines[i] = 'title: ' + t; return lines.join('\n'); }
    lines.splice(1, 0, 'title: ' + t);
    return lines.join('\n');
  }

  /* A long document is written chapter by chapter (spec/doc.md, step 3): twenty pages are 12–15k tokens, more than some hosts
     let one tool call carry (SafeBrain cuts at 4096), and a chapter redone alone costs a chapter, not the document. The edit
     is a line-range replacement like every other: `n` ≥ 1 replaces chapter n (as the linter counts them), 0 adds after the
     last; the rest of the source stays byte for byte. `text` is the chapter alone — its own `---` frontmatter if it has one,
     never the document's header (a `format:` or `layout:` in it means the whole document was sent: refused, never merged). */
  function withChapter(src, text, n, where) {
    var piece = String(text == null ? '' : text).replace(/\r\n?/g, '\n').replace(/^\s*\n/, '').replace(/\s+$/, '');
    if (!piece) throw new Error('the chapter is empty');
    var head = parse(piece).meta;
    if (head.format || head.layout) throw new Error('this is a whole document (it has `format:` or `layout:`): send the chapter alone — from its `---` or its `#` title');
    if (piece.split('\n')[0] !== '---') piece = '---\n' + piece;
    var whole = String(src == null ? '' : src).replace(/\r\n?/g, '\n');
    if (!n) return whole.replace(/\s+$/, '') + '\n\n' + piece + '\n';
    var doc = parse(whole), at = doc.slides[n - 1];
    if (!at) throw new Error('no chapter ' + n + ': the document has ' + doc.slides.length + ' — chapter: 0 adds one at the end');
    var lines = whole.split('\n');
    // `where` puts the piece before or after chapter n instead of in its place: the others keep their text, renumbered after it.
    if (where === 'before' || where === 'after') {
      var cut = where === 'before' ? at.start : at.map[1], tail = lines.slice(cut).join('\n').trim();
      if (tail && !/^---(\n|$)/.test(tail)) tail = '---\n\n' + tail; // a first chapter written straight after the header has no `---` of its own
      return lines.slice(0, cut).join('\n').replace(/\s+$/, '') + '\n\n' + piece + '\n' + (tail ? '\n' + tail + '\n' : '');
    }
    return lines.slice(0, at.start).concat(piece.split('\n'), [''], lines.slice(at.map[1])).join('\n').replace(/\n{3,}(?=---)/g, '\n\n');
  }
  /* A part taken out (a slide of a deck, a chapter of a document), the others kept byte for byte and renumbered after it — the
     same line-range edit as withChapter. The last part is never removed: a deck with nothing in it is not an edit, it is a mistake. */
  function withoutChapter(src, n) {
    var whole = String(src == null ? '' : src).replace(/\r\n?/g, '\n'), doc = parse(whole), at = doc.slides[n - 1];
    if (!at) throw new Error('no part ' + n + ': there are ' + doc.slides.length);
    if (doc.slides.length < 2) throw new Error('this is the only part left: removing it would leave nothing');
    var lines = whole.split('\n'), tail = lines.slice(at.map[1]).join('\n').trim();
    if (tail && !/^---(\n|$)/.test(tail)) tail = '---\n\n' + tail;
    return lines.slice(0, at.start).join('\n').replace(/\s+$/, '') + '\n' + (tail ? '\n' + tail + '\n' : '');
  }
  /* The header of a long document, replaced and its chapters kept: what a document written chapter by chapter does when
     its cover changes (a subtitle, an author, a date) without sending the whole text again. `text` is a header and only
     that — `format:` and `layout:` included, no chapter. */
  function withHeader(src, text) {
    var head = String(text == null ? '' : text).replace(/\r\n?/g, '\n').replace(/^\s*\n/, '').replace(/\s+$/, ''), d = parse(head);
    if (!d.meta.format || !d.meta.layout || d.slides.length) throw new Error('a header is `format:`, `layout:` and its keys between two `---`, and nothing after');
    var whole = String(src == null ? '' : src).replace(/\r\n?/g, '\n'), doc = parse(whole), lines = whole.split('\n');
    var rest = doc.slides.length ? lines.slice(doc.slides[0].start).join('\n') : '';
    return head + '\n' + (rest ? '\n' + rest.replace(/\s+$/, '') + '\n' : '');
  }

  /* ───────────────────────── utils ───────────────────────── */
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  /* A table cell may break after a `/` (#119): `(trimestrielle/semestrielle` is one word to the browser, a column cannot be
     narrower than it, and the table ran past its frame, which cut the last column. In the text only, never inside a tag. */
  function slashBreaks(html) {
    return html.replace(/(<[^>]*>)|\/(?=[^\s<])/g, function (m, tag) { return tag || '/<wbr>'; });
  }
  function safeUrl(u) {
    u = String(u).trim();
    return /^(https?:|mailto:|#|\/|\.)/i.test(u) ? u : '#';
  }
  // Inline Markdown, deliberately poor: links, bold, italic, code. No raw HTML gets through.
  // `[text](url){.cta}` → a link; `.cta` makes it a button.
  // An image inside a text (`![](x)` in a card title, a bullet, a cell) is not drawn — an image stands alone on its line —
  // and is not printed either: the linter says it (`inline-image`), the slide never shows the syntax (seen in the field, 2026-10-12).
  function inline(s) {
    return esc(String(s).replace(INLINE_IMG, '').replace(/\s{2,}/g, ' ').trim())
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)(\{[^}]*\})?/g, function (_, t, u, m) {
        var cls = mods(m || '').classes;
        return '<a href="' + esc(safeUrl(u)) + '"' + (cls.length ? ' class="' + cls.join(' ') + '"' : '') + (/^https?:/i.test(u) ? ' target="_blank" rel="noopener"' : '') + '>' + t + '</a>';
      })
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
      .replace(/\[\^([\w-]+)\]/g, function (all, id) { return LONG ? noteCall(id) || all : all; });
  }
  /* Who owns a bullet (#45, Pascal's meeting minutes): one or more `@name` at the very end of an item — `… @PBA @GDE` — leave
     the sentence and stand on the right as small pills. Only at the end, only after a space (an address inside a sentence,
     `alain@jamespot.com`, is never read), and never the whole item: `- @jamespot` stays words. */
  var OWNERS = /((?:\s+@[\p{L}\p{N}][\p{L}\p{N}._-]{0,23})+)\s*$/u;
  function owners(t) {
    var m = OWNERS.exec(String(t)), rest = m ? String(t).slice(0, m.index) : '';
    if (!m || !rest.trim()) return { text: String(t), who: [] };
    return { text: rest, who: m[1].trim().split(/\s+/).map(function (w) { return w.slice(1); }).slice(0, 4) };
  }
  // a bullet's words, one block beside its dot (#44), and its owners after them (#45); `at` is the editor's line attribute
  function item(t, at) {
    var o = owners(t);
    return '<span' + (at || '') + '>' + inline(o.text) + '</span>'
      + (o.who.length ? '<span class="who">' + o.who.map(function (w) { return '<i>' + esc(w) + '</i>'; }).join('') + '</span>' : '');
  }
  function pad2(n) { return String(n).padStart(2, '0'); }
  // `{.hero .now}` → { classes:[...] } — `{.Hero}` reads the same: what the format names is case-insensitive
  function mods(s) {
    var m = { classes: [] };
    (String(s).match(/\.[\w-]+/g) || []).forEach(function (c) { m.classes.push(c.slice(1).toLowerCase()); });
    return m;
  }
  var INLINE_IMG = /!\[[^\]]*\]\([^)\s]*\)(\{[^}]*\})?/g;
  var IMG = /^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*(\{[^}]*\})?\s*$/; // an image alone on its line

  /* ───────────────────────── parser ───────────────────────── */
  var KV = /^([A-Za-z][\w-]*):\s*(.*)$/;
  // Case: what the format names — keys, the values it enumerates, a brand id, a block, a modifier — is read in lowercase
  // (`Layout: Memo`, `Intent: Hook`, `::: Cards`, `{.Hero}` all work). What the author writes — a title, notes, a section
  // label, a URL — keeps its case; a brand URL is not an id, it is left alone.
  var ENUM_KEYS = ['format', 'layout', 'intent', 'bg', 'brand', 'theme', 'template', 'watermark', 'decor'];
  function parseKV(lines) {
    var o = {};
    lines.forEach(function (l) {
      var m = KV.exec(l);
      if (!m) return;
      var k = m[1].toLowerCase(), v = m[2].trim();
      if (/^".*"$/.test(v) || /^'.*'$/.test(v)) v = v.slice(1, -1);
      if (ENUM_KEYS.indexOf(k) >= 0 && !/:\/\//.test(v)) v = v.toLowerCase();
      o[k] = v;
    });
    return o;
  }
  function isKVBlock(lines) {
    var some = false;
    for (var i = 0; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      if (!KV.test(lines[i])) return false;
      some = true;
    }
    return some;
  }

  // Split the file: document frontmatter, then slides separated by `---`.
  // After a `---`, if every line up to the next `---` is `key: value`, that's the slide frontmatter.
  function parse(src) {
    var lines = src.replace(/\r\n?/g, '\n').split('\n');
    var doc = { meta: {}, slides: [], map: [0, lines.length], lines: lines };
    var i = 0, inFence = false;

    if (lines[0] === '---') {
      var j = 1;
      while (j < lines.length && lines[j] !== '---') j++;
      doc.meta = parseKV(lines.slice(1, j));
      doc.metaMap = [0, j + 1];
      i = j + 1;
    }

    var cur = null;
    function newSlide(at) {
      cur = { meta: {}, lines: [], start: at, map: [at, at] };
      doc.slides.push(cur);
    }
    while (i < lines.length) {
      var l = lines[i];
      if (/^```/.test(l)) inFence = !inFence;
      if (!inFence && l === '---') {
        newSlide(i);
        var k = i + 1;
        while (k < lines.length && lines[k] !== '---') k++;
        if (k < lines.length && isKVBlock(lines.slice(i + 1, k))) {
          cur.meta = parseKV(lines.slice(i + 1, k));
          cur.metaMap = [i + 1, k];
          i = k + 1;
        } else {
          i++;
        }
        cur.bodyStart = i;
        continue;
      }
      if (!cur) newSlide(i);
      cur.lines.push(l);
      cur.map[1] = i + 1;
      i++;
    }
    doc.slides = doc.slides.filter(function (s) { return s.lines.join('').trim() || Object.keys(s.meta).length; });
    doc.slides.forEach(parseSlideBody);
    doc.upgraded = upgrade(doc);
    return doc;
  }

  // Slide body → nodes: title, lead, block, image, prose
  function parseSlideBody(slide) {
    /* Where this slide's first line sits **in the document**, which is what every node's map is counted from — and what
       `data-line` carries, so a click on a text in the editor writes back to the line it came from. `bodyStart` exists only
       for a slide a `---` opened; the first slide of a deck whose body follows the front matter directly is opened by the
       `!cur` branch and has none, and falling back to 0 made every one of its nodes claim the top of the document. A click
       on that slide's title then rewrote line 0 — the front matter's own `---` — leaving the title on screen unchanged and
       the deck without a header (2026-09-27). The fallback is the slide's own start, which both branches always set. */
    var nodes = [], L = slide.lines, base = slide.bodyStart == null ? (slide.start || 0) : slide.bodyStart;
    var i = 0, prose = null;
    function flushProse() { if (prose && prose.lines.some(function (x) { return x.trim(); })) nodes.push(prose); prose = null; }
    while (i < L.length) {
      var l = L[i];
      var mBlock = /^:::\s*([A-Za-z][\w-]*)\s*(\{[^}]*\})?\s*$/.exec(l);
      if (mBlock) {
        flushProse();
        var start = i; i++;
        var body = [];
        while (i < L.length && !/^:::\s*$/.test(L[i])) { body.push(L[i]); i++; }
        nodes.push({ type: 'block', name: mBlock[1].toLowerCase(), attrs: mods(mBlock[2] || ''), lines: body, map: [base + start, base + i + 1] });
        i++;
        continue;
      }
      var mI = IMG.exec(l);
      if (mI) {
        flushProse();
        nodes.push({ type: 'image', alt: mI[1], src: mI[2], attrs: mods(mI[3] || ''), map: [base + i, base + i + 1] });
        i++;
        continue;
      }
      var mH = /^(#{1,3})\s+(.*)$/.exec(l);
      if (mH && !nodes.some(function (n) { return n.type === 'title'; })) {
        flushProse();
        nodes.push({ type: 'title', level: mH[1].length, text: mH[2].trim(), map: [base + i, base + i + 1] });
        i++;
        // lead: the first paragraph right after the title
        var k = i; while (k < L.length && !L[k].trim()) k++;
        if (k < L.length && !/^(:::|#|- |\* |\d+\. |```|!\[)/.test(L[k])) {
          var leadLines = []; var s0 = k;
          while (k < L.length && L[k].trim() && !/^(:::|#|- |```|!\[)/.test(L[k])) { leadLines.push(L[k]); k++; }
          nodes.push({ type: 'lead', text: leadLines.join(' '), map: [base + s0, base + k] });
          i = k;
        }
        continue;
      }
      if (!prose) prose = { type: 'prose', lines: [], map: [base + i, base + i + 1] };
      prose.lines.push(l); prose.map[1] = base + i + 1;
      i++;
    }
    flushProse();
    slide.nodes = nodes;
  }

  function splitItem(line) {
    var mM = /\s*\{([^}]*)\}\s*$/.exec(line);
    var attrs = mods(mM ? mM[1] : '');
    if (mM) line = line.slice(0, mM.index);
    var cols = line.split(/(?<!\\)\s\|\s|(?<!\\)\|/).map(function (c) { return c.replace(/\\\|/g, '|').trim(); });
    return { cols: cols, attrs: attrs };
  }
  // the `- a | b | c` items of a block, with their source line
  function items(block) {
    var out = [];
    block.lines.forEach(function (l, k) {
      var m = /^\s*[-*]\s+(.*)$/.exec(l);
      if (!m) return;
      var it = splitItem(m[1]);
      it.line = block.map[0] + 1 + k;
      out.push(it);
    });
    return out;
  }
  // heading form: `### Title` opens a column/card, `-` lines are its bullets, plain lines its text; `{.mod}` on the heading
  function sections(block) {
    var cols = [], cur = null;
    block.lines.forEach(function (l, k) {
      var mH = /^#{2,3}\s+(.*)$/.exec(l);
      if (mH) {
        var t = splitItem(mH[1]);
        cur = { title: t.cols.join(' | '), attrs: t.attrs, items: [], text: [], line: block.map[0] + 1 + k, itemLines: [], textLines: [], order: [] }; cols.push(cur); return;
      }
      var mI = /^\s*[-*]\s+(.*)$/.exec(l);
      if (mI) { if (!cur) { cur = { title: '', attrs: mods(''), items: [], text: [], line: null, itemLines: [], textLines: [], order: [] }; cols.push(cur); } cur.order.push('i' + cur.items.length); cur.items.push(mI[1]); cur.itemLines.push(block.map[0] + 1 + k); return; }
      if (l.trim() && cur) {
        var t2 = splitItem(l);
        if (t2.attrs.classes.length) cur.attrs.classes = cur.attrs.classes.concat(t2.attrs.classes);
        cur.order.push('t' + cur.text.length); cur.text.push(t2.cols.join(' | ')); cur.textLines.push(block.map[0] + 1 + k);
      }
    });
    return cols;
  }
  function hasHeadings(block) { return block.lines.some(function (l) { return /^#{2,3}\s/.test(l); }); }
  function has(attrs, c) { return attrs && attrs.classes.indexOf(c) >= 0; }
  // source mapping for in-place editing: which line (and which `|` column) a rendered text comes from
  function src(line, col) { return line == null ? '' : ' data-line="' + line + '"' + (col == null ? '' : ' data-col="' + col + '"'); }

  /* ───────────────────────── images ───────────────────────── */
  // ctx.assets: { path → data URI or URL }. Unresolved → an empty frame (the linter reports it).
  /* ctx.credits: { path → "Photo : X / Pixabay" } for the stock photos (tools/stock.mjs). On a slide the credits gather in one line
     at its foot (renderSlide); in a memo or a long document, whose pages the engine makes, the credit sits on its picture. */
  function imgTag(src, alt, ctx, cls) {
    var url = ctx && ctx.assets && ctx.assets[src];
    if (!url) return '<div class="img-missing' + (cls ? ' ' + cls : '') + '" data-src="' + esc(src) + '"><span>' + esc(alt || src) + '</span></div>';
    var credit = ctx.credits && typeof ctx.credits[src] === 'string' ? ctx.credits[src].slice(0, 120) : '';
    if (credit && ctx.layout !== 'doc' && ctx.slideCredits && ctx.slideCredits.indexOf(credit) < 0) ctx.slideCredits.push(credit);
    return '<img src="' + esc(url) + '" alt="' + esc(alt || '') + '"' + (cls ? ' class="' + cls + '"' : '') + '>' + (credit && ctx.layout === 'doc' ? '<span class="img-credit img-credit--on">' + esc(credit) + '</span>' : '');
  }

  /* ───────────────────────── card icons ─────────────────────────
     A small set of line icons (24×24, stroke 2). A card gets the one its title means; otherwise an abstract glyph, rotating. */
  var ICONS = {
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
    chat: '<path d="M4 5h16v10H9l-5 4z"/>',
    book: '<path d="M4 4h7a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4z"/><path d="M20 4h-7a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h7z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><circle cx="17" cy="9" r="2.5"/><path d="M15.5 14.5a5 5 0 0 1 6 5"/>',
    chart: '<path d="M4 20V4"/><path d="M4 20h16"/><path d="M8 15l4-5 3 3 5-6"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
    flag: '<path d="M5 21V4"/><path d="M5 4h13l-3 4 3 4H5"/>',
    plug: '<path d="M9 3v5M15 3v5"/><path d="M6 8h12v3a6 6 0 0 1-12 0z"/><path d="M12 17v4"/>',
    phone: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
    code: '<path d="M8 8l-4 4 4 4"/><path d="M16 8l4 4-4 4"/><path d="M14 4l-4 16"/>',
    database: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
    award: '<circle cx="12" cy="9" r="6"/><path d="M8.5 14l-1.5 7 5-3 5 3-1.5-7"/>',
    star: '<path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>',
    bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
    check: '<circle cx="12" cy="12" r="9"/><path d="M8 12l3 3 5-6"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>',
    layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/><path d="M3 17l9 5 9-5"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18z"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>',
    map: '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z"/><path d="M9 4v14M15 6v14"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
    pen: '<path d="M4 20l4-1 11-11-3-3L5 16z"/><path d="M13 7l3 3"/>',
    rocket: '<path d="M12 3c3 2 5 6 5 10l-2 2h-6l-2-2c0-4 2-8 5-10z"/><path d="M7 13l-3 2 2 3M17 13l3 2-2 3"/><path d="M12 18v3"/>',
    euro: '<path d="M18 7a6 6 0 1 0 0 10"/><path d="M4 10h9M4 14h9"/>',
    eye: '<path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    heart: '<path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z"/>',
    // abstract glyphs, for cards no keyword matches: they rotate so neighbours differ
    spark: '<path d="M12 3v18M3 12h18M6 6l12 12M18 6L6 18"/>',
    ring: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5"/>',
    diamond: '<path d="M12 3l9 9-9 9-9-9z"/>',
    wave: '<path d="M3 12c3-6 6-6 9 0s6 6 9 0"/>',
    dots: '<circle cx="6" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="18" cy="12" r="1.8"/>',
    square: '<rect x="5" y="5" width="14" height="14" rx="3"/>'
  };
  var GLYPHS = ['spark', 'ring', 'diamond', 'wave', 'dots', 'square'];
  // keyword → icon; French and English, checked in order on the card title
  var ICON_WORDS = [
    [/s[ée]curit|secur|conformit|complian|rgpd|gdpr|nis2|dora|protect/i, 'shield'],
    [/certif|iso|label|award|prix|trophy|qualit/i, 'award'],
    [/chat|messag|conversation|tchat|discussion|talk|hello|standup|stand-up/i, 'chat'],
    [/mail|courriel|inbox|newsletter/i, 'mail'],
    [/document|docs?\b|formation|training|knowledge|wiki|manuel|guide|learn|book|lecture/i, 'book'],
    [/temps|time|heure|horaire|d[ée]lai|rythme|jour|semaine|daily|quotidien|rituel|ritual/i, 'clock'],
    [/[ée]quipe|team|squad|manager|people|collab|communaut|community|utilisateur|user|membre|rh\b|humain|personne/i, 'users'],
    [/indicat|kpi|mesur|metric|statisti|analytic|adoption|usage|croissance|growth|report|dashboard|tableau de bord|performance/i, 'chart'],
    [/outil|tool|param|setting|config|admin|maintenance|technique|technical|infra|it\b/i, 'gear'],
    [/roadmap|objectif|goal|milestone|jalon|priorit|arbitrage|strat/i, 'flag'],
    [/api|connect|int[ée]gration|plug|partenaire|partner|[ée]cosyst/i, 'plug'],
    [/mobile|phone|t[ée]l[ée]phone|app\b|ios|android/i, 'phone'],
    [/code|d[ée]velop|dev\b|open.?source|git|repo|logiciel|software|techno/i, 'code'],
    [/donn[ée]e|data|sauvegarde|backup|stockage|storage|base|h[ée]berg|hosting|cloud|serveur|server/i, 'database'],
    [/valid|check|recette|test|qa\b|v[ée]rif|ok\b|done|fait|termin/i, 'check'],
    [/cible|target|focus|pr[ée]cis|discovery|besoin|need/i, 'target'],
    [/version|release|mep|d[ée]ploi|deploy|livraison|delivery|cycle|it[ée]ration|sprint/i, 'rocket'],
    [/prix|tarif|price|co[uû]t|cost|budget|€|\$|financ|revenu|arr\b|mrr\b|vente|sales|commercial/i, 'euro'],
    [/vision|voir|see|watch|regard|transparen|visib|observ/i, 'eye'],
    [/design|maquette|mockup|figma|ux\b|ui\b|graphi|[ée]crit|write|r[ée]dac|spec/i, 'pen'],
    [/recherch|search|find|trouv|explor|audit/i, 'search'],
    [/agenda|calend|date|planning|schedule|[ée]v[ée]nement|event|r[ée]union|meeting|atelier|workshop/i, 'calendar'],
    [/maison|home|accueil|bureau|office|pr[ée]sentiel|local|site\b/i, 'home'],
    [/monde|world|global|international|pays|country|europe|souverain|sovereign/i, 'globe'],
    [/carte|map|territoire|r[ée]gion|parcours|journey|chemin|path/i, 'map'],
    [/couche|layer|architecture|structure|module|stack|plateforme|platform|organisation|organization/i, 'layers'],
    [/rapide|fast|vite|instant|urgence|alert|crise|crisis|incident|r[ée]activ|energy|[ée]nergie/i, 'bolt'],
    [/favori|star|best|top\b|excellence|premium|h[ée]ro|hero/i, 'star'],
    [/confiance|trust|priv[ée]|private|secret|mot de passe|password|acc[èe]s|access|identit|auth/i, 'lock'],
    [/c[œoe]ur|heart|amour|love|care|soin|bien-?[êe]tre|culture|valeur|value/i, 'heart']
  ];
  function iconFor(title, k) {
    var t = title || '';
    for (var i = 0; i < ICON_WORDS.length; i++) if (ICON_WORDS[i][0].test(t)) return ICON_WORDS[i][1];
    return GLYPHS[k % GLYPHS.length];
  }
  function iconSvg(name) { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || ICONS.spark) + '</svg>'; }

  /* ───────────────────────── data: table and chart (spec/charts.md) ─────────────────────────
     Both are data, never code: a cell goes through inline() like every text, a chart value must read as a number, and the
     SVG is built here from numbers and escaped labels only — nothing the author writes reaches an attribute but a number. */
  var COLS = /(?<!\\)\s\|\s|(?<!\\)\|/; // the editor's split (runtime/james-jmd.js): data-col counts the same columns it rewrites
  var TABLE_SEP = /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?$/;
  function isRow(l) { return /(^|[^\\])\|/.test(l); }
  // `| a | b |` or `a | b` → the cells, each with the column the editor counts (a leading `|` makes an empty column 0)
  function tableRow(l) {
    var mM = /\s*\{([^}]*)\}\s*$/.exec(l), attrs = mods(mM ? mM[1] : '');
    if (mM) l = l.slice(0, mM.index);
    var parts = l.trim().split(COLS).map(function (c) { return c.replace(/\\\|/g, '|').trim(); });
    var cells = parts.map(function (t, k) { return { text: t, col: k }; });
    if (/^\|/.test(l.trim())) cells.shift();
    /* A modifier written inside the row — `| a | 12 {.hero} |`, before the closing pipe, which is where a model puts it — is the
       row's too, and never printed (seen on staging, 2026-12-05: « 111 600 € {.hero} » in a cell). Only what has a modifier's
       shape, at the end of a cell: `{x}` in a sentence and a modifier quoted in backticks stay text. */
    cells = cells.filter(function (c) {
      var m = /(^|\s)\{((?:\s*\.[\w-]+)+)\s*\}$/.exec(c.text);
      if (!m) return true;
      c.text = c.text.slice(0, m.index).trim(); attrs.classes = attrs.classes.concat(mods(m[2]).classes);
      return !!c.text; // a cell that held the modifier alone was never a column
    });
    if (/(^|[^\\])\|$/.test(l.trim()) && cells.length && !cells[cells.length - 1].text) cells.pop();
    return { cells: cells, attrs: attrs };
  }
  function table(b) {
    var rows = [], head = null, align = [];
    b.lines.forEach(function (l, k) {
      if (!l.trim() || !isRow(l)) return;
      if (TABLE_SEP.test(l.trim())) {
        if (rows.length === 1 && !head) {
          head = rows.pop();
          align = tableRow(l).cells.map(function (c) { var t = c.text; return /^:-+:$/.test(t) ? 'center' : /-:$/.test(t) ? 'right' : /^:-/.test(t) ? 'left' : ''; });
        }
        return;
      }
      var r = tableRow(l); r.line = b.map[0] + 1 + k; rows.push(r);
    });
    var width = Math.max(head ? head.cells.length : 0, rows.reduce(function (m, r) { return Math.max(m, r.cells.length); }, 0));
    return { head: head, rows: rows, align: align, width: width };
  }
  var TABLE_MAX = 12, TABLE_SPLIT_MAX = 24, TABLE_SPLIT_COLS = 3;
  function tableSplit(b, t) { return has(b.attrs, 'split') || (t || table(b)).rows.length > TABLE_MAX; }
  // the decimal mark of the deck's language: `,` in French, `.` in English, '' when the deck names no language
  var COMMA_LANGS = /^(fr|de|es|it|pt|nl|pl|ru|sv|da|fi|nb|nn|no|cs|tr)\b/i;
  function decOf(lang) { return !lang ? '' : COMMA_LANGS.test(lang) ? ',' : '.'; }
  /* A number as people write it in a cell or a chart: `1 200`, `3,5`, `42 %`, `-7`, `€5.2M` — the unit around it is not the value.
     The thousands too, in the deck's language (LAB-77: an English deck's « 1,020 » was read 1.02 and its pie drawn at 0 %):
     both marks (`1,234.5`, `1.234,5`), the last one is the decimal; one mark repeated (`1,020,000`) groups thousands; one mark
     alone is the decimal, unless it is the other language's mark before exactly three digits (`1,020` in English, `1.020` in
     French), which groups them. A deck without `lang:` keeps the old reading, and the linter says when it is ambiguous. */
  function num(s, dec) {
    var m = /^[^\d\-+.,]*([-+]?\d+(?:[\s\u00A0\u202F.,]\d+)*)\s*[^\d]*$/.exec(String(s).trim());
    if (!m) return null;
    var t = m[1].replace(/[\s\u00A0\u202F]/g, ''), dots = t.split('.').length - 1, commas = t.split(',').length - 1, d = '', g = '';
    if (dots && commas) { d = t.lastIndexOf('.') > t.lastIndexOf(',') ? '.' : ','; g = d === '.' ? ',' : '.'; }
    else if (dots + commas) {
      var sep = dots ? '.' : ',';
      if (dots + commas > 1 || (dec && sep !== dec && /^[-+]?[1-9]\d{0,2}[.,]\d{3}$/.test(t))) g = sep; else d = sep;
    }
    if (g) {
      var whole = d ? t.slice(0, t.lastIndexOf(d)) : t;
      if (whole.split(g).some(function (x, k) { return k ? x.length !== 3 : !/^[-+]?\d{1,3}$/.test(x); })) return null; // `1,2,3` is no number
      t = t.split(g).join('');
    }
    var v = parseFloat(d ? t.replace(d, '.') : t);
    return isFinite(v) ? v : null;
  }
  // a value whose reading needs the deck's language: one mark before exactly three digits, in a deck without `lang:`
  function numAmbiguous(s, dec) { return !dec && /^[^\d\-+.,]*[-+]?[1-9]\d{0,2}[.,]\d{3}(?!\d)(?![\s\u00A0\u202F.,]\d)/.test(String(s).trim()); }

  var CHART_TYPES = ['bar', 'hbar', 'line', 'pie', 'podium', 'balance', 'gauge', 'versus'];
  var CHART_ONE = ['pie', 'podium', 'balance', 'gauge', 'versus']; // one value per item: the metaphors and the pie
  var CHART_MAX = { bar: 12, hbar: 8, line: 24, pie: 6, podium: 8, balance: 2, gauge: 3, versus: 2 };
  var SERIES_MAX = 4;
  function chartType(b) { for (var i = 0; i < b.attrs.classes.length; i++) { var c = b.attrs.classes[i] === 'donut' ? 'pie' : b.attrs.classes[i]; if (CHART_TYPES.indexOf(c) >= 0) return c; } return 'bar'; }
  // `- label | value | value…` items; `series: A | B` names the columns, `unit: k€` follows every value
  function chart(b, dec) {
    var opts = {};
    b.lines.forEach(function (l) { var m = /^\s*(series|unit|target|max)\s*:\s*(.*)$/i.exec(l); if (m) opts[m[1].toLowerCase()] = m[2].trim(); });
    var its = items(b).map(function (it) {
      return { label: it.cols[0] || '', raw: it.cols.slice(1), values: it.cols.slice(1).map(function (x) { return num(x, dec); }), hero: has(it.attrs, 'hero'), line: it.line };
    });
    var n = its.reduce(function (m, it) { return Math.max(m, it.values.length); }, 0);
    var series = opts.series ? opts.series.split(COLS).map(function (s) { return s.trim(); }).filter(Boolean) : [];
    var type = chartType(b);
    // `{.stacked}` (1.69.0, the S15E01 deck): on bars, the series are piled in one bar per item, in the order of `series:`
    /* A unit in words (« clients », « PR par ETP et par mois ») is said once, over the chart, not after every value and tick
       (LAB-68): repeated it overlapped the labels and pushed the ticks off the left edge. A symbol (%, €, k€, ETP) stays on the value. */
    var u = opts.unit || '', wordUnit = type !== 'pie' && (/\s/.test(u) || u.replace(/[^A-Za-z\u00C0-\u024F]/g, '').length > 4);
    return { type: type, items: its, n: n, series: series, unit: u, wordUnit: wordUnit, target: opts.target != null ? num(opts.target, dec) : null, max: opts.max != null ? num(opts.max, dec) : null, stacked: has(b.attrs, 'stacked') && (type === 'bar' || type === 'hbar') && n > 1 };
  }
  function fmt(v, dec) { // a value drawn on the chart: at most two decimals, the thousands spaced, the decimal mark of the deck's language
    var r = Math.round(v * 100) / 100, s = String(Math.abs(r)).split('.');
    return (r < 0 ? '\u2212' : '') + s[0].replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0') + (s[1] ? (dec || '.') + s[1] : '');
  }
  function f1(x) { return String(Math.round(x * 10) / 10); }
  function cut(s, max) { s = String(s); return s.length > max ? s.slice(0, Math.max(1, max - 1)) + '…' : s; }
  // the step of an axis of about four ticks: 1, 2, 2.5 or 5 times a power of ten — the top tick sits just above the data
  function niceStep(v) { if (v <= 0) return 1; var raw = v / 4, p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; }
  // the drawing box per layout, in design units (= the px of the type): the SVG is never scaled, so 16 reads as 16 everywhere
  function chartBox(ctx, right) {
    var lay = ctx && ctx.layout;
    if (lay === 'story') return { w: 544, h: 440 };
    if (lay === 'memo' || lay === 'doc') return { w: 1060, h: right ? 460 : 520 };
    if (right) return { w: 544, h: 400 };
    return { w: 1088, h: lay === 'webpage' ? 400 : 360 };
  }
  // several series: their names, above the drawing (a pie names its slices in its own list)
  function chartLegend(c) {
    var cap = c.wordUnit ? '<span class="chart-unit">' + inline(c.unit) + '</span>' : '';
    if (c.n < 2 || c.type === 'pie') return cap ? '<div class="chart-legend">' + cap + '</div>' : '';
    var keys = cap ? [cap] : [];
    for (var s = 0; s < Math.min(c.n, SERIES_MAX); s++) keys.push('<span class="chart-key chart-s' + (s + 1) + '"><i></i>' + inline(c.series[s] || ('Series ' + (s + 1))) + '</span>');
    return '<div class="chart-legend">' + keys.join('') + '</div>';
  }
  function chartSvg(c, box, id) {
    var W = box.w, H = box.h, its = c.items, out = [], fs = 16, S = Math.min(c.n, SERIES_MAX) || 1;
    function k_(k) { return ' style="--k:' + Math.min(k, 23) + '"'; } // the order an element arrives in (engine.css, motion)
    // the gradients: one per series, ids unique in the page (`jc-<n>-`), the colors from classes — never from the source
    var defs = '<defs>' + Array.apply(null, Array(S)).map(function (_, s) {
      return '<linearGradient id="' + id + 'g' + (s + 1) + '" class="chart-grad chart-s' + (s + 1) + '" x1="0" y1="0" x2="' + (c.type === 'hbar' ? 1 : 0) + '" y2="' + (c.type === 'hbar' ? 0 : 1) + '"><stop offset="0"/><stop offset="1"/></linearGradient>' +
        '<linearGradient id="' + id + 'a' + (s + 1) + '" class="chart-area-grad chart-s' + (s + 1) + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0"/><stop offset="1"/></linearGradient>';
    }).join('') + '</defs>';
    out.push(defs);
    function fill(s) { return ' fill="url(#' + id + 'g' + (s + 1) + ')"'; }
    var vals = []; its.forEach(function (it) { it.values.slice(0, S).forEach(function (v) { if (v != null) vals.push(v); }); });
    // stacked, the scale is the piles': what is above zero adds up, what is below too
    if (c.stacked) { vals = []; its.forEach(function (it) { var p = 0, q = 0; it.values.slice(0, S).forEach(function (v) { if (v > 0) p += v; else if (v < 0) q += v; }); vals.push(p, q); }); }
    var hi = vals.length ? Math.max.apply(null, vals) : 1, lo = vals.length ? Math.min.apply(null, vals) : 0;
    var unit = c.unit && !c.wordUnit ? '\u00A0' + c.unit : '';
    function lbl(v) { return esc(fmt(v, c.dec) + unit); }
    var anyHero = its.some(function (it) { return it.hero; });
    if (c.type === 'pie') {
      var tot = its.reduce(function (s, it) { return s + Math.max(0, it.values[0] || 0); }, 0) || 1;
      var R = Math.min(H, 360) / 2 - 4, r0 = R * 0.58, cx = R + 4, cy = H / 2, a = -Math.PI / 2;
      its.forEach(function (it, k) {
        var v = Math.max(0, it.values[0] || 0), da = v / tot * Math.PI * 2; if (!da) return;
        var a2 = a + Math.min(da, Math.PI * 2 - 1e-4), big = da > Math.PI ? 1 : 0;
        var p = function (rr, t) { return f1(cx + rr * Math.cos(t)) + ' ' + f1(cy + rr * Math.sin(t)); };
        out.push('<path class="chart-slice chart-c' + (k % 6 + 1) + (it.hero ? ' is-hero' : '') + '"' + k_(k) + ' d="M' + p(R, a) + 'A' + f1(R) + ' ' + f1(R) + ' 0 ' + big + ' 1 ' + p(R, a2) + 'L' + p(r0, a2) + 'A' + f1(r0) + ' ' + f1(r0) + ' 0 ' + big + ' 0 ' + p(r0, a) + 'Z"/>');
        a += da;
      });
      // the hero's share in the hole: the one number the slice is there to say
      var hero = its.filter(function (it) { return it.hero; })[0];
      var center = hero ? '<text class="chart-total"' + k_(its.length) + ' x="' + f1(cx) + '" y="' + f1(cy) + '" text-anchor="middle" dominant-baseline="central" font-size="' + Math.round(r0 * 0.46) + '">' + Math.round(Math.max(0, hero.values[0] || 0) / tot * 100) + '\u00A0%</text>' : '';
      return '<svg class="chart-svg" viewBox="0 0 ' + f1(2 * R + 8) + ' ' + H + '" width="' + f1(2 * R + 8) + '" height="' + H + '" style="--cx:' + f1(cx) + 'px;--cy:' + f1(cy) + 'px" role="img" aria-hidden="true">' + out.join('') + center + '</svg>';
    }
    /* The podium (LAB-71, the S15E01 deck): a ranking written in order, the first three on steps — the first in the middle and
       highest, the second on its left, the third on its right — each with its name and value over it and its rank on it. The
       steps have the heights of a podium, not of the values: 24, 20 and 17 would make three steps alike, and the values are
       written. The ones after the third go on a line under it (the block's render). */
    if (c.type === 'podium') {
      var top3 = its.slice(0, 3), sw = Math.min(W / 3 - 8, 240), gap = 6, T = 104, h1 = H - T;
      var heights = [h1, Math.round(h1 * 0.7), Math.round(h1 * 0.5)], place = [1, 0, 2]; // rank → column
      var x0p = W / 2 - (3 * sw + 2 * gap) / 2, maxC = Math.max(6, Math.floor(sw / (fs * 0.62)));
      [2, 1, 0].forEach(function (r, order) { // the third rises first, the first last
        var it = top3[r]; if (!it) return;
        var x = x0p + place[r] * (sw + gap), hgt = heights[r], yt = H - hgt, rr = 14, v = it.values[0];
        out.push('<path class="chart-bar chart-podium-step chart-s1' + (r === 0 ? ' is-hero' : ' is-quiet') + '"' + k_(order) + (r === 0 ? fill(0) : '') +
          ' d="M' + f1(x) + ' ' + H + 'V' + f1(yt + rr) + 'Q' + f1(x) + ' ' + f1(yt) + ' ' + f1(x + rr) + ' ' + f1(yt) + 'H' + f1(x + sw - rr) + 'Q' + f1(x + sw) + ' ' + f1(yt) + ' ' + f1(x + sw) + ' ' + f1(yt + rr) + 'V' + H + 'Z"/>');
        out.push('<text class="chart-podium-rank' + (r === 0 ? ' is-hero' : '') + '"' + k_(order) + ' x="' + f1(x + sw / 2) + '" y="' + f1(yt + 56) + '" text-anchor="middle" font-size="48">' + (r + 1) + '</text>');
        if (v != null) out.push('<text class="chart-value"' + k_(order) + ' x="' + f1(x + sw / 2) + '" y="' + f1(yt - 14) + '" text-anchor="middle" font-size="' + (r === 0 ? 34 : 28) + '">' + lbl(v) + '</text>');
        out.push('<text class="chart-podium-name"' + k_(order) + ' x="' + f1(x + sw / 2) + '" y="' + f1(yt - (r === 0 ? 58 : 52)) + '" text-anchor="middle" font-size="' + (fs + 4) + '">' + esc(cut(it.label, maxC)) + '</text>');
      });
      return '<svg class="chart-svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-hidden="true">' + out.join('') + '</svg>';
    }
    /* The balance (LAB-72, « 112 € dépensés pour 100 € gagnés »): two items on the two pans of a scale, the heavier one down —
       the beam tilts with the ratio, never more than 14° — its name under its pan, its value on it. The heavier pan is lit. */
    if (c.type === 'balance') {
      var A = its[0] || { label: '', values: [0] }, B = its[1] || { label: '', values: [0] };
      var va = Math.max(0, A.values[0] || 0), vb = Math.max(0, B.values[0] || 0), mx = Math.max(va, vb) || 1;
      var th = Math.max(-14, Math.min(14, (va - vb) / mx * 70)) * Math.PI / 180, L = Math.min(W * 0.62, 640), cxb = W / 2, py = 54, drop = 86;
      var ends = [[cxb - L / 2 * Math.cos(th), py + L / 2 * Math.sin(th)], [cxb + L / 2 * Math.cos(th), py - L / 2 * Math.sin(th)]];
      out.push('<path class="chart-balance-post" d="M' + f1(cxb - 5) + ' ' + py + 'H' + f1(cxb + 5) + 'V' + (H - 22) + 'H' + f1(cxb - 5) + 'Z"/>');
      out.push('<path class="chart-balance-post" d="M' + f1(cxb - 70) + ' ' + H + 'Q' + f1(cxb) + ' ' + (H - 40) + ' ' + f1(cxb + 70) + ' ' + H + 'Z"/>');
      out.push('<line class="chart-balance-beam" x1="' + f1(ends[0][0]) + '" y1="' + f1(ends[0][1]) + '" x2="' + f1(ends[1][0]) + '" y2="' + f1(ends[1][1]) + '"/>');
      out.push('<circle class="chart-balance-pivot" cx="' + f1(cxb) + '" cy="' + py + '" r="11"/>');
      [A, B].forEach(function (it, k) {
        var e = ends[k], v = k ? vb : va, heavy = v === mx && va !== vb, pw = 170, yb = e[1] + drop;
        out.push('<path class="chart-balance-string" d="M' + f1(e[0]) + ' ' + f1(e[1]) + 'L' + f1(e[0] - pw / 2 + 8) + ' ' + f1(yb) + 'M' + f1(e[0]) + ' ' + f1(e[1]) + 'L' + f1(e[0] + pw / 2 - 8) + ' ' + f1(yb) + '"/>');
        out.push('<path class="chart-bar chart-balance-pan chart-s1' + (heavy ? ' is-hero' : ' is-quiet') + '"' + k_(k) + (heavy ? fill(0) : '') + ' d="M' + f1(e[0] - pw / 2) + ' ' + f1(yb) + 'H' + f1(e[0] + pw / 2) + 'Q' + f1(e[0] + pw / 2 - 10) + ' ' + f1(yb + 34) + ' ' + f1(e[0]) + ' ' + f1(yb + 34) + 'Q' + f1(e[0] - pw / 2 + 10) + ' ' + f1(yb + 34) + ' ' + f1(e[0] - pw / 2) + ' ' + f1(yb) + 'Z"/>');
        if (it.values[0] != null) out.push('<text class="chart-value"' + k_(k) + ' x="' + f1(e[0]) + '" y="' + f1(yb - 12) + '" text-anchor="middle" font-size="' + (heavy ? 40 : 34) + '">' + lbl(it.values[0]) + '</text>');
        out.push('<text class="chart-podium-name"' + k_(k) + ' x="' + f1(e[0]) + '" y="' + f1(yb + 64) + '" text-anchor="middle" font-size="' + (fs + 4) + '">' + esc(cut(it.label, 28)) + '</text>');
      });
      return '<svg class="chart-svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-hidden="true">' + out.join('') + '</svg>';
    }
    /* The gauge (LAB-73, « 97 % du cap tenu »): a dial per item, one to three side by side, its arc filled to the value, the value
       large in its middle and the name under it. `target:` marks the arc; the dial ends at `max:`, else at 100 for a share in
       %, else a round step above the value and the target. */
    if (c.type === 'gauge') {
      var ng = Math.max(1, its.length), slotg = W / ng, rg = Math.min(slotg / 2 - 34, H - 74), swg = Math.max(18, rg * 0.2), cyg = H - 46;
      var tg = c.target, ctxt = /^fr/i.test(c.lang || '') ? 'cible' : 'target';
      function at(cx, f, rr) { var a = Math.PI - Math.max(0, Math.min(1, f)) * Math.PI; return [cx + rr * Math.cos(a), cyg - rr * Math.sin(a)]; }
      function arc(cx, f0, f1_) { var p0 = at(cx, f0, rg), p1 = at(cx, f1_, rg); return 'M' + f1(p0[0]) + ' ' + f1(p0[1]) + 'A' + f1(rg) + ' ' + f1(rg) + ' 0 0 1 ' + f1(p1[0]) + ' ' + f1(p1[1]); }
      // one scale for the dials of a block, or 103 % would look emptier than 97 %: a share in % ends at 100 (or at the largest
      // value past it), anything else at a round step above the largest value and the target
      var vmax = Math.max.apply(null, its.map(function (it) { return it.values[0] || 0; }).concat([tg || 0, 0])), gtop = c.max;
      if (!gtop) { if (c.unit === '%') gtop = Math.max(100, vmax); else { var t0 = vmax * 1.15 || 1, st = niceStep(t0); gtop = Math.ceil(t0 / st) * st; } }
      its.forEach(function (it, k) {
        var v = it.values[0] || 0, cx = slotg * (k + 0.5), top = gtop;
        out.push('<path class="chart-gauge-track" stroke-width="' + f1(swg) + '" d="' + arc(cx, 0, 1) + '"/>');
        if (v > 0) out.push('<path class="chart-gauge-arc' + (it.hero || !anyHero ? ' is-hero' : '') + '"' + k_(k) + ' pathLength="1" stroke-width="' + f1(swg) + '" d="' + arc(cx, 0, v / top) + '"/>');
        if (tg != null) {
          var ft = Math.min(1, tg / top), q0 = at(cx, ft, rg - swg / 2 - 8), q1 = at(cx, ft, rg + swg / 2 + 8), ql = at(cx, ft, rg + swg / 2 + 20);
          out.push('<line class="chart-gauge-target" x1="' + f1(q0[0]) + '" y1="' + f1(q0[1]) + '" x2="' + f1(q1[0]) + '" y2="' + f1(q1[1]) + '"/>');
          // near an end of the dial the mark's words go under it, never beside it into the next dial
          var low = ft > 0.85 || ft < 0.15, lx = low ? at(cx, ft, rg)[0] : ql[0], ly = low ? cyg + swg / 2 + 26 : ql[1] - 4;
          out.push('<text class="chart-label" x="' + f1(lx) + '" y="' + f1(ly) + '" text-anchor="middle" font-size="' + (fs - 2) + '">' + ctxt + ' ' + lbl(tg) + '</text>');
        }
        out.push('<text class="chart-total"' + k_(k) + ' x="' + f1(cx) + '" y="' + f1(cyg - 8) + '" text-anchor="middle" font-size="' + Math.round(Math.min(rg * 0.42, 76)) + '">' + lbl(v) + '</text>');
        out.push('<text class="chart-podium-name" x="' + f1(cx) + '" y="' + f1(cyg + 34) + '" text-anchor="middle" font-size="' + (fs + 4) + '">' + esc(cut(it.label, Math.max(8, Math.floor(slotg / (fs * 0.62))))) + '</text>');
      });
      return '<svg class="chart-svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-hidden="true">' + out.join('') + '</svg>';
    }
    /* Before → after (LAB-74, « 3 100 jours contre 3 560 »): the first item small and quiet, an arrow, the second large; over the
       arrow the change — the difference with its sign, and the change in % (in points when the unit is already %). */
    if (c.type === 'versus') {
      var P = its[0] || { label: '', values: [0] }, Q = its[1] || { label: '', values: [0] }, pv = P.values[0] || 0, qv = Q.values[0] || 0, d = qv - pv;
      var xl = W / 2 - 290, xr = W / 2 + 270, ym = H / 2 + 14, sign = d > 0 ? '+' : d < 0 ? '\u2212' : '±';
      var pts_ = /^fr/i.test(c.lang || '') ? '\u00A0pts' : '\u00A0pts';
      var delta = sign + esc(fmt(Math.abs(d), c.dec)) + (c.unit === '%' ? pts_ : unit ? esc(unit) : '') + (c.unit !== '%' && pv ? ' · ' + sign + Math.round(Math.abs(d) / Math.abs(pv) * 100) + '\u00A0%' : '');
      out.push('<text class="chart-value chart-versus-before"' + k_(0) + ' x="' + f1(xl) + '" y="' + f1(ym) + '" text-anchor="middle" font-size="64">' + lbl(pv) + '</text>');
      out.push('<text class="chart-podium-name chart-versus-before"' + k_(0) + ' x="' + f1(xl) + '" y="' + f1(ym + 46) + '" text-anchor="middle" font-size="' + (fs + 4) + '">' + esc(cut(P.label, 24)) + '</text>');
      out.push('<path class="chart-versus-arrow"' + k_(1) + ' d="M' + f1(W / 2 - 130) + ' ' + f1(ym - 22) + 'H' + f1(W / 2 + 96) + 'M' + f1(W / 2 + 80) + ' ' + f1(ym - 38) + 'L' + f1(W / 2 + 100) + ' ' + f1(ym - 22) + 'L' + f1(W / 2 + 80) + ' ' + f1(ym - 6) + '"/>');
      out.push('<text class="chart-value chart-versus-delta"' + k_(1) + ' x="' + f1(W / 2 - 16) + '" y="' + f1(ym - 44) + '" text-anchor="middle" font-size="26">' + delta + '</text>');
      out.push('<text class="chart-total chart-versus-after"' + k_(2) + ' x="' + f1(xr) + '" y="' + f1(ym + 6) + '" text-anchor="middle" font-size="104">' + lbl(qv) + '</text>');
      out.push('<text class="chart-podium-name"' + k_(2) + ' x="' + f1(xr) + '" y="' + f1(ym + 46) + '" text-anchor="middle" font-size="' + (fs + 4) + '">' + esc(cut(Q.label, 24)) + '</text>');
      return '<svg class="chart-svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-hidden="true">' + out.join('') + '</svg>';
    }
    // bars say their value: the tallest one touches the top. A line reads against its ticks: the top tick sits just above it
    var span = Math.max(hi, 0) - Math.min(lo, 0) || 1, step = niceStep(span);
    var max = c.type === 'line' ? Math.ceil(Math.max(hi, 0) / step) * step || step : Math.max(hi, 0), min = c.type === 'line' ? Math.floor(Math.min(lo, 0) / step) * step : Math.min(lo, 0);
    if (max === min) max = min + 1;
    // one stacked bar: its segments from the axis outwards, in the order of the series, clipped together into one rounded bar;
    // a segment says its value inside when it has room for it, the bar says its total at its end (with the unit, once)
    function stack(it, k, along, x0w, thick) { // along(v) = the position of the value v on the value axis
      var pos = 0, neg = 0, segs = [], tot = 0;
      it.values.slice(0, S).forEach(function (v, s) { if (!v) return; var a = v > 0 ? pos : neg; if (v > 0) pos += v; else neg += v; tot += v; segs.push({ s: s, v: v, a: a, b: a + v }); });
      if (!segs.length) return;
      var horiz = c.type === 'hbar', cid = id + 'k' + k, lo_ = along(neg), hi_ = along(pos);
      var box = function (p, q) { var m = Math.min(p, q), d = Math.max(Math.abs(q - p), 1); return horiz ? { x: m, y: x0w, w: d, h: thick } : { x: x0w, y: m, w: thick, h: d }; };
      var all = box(lo_, hi_), r = f1(Math.min(8, thick / 4));
      out.push('<clipPath id="' + cid + '"><rect x="' + f1(all.x) + '" y="' + f1(all.y) + '" width="' + f1(all.w) + '" height="' + f1(all.h) + '" rx="' + r + '"/></clipPath>');
      var g = ['<g class="chart-bar chart-stack' + (it.hero ? ' is-hero' : anyHero ? ' is-quiet' : '') + (pos <= 0 ? ' is-neg' : '') + '"' + k_(k) + ' clip-path="url(#' + cid + ')">'], says = [];
      segs.forEach(function (q, j) {
        var pa = along(q.a), pb = along(q.b), gap = j && segs[j - 1].v * q.v > 0 ? 2 : 0; // a hairline between two segments of one side
        if (gap) pa += (pb > pa ? gap : -gap);
        var bx = box(pa, pb);
        g.push('<rect class="chart-seg chart-s' + (q.s + 1) + '"' + fill(q.s) + ' x="' + f1(bx.x) + '" y="' + f1(bx.y) + '" width="' + f1(bx.w) + '" height="' + f1(bx.h) + '"/>');
        var t = esc(fmt(q.v, c.dec)), tw = t.length * (fs - 1) * 0.6 + 10;
        if ((horiz ? bx.w : bx.h) >= (horiz ? tw : fs + 8) && (horiz ? bx.h >= fs + 4 : bx.w >= tw)) says.push('<text class="chart-seg-value chart-s' + (q.s + 1) + (!it.hero && anyHero ? ' is-quiet' : '') + '"' + k_(k) + ' x="' + f1(bx.x + bx.w / 2) + '" y="' + f1(bx.y + bx.h / 2) + '" text-anchor="middle" dominant-baseline="central" font-size="' + (fs - 1) + '">' + t + '</text>');
      });
      out.push(g.join('') + '</g>' + says.join(''));
      var up = pos > 0, end = up ? hi_ : lo_;
      out.push(horiz
        ? '<text class="chart-value"' + k_(k) + ' x="' + f1(up ? end + 8 : end - 8) + '" y="' + f1(x0w + thick / 2) + '" text-anchor="' + (up ? 'start' : 'end') + '" dominant-baseline="central" font-size="' + fs + '">' + lbl(tot) + '</text>'
        : '<text class="chart-value"' + k_(k) + ' x="' + f1(x0w + thick / 2) + '" y="' + f1(up ? end - 9 : end + 18) + '" text-anchor="middle" font-size="' + (fs + 2) + '">' + lbl(tot) + '</text>');
    }
    if (c.type === 'hbar') {
      var lw = Math.min(W * 0.32, 260), vw = 90, rowH = (H - 8) / Math.max(its.length, 1), bh = Math.min(rowH * 0.62, 44) / S;
      var x0 = lw + (W - lw - vw) * (-min / (max - min)), scale = (W - lw - vw) / (max - min);
      its.forEach(function (it, k) {
        var y = 4 + k * rowH + (rowH - bh * S) / 2;
        out.push('<text class="chart-label" x="' + f1(lw - 12) + '" y="' + f1(4 + k * rowH + rowH / 2) + '" text-anchor="end" dominant-baseline="central" font-size="' + fs + '">' + esc(cut(it.label, Math.floor(lw / (fs * 0.55)))) + '</text>');
        if (c.stacked) { var th = Math.min(rowH * 0.62, 44); return stack(it, k, function (v) { return x0 + v * scale; }, 4 + k * rowH + (rowH - th) / 2, th); }
        it.values.slice(0, S).forEach(function (v, s) {
          if (v == null) return;
          var xa = Math.min(x0, x0 + v * scale), w = Math.abs(v * scale), yy = y + s * bh;
          out.push('<rect class="chart-bar chart-s' + (s + 1) + (it.hero ? ' is-hero' : anyHero ? ' is-quiet' : '') + (v < 0 ? ' is-neg' : '') + '"' + k_(k) + fill(s) + ' x="' + f1(xa) + '" y="' + f1(yy) + '" width="' + f1(Math.max(w, 1)) + '" height="' + f1(bh - (S > 1 ? 2 : 0)) + '" rx="' + f1(Math.min(6, bh / 3)) + '"/>');
          out.push('<text class="chart-value"' + k_(k) + ' x="' + f1(v < 0 ? xa - 8 : xa + w + 8) + '" y="' + f1(yy + bh / 2) + '" text-anchor="' + (v < 0 ? 'end' : 'start') + '" dominant-baseline="central" font-size="' + (S > 1 ? fs - 2 : fs) + '">' + lbl(v) + '</text>');
        });
      });
      out.push('<line class="chart-axis" x1="' + f1(x0) + '" x2="' + f1(x0) + '" y1="0" y2="' + H + '"/>');
    } else {
      var top = 30, bottom = 40, left = c.type === 'line' ? 64 : 4, right = c.type === 'line' ? 24 : 4;
      var ph = H - top - bottom, pw = W - left - right, y = function (v) { return top + ph * (max - v) / (max - min); };
      var slot = pw / Math.max(its.length, 1), maxCh = Math.max(3, Math.floor(slot / (fs * 0.55)));
      if (c.type === 'line') for (var tv = min; tv <= max + step / 1e6; tv += step) (function (v) {
        out.push('<line class="chart-grid" x1="' + left + '" x2="' + (W - right) + '" y1="' + f1(y(v)) + '" y2="' + f1(y(v)) + '"/>');
        out.push('<text class="chart-tick" x="' + (left - 10) + '" y="' + f1(y(v)) + '" text-anchor="end" dominant-baseline="central" font-size="' + (fs - 2) + '">' + lbl(v) + '</text>');
      })(Math.round(tv * 1e6) / 1e6);
      // labels that would touch are thinned: one in two (or three…), the last always said
      var longest = its.reduce(function (m, it) { return Math.max(m, Math.min(String(it.label).length, maxCh)); }, 1);
      var every = Math.max(1, Math.ceil((longest * fs * 0.62 + 12) / slot));
      its.forEach(function (it, k) {
        if (k % every && k !== its.length - 1) return;
        if (k !== its.length - 1 && every > 1 && its.length - 1 - k < every) return; // never two labels side by side at the end
        out.push('<text class="chart-label" x="' + f1(left + slot * (k + 0.5)) + '" y="' + (H - 12) + '" text-anchor="middle" font-size="' + fs + '">' + esc(cut(it.label, every > 1 ? longest : maxCh)) + '</text>');
      });
      if (c.type === 'bar' && c.stacked) {
        var sw = Math.min(slot * 0.62, 150);
        its.forEach(function (it, k) { stack(it, k, y, left + slot * k + (slot - sw) / 2, sw); });
      } else if (c.type === 'bar') {
        var gw = Math.min(slot * 0.7, 120 * S), bw = gw / S;
        its.forEach(function (it, k) {
          it.values.slice(0, S).forEach(function (v, s) {
            if (v == null) return;
            var x = left + slot * k + (slot - gw) / 2 + s * bw, ya = Math.min(y(v), y(0)), hgt = Math.abs(y(v) - y(0));
            out.push('<rect class="chart-bar chart-s' + (s + 1) + (it.hero ? ' is-hero' : anyHero ? ' is-quiet' : '') + (v < 0 ? ' is-neg' : '') + '"' + k_(k) + fill(s) + ' x="' + f1(x + (S > 1 ? 1 : 0)) + '" y="' + f1(ya) + '" width="' + f1(bw - (S > 1 ? 2 : 0)) + '" height="' + f1(Math.max(hgt, 1)) + '" rx="' + f1(Math.min(8, bw / 4)) + '"/>');
            if (S === 1 || bw >= 44) out.push('<text class="chart-value"' + k_(k) + ' x="' + f1(x + bw / 2) + '" y="' + f1(v < 0 ? ya + hgt + 18 : ya - 9) + '" text-anchor="middle" font-size="' + (S > 1 ? fs - 3 : fs + 2) + '">' + lbl(v) + '</text>');
          });
        });
      } else {
        for (var s = 0; s < S; s++) {
          var pts = []; its.forEach(function (it, k) { var v = it.values[s]; if (v != null) pts.push([left + slot * (k + 0.5), y(v), v, it.hero]); });
          if (!pts.length) continue;
          var line = pts.map(function (q) { return f1(q[0]) + ',' + f1(q[1]); }).join(' ');
          // one series: the area under the line, in the series' color fading to nothing
          if (S === 1 && pts.length > 1) out.push('<polygon class="chart-area" fill="url(#' + id + 'a1)" points="' + f1(pts[0][0]) + ',' + f1(y(Math.max(min, 0))) + ' ' + line + ' ' + f1(pts[pts.length - 1][0]) + ',' + f1(y(Math.max(min, 0))) + '"/>');
          out.push('<polyline class="chart-line chart-s' + (s + 1) + '"' + k_(s) + ' pathLength="1" points="' + line + '"/>');
          pts.forEach(function (q, k) {
            out.push('<circle class="chart-dot chart-s' + (s + 1) + (q[3] ? ' is-hero' : '') + '"' + k_(Math.round(k * 12 / Math.max(pts.length, 1))) + ' cx="' + f1(q[0]) + '" cy="' + f1(q[1]) + '" r="' + (q[3] ? 8 : 5) + '"/>');
            // one series: every point says its value when there is room, else the first, the last and the hero; several: the last only
            var say = S === 1 ? (pts.length <= 12 || q[3] || k === 0 || k === pts.length - 1) : k === pts.length - 1;
            if (say) out.push('<text class="chart-value"' + k_(Math.round(k * 12 / Math.max(pts.length, 1))) + ' x="' + f1(q[0]) + '" y="' + f1(q[1] - 14) + '" text-anchor="middle" font-size="' + fs + '">' + lbl(q[2]) + '</text>');
          });
        }
      }
      out.push('<line class="chart-axis" x1="' + left + '" x2="' + (W - right) + '" y1="' + f1(y(0)) + '" y2="' + f1(y(0)) + '"/>');
    }
    return '<svg class="chart-svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-hidden="true">' + out.join('') + '</svg>';
  }
  // what a screen reader and a copy-paste get: the numbers as text, hidden under the drawing
  function chartText(c) {
    return '<table class="chart-data">' + (c.series.length ? '<tr><th></th>' + c.series.map(function (s) { return '<th>' + inline(s) + '</th>'; }).join('') + '</tr>' : '') +
      c.items.map(function (it) { return '<tr><th>' + inline(it.label) + '</th>' + it.raw.map(function (v) { return '<td>' + inline(v) + '</td>'; }).join('') + '</tr>'; }).join('') + '</table>';
  }

  /* ───────────────────────── kpi: the cockpit card (1.39.0, issue #33) ─────────────────────────
     One card per indicator: its figure very big, a few details, one small visual drawn here and a closing message. Asked for
     by a monthly cockpit (2026-10-28) that a host model could only draw with block characters and emoji squares, out of the
     brand, out of line, and as text in the PowerPoint. The visuals are boxes of HTML, not SVG: the PPTX export reads every
     plain box back as a native shape, so a stacked bar or a grid of dots lands in PowerPoint as shapes (lib/pptx.mjs).
     Colors come from the chart's series classes, never from the source; `{.empty}` draws a unit hollow, `{.partial}` hatches
     a period not yet closed, a `target:` past which an `hbars` bar takes the highlight. */
  var KPI_VISUALS = ['stack', 'cells', 'dots', 'bars', 'hbars', 'funnel', 'trend'];
  var KPI_KEY = /^\s*(stack|cells|dots|bars|hbars|funnel|trend|unit|target|series)\s*:\s*(.*)$/i;
  var KPI_MAX = { stack: 6, cells: 40, dots: 40, bars: 12, hbars: 5, funnel: 4, trend: 24 }; // segments, units for cells and dots
  var KPI_DETAILS = 3;
  var KPI_STATUS = ['ok', 'warn', 'error']; // `{.ok}` `{.warn}` `{.error}` on a card's title: the brand's status colours
  // what a chart drawn in characters is made of (the linter's `text-chart`)
  var TEXT_CHART = /[▀-▟■-▩○●◐-◓◧-◪⬛⬜⚪⚫]|\uD83D[\uDD34\uDD35]|\uD83D[\uDFE0-\uDFEB]/g;
  // `label = value {.mod}`, values of several series joined by ` + `
  function kpiSeg(s, dec) {
    var mM = /\s*\{([^}]*)\}\s*$/.exec(s), attrs = mods(mM ? mM[1] : '');
    if (mM) s = s.slice(0, mM.index);
    var eq = s.lastIndexOf('='), label = eq >= 0 ? s.slice(0, eq).trim() : '', raw = (eq >= 0 ? s.slice(eq + 1) : s).trim();
    var parts = raw.split(/\s+\+\s+/);
    return { label: label, raw: raw, parts: parts, values: parts.map(function (x) { return num(x, dec); }), attrs: attrs };
  }
  // a target: one value (`5`) or a band (`400–550`, `400-550`, `400 to 550`)
  function kpiTarget(s, dec) {
    if (!s) return null;
    var m = /^(.+?)\s*(?:–|—|\.\.|\bto\b|\bà\b|(?<=\d)\s*-\s*(?=\d))\s*(.+)$/.exec(s.trim());
    var lo = num(m ? m[1] : s, dec), hi = m ? num(m[2], dec) : lo;
    return lo == null || hi == null ? { bad: s } : { lo: Math.min(lo, hi), hi: Math.max(lo, hi), raw: s.trim() };
  }
  function kpis(b, dec) {
    var cards = [], cur = null;
    b.lines.forEach(function (l, k) {
      var line = b.map[0] + 1 + k, t = l.trim(), m;
      if ((m = /^#{2,3}\s+(.*)$/.exec(l))) {
        var h = splitItem(m[1]);
        cur = { title: h.cols.join(' | '), attrs: h.attrs, line: line, figure: null, parts: [], visuals: [], opts: {}, details: 0 }; cards.push(cur); return;
      }
      if (!t) return;
      if (!cur) { cur = { title: '', attrs: mods(''), line: null, figure: null, parts: [], visuals: [], opts: {}, details: 0 }; cards.push(cur); }
      if ((m = /^\s*[-*]\s+(.*)$/.exec(l))) { cur.parts.push({ t: 'li', text: m[1], line: line }); cur.details++; return; }
      if ((m = /^>\s?(.*)$/.exec(t))) { cur.parts.push({ t: 'msg', text: m[1], line: line }); return; }
      if ((m = KPI_KEY.exec(l))) {
        var key = m[1].toLowerCase();
        if (KPI_VISUALS.indexOf(key) < 0) { cur.opts[key] = m[2].trim(); return; }
        var v = { kind: key, line: line, segs: m[2].split(COLS).map(function (s) { return s.trim(); }).filter(Boolean).map(function (x) { return kpiSeg(x, dec); }) };
        cur.visuals.push(v); cur.parts.push({ t: 'vis', vis: v, line: line }); return;
      }
      if (!cur.figure) { var f = splitItem(t); cur.figure = { cols: f.cols, line: line }; cur.parts.push({ t: 'fig', line: line }); return; }
      cur.parts.push({ t: 'p', text: t, line: line });
    });
    return cards;
  }
  function kpiVisual(v, opts, dec, pdec) { // dec: the mark a value is drawn with, pdec: the one it is read with (decOf)
    var unit = opts.unit ? ' ' + opts.unit : '', segs = v.segs, out;
    function val(x) { return esc(fmt(x, dec)) + esc(unit); }
    // `{.empty}` hollow (nothing there yet), `{.partial}` half filled (on its way)
    function tone(s, k) { return has(s.attrs, 'empty') ? ' is-empty' : ' chart-s' + (k % SERIES_MAX + 1) + (has(s.attrs, 'partial') ? ' is-partial' : ''); }
    function keys(list) {
      return '<div class="kpi-keys">' + list.map(function (s, k) {
        return '<span class="chart-key' + tone(s, k) + '"><i></i>' + inline(s.label) + (s.values[0] != null ? ' <b>' + val(s.values[0]) + '</b>' : '') + '</span>';
      }).join('') + '</div>';
    }
    var series = opts.series ? opts.series.split(COLS).map(function (s) { return s.trim(); }).filter(Boolean) : [];
    var tg = kpiTarget(opts.target, pdec);
    if (tg && tg.bad) tg = null;
    if (v.kind === 'stack') {
      out = '<div class="kpi-stack">' + segs.map(function (s, k) { return '<i class="kpi-seg' + tone(s, k) + '" style="flex:' + Math.max(0, s.values[0] || 0) + '"></i>'; }).join('') + '</div>' + keys(segs);
    } else if (v.kind === 'cells' || v.kind === 'dots') {
      var units = [];
      segs.forEach(function (s, k) { for (var q = 0; q < Math.min(Math.max(0, Math.round(s.values[0] || 0)), KPI_MAX.cells); q++) units.push(tone(s, k)); });
      units = units.slice(0, KPI_MAX.cells);
      // cells in one row up to 12; dots, and more cells, in a grid a little wider than tall, full rows when the count allows (12 → 4 × 3)
      var n = units.length, cols = n;
      if (v.kind === 'dots' || n > 12) {
        var aim = Math.sqrt(n) * 1.2, best = null;
        for (var d = Math.ceil(Math.sqrt(n)); d <= Math.min(n, 12); d++) if (n % d === 0 && (best == null || Math.abs(d - aim) < Math.abs(best - aim))) best = d;
        cols = best != null && best <= 2 * aim ? best : Math.min(12, Math.ceil(aim));
      }
      out = '<div class="kpi-units kpi-units--' + v.kind + '" style="--cols:' + cols + '">' + units.map(function (c) { return '<i class="kpi-unit' + c + '"></i>'; }).join('') + '</div>' + keys(segs);
    } else if (v.kind === 'bars') {
      var tops = segs.map(function (s) { return s.values.reduce(function (a, x) { return a + Math.max(0, x || 0); }, 0); });
      var max = Math.max.apply(null, tops.concat(tg ? [tg.hi] : [0])) || 1, S = segs.reduce(function (m, s) { return Math.max(m, s.values.length); }, 1);
      var anyHero = segs.some(function (s) { return has(s.attrs, 'hero'); });
      out = '<div class="kpi-cols">' +
        (tg ? '<div class="kpi-band' + (tg.lo === tg.hi ? ' is-line' : '') + '" style="bottom:' + f1(tg.lo / max * 100) + '%;height:' + f1((tg.hi - tg.lo) / max * 100) + '%"></div>' : '') +
        segs.map(function (s, k) {
          var hero = has(s.attrs, 'hero');
          return '<div class="kpi-col' + (has(s.attrs, 'partial') ? ' is-partial' : '') + (hero ? ' is-hero' : anyHero ? ' is-quiet' : '') + '">' +
            (hero ? '<span class="kpi-cv">' + val(tops[k]) + '</span>' : '') +
            '<div class="kpi-colbar" style="height:' + f1(tops[k] / max * 100) + '%">' + s.values.map(function (x, q) { return '<i class="chart-s' + (q % SERIES_MAX + 1) + '" style="flex:' + Math.max(0, x || 0) + '"></i>'; }).join('') + '</div>' +
            '<span class="kpi-cl">' + inline(s.label) + '</span></div>';
        }).join('') + '</div>' +
        ((S > 1 || tg) ? '<div class="kpi-keys">' + (S > 1 ? Array.apply(null, Array(Math.min(S, SERIES_MAX))).map(function (_, q) { return '<span class="chart-key chart-s' + (q + 1) + '"><i></i>' + inline(series[q] || ('Series ' + (q + 1))) + '</span>'; }).join('') : '') +
          (tg ? '<span class="chart-key kpi-key-band"><i></i>' + esc(tg.raw) + esc(unit) + '</span>' : '') + '</div>' : '');
    } else if (v.kind === 'hbars') {
      var hmax = Math.max.apply(null, segs.map(function (s) { return s.values[0] || 0; }).concat(tg ? [tg.hi] : [])) * 1.15 || 1;
      out = '<div class="kpi-rows">' + segs.map(function (s, k) {
        // past the target, the part beyond it takes the highlight: the bar says how far over, not only that it is
        var x = Math.max(0, s.values[0] || 0), within = tg ? Math.min(x, tg.hi) : x;
        return '<div class="kpi-row"><span class="kpi-rl">' + inline(s.label) + '</span><span class="kpi-track"><i style="width:' + f1(within / hmax * 100) + '%"></i>' +
          (x > within ? '<i class="is-over" style="width:' + f1((x - within) / hmax * 100) + '%"></i>' : '') +
          (tg ? '<b class="kpi-mark" style="left:' + f1(tg.hi / hmax * 100) + '%"></b>' : '') + '</span><span class="kpi-rv">' + val(x) + '</span></div>';
      }).join('') + '</div>' + (tg ? '<div class="kpi-keys"><span class="chart-key kpi-key-mark"><i></i>' + esc(tg.raw) + esc(unit) + '</span></div>' : '');
    } else if (v.kind === 'funnel') {
      var top = Math.max.apply(null, segs.map(function (s) { return s.values[0] || 0; })) || 1;
      out = '<div class="kpi-funnel">' + segs.map(function (s, k) {
        return '<div class="kpi-stage"><i class="chart-s' + (k % SERIES_MAX + 1) + '" style="width:' + f1(Math.max(8, (s.values[0] || 0) / top * 100)) + '%"></i><span>' + inline(s.label) + ' <b>' + val(s.values[0] || 0) + '</b></span></div>';
      }).join('') + '</div>';
    } else { // trend: a sparkline, the last point said
      var pts = segs.map(function (s) { return s.values[0]; }).filter(function (x) { return x != null; });
      var lo = Math.min.apply(null, pts), hi = Math.max.apply(null, pts), W = 300, H = 64, span = hi - lo || 1;
      var xy = pts.map(function (p, k) { return [pts.length > 1 ? k / (pts.length - 1) * (W - 8) + 4 : W / 2, H - 6 - (p - lo) / span * (H - 12)]; });
      out = '<svg class="kpi-trend chart-s1" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true"><polyline points="' + xy.map(function (q) { return f1(q[0]) + ',' + f1(q[1]); }).join(' ') + '"/>' +
        (xy.length ? '<circle cx="' + f1(xy[xy.length - 1][0]) + '" cy="' + f1(xy[xy.length - 1][1]) + '" r="5"/>' : '') + '</svg>' +
        '<div class="kpi-keys kpi-keys--ends">' + (segs.length ? '<span>' + inline(segs[0].label) + '</span><span>' + inline(segs[segs.length - 1].label) + ' <b>' + (pts.length ? val(pts[pts.length - 1]) : '') + '</b></span>' : '') + '</div>';
    }
    return '<div class="kpi-vis kpi-vis--' + v.kind + '"' + src(v.line) + '>' + out + '</div>';
  }

  /* ───────────────────────── diagram: Mermaid read, drawn by us (spec/charts.md) ─────────────────────────
     The text is Mermaid's flowchart — what every model writes, what Docs, GitHub and Notion draw — but no Mermaid runs: a
     subset is read here, laid out in layers here, and the SVG is built from numbers and escaped labels only, like a chart.
     `style`, `classDef`, `linkStyle`, `class` and `%%{init}%%` put colors in the source: ignored, and the linter says so.
     `click` binds code to a node: refused. The one mark read is the hero: `{.hero}`, or Mermaid's `:::hero`. Nothing the author writes reaches an attribute. */
  var DIAGRAM_KINDS = ['flowchart', 'graph'];
  // the other Mermaid families: the block of ours that already draws them
  var DIAGRAM_ROUTE = { pie: '`::: chart {.pie}`', 'xychart-beta': '`::: chart`', xychart: '`::: chart`', timeline: '`::: timeline`', journey: '`::: timeline`', gantt: '`::: timeline` or `::: table`', mindmap: '`::: cards`', quadrantchart: '`::: compare`' };
  var DIAGRAM_MAX = { slide: 10, story: 7, memo: 14, doc: 14, webpage: 14 };
  var DIAGRAM_MIN_TYPE = 14;
  var DIAGRAM_GROW = 1.3;
  var DIAGRAM_LAYOUT_MAX = 60; // past it the layout is not even tried — the linter has said `max-items` long before; the text is shown // the most a diagram is grown to fill its box // the smallest type a fitted diagram may be read at, in design px
  var DIAGRAM_SHAPES = [ // [opener, closer, shape] — the longest opener first
    ['(((', ')))', 'circle'], ['([', '])', 'stadium'], ['((', '))', 'circle'], ['[(', ')]', 'cylinder'], ['[[', ']]', 'subroutine'],
    ['{{', '}}', 'hexagon'], ['[/', '/]', 'rect'], ['[/', '\\]', 'rect'], ['[\\', '\\]', 'rect'], ['[\\', '/]', 'rect'],
    ['[', ']', 'rect'], ['(', ')', 'round'], ['{', '}', 'diamond'], ['>', ']', 'rect']
  ];
  var DG_ID = /^[\wÀ-ɏ]+(?:-[\wÀ-ɏ]+)*/;
  var DG_EDGE_TEXT = /^(<)?(--|==|-\.)\s+(.+?)\s*(-{2,}>|-{3,}|={2,}>|={3,}|\.-+>|\.-)/;
  var DG_EDGE = /^(<)?(-{2,}|={2,}|-\.+-|~{3,})(>|x(?=\s)|o(?=\s))?/; // `~~~` links without a line: it places, it does not draw
  // a label as Mermaid writes it: `<br>` is a new line, quotes and markdown backticks are wrapping, any other tag is text
  function dgLabel(s) { return String(s).replace(/^"([^]*)"$/, '$1').replace(/^`([^]*)`$/, '$1').replace(/<br\s*\/?>/gi, '\n').replace(/\\n/g, '\n').trim(); }
  // split a line on `;` outside quotes and brackets
  function dgStatements(l) {
    var out = [], cur = '', q = false, depth = 0;
    for (var i = 0; i < l.length; i++) {
      var ch = l[i];
      if (ch === '"') q = !q;
      else if (!q && '[({'.indexOf(ch) >= 0) depth++;
      else if (!q && '])}'.indexOf(ch) >= 0) depth = Math.max(0, depth - 1);
      if (ch === ';' && !q && !depth) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    return out.map(function (s) { return s.trim(); }).filter(Boolean);
  }
  function diagram(b) {
    var d = { kind: '', dir: 'TD', nodes: [], edges: [], byId: {}, groups: [], toFrame: [], ignored: [], refused: [], bad: [] }, open = [];
    function node(id, line) {
      if (!d.byId[id]) { d.byId[id] = { id: id, label: id, shape: 'rect', hero: false, line: line, k: d.nodes.length, group: null }; d.nodes.push(d.byId[id]); }
      var n = d.byId[id];
      if (open.length && !n.placed) { n.group = open[open.length - 1]; n.placed = true; } // a box is in the frame it is first named in (Mermaid's: a frame may just list ids drawn elsewhere)
      return n;
    }
    // `subgraph id [Title]`, `subgraph "Title"`, `subgraph Title` … `end`: a frame around the boxes named inside, frames in frames
    function frame(rest, line) {
      var m = /^([^\s\[\]"]+)\s*\[([^]*)\]$/.exec(rest), id, title;
      if (m) { id = m[1]; title = dgLabel(m[2]); } else { title = dgLabel(rest); id = title || 'frame-' + d.groups.length; }
      var g = { id: id, title: title, parent: open.length ? open[open.length - 1] : null, line: line, k: d.groups.length };
      d.groups.push(g); open.push(g);
    }
    function chain(s, line) {
      var pos = 0;
      function ws() { while (pos < s.length && /\s/.test(s[pos])) pos++; }
      function nodeAt() {
        var m = DG_ID.exec(s.slice(pos));
        if (!m) return null;
        pos += m[0].length;
        var n = node(m[0], line);
        for (var i = 0; i < DIAGRAM_SHAPES.length && !/^\{\.[\w-]/.test(s.slice(pos)); i++) { // `A{.hero}` is a modifier, not a decision labelled `.hero`
          var sh = DIAGRAM_SHAPES[i];
          if (s.slice(pos, pos + sh[0].length) !== sh[0]) continue;
          var p = pos + sh[0].length, end;
          while (s[p] === ' ') p++;
          if (s[p] === '"') { var qe = s.indexOf('"', p + 1); if (qe < 0) continue; end = s.indexOf(sh[1], qe + 1); if (end < 0 || s.slice(qe + 1, end).trim()) continue; }
          else end = s.indexOf(sh[1], p);
          if (end < 0) continue;
          n.label = dgLabel(s.slice(pos + sh[0].length, end)) || n.id; n.shape = sh[2]; n.line = line; // the line the editor opens: where the label is written
          pos = end + sh[1].length;
          break;
        }
        var c = /^:::([\w-]+)/.exec(s.slice(pos));
        if (c) { pos += c[0].length; if (c[1].toLowerCase() === 'hero') n.hero = true; else d.ignored.push(':::' + c[1]); }
        // `{.hero}`, the format's own modifier: what survives a channel that eats `:::` (SafeBrain masks it, spec/hosts.md)
        var md = /^\s*\{(\s*\.[\w-]+)+\s*\}/.exec(s.slice(pos));
        if (md) { pos += md[0].length; mods(md[0]).classes.forEach(function (k) { if (k === 'hero') n.hero = true; else d.ignored.push('{.' + k + '}'); }); }
        return n;
      }
      function group() {
        var list = [];
        for (;;) {
          ws(); var n = nodeAt(); if (!n) return list.length ? list : null;
          list.push(n); ws();
          if (s[pos] === '&') { pos++; continue; }
          return list;
        }
      }
      function edgeAt() {
        var rest = s.slice(pos), m = DG_EDGE_TEXT.exec(rest), e;
        if (m) e = { back: !!m[1], kind: m[2] === '==' ? 'thick' : m[2] === '-.' ? 'dotted' : 'solid', arrow: />$/.test(m[4]), label: dgLabel(m[3]) };
        else if ((m = DG_EDGE.exec(rest))) e = { back: !!m[1], kind: m[2][0] === '=' ? 'thick' : m[2][0] === '~' ? 'hidden' : m[2].indexOf('.') >= 0 ? 'dotted' : 'solid', arrow: !!m[3], label: '' };
        else return null;
        pos += m[0].length; ws();
        if (s[pos] === '|') { var pe = s.indexOf('|', pos + 1); if (pe > 0) { e.label = dgLabel(s.slice(pos + 1, pe)); pos = pe + 1; } }
        return e;
      }
      var from = group();
      if (!from) return false;
      for (;;) {
        ws(); if (pos >= s.length) return true;
        var e = edgeAt(); if (!e) return false;
        var to = group(); if (!to) return false;
        from.forEach(function (a) { to.forEach(function (z) { d.edges.push({ from: a, to: z, kind: e.kind, arrow: e.arrow, back: e.back, label: e.label, line: line }); }); });
        from = to;
      }
    }
    var head = true;
    b.lines.forEach(function (raw, k) {
      var line = b.map[0] + 1 + k, l = raw.trim();
      if (/^%%\{/.test(l)) { d.ignored.push('%%{init}%%'); return; }
      l = l.replace(/%%.*$/, '').trim();
      if (!l) return;
      if (head) {
        head = false;
        var m = /^([A-Za-z-]+)(?:\s+(TD|TB|BT|LR|RL))?\s*;?$/i.exec(l);
        d.kind = (m ? m[1] : l.split(/\s+/)[0]).toLowerCase();
        if (m && m[2]) d.dir = m[2].toUpperCase() === 'TB' ? 'TD' : m[2].toUpperCase();
        return;
      }
      if (DIAGRAM_KINDS.indexOf(d.kind) < 0) return;
      dgStatements(l).forEach(function (s) {
        var w = s.split(/\s+/)[0].toLowerCase();
        if (w === 'subgraph') { frame(s.slice(8).trim(), line); return; }
        if (w === 'end' && s.trim().toLowerCase() === 'end') { if (open.length) open.pop(); else d.bad.push({ text: s, line: line }); return; }
        if (w === 'direction') { d.ignored.push(w); return; }
        if (w === 'style' || w === 'classdef' || w === 'linkstyle' || w === 'class') { d.ignored.push(w); return; }
        if (w === 'click' || w === 'call' || w === 'href') { d.refused.push({ text: s, line: line }); return; }
        if (!chain(s, line)) d.bad.push({ text: s, line: line });
      });
    });
    if (d.groups.length) {
      // an arrow to a frame's id named a box that is not one: it is not drawn, and the linter says so
      var gid = {}; d.groups.forEach(function (g) { gid[g.id] = g; });
      var isFrame = function (n) { return n.label === n.id && n.shape === 'rect' ? gid[n.id] : null; }; // a bare id that is a frame's: the frame, not a box
      d.edges = d.edges.filter(function (e) { var f = isFrame(e.from) || isFrame(e.to); if (f) d.toFrame.push({ frame: f, line: e.line }); return !f; });
      d.nodes = d.nodes.filter(function (n) { return !isFrame(n); });
      d.nodes.forEach(function (n, k) { n.k = k; });
      var used = {}; d.nodes.forEach(function (n) { for (var g = n.group; g; g = g.parent) used[g.k] = 1; });
      d.groups = d.groups.filter(function (g) { return used[g.k]; }); // a frame with no box draws nothing
      d.groups.forEach(function (g, k) { g.k = k; g.depth = 0; for (var p = g.parent; p; p = p.parent) g.depth++; });
    }
    return d;
  }

  // the drawing box per layout, in design units, and the type the diagram is laid out at
  function diagramBox(ctx, right) {
    var lay = ctx && ctx.layout;
    if (lay === 'story') return { w: 560, h: 860, fs: 24 };
    if (lay === 'memo') return { w: 1060, h: right ? 520 : 760, fs: 18 };
    if (lay === 'doc') return { w: 1060, h: 520, fs: 18 }; // a figure in running text: a third of the page, not half of it
    if (right) return { w: 544, h: 460, fs: 18 };
    return { w: 1100, h: lay === 'webpage' ? 560 : 430, fs: 20 };
  }
  function dgWrap(text, max) {
    var out = [];
    String(text).split('\n').forEach(function (para) {
      var cur = '';
      para.split(/\s+/).filter(Boolean).forEach(function (w) {
        if (cur && (cur + ' ' + w).length > max) { out.push(cur); cur = w; } else cur = cur ? cur + ' ' + w : w;
      });
      out.push(cur);
    });
    return out;
  }
  // least squares with a minimum gap between neighbours, order kept: pool adjacent violators on the shifted positions
  function dgPlace(want, gap) {
    var off = [0], n = want.length, i;
    for (i = 1; i < n; i++) off[i] = off[i - 1] + gap[i - 1];
    var blocks = [];
    for (i = 0; i < n; i++) {
      blocks.push({ sum: want[i] - off[i], n: 1 });
      while (blocks.length > 1 && blocks[blocks.length - 2].sum / blocks[blocks.length - 2].n > blocks[blocks.length - 1].sum / blocks[blocks.length - 1].n) {
        var top = blocks.pop(); blocks[blocks.length - 1].sum += top.sum; blocks[blocks.length - 1].n += top.n;
      }
    }
    var out = [], k = 0;
    blocks.forEach(function (bl) { for (var j = 0; j < bl.n; j++, k++) out.push(bl.sum / bl.n + off[k]); });
    return out;
  }
  // the frames a box sits in, outermost first; how many two such lists share
  function dgPath(g) { var p = []; for (; g; g = g.parent) p.unshift(g); return p; }
  function dgCommon(a, b) { var c = 0; while (c < a.length && c < b.length && a[c] === b[c]) c++; return c; }
  /* A layered layout (Sugiyama, small): cycles broken by a depth-first walk, ranks by longest path, a dummy node every rank a
     long edge crosses, the order of each rank by barycenters (the sweep with the fewest crossings kept), positions across the
     ranks by least squares toward the neighbours, gaps sized by the labels that sit in them. Laid out top-down, turned after. */
  function diagramLayout(d, fs, dir) {
    var horiz = dir === 'LR' || dir === 'RL', CW = fs * 0.58, LH = fs * 1.22, GR = d.groups || []; // a tree has no frames
    var maxCh = horiz ? 16 : 18;
    var V = d.nodes.map(function (n) {
      var lines = dgWrap(n.label, maxCh), sub = n.sub ? dgWrap(n.sub, Math.round(maxCh * 1.2)) : [];
      var tw = Math.max(Math.max.apply(null, lines.map(function (l) { return l.length; })) * CW, sub.length ? Math.max.apply(null, sub.map(function (l) { return l.length; })) * CW * 0.8 : 0);
      var th = lines.length * LH + (sub.length ? fs * 0.3 + sub.length * LH * 0.8 : 0);
      var w = tw + fs * 2.2, h = th + fs * 1.5;
      if (n.shape === 'stadium') w += fs;
      if (n.shape === 'subroutine') w += fs;
      if (n.shape === 'hexagon') w += h * 0.5;
      if (n.shape === 'cylinder') h += fs * 0.7;
      if (n.shape === 'diamond') { w = tw / 0.62 + fs * 1.4; h = th / 0.38 + fs * 0.8; }
      if (n.shape === 'circle') { w = h = Math.max(tw, th) + fs * 2; }
      w = Math.max(w, fs * 5);
      return { n: n, lines: lines, sub: sub, w: w, h: h, out: [], inn: [], dummy: false, path: dgPath(n.group) };
    });
    var E = [];
    d.edges.forEach(function (e) { if (e.from !== e.to) E.push({ e: e, u: V[e.from.k], v: V[e.to.k], rev: false }); });
    // cycles: an edge back to a node still on the walk's stack is laid out reversed
    var state = V.map(function () { return 0; });
    function dfs(i) { state[i] = 1; E.forEach(function (x) { if (x.u === V[i] && !x.rev) { var j = V.indexOf(x.v); if (state[j] === 1) x.rev = true; else if (!state[j]) dfs(j); } }); state[i] = 2; }
    V.forEach(function (_, i) { if (!state[i]) dfs(i); });
    E.forEach(function (x) { if (x.rev) { var t = x.u; x.u = x.v; x.v = t; } x.u.out.push(x); x.v.inn.push(x); });
    // ranks: longest path from the sources, then a sink pulled down to its first successor's rank minus one
    var rank = V.map(function () { return -1; });
    function rk(i) { if (rank[i] >= 0) return rank[i]; rank[i] = 0; var r = 0; V[i].inn.forEach(function (x) { r = Math.max(r, rk(V.indexOf(x.u)) + 1); }); return (rank[i] = r); }
    V.forEach(function (_, i) { rk(i); });
    V.forEach(function (v, i) { if (!v.inn.length && v.out.length) rank[i] = Math.min.apply(null, v.out.map(function (x) { return rank[V.indexOf(x.v)]; })) - 1; });
    V.forEach(function (v, i) { v.r = rank[i]; });
    var R = Math.max.apply(null, V.map(function (v) { return v.r; }).concat([0])) + 1;
    // long edges: one dummy per rank crossed; an edge's points are its chain
    var all = V.slice();
    E.forEach(function (x) {
      x.chain = [x.u];
      for (var r = x.u.r + 1; r < x.v.r; r++) { var dm = { dummy: true, w: fs * 0.6, h: fs, r: r, out: [], inn: [], path: x.u.path.slice(0, dgCommon(x.u.path, x.v.path)) }; all.push(dm); x.chain.push(dm); }
      x.chain.push(x.v);
      for (var k = 0; k + 1 < x.chain.length; k++) { x.chain[k].out.push({ v: x.chain[k + 1] }); x.chain[k + 1].inn.push({ u: x.chain[k] }); }
    });
    // the chain links, not the edges, drive the ordering: keep only them
    all.forEach(function (a) { a.up = a.inn.filter(function (l) { return !l.e; }).map(function (l) { return l.u; }); a.down = a.out.filter(function (l) { return !l.e; }).map(function (l) { return l.v; }); });
    var layers = []; for (var r0 = 0; r0 < R; r0++) layers.push([]);
    all.forEach(function (a) { layers[a.r].push(a); });
    function index() { layers.forEach(function (L) { L.forEach(function (a, i) { a.o = i; }); }); }
    function crossings() {
      var c = 0;
      for (var r = 0; r + 1 < R; r++) {
        var segs = []; layers[r].forEach(function (a) { a.down.forEach(function (z) { segs.push([a.o, z.o]); }); });
        for (var i = 0; i < segs.length; i++) for (var j = i + 1; j < segs.length; j++) if ((segs[i][0] - segs[j][0]) * (segs[i][1] - segs[j][1]) < 0) c++;
      }
      return c;
    }
    index();
    var best = layers.map(function (L) { return L.slice(); }), bestC = crossings();
    for (var it = 0; it < 12 && bestC; it++) {
      var down = it % 2 === 0;
      for (var q = down ? 1 : R - 2; down ? q < R : q >= 0; q += down ? 1 : -1) {
        layers[q].forEach(function (a) { var nb = down ? a.up : a.down; a.bc = nb.length ? nb.reduce(function (s, z) { return s + z.o; }, 0) / nb.length : a.o; });
        layers[q].sort(function (a, z) { return a.bc - z.bc || a.o - z.o; });
        layers[q].forEach(function (a, i) { a.o = i; });
      }
      var c = crossings();
      if (c < bestC) { bestC = c; best = layers.map(function (L) { return L.slice(); }); }
    }
    layers = best; index();
    // frames: the boxes of one frame side by side in every rank, and the frames in the same order from rank to rank
    if (GR.length) {
      var gk = GR.map(function (g) { var t = 0, c = 0; all.forEach(function (a) { if (a.path.indexOf(g) >= 0) { t += a.o; c++; } }); return c ? t / c : 0; });
      var arrange = function (items, depth) {
        var blocks = [], by = {};
        items.forEach(function (a) {
          var g = a.path[depth];
          if (!g) { blocks.push({ key: a.o, items: [a] }); return; }
          if (!by[g.k]) blocks.push(by[g.k] = { g: g, items: [] });
          by[g.k].items.push(a);
        });
        blocks.forEach(function (b) { if (b.g) { b.key = b.items.reduce(function (t, a) { return t + a.o; }, 0) / b.items.length; b.items = arrange(b.items, depth + 1); } });
        blocks.sort(function (p, q) { return p.key - q.key; });
        var slots = [], gs = []; blocks.forEach(function (b, i) { if (b.g) { slots.push(i); gs.push(b); } });
        gs.sort(function (p, q) { return gk[p.g.k] - gk[q.g.k]; }); slots.forEach(function (i, j) { blocks[i] = gs[j]; });
        return [].concat.apply([], blocks.map(function (b) { return b.items; }));
      };
      layers = layers.map(function (L) { return arrange(L, 0); }); index();
    }
    // across: each node's size along the rank and across it, depending on the direction
    function across(a) { return horiz ? a.h : a.w; }
    function along(a) { return horiz ? a.w : a.h; }
    var sep = fs * 1.4, FP = fs * 0.55, FT = fs * 1.2; // a frame's padding, and the band its title sits in (above it, whatever the direction)
    function border(a, b) { var c = dgCommon(a.path, b.path), ends = a.path.length - c, starts = b.path.length - c; return (ends + starts) * FP + (horiz ? starts * FT : 0); }
    var label = function (t) { var ls = dgWrap(t, 16); return { lines: ls, w: Math.max.apply(null, ls.map(function (l) { return l.length; })) * fs * 0.52 + fs * 0.9, h: ls.length * fs * 1.12 + fs * 0.45 }; };
    E.forEach(function (x) { if (x.e.label) x.lab = label(x.e.label); });
    // in a frame, a box holds the room of the labels that leave it side by side: they stay inside the frame, under its title
    if (GR.length) V.forEach(function (a) { var ls = E.filter(function (x) { return x.lab && x.u === a; }).map(function (x) { return horiz ? x.lab.h : x.lab.w; }); if (ls.length) a.room = ls.reduce(function (t, w) { return t + w; }, 0) + (ls.length - 1) * fs * 0.5; });
    function slot(a) { return Math.max(across(a), a.room || 0); }
    layers.forEach(function (L) { var x = 0; L.forEach(function (a, i) { a.x = x + slot(a) / 2; x += slot(a) + sep + (L[i + 1] ? border(a, L[i + 1]) : 0); }); });
    function relax(L, nbOf) {
      if (!L.length) return;
      var want = L.map(function (a) { var nb = nbOf(a); return nb.length ? nb.reduce(function (s, z) { return s + z.x; }, 0) / nb.length : a.x; });
      var gap = []; for (var i = 0; i + 1 < L.length; i++) gap.push((slot(L[i]) + slot(L[i + 1])) / 2 + (L[i].dummy && L[i + 1].dummy ? fs * 0.6 : sep) + border(L[i], L[i + 1]));
      var x = dgPlace(want, gap); L.forEach(function (a, i) { a.x = x[i]; });
    }
    for (var pass = 0; pass < 8; pass++) {
      for (var r1 = 1; r1 < R; r1++) relax(layers[r1], function (a) { return a.up; });
      for (var r2 = R - 2; r2 >= 0; r2--) relax(layers[r2], function (a) { return a.down; });
    }
    // a frame is a rectangle over every rank it spans: a box of a rank that is not in it is pushed out of its width, to the side it is on
    if (GR.length) for (var cp = 0; cp < 3; cp++) {
      var ext = GR.map(function (g) {
        var e = { x0: Infinity, x1: -Infinity, r0: Infinity, r1: -Infinity };
        all.forEach(function (a) { var i = a.path.indexOf(g); if (i < 0) return; var lev = a.path.length - i; e.x0 = Math.min(e.x0, a.x - slot(a) / 2 - lev * (FP + (horiz ? FT : 0))); e.x1 = Math.max(e.x1, a.x + slot(a) / 2 + lev * FP); e.r0 = Math.min(e.r0, a.r); e.r1 = Math.max(e.r1, a.r); });
        return e;
      });
      layers.forEach(function (L, r) {
        GR.forEach(function (g, k) {
          var e = ext[k]; if (r < e.r0 || r > e.r1) return;
          var inside = L.map(function (a) { return a.path.indexOf(g) >= 0; }), first = inside.indexOf(true), last = inside.lastIndexOf(true), c = (e.x0 + e.x1) / 2;
          L.forEach(function (a, i) {
            if (inside[i]) return;
            var right = first >= 0 ? i > last : a.x > c;
            if (right) a.x = Math.max(a.x, e.x1 + sep + slot(a) / 2); else a.x = Math.min(a.x, e.x0 - sep - slot(a) / 2);
          });
        });
        for (var i = 1; i < L.length; i++) L[i].x = Math.max(L[i].x, L[i - 1].x + (slot(L[i - 1]) + slot(L[i])) / 2 + sep + border(L[i - 1], L[i])); // the order kept, the gaps kept
      });
    }
    // along: each rank as thick as its biggest node; each gap as wide as the labels that sit in it need
    var gaps = []; for (var g = 0; g + 1 < R; g++) gaps.push(fs * 2.4);
    E.forEach(function (x) {
      if (!x.lab) return;
      var gi = x.u.r; if (gi < gaps.length) gaps[gi] = Math.max(gaps[gi], (horiz ? x.lab.w + fs * 3 : x.lab.h + fs * 1.6));
    });
    // a frame's title: on one line across a left-to-right flow (the frame runs along it), wrapped to the frame's width down a
    // top-down one — never widening the frame over a box beside it; its band as tall as its lines
    var TF = fs * 0.72;
    GR.forEach(function (g) {
      g.tl = [g.title]; g.ft = FT;
      if (horiz || !g.title) return;
      var x0 = Infinity, x1 = -Infinity; V.forEach(function (a) { if (a.path.indexOf(g) >= 0) { x0 = Math.min(x0, a.x - slot(a) / 2); x1 = Math.max(x1, a.x + slot(a) / 2); } });
      g.tl = dgWrap(g.title, Math.max(8, Math.floor((x1 - x0 + FP * 0.4) / (TF * 0.56)))); g.ft = FT + (g.tl.length - 1) * TF * 1.2;
    });
    if (GR.length) {
      var span = GR.map(function () { return [Infinity, -Infinity]; });
      all.forEach(function (a) { a.path.forEach(function (g) { span[g.k][0] = Math.min(span[g.k][0], a.r); span[g.k][1] = Math.max(span[g.k][1], a.r); }); });
      var need = function (a, r, side, titled) { return a.path.filter(function (g) { return span[g.k][side] === r; }).reduce(function (t, g) { return t + FP + (titled ? g.ft : 0); }, 0); };
      for (var gb = 0; gb + 1 < R; gb++) {
        gaps[gb] += Math.max.apply(null, layers[gb].map(function (a) { return need(a, gb, 1, dir === 'BT'); }).concat([0])) + Math.max.apply(null, layers[gb + 1].map(function (a) { return need(a, gb + 1, 0, dir === 'TD'); }).concat([0]));
      }
    }
    var thick = layers.map(function (L) { return Math.max.apply(null, L.map(along).concat([fs])); });
    var mid = [], y = 0; layers.forEach(function (L, r) { L.forEach(function (a) { a.y = y + thick[r] / 2; }); mid.push(y + thick[r] + (gaps[r] || 0) / 2); y += thick[r] + (gaps[r] || 0); });
    // edges: ports spread on a node's side, a curve through the dummies, the arrow on the last stretch
    var AL = fs * 0.62;
    function ports(a, list, key) {
      list.sort(function (p, z) { return p[key].x - z[key].x; });
      var room = (d.ortho || (a.n && (a.n.shape === 'diamond' || a.n.shape === 'circle'))) ? 0 : Math.min(across(a) * 0.5, list.length * fs * 1.2);
      list.forEach(function (x, i) { x[key === 'next' ? 'p0' : 'p1'] = list.length > 1 ? (i / (list.length - 1) - 0.5) * room : 0; });
    }
    V.forEach(function (a) {
      var outs = E.filter(function (x) { return x.u === a; }).map(function (x) { x.next = x.chain[1]; return x; });
      var ins = E.filter(function (x) { return x.v === a; }).map(function (x) { x.prev = x.chain[x.chain.length - 2]; return x; });
      ports(a, outs, 'next'); ports(a, ins, 'prev');
    });
    E.forEach(function (x) {
      var pts = [{ x: x.u.x + x.p0, y: x.u.y + along(x.u) / 2 }];
      for (var k = 1; k + 1 < x.chain.length; k++) pts.push({ x: x.chain[k].x, y: x.chain[k].y });
      pts.push({ x: x.v.x + x.p1, y: x.v.y - along(x.v) / 2 });
      if (x.v.n.shape === 'diamond' || x.v.n.shape === 'circle') pts[pts.length - 1].y += 0;
      x.pts = pts;
      if (x.lab) x.labAt = { x: (pts[0].x + pts[1].x) / 2, y: mid[x.u.r] };
    });
    // the labels of one gap side by side, never on each other (two edges between the same boxes, a fan out of one box):
    // pushed apart along the gap like the boxes of a rank, and each edge bent through its own label
    for (var gl = 0; gl + 1 < R; gl++) {
      var LB = E.filter(function (x) { return x.lab && x.u.r === gl; }).sort(function (p, z) { return p.labAt.x - z.labAt.x; });
      if (!LB.length) continue;
      var lgap = []; for (var li = 0; li + 1 < LB.length; li++) lgap.push(((horiz ? LB[li].lab.h + LB[li + 1].lab.h : LB[li].lab.w + LB[li + 1].lab.w)) / 2 + fs * 0.5);
      var lx = dgPlace(LB.map(function (x) { return x.labAt.x; }), lgap);
      LB.forEach(function (x, i) { x.labAt.x = lx[i]; x.pts.splice(1, 0, { x: x.labAt.x, y: x.labAt.y }); });
    }
    // frames: around their boxes and the frames inside them, the innermost first; the title's band on the side that ends up on top
    var F = GR.slice().sort(function (p, q) { return q.depth - p.depth; }).map(function (g) {
      var r = { g: g, x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity }, take = function (cx, cy, w, h) { r.x0 = Math.min(r.x0, cx - w / 2); r.x1 = Math.max(r.x1, cx + w / 2); r.y0 = Math.min(r.y0, cy - h / 2); r.y1 = Math.max(r.y1, cy + h / 2); };
      V.forEach(function (a) { if (a.path.indexOf(g) >= 0) take(a.x, a.y, across(a), along(a)); });
      E.forEach(function (x) { if (x.lab && x.u.path.indexOf(g) >= 0 && x.v.path.indexOf(g) >= 0) take(x.labAt.x, x.labAt.y, horiz ? x.lab.h : x.lab.w, horiz ? x.lab.w : x.lab.h); }); // and the labels of the arrows inside it
      return r;
    });
    F.forEach(function (r) {
      F.forEach(function (c) { if (c.g.parent === r.g) { r.x0 = Math.min(r.x0, c.x0); r.x1 = Math.max(r.x1, c.x1); r.y0 = Math.min(r.y0, c.y0); r.y1 = Math.max(r.y1, c.y1); } });
      r.x0 -= FP; r.x1 += FP; r.y0 -= FP; r.y1 += FP;
      if (dir === 'TD') r.y0 -= r.g.ft; else if (dir === 'BT') r.y1 += r.g.ft; else r.x0 -= FT;
      var tw = Math.max.apply(null, r.g.tl.map(function (l) { return l.length; })) * TF * 0.56 + FP * 1.6, have = horiz ? r.y1 - r.y0 : r.x1 - r.x0; // the title on one line: a frame is at least as wide as it
      if (tw > have) { if (horiz) { r.y0 -= (tw - have) / 2; r.y1 += (tw - have) / 2; } else { r.x0 -= (tw - have) / 2; r.x1 += (tw - have) / 2; } }
    });
    // extent, then the turn: top-down is the frame everything above was computed in
    var minX = Infinity, maxX = -Infinity, minY = 0, maxY = y - (gaps[R - 1] || 0);
    all.forEach(function (a) { minX = Math.min(minX, a.x - across(a) / 2); maxX = Math.max(maxX, a.x + across(a) / 2); });
    E.forEach(function (x) { if (x.lab) { minX = Math.min(minX, x.labAt.x - (horiz ? x.lab.h : x.lab.w) / 2); maxX = Math.max(maxX, x.labAt.x + (horiz ? x.lab.h : x.lab.w) / 2); } });
    F.forEach(function (r) { minX = Math.min(minX, r.x0); maxX = Math.max(maxX, r.x1); minY = Math.min(minY, r.y0); maxY = Math.max(maxY, r.y1); });
    var pad = fs * 0.3, W = maxX - minX, H = maxY - minY;
    function turn(p) {
      var a = p.x - minX + pad, b = p.y - minY + pad;
      if (dir === 'BT') b = H + 2 * pad - b;
      if (dir === 'LR') return { x: b, y: a };
      if (dir === 'RL') return { x: H + 2 * pad - b, y: a };
      return { x: a, y: b };
    }
    var out = { w: (horiz ? H : W) + 2 * pad, h: (horiz ? W : H) + 2 * pad, fs: fs, dir: dir, AL: AL, nodes: [], edges: [], frames: [], clash: [] };
    F.slice().reverse().forEach(function (r) { // outermost first: drawn under the frames they hold
      var p = turn({ x: r.x0, y: r.y0 }), q = turn({ x: r.x1, y: r.y1 });
      out.frames.push({ g: r.g, x: Math.min(p.x, q.x), y: Math.min(p.y, q.y), w: Math.abs(q.x - p.x), h: Math.abs(q.y - p.y), FP: FP, FT: FT, TF: TF });
    });
    // what a frame covers that is not in it: a box ranked between two of its own, or a sibling frame — the linter says it
    var hit = function (a, b) { return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1; };
    F.forEach(function (r) {
      V.forEach(function (a) { if (a.path.indexOf(r.g) < 0 && hit(r, { x0: a.x - across(a) / 2, x1: a.x + across(a) / 2, y0: a.y - along(a) / 2, y1: a.y + along(a) / 2 })) out.clash.push({ frame: r.g, box: a.n }); });
      F.forEach(function (o) { if (o.g.k > r.g.k && dgPath(o.g).indexOf(r.g) < 0 && dgPath(r.g).indexOf(o.g) < 0 && hit(r, o)) out.clash.push({ frame: r.g, other: o.g }); });
    });
    V.forEach(function (a) { var c = turn(a); out.nodes.push({ n: a.n, lines: a.lines, sub: a.sub, x: c.x, y: c.y, w: a.w, h: a.h, r: a.r }); });
    E.forEach(function (x) {
      var pts = x.pts.map(turn);
      if (x.rev) pts.reverse();
      out.edges.push({ e: x.e, pts: pts, r: Math.min(x.u.r, x.v.r), lab: x.lab, labAt: x.labAt && turn(x.labAt) });
    });
    d.edges.forEach(function (e) { if (e.from === e.to) { var a = out.nodes[e.from.k]; out.edges.push({ e: e, self: true, x: a.x + a.w / 2, y: a.y, r: a.r }); } });
    return out;
  }
  function diagramSvg(d, box, dir) {
    var L = diagramLayout(d, box.fs, dir), fs = L.fs, horiz = dir === 'LR' || dir === 'RL';
    var s = Math.min(DIAGRAM_GROW, box.w / L.w, box.h / L.h), out = [], bk = L.nodes.map(function () { return []; }); // one step per node: it arrives with the edges that reach it (an explain slide shows them click by click) // shrunk to its box, grown a little into it: a small flow should not sit lost in a slide
    var f = function (p) { return f1(p.x) + ',' + f1(p.y); };
    var axis = { TD: [0, 1], BT: [0, -1], LR: [1, 0], RL: [-1, 0] }[dir];
    L.edges.forEach(function (x, k) {
      if (x.e.kind === 'hidden') return;
      var e = x.e, o = bk[e.to.k], cls = 'dg-edge dg-' + e.kind, kk = ' style="--k:' + (x.r + 0.55) + '"';
      if (x.self) {
        o.push('<path class="' + cls + '"' + kk + ' pathLength="1" d="M' + f1(x.x) + ',' + f1(x.y - fs * 0.5) + 'c' + f1(fs * 1.6) + ',' + f1(-fs * 1.2) + ' ' + f1(fs * 1.6) + ',' + f1(fs * 2.2) + ' 0,' + f1(fs) + '"/>');
        return;
      }
      var p = x.pts.slice(), last = p[p.length - 1], first = p[0];
      var endDir = p.length > 1 ? [Math.sign(last.x - p[p.length - 2].x) * Math.abs(axis[0]), Math.sign(last.y - p[p.length - 2].y) * Math.abs(axis[1])] : axis;
      var startDir = [-Math.sign(p[1].x - first.x) * Math.abs(axis[0]), -Math.sign(p[1].y - first.y) * Math.abs(axis[1])];
      var heads = [];
      function head(at, v) { // the arrow tip on the node's border, the line stopping at its base
        var bx = at.x - v[0] * L.AL, by = at.y - v[1] * L.AL, wx = -v[1] * L.AL * 0.5, wy = v[0] * L.AL * 0.5;
        heads.push('<polygon class="dg-head dg-' + e.kind + '" style="--k:' + (x.r + 1) + '" points="' + f(at) + ' ' + f1(bx + wx) + ',' + f1(by + wy) + ' ' + f1(bx - wx) + ',' + f1(by - wy) + '"/>');
        return { x: bx, y: by };
      }
      if (e.arrow) p[p.length - 1] = head(last, endDir);
      if (e.arrow && e.back) p[0] = head(first, startDir);
      var dpath = 'M' + f(p[0]);
      for (var i = 1; i < p.length; i++) {
        var a = p[i - 1], z = p[i];
        if (d.ortho) { var mid = horiz ? (a.x + z.x) / 2 : (a.y + z.y) / 2; dpath += horiz ? 'H' + f1(mid) + 'V' + f1(z.y) + 'H' + f1(z.x) : 'V' + f1(mid) + 'H' + f1(z.x) + 'V' + f1(z.y); continue; } // an org chart's elbows
        dpath += horiz ? 'C' + f1((a.x + z.x) / 2) + ',' + f1(a.y) + ' ' + f1((a.x + z.x) / 2) + ',' + f1(z.y) + ' ' + f(z)
          : 'C' + f1(a.x) + ',' + f1((a.y + z.y) / 2) + ' ' + f1(z.x) + ',' + f1((a.y + z.y) / 2) + ' ' + f(z);
      }
      o.push('<path class="' + cls + '"' + kk + (e.kind === 'dotted' ? '' : ' pathLength="1"') + ' d="' + dpath + '"/>'); // a dash pattern counts in pathLength units: only a line that draws itself gets one
      o.push.apply(o, heads);
    });
    L.edges.forEach(function (x) {
      if (!x.lab) return;
      var lw = x.lab.w, lh = x.lab.h, c = x.labAt, lf = fs * 0.82;
      bk[x.e.to.k].push('<g class="dg-label" style="--k:' + (x.r + 1) + '"><rect x="' + f1(c.x - lw / 2) + '" y="' + f1(c.y - lh / 2) + '" width="' + f1(lw) + '" height="' + f1(lh) + '" rx="' + f1(lh / 2) + '"/>' +
        dgText(x.lab.lines, c, lf, lf * 1.12) + '</g>');
    });
    L.nodes.forEach(function (a) {
      var n = a.n, x0 = a.x - a.w / 2, y0 = a.y - a.h / 2, sh;
      if (n.shape === 'diamond') sh = '<polygon points="' + f1(a.x) + ',' + f1(y0) + ' ' + f1(x0 + a.w) + ',' + f1(a.y) + ' ' + f1(a.x) + ',' + f1(y0 + a.h) + ' ' + f1(x0) + ',' + f1(a.y) + '"/>';
      else if (n.shape === 'circle') sh = '<circle cx="' + f1(a.x) + '" cy="' + f1(a.y) + '" r="' + f1(a.w / 2) + '"/>';
      else if (n.shape === 'hexagon') { var ix = a.h * 0.28; sh = '<polygon points="' + f1(x0 + ix) + ',' + f1(y0) + ' ' + f1(x0 + a.w - ix) + ',' + f1(y0) + ' ' + f1(x0 + a.w) + ',' + f1(a.y) + ' ' + f1(x0 + a.w - ix) + ',' + f1(y0 + a.h) + ' ' + f1(x0 + ix) + ',' + f1(y0 + a.h) + ' ' + f1(x0) + ',' + f1(a.y) + '"/>'; }
      else if (n.shape === 'cylinder') { var ry = fs * 0.35, rx = a.w / 2; sh = '<path d="M' + f1(x0) + ',' + f1(y0 + ry) + 'a' + f1(rx) + ',' + f1(ry) + ' 0 0,0 ' + f1(a.w) + ',0a' + f1(rx) + ',' + f1(ry) + ' 0 0,0 ' + f1(-a.w) + ',0v' + f1(a.h - 2 * ry) + 'a' + f1(rx) + ',' + f1(ry) + ' 0 0,0 ' + f1(a.w) + ',0v' + f1(-(a.h - 2 * ry)) + '"/>'; }
      else {
        var rr = n.shape === 'stadium' ? a.h / 2 : n.shape === 'round' ? Math.min(a.h / 2, fs * 0.9) : fs * 0.4;
        sh = '<rect x="' + f1(x0) + '" y="' + f1(y0) + '" width="' + f1(a.w) + '" height="' + f1(a.h) + '" rx="' + f1(rr) + '"/>';
        if (n.shape === 'subroutine') sh += '<path class="dg-inner" d="M' + f1(x0 + fs * 0.5) + ',' + f1(y0) + 'v' + f1(a.h) + 'M' + f1(x0 + a.w - fs * 0.5) + ',' + f1(y0) + 'v' + f1(a.h) + '"/>';
      }
      var ty = n.shape === 'cylinder' ? a.y + fs * 0.2 : a.y;
      bk[n.k].push('<g class="dg-node dg-' + n.shape + (n.root ? ' dg-root' : '') + (n.hero ? ' is-hero' : '') + '" style="--k:' + a.r + '"' + (n.line != null ? ' data-node-line="' + (+n.line) + '"' : '') + '>' + sh + dgNodeText(a, ty, fs) + '</g>');
    });
    L.frames.forEach(function (r) { // under everything, there from the start: a frame is the scene the steps happen in
      out.push('<g class="dg-frame"><rect x="' + f1(r.x) + '" y="' + f1(r.y) + '" width="' + f1(r.w) + '" height="' + f1(r.h) + '" rx="' + f1(fs * 0.7) + '"/></g>');
    });
    var titles = L.frames.filter(function (r) { return r.g.title; }).map(function (r) { // over the arrows: one that enters the frame from above passes under its title
      var tw = Math.max.apply(null, r.g.tl.map(function (l) { return l.length; })) * r.TF * 0.52 + r.TF * 0.7, th = r.g.tl.length * r.TF * 1.2, x0 = r.x + r.FP - r.TF * 0.5, y0 = r.y + r.FT * 0.55 - r.TF * 0.6;
      return '<g class="dg-frame-title"><rect x="' + f1(x0) + '" y="' + f1(y0) + '" width="' + f1(tw) + '" height="' + f1(th) + '" rx="' + f1(th / 2 > r.TF ? r.TF * 0.5 : th / 2) + '"/><text dominant-baseline="central" font-size="' + f1(r.TF) + '">' +
        r.g.tl.map(function (l, i) { return '<tspan x="' + f1(r.x + r.FP) + '" y="' + f1(r.y + r.FT * 0.55 + i * r.TF * 1.2) + '">' + esc(l) + '</tspan>'; }).join('') + '</text></g>';
    });
    L.nodes.map(function (a, k) { return { a: a, k: k }; }).sort(function (p, q) { return p.a.r - q.a.r || (horiz ? p.a.y - q.a.y : p.a.x - q.a.x); })
      .forEach(function (z) { out.push('<g class="dg-step">' + bk[z.k].join('') + '</g>'); });
    out.push.apply(out, titles);
    return { svg: '<svg class="diagram-svg" viewBox="0 0 ' + f1(L.w) + ' ' + f1(L.h) + '" width="' + f1(L.w * s) + '" height="' + f1(L.h * s) + '" data-fs="' + f1(fs) + '" data-s="' + s.toFixed(3) + '" role="img" aria-hidden="true">' + out.join('') + '</svg>', scale: s, fs: fs, w: L.w * s, h: L.h * s, clash: L.clash }; // data-fs, data-s: what fitOverflow needs to resize it to the room the slide has
  }
  // a node's words: its label, and under it, smaller, the role a tree gives it (`- name | role`)
  function dgNodeText(a, y, fs) {
    var LH = fs * 1.22, SF = fs * 0.8, SL = SF * 1.22, th = a.lines.length * LH + (a.sub.length ? fs * 0.3 + a.sub.length * SL : 0), y0 = y - th / 2 + LH / 2, out = [];
    a.lines.forEach(function (l, i) { out.push('<tspan x="' + f1(a.x) + '" y="' + f1(y0 + i * LH) + '">' + esc(l) + '</tspan>'); });
    var y1 = y0 + (a.lines.length - 1) * LH + LH / 2 + fs * 0.3 + SL / 2;
    a.sub.forEach(function (l, i) { out.push('<tspan class="dg-sub" x="' + f1(a.x) + '" y="' + f1(y1 + i * SL) + '" font-size="' + f1(SF) + '">' + esc(l) + '</tspan>'); });
    return '<text text-anchor="middle" dominant-baseline="central" font-size="' + f1(fs) + '">' + out.join('') + '</text>';
  }
  function dgText(lines, c, size, lh) {
    var y0 = c.y - (lines.length - 1) * lh / 2;
    return '<text x="' + f1(c.x) + '" y="' + f1(y0) + '" text-anchor="middle" dominant-baseline="central" font-size="' + f1(size) + '">' +
      lines.map(function (l, i) { return '<tspan x="' + f1(c.x) + '"' + (i ? ' dy="' + f1(lh) + '"' : '') + '>' + esc(l) + '</tspan>'; }).join('') + '</text>';
  }
  // what the drawing says, as text: a screen reader, a copy
  function diagramText(d) {
    var linked = {};
    var rows = d.edges.filter(function (e) { return e.kind !== 'hidden'; }).map(function (e) { linked[e.from.id] = linked[e.to.id] = 1; return '<li>' + esc(e.from.label) + (e.back ? ' ↔ ' : e.arrow ? ' → ' : ' — ') + esc(e.to.label) + (e.label ? ' (' + esc(e.label) + ')' : '') + '</li>'; });
    d.nodes.forEach(function (n) { if (!linked[n.id]) rows.push('<li>' + esc(n.label) + '</li>'); });
    (d.groups || []).forEach(function (g) { rows.push('<li>' + esc(g.title || g.id) + ' : ' + d.nodes.filter(function (n) { return dgPath(n.group).indexOf(g) >= 0; }).map(function (n) { return esc(n.label); }).join(', ') + '</li>'); });
    return '<ul class="chart-data">' + rows.join('') + '</ul>';
  }
  function diagramDir(d, ctx) { return ctx && ctx.layout === 'story' ? (d.dir === 'BT' ? 'BT' : 'TD') : d.dir; } // a Story screen is tall: it reads down

  /* The other grammar of `diagram`: a list given a form, the way a SmartArt is — `- title | text` items and the form as a
     modifier, `{.cycle}` `{.pyramid}` `{.matrix}`. The words are HTML (inline Markdown, edited in place like a card's, native
     text in a PowerPoint), the drawing around them is SVG from numbers only. */
  var DIAGRAM_FORMS = { cycle: [3, 6], radial: [3, 8], pyramid: [2, 6], funnel: [2, 6], matrix: [4, 4], tree: [2, 14], venn: [2, 3], target: [2, 5], steps: [2, 6] }; // [min, max] items — a tree is also held to its layout's DIAGRAM_MAX
  function diagramForm(b) { for (var i = 0; i < b.attrs.classes.length; i++) if (DIAGRAM_FORMS[b.attrs.classes[i]]) return b.attrs.classes[i]; return ''; }
  function shaped(b) {
    var opts = {};
    b.lines.forEach(function (l) { var m = /^\s*(center|x|y)\s*:\s*(.*)$/i.exec(l); if (m) opts[m[1].toLowerCase()] = { text: m[2].trim(), line: b.map[0] + 1 + b.lines.indexOf(l) }; });
    return { form: diagramForm(b), items: items(b).map(function (it) { return { title: it.cols[0] || '', text: it.cols[1] || '', hero: has(it.attrs, 'hero'), line: it.line }; }), opts: opts };
  }
  // `{.tree}`: the indent is the hierarchy — each item hangs from the last one written less indented; `- name | role`
  function tree(b) {
    var d = { kind: 'tree', dir: 'TD', nodes: [], edges: [], byId: {}, ignored: [], refused: [], bad: [], ortho: true }, stack = [];
    b.lines.forEach(function (l, k) {
      var m = /^(\s*)[-*]\s+(.*)$/.exec(l);
      if (!m) return;
      var ind = m[1].replace(/\t/g, '    ').length, it = splitItem(m[2]);
      var n = { id: 'n' + d.nodes.length, label: it.cols[0] || '', sub: it.cols[1] || '', shape: 'rect', hero: has(it.attrs, 'hero'), line: b.map[0] + 1 + k, k: d.nodes.length };
      d.nodes.push(n);
      while (stack.length && stack[stack.length - 1].ind >= ind) stack.pop();
      if (stack.length) d.edges.push({ from: stack[stack.length - 1].n, to: n, kind: 'solid', arrow: false, back: false, label: '', line: n.line });
      else n.root = true;
      stack.push({ ind: ind, n: n });
    });
    return d;
  }
  function dgCard(it, k, style, cls) {
    return '<div class="dg-card' + (cls ? ' ' + cls : '') + (it.hero ? ' is-hero' : '') + '" style="--k:' + k + ';' + style + '"><b' + src(it.line, 0) + '>' + inline(it.title) + '</b>' +
      (it.text ? '<span' + src(it.line, 1) + '>' + inline(it.text) + '</span>' : '') + '</div>';
  }
  // the height a card will take, estimated the way the layout estimates a node: the cycle needs it before the page exists
  function dgCardH(it, w) {
    var t = dgWrap(it.title, Math.floor((w - 28) / (20 * 0.56))).length, x = it.text ? dgWrap(it.text, Math.floor((w - 28) / (16 * 0.52))).length : 0;
    return 26 + t * 25 + (x ? 6 + x * 21 : 0);
  }
  // `{.cycle}` and `{.radial}` share the ring: a cycle turns from card to card, a radial hangs its cards on a hub
  function cycleHtml(s, box, radial) {
    var n = s.items.length, W = box.w, H = box.h, cx = W / 2, cy = H / 2, cw, hs, rx, ry, at, rects;
    var ang = s.items.map(function (_, k) { return -Math.PI / 2 + 2 * Math.PI * k / n; });
    // the widest cards that do not touch: on a narrow screen the ring is tall and the cards of one row come close
    for (cw = Math.min(250, Math.round(W * 0.42)); ; cw -= 10) {
      hs = s.items.map(function (it) { return dgCardH(it, cw); });
      var mh = Math.max.apply(null, hs);
      rx = W / 2 - cw / 2 - 6; ry = H / 2 - mh / 2 - 6;
      rx = Math.min(rx, ry * 2.3); ry = Math.min(ry, rx * 2.3);
      at = function (a) { return { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) }; };
      rects = s.items.map(function (_, k) { var p = at(ang[k]); return { x0: p.x - cw / 2 - 12, x1: p.x + cw / 2 + 12, y0: p.y - hs[k] / 2 - 12, y1: p.y + hs[k] / 2 + 12 }; });
      var touch = rects.some(function (r, i) { return rects.some(function (q, j) { return j > i && r.x0 + 12 < q.x1 - 12 && q.x0 + 12 < r.x1 - 12 && r.y0 + 12 < q.y1 - 12 && q.y0 + 12 < r.y1 - 12; }); });
      if (!touch || cw <= 150) break;
    }
    var inside = function (p, r) { return p.x > r.x0 && p.x < r.x1 && p.y > r.y0 && p.y < r.y1; };
    var arcs = [], AL = 14, hubR = Math.max(62, Math.min(110, Math.min(rx, ry) * 0.5));
    if (radial) for (var j = 0; j < n; j++) { // a spoke from the hub to each card, out of both
      var c = at(ang[j]), run = [];
      for (var q2 = 0; q2 <= 60; q2++) { var pp = { x: cx + (c.x - cx) * q2 / 60, y: cy + (c.y - cy) * q2 / 60 }; if (Math.sqrt((pp.x - cx) * (pp.x - cx) + (pp.y - cy) * (pp.y - cy)) > hubR + 8 && !inside(pp, rects[j])) run.push(pp); }
      if (run.length > 1) arcs.push('<line class="dg-edge dg-spoke" style="--k:' + (j + 0.4) + '" pathLength="1" x1="' + f1(run[0].x) + '" y1="' + f1(run[0].y) + '" x2="' + f1(run[run.length - 1].x) + '" y2="' + f1(run[run.length - 1].y) + '"/>');
    }
    for (var k = 0; k < n && !radial; k++) { // the arc from card k to the next: the ring between the two, out of both cards
      var a0 = ang[k], a1 = k + 1 < n ? ang[k + 1] : ang[0] + 2 * Math.PI, pts = [];
      for (var i = 0; i <= 90; i++) { var p = at(a0 + (a1 - a0) * i / 90); if (!inside(p, rects[k]) && !inside(p, rects[(k + 1) % n])) pts.push(p); }
      if (pts.length < 3) continue;
      var tip = pts[pts.length - 1], prev = pts[pts.length - 2], dx = tip.x - prev.x, dy = tip.y - prev.y, dl = Math.sqrt(dx * dx + dy * dy) || 1;
      dx /= dl; dy /= dl;
      while (pts.length > 2) { var q = pts[pts.length - 1]; if (Math.sqrt((q.x - tip.x) * (q.x - tip.x) + (q.y - tip.y) * (q.y - tip.y)) >= AL) break; pts.pop(); }
      var bx = tip.x - dx * AL, by = tip.y - dy * AL;
      arcs.push('<path class="dg-edge dg-arc" style="--k:' + (k + 0.6) + '" pathLength="1" d="M' + pts.map(function (q) { return f1(q.x) + ',' + f1(q.y); }).join('L') + 'L' + f1(bx) + ',' + f1(by) + '"/>' +
        '<polygon class="dg-head" style="--k:' + (k + 1) + '" points="' + f1(tip.x) + ',' + f1(tip.y) + ' ' + f1(bx - dy * AL * 0.5) + ',' + f1(by + dx * AL * 0.5) + ' ' + f1(bx + dy * AL * 0.5) + ',' + f1(by - dx * AL * 0.5) + '"/>');
    }
    var center = radial ? '<div class="dg-hub" style="left:' + f1(cx) + 'px;top:' + f1(cy) + 'px;width:' + f1(hubR * 2) + 'px;height:' + f1(hubR * 2) + 'px"' + (s.opts.center ? src(s.opts.center.line) : '') + '>' + (s.opts.center ? inline(s.opts.center.text) : '') + '</div>'
      : s.opts.center ? '<div class="dg-center" style="left:' + f1(cx) + 'px;top:' + f1(cy) + 'px;max-width:' + f1(Math.max(120, rx * 1.2 - cw / 2)) + 'px"' + src(s.opts.center.line) + '>' + inline(s.opts.center.text) + '</div>' : '';
    return '<div class="dg-stage" style="width:' + W + 'px;height:' + H + 'px"><svg class="diagram-svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" aria-hidden="true">' + arcs.join('') + '</svg>' + center +
      s.items.map(function (it, k) { var p = at(ang[k]); return dgCard(it, k, 'left:' + f1(p.x) + 'px;top:' + f1(p.y) + 'px;width:' + cw + 'px'); }).join('') + '</div>';
  }
  // `{.pyramid}` builds from its base, the first item on top; `{.funnel}` narrows from the first item down to the last
  function pyramidHtml(s, box, funnel) {
    var n = s.items.length, bh = Math.min(104, Math.floor(box.h / n)), ph = bh * n, pw = Math.min(Math.round(box.w * 0.44), Math.round(ph * 1.35)), top = funnel ? 0.2 : 0.08;
    var hw = function (y) { return pw / 2 * (top + (1 - top) * (funnel ? 1 - y / ph : y / ph)); }, cx = pw / 2, bands = [];
    var order = function (k) { return funnel ? k : n - 1 - k; };
    s.items.forEach(function (it, k) {
      var y0 = k * bh + (k ? 3 : 0), y1 = (k + 1) * bh - 3, t = n > 1 ? Math.round(funnel ? 38 + 62 * k / (n - 1) : 100 - 62 * k / (n - 1)) : 100;
      bands.push('<polygon class="dg-band' + (it.hero ? ' is-hero' : '') + '" style="--k:' + order(k) + ';--t:' + t + '%" points="' + f1(cx - hw(y0)) + ',' + f1(y0) + ' ' + f1(cx + hw(y0)) + ',' + f1(y0) + ' ' + f1(cx + hw(y1)) + ',' + f1(y1) + ' ' + f1(cx - hw(y1)) + ',' + f1(y1) + '"/>' +
        '<line class="dg-leader" style="--k:' + order(k) + '" x1="' + f1(cx + hw((y0 + y1) / 2) + 10) + '" x2="' + (pw + 28) + '" y1="' + f1((y0 + y1) / 2) + '" y2="' + f1((y0 + y1) / 2) + '"/>');
    });
    return '<div class="dg-pyramid" style="--bh:' + bh + 'px"><svg class="diagram-svg" viewBox="0 0 ' + (pw + 30) + ' ' + ph + '" width="' + (pw + 30) + '" height="' + ph + '" aria-hidden="true">' + bands.join('') + '</svg>' +
      '<div class="dg-rows">' + s.items.map(function (it, k) { return dgCard(it, order(k), ''); }).join('') + '</div></div>';
  }
  function matrixHtml(s) {
    var ax = function (o, cls) { if (!o) return ''; var p = o.text.split(COLS).map(function (x) { return x.trim(); }); return '<div class="dg-axis ' + cls + '"' + src(o.line) + '><span>' + inline(p[0] || '') + '</span>' + (p[1] ? '<span>' + inline(p[1]) + '</span>' : '') + '</div>'; };
    return '<div class="dg-matrix' + (s.opts.y ? ' has-y' : '') + (s.opts.x ? ' has-x' : '') + '">' + ax(s.opts.y, 'dg-axis--y') + '<div class="dg-grid">' + s.items.map(function (it, k) { return dgCard(it, k, ''); }).join('') + (s.opts.center ? '<div class="dg-grid-center"' + src(s.opts.center.line) + '>' + inline(s.opts.center.text) + '</div>' : '') + '</div>' + ax(s.opts.x, 'dg-axis--x') + '</div>';
  }
  // `{.venn}`: two or three circles that overlap; `center:` names what they share
  function vennHtml(s, box) {
    var n = s.items.length, H = Math.min(box.h, 460), W = box.w, cx = W / 2, cy = H / 2, r, cs;
    if (n === 2) { r = Math.min(H * 0.47, W * 0.27); cs = [{ x: cx - r * 0.62, y: cy, dx: -1, dy: 0 }, { x: cx + r * 0.62, y: cy, dx: 1, dy: 0 }]; }
    else { r = Math.min(H * 0.3, W * 0.2); var dd = r * 0.68; cs = [-90, 30, 150].map(function (a) { var t = a * Math.PI / 180; return { x: cx + dd * Math.cos(t), y: cy + dd * 0.92 * Math.sin(t) + r * 0.08, dx: Math.cos(t), dy: Math.sin(t) }; }); }
    var svg = cs.map(function (c, k) { return '<circle class="dg-set dg-v' + (k + 1) + (s.items[k].hero ? ' is-hero' : '') + '" style="--k:' + k + '" cx="' + f1(c.x) + '" cy="' + f1(c.y) + '" r="' + f1(r) + '"/>'; }).join('');
    var tw = Math.round(r * (n === 2 ? 0.95 : 0.9)), off = n === 2 ? r * 0.42 : r * 0.42;
    var center = s.opts.center ? '<div class="dg-center dg-center--venn" style="left:' + f1(cx) + 'px;top:' + f1(n === 2 ? cy : cy + r * 0.04) + 'px;max-width:' + f1(r * (n === 2 ? 0.7 : 0.6)) + 'px"' + src(s.opts.center.line) + '>' + inline(s.opts.center.text) + '</div>' : '';
    return '<div class="dg-stage dg-venn" style="width:' + W + 'px;height:' + H + 'px"><svg class="diagram-svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" aria-hidden="true">' + svg + '</svg>' + center +
      s.items.map(function (it, k) { var c = cs[k]; return dgCard(it, k, 'left:' + f1(c.x + c.dx * off) + 'px;top:' + f1(c.y + c.dy * off) + 'px;width:' + tw + 'px'); }).join('') + '</div>';
  }
  // `{.target}`: rings from the core out, the first item the core; each ring named beside it by a leader
  function targetHtml(s, box) {
    var n = s.items.length, H = Math.min(box.h, 480), R = H / 2 - 4, cx = R + 4, cy = H / 2, tx = R * 2 + 70, out = [];
    for (var k = n - 1; k >= 0; k--) out.push('<circle class="dg-ring' + (s.items[k].hero ? ' is-hero' : '') + '" style="--k:' + k + ';--t:' + Math.round(100 - 62 * k / Math.max(1, n - 1)) + '%" cx="' + f1(cx) + '" cy="' + f1(cy) + '" r="' + f1(R * (k + 1) / n) + '"/>');
    var rows = s.items.map(function (_, k) { return cy - R + (k + 0.5) * (2 * R / n); });
    s.items.forEach(function (_, k) {
      var rm = R * (k + 0.55) / n, th = (-55 + 110 * (n > 1 ? k / (n - 1) : 0.5)) * Math.PI / 180, px = cx + rm * Math.cos(th), py = cy + rm * Math.sin(th);
      out.push('<polyline class="dg-leader dg-leader--solid" style="--k:' + k + '" points="' + f1(px) + ',' + f1(py) + ' ' + f1(R * 2 + 30) + ',' + f1(rows[k]) + ' ' + f1(tx - 10) + ',' + f1(rows[k]) + '"/><circle class="dg-dot" style="--k:' + k + '" cx="' + f1(px) + '" cy="' + f1(py) + '" r="5"/>');
    });
    return '<div class="dg-stage dg-target" style="width:100%;height:' + H + 'px"><svg class="diagram-svg" viewBox="0 0 ' + f1(tx) + ' ' + H + '" width="' + f1(tx) + '" height="' + H + '" aria-hidden="true">' + out.join('') + '</svg>' +
      s.items.map(function (it, k) { return dgCard(it, k, 'left:' + f1(tx) + 'px;top:' + f1(rows[k]) + 'px'); }).join('') + '</div>';
  }
  // `{.steps}`: a staircase, each step a level higher — a maturity, a progression
  function stepsHtml(s, box) {
    var n = s.items.length, H = Math.min(box.h, 440), lo = Math.round(H * 0.34), inc = n > 1 ? (H - lo) / (n - 1) : 0;
    return '<div class="dg-steps" style="height:' + H + 'px">' + s.items.map(function (it, k) {
      return dgCard(it, k, 'height:' + Math.round(lo + inc * k) + 'px;--t:' + Math.round(15 + 57 * k / Math.max(1, n - 1)) + '%', 15 + 57 * k / Math.max(1, n - 1) >= 48 ? 'is-deep' : ''); // the words turn light where the step turns deep
    }).join('') + '</div>';
  }
  function shapedHtml(b, ctx) {
    var s = shaped(b), box = diagramBox(ctx, has(b.attrs, 'right'));
    var f = s.form, body = f === 'cycle' || f === 'radial' ? cycleHtml(s, box, f === 'radial') : f === 'pyramid' || f === 'funnel' ? pyramidHtml(s, box, f === 'funnel')
      : f === 'venn' ? vennHtml(s, box) : f === 'target' ? targetHtml(s, box) : f === 'steps' ? stepsHtml(s, box) : matrixHtml(s);
    return '<figure class="diagram diagram--' + s.form + '">' + body + '</figure>';
  }

  /* A timeline in phases — the heading form, as `cards` has it: `### date — title` opens a phase, `-` lines are its details,
     plain lines its text; `{.now}` `{.next}` on the heading. The dots and their line stay on top, each phase's detail in a
     card under its dot — a project plan, a roadmap, the timeline + cards a user stacked by hand (2026-10-12) in one block. */
  function phasesHtml(b) {
    var ps = sections(b);
    return '<div class="timeline timeline--phases" style="--n:' + ps.length + '">' + ps.map(function (p, k) {
      var m = /^(.+?)\s+[—–]\s+(.+)$/.exec(p.title || ''), date = m ? m[1] : '', title = m ? m[2] : p.title;
      var cls = 'tl-step' + (has(p.attrs, 'now') ? ' is-now' : '') + (has(p.attrs, 'next') ? ' is-next' : '') + (has(p.attrs, 'hero') ? ' is-hero' : '');
      return '<div class="' + cls + '"><div class="dot">' + pad2(k + 1) + '</div>' +
        (date ? '<div class="tl-date"' + src(p.line) + '>' + inline(date) + '</div>' : '') +
        '<div class="tl-card">' + (title ? '<h4' + (date ? '' : src(p.line)) + '>' + inline(title) + '</h4>' : '') +
        p.text.map(function (t, j) { return '<p' + src(p.textLines[j]) + '>' + inline(t) + '</p>'; }).join('') +
        (p.items.length ? '<ul>' + p.items.map(function (t, j) { return '<li>' + item(t, src(p.itemLines[j])) + '</li>'; }).join('') + '</ul>' : '') +
        '</div></div>';
    }).join('') + '</div>';
  }

  /* ───────────────────────── agenda: the contents page (issue #75) ─────────────────────────
     Two ways, one block. Written — `- Part | sub-part ; sub-part` — it says what the author wrote. Empty, it is the deck's own
     contents, read at every render so it never goes out of date when a slide moves: the parts are the `::: section` dividers
     (or, in a deck that has none, its `section:` labels), each with the titles of the slides under it as sub-parts. A deck with
     neither has its slide titles as parts. Slides that hold an agenda, a divider or a `#` cover are never listed. Parts are
     numbered 1., 2., sub-parts a., b.; one to three columns by length; a part never splits across two columns. */
  var AGENDA_PARTS = 8, AGENDA_LINES = 30;
  function agendaWritten(b) {
    return items(b).map(function (it) {
      var subs = it.cols.slice(1).join(' ; ').split(/\s*;\s*/).map(function (x) { return x.trim(); }).filter(Boolean);
      return { text: it.cols[0] || '', subs: subs, line: it.line, hero: has(it.attrs, 'hero'), plain: has(it.attrs, 'plain'), oneSub: it.cols.length === 2 && subs.length === 1 };
    }).filter(function (p) { return p.text; });
  }
  function agendaAuto(doc, here) {
    var slides = (doc && doc.slides) || [];
    var holds = function (s, name) { return s.nodes.some(function (n) { return n.type === 'block' && n.name === name; }); };
    var dividers = slides.some(function (s) { return holds(s, 'section'); });
    var parts = [], cur = null, lit = null;
    slides.forEach(function (s, i) {
      var title = s.nodes.find(function (n) { return n.type === 'title'; }), opened = null;
      if (dividers && holds(s, 'section')) {
        var d = s.nodes.find(function (n) { return n.type === 'block' && n.name === 'section'; });
        opened = (d.lines.find(function (l) { return l.trim(); }) || '').trim();
      } else if (!dividers && s.meta.section && (!cur || cur.text !== s.meta.section)) opened = s.meta.section;
      if (opened) { cur = { text: opened, subs: [], from: i }; parts.push(cur); }
      if (i === here && cur) lit = cur;
      if (!title || title.level === 1 || holds(s, 'agenda') || holds(s, 'section')) return;
      if (!cur) return;
      if (cur.subs[cur.subs.length - 1] !== title.text) cur.subs.push(title.text);
    });
    // a part the agenda's own slide opened, with nothing under it (`section: Contents` on the agenda), is not a part of the deck
    parts = parts.filter(function (p) { return p.subs.length || !(p.from === here || slides[p.from] && holds(slides[p.from], 'agenda')); });
    if (!parts.length) { // no part at all: the slide titles are the parts
      lit = null;
      slides.forEach(function (s) {
        var title = s.nodes.find(function (n) { return n.type === 'title'; });
        if (title && title.level > 1 && !holds(s, 'agenda') && !holds(s, 'section')) parts.push({ text: title.text, subs: [] });
      });
    }
    return parts.map(function (p) { return { text: p.text, subs: p.subs, hero: p === lit && parts.length > 1 }; });
  }
  // the parts an agenda block lists: written ones first; `{.parts}` keeps the parts alone
  function agendaParts(b, doc, here) {
    var written = agendaWritten(b), auto = !written.length, parts = auto ? agendaAuto(doc, here) : written;
    if (has(b.attrs, 'parts')) parts = parts.map(function (p) { var q = {}; for (var k in p) q[k] = p[k]; q.subs = []; return q; });
    return { parts: parts, auto: auto, lines: parts.reduce(function (n, p) { return n + 1 + p.subs.length; }, 0) };
  }
  // contiguous parts into `cols` columns, the longest column as short as it can be (a few parts: an exhaustive split is cheap)
  function agendaColumns(parts, cols) {
    var w = parts.map(function (p) { return 1.4 + p.subs.length; }), n = w.length, best = null;
    (function split(from, left, acc, max) {
      if (best && max >= best.max) return;
      if (left === 1) { var last = 0; for (var i = from; i < n; i++) last += w[i]; var m = Math.max(max, last); if (!best || m < best.max) best = { max: m, cuts: acc.concat([n]) }; return; }
      var sum = 0;
      for (var j = from; j < n - left + 1; j++) { sum += w[j]; split(j + 1, left - 1, acc.concat([j + 1]), Math.max(max, sum)); }
    })(0, Math.min(cols, n), [], 0);
    var out = [], at = 0;
    (best ? best.cuts : [n]).forEach(function (c) { out.push(parts.slice(at, c)); at = c; });
    return out;
  }
  function agendaHtml(b, ctx) {
    var a = agendaParts(b, ctx && ctx.doc, ctx ? ctx.here : -1), parts = a.parts;
    var lay = (ctx && ctx.layout) || 'slide', narrow = lay === 'story' || has(b.attrs, 'right');
    var cols = narrow ? 1 : a.lines <= 8 ? 1 : a.lines <= 18 ? 2 : 3;
    if (lay === 'doc' || lay === 'memo') cols = Math.min(cols, 2);
    cols = Math.max(1, Math.min(cols, parts.length));
    var columns = agendaColumns(parts, cols), k = 0, tallest = 0;
    columns.forEach(function (c) { tallest = Math.max(tallest, c.reduce(function (s, p) { return s + 1 + p.subs.length; }, 0)); });
    var LETTERS = 'abcdefghijklmnopqrstuvwxyz';
    var body = columns.map(function (col) {
      return '<div class="agenda-col">' + col.map(function (p) {
        var num = p.plain ? '' : (++k) + '.';
        return '<div class="agenda-part' + (p.hero ? ' is-hero' : '') + '">' +
          '<p class="agenda-h"><span class="agenda-n">' + num + '</span><span class="agenda-t"' + src(p.line, p.line == null ? null : 0) + '>' + inline(p.text) + '</span></p>' +
          (p.subs.length ? '<ul class="agenda-subs">' + p.subs.map(function (s, j) {
            return '<li><span class="agenda-k">' + (j < 26 ? LETTERS[j] : j + 1) + '.</span><span class="agenda-s"' + (p.oneSub ? src(p.line, 1) : '') + '>' + inline(s) + '</span></li>';
          }).join('') + '</ul>' : '') + '</div>';
      }).join('') + '</div>';
    }).join('');
    var lit = parts.some(function (p) { return p.hero; });
    return '<div class="agenda agenda--c' + columns.length + (tallest > 11 ? ' agenda--dense' : '') + (lit ? ' agenda--lit' : '') + (a.auto ? ' agenda--auto' : '') + '" style="--cols:' + columns.length + '">' + body + '</div>';
  }

  /* ───────────────────────── blocks ───────────────────────── */
  var BLOCKS = {
    metrics: {
      max: 4,
      render: function (b) {
        var its = items(b);
        return '<div class="metrics" style="--n:' + its.length + '">' + its.map(function (it) {
          return '<div class="metric' + (has(it.attrs, 'hero') ? ' metric--hero is-hero' : '') + '">' +
            '<div class="v"' + src(it.line, 0) + '>' + inline(it.cols[0] || '') + '</div>' +
            '<div class="l"' + src(it.line, 1) + '>' + inline(it.cols[1] || '') + '</div>' +
            (it.cols[2] ? '<div class="s"' + src(it.line, 2) + '>' + inline(it.cols[2]) + '</div>' : '') +
            '</div>';
        }).join('') + '</div>';
      }
    },
    timeline: {
      max: 6,
      count: function (b) { return hasHeadings(b) ? sections(b).length : items(b).length; },
      render: function (b) {
        if (hasHeadings(b)) return phasesHtml(b);
        var its = items(b);
        return '<div class="timeline' + (has(b.attrs, 'chevrons') ? ' timeline--chevrons' : '') + '">' + its.map(function (it, k) {
          var c = it.cols, title, text;
          if (c.length >= 3) { title = c[0] + ' — ' + c[1]; text = c[2]; } else { title = c[0]; text = c[1] || ''; }
          var cls = 'tl-step' + (has(it.attrs, 'now') ? ' is-now' : '') + (has(it.attrs, 'next') ? ' is-next' : '');
          return '<div class="' + cls + '"><div class="dot">' + pad2(k + 1) + '</div><h4' + src(it.line, c.length >= 3 ? 1 : 0) + '>' + inline(title) + '</h4>' +
            (text ? '<p' + src(it.line, c.length >= 3 ? 2 : 1) + '>' + inline(text) + '</p>' : '') + '</div>';
        }).join('') + '</div>';
      }
    },
    compare: {
      max: 2,
      count: function (b) { return sections(b).length; },
      render: function (b) {
        var cols = sections(b), light = has(b.attrs, 'light');
        return '<div class="compare">' + cols.map(function (c, k) {
          return '<div class="col ' + (k === 0 || light ? 'col--light' : 'col--dark') + (has(c.attrs, 'hero') ? ' is-hero' : '') + '">' +
            (c.title ? '<h3' + src(c.line) + '>' + inline(c.title) + '</h3>' : '') +
            c.text.map(function (t, j) { return '<p' + src(c.textLines[j]) + '>' + inline(t) + '</p>'; }).join('') +
            (c.items.length ? '<ul>' + c.items.map(function (t, j) { return '<li>' + item(t, src(c.itemLines[j])) + '</li>'; }).join('') + '</ul>' : '') + '</div>';
        }).join('') + '</div>';
      }
    },
    // `- title | text` items, or `### Title` + bullets/text; `{.wide}` spans the row; `{.numbered}` on the block
    cards: {
      max: 5,
      count: function (b) { return hasHeadings(b) ? sections(b).length : items(b).length; },
      render: function (b, ctx) {
        var brand = (ctx && ctx.brand) || {}, marker = brand['card-marker'] || 'glyphs', glyphs = +brand.glyphs || 0, alt = brand['card-fill'] === 'alternate' && !(ctx && ctx.layout === 'doc' && ctx.memoFlow); // a memo is read at text size: no white words on the vivid fill
        var start = ctx ? (ctx.cardBlocks = (ctx.cardBlocks || 0) + 1) - 1 : 0; // each cards block starts one shape further: no two slides look alike
        var cards = hasHeadings(b)
          ? sections(b).map(function (c) { return { title: c.title, text: c.text, items: c.items, attrs: c.attrs, line: c.line, textLines: c.textLines, itemLines: c.itemLines, order: c.order, col: null }; })
          : items(b).map(function (it) { return { title: it.cols[0] || '', text: it.cols[1] ? [it.cols[1]] : [], items: [], attrs: it.attrs, line: it.line, textLines: [it.line], itemLines: [], order: it.cols[1] ? ['t0'] : [], col: 0 }; });
        var n = cards.filter(function (c) { return !has(c.attrs, 'wide'); }).length || 1;
        var numbered = has(b.attrs, 'numbered');
        if (has(b.attrs, 'plain')) marker = 'none'; // the deck's own say over the theme's marker: no shape on these cards
        return '<div class="cards' + (brand['card-shadow'] === 'offset' ? ' cards--offset' : '') + '" style="--n:' + n + '">' + cards.map(function (c, k) {
          return '<div class="card' + (has(c.attrs, 'wide') ? ' card--wide' : '') + (has(c.attrs, 'hero') ? ' is-hero' : '') + (alt && !c.items.length && k % 2 === 0 ? ' card--vivid' : '') + '">' +
            (numbered ? '<div class="num">' + pad2(k + 1) + '</div>'
              : marker === 'mark' ? '<div class="num num--mark"><svg><use href="#brand-mark"/></svg></div>'
              : marker === 'glyphs' ? '<div class="num num--glyph"><svg><use href="#' + (glyphs ? 'brand-glyph-' + ((k + start) % glyphs + 1) : 'brand-mark') + '"/></svg></div>'
              : marker === 'letter' ? '<div class="num num--letter">' + esc((c.title || '?').replace(/[^\p{L}\p{N}]/gu, '').charAt(0).toUpperCase() || '?') + '</div>'
              : marker === 'none' ? ''
              : '<div class="num num--icon" data-icon="' + iconFor(c.title, k) + '">' + iconSvg(iconFor(c.title, k)) + '</div>') +
            (c.title ? '<h3' + src(c.line, c.col) + '>' + inline(c.title) + '</h3>' : '') +
            // text and bullets in the author's order (1.38.3): a closing line written after the bullets stays last; bullets in a row share one list
            c.order.map(function (o, q) {
              var j = +o.slice(1);
              if (o[0] === 't') return '<p' + src(c.textLines[j], c.col == null ? null : 1) + '>' + inline(c.text[j]) + '</p>';
              var prev = q && c.order[q - 1][0] === 'i', next = q + 1 < c.order.length && c.order[q + 1][0] === 'i';
              return (prev ? '' : '<ul>') + '<li>' + item(c.items[j], src(c.itemLines[j])) + '</li>' + (next ? '' : '</ul>');
            }).join('') +
            '</div>';
        }).join('') + '</div>';
      }
    },
    pills: {
      max: 8,
      render: function (b) {
        return '<div class="pills">' + items(b).map(function (it) { return '<span class="slide-pill"' + src(it.line) + '>' + inline(it.cols.join(' · ')) + '</span>'; }).join('') + '</div>';
      }
    },
    // a wall of `- ![Name](file)` images
    logos: {
      max: 40,
      render: function (b, ctx) {
        var out = [];
        b.lines.forEach(function (l) {
          var m = /^\s*[-*]\s+!\[([^\]]*)\]\(([^)\s]+)\)/.exec(l);
          if (m) out.push('<div class="logo">' + imgTag(m[2], m[1], ctx) + '</div>');
        });
        return '<div class="logos' + (out.length > 18 ? ' logos--dense' : '') + '">' + out.join('') + '</div>';
      }
    },
    // a Markdown pipe table: the row above `|---|` is the header, `:--:` aligns, a column of numbers aligns right by itself; `{.hero}` on a row
    table: {
      max: TABLE_SPLIT_MAX, // 12 rows in one table; past that it folds in two (the linter holds the rest: TABLE_MAX, TABLE_SPLIT_COLS)
      count: function (b) { return table(b).rows.length; },
      render: function (b) {
        var t = table(b), numeric = [];
        for (var j = 0; j < t.width; j++) numeric[j] = t.rows.length > 0 && t.rows.every(function (r) { return !r.cells[j] || !r.cells[j].text || num(r.cells[j].text) != null; });
        function cell(tag, r, j, line) {
          var c = r.cells[j], a = t.align[j] || (numeric[j] && tag === 'td' ? 'right' : '');
          return '<' + tag + (a ? ' class="is-' + a + '"' : '') + (c ? src(line, c.col) : '') + '>' + (c ? slashBreaks(inline(c.text)) : '') + '</' + tag + '>';
        }
        function row(r, tag) { var cs = []; for (var j = 0; j < t.width; j++) cs.push(cell(tag, r, j, r.line)); return cs.join(''); }
        function one(rows, compact) {
          return '<div class="table-wrap"><table class="table' + (compact ? ' table--compact' : '') + '" style="--cols:' + t.width + '">' +
            (t.head ? '<thead><tr>' + row(t.head, 'th') + '</tr></thead>' : '') +
            '<tbody>' + rows.map(function (r) { return '<tr' + (has(r.attrs, 'hero') ? ' class="is-hero"' : '') + '>' + row(r, 'td') + '</tr>'; }).join('') + '</tbody></table></div>';
        }
        /* A long list folds in two (seen in the field, 2026-10-12: 14 companies became two hand-made pairs of columns, unequal, and a hero
           that lit both halves of a row): past 12 rows, or on `{.split}`, two tables of equal width, the header repeated,
           the first half the longer — a row's `{.hero}` lights that row alone. */
        if (tableSplit(b, t)) {
          var h = Math.ceil(t.rows.length / 2);
          return '<div class="table-split">' + one(t.rows.slice(0, h), has(b.attrs, 'compact') || h > 7) + one(t.rows.slice(h), has(b.attrs, 'compact') || h > 7) + '</div>';
        }
        return one(t.rows, has(b.attrs, 'compact') || t.rows.length > 7);
      }
    },
    // numbers drawn: `- label | value` items (several values = several series), `{.bar}` (default) `{.hbar}` `{.line}` `{.pie}` on the block
    chart: { // its maximum depends on its type: the linter says it (CHART_MAX)
      count: function (b) { return items(b).length; },
      render: function (b, ctx) {
        var c = chart(b, decOf(ctx && ctx.lang)), box = chartBox(ctx, has(b.attrs, 'right'));
        if (c.type === 'podium') box = { w: box.w, h: Math.max(220, box.h - 72 - (c.items.length > 3 ? 40 : 0)) };
        if (c.type === 'balance' || c.type === 'gauge') box = { w: box.w, h: Math.max(240, box.h - 40) };
        if (c.type === 'versus') box = { w: box.w, h: Math.min(box.h, 240) }; // three steps need less height than an axis, and the line of the next ones takes its share
        c.dec = decOf(ctx && ctx.lang) || '.'; c.lang = (ctx && ctx.lang) || '';
        var keys = c.type === 'pie' ? (function () {
          var tot = c.items.reduce(function (s, it) { return s + Math.max(0, it.values[0] || 0); }, 0) || 1;
          return '<ul class="chart-keys">' + c.items.map(function (it, k) {
            var v = it.values[0] || 0;
            return '<li class="chart-key chart-c' + (k % 6 + 1) + (it.hero ? ' is-hero' : '') + '"><i></i><span class="k"' + src(it.line, 0) + '>' + inline(it.label) + '</span><span class="p">' + Math.round(Math.max(0, v) / tot * 100) + '\u00A0%</span></li>';
          }).join('') + '</ul>';
        })() : '';
        // a podium's ranks after the third: one quiet line under it, « 4. Interstis 10 · 5. Talkspirit 9 »
        var rest = c.type === 'podium' && c.items.length > 3 ? '<p class="chart-rest">' + c.items.slice(3).map(function (it, k) {
          var v = it.values[0];
          return '<span><b>' + (k + 4) + '.</b> ' + inline(it.label) + (v != null ? ' ' + esc(fmt(v, c.dec) + (c.unit && !c.wordUnit ? '\u00A0' + c.unit : '')) : '') + '</span>';
        }).join(' · ') + '</p>' : '';
        return '<figure class="chart chart--' + c.type + (c.stacked ? ' chart--stacked' : '') + '" style="--chart-h:' + box.h + 'px">' + chartLegend(c) +
          '<div class="chart-plot">' + chartSvg(c, box, 'jc-' + (ctx ? (ctx.charts = (ctx.charts || 0) + 1) : 1) + '-') + keys + '</div>' + rest + chartText(c) + '</figure>';
      }
    },
    // the cockpit card: `### title`, the figure line `value | label | delta`, `-` details, one visual line, a `>` message — in the order written
    kpi: {
      max: 4,
      count: function (b) { return kpis(b).length; },
      render: function (b, ctx) {
        var pdec = decOf(ctx && ctx.lang), cards = kpis(b, pdec), dec = pdec || '.';
        return '<div class="cards kpis' + ((ctx && ctx.brand && ctx.brand['card-shadow']) === 'offset' ? ' cards--offset' : '') + '" style="--n:' + cards.length + '">' + cards.map(function (c) {
          var ul = false, html = c.parts.map(function (p, q) {
            var next = c.parts[q + 1], open = '', close = '';
            if (p.t === 'li') { if (!ul) { open = '<ul>'; ul = true; } if (!next || next.t !== 'li') { close = '</ul>'; ul = false; } }
            if (p.t === 'li') return open + '<li>' + item(p.text, src(p.line)) + '</li>' + close;
            if (p.t === 'fig') {
              var f = c.figure.cols;
              return '<div class="kpi-fig"><span class="kpi-v"' + src(p.line, 0) + '>' + inline(f[0] || '') + '</span>' +
                (f[1] ? '<span class="kpi-l"' + src(p.line, 1) + '>' + inline(f[1]) + '</span>' : '') +
                (f[2] ? '<span class="kpi-d"' + src(p.line, 2) + '>' + inline(f[2]) + '</span>' : '') + '</div>';
            }
            if (p.t === 'vis') return kpiVisual(p.vis, c.opts, dec, pdec);
            if (p.t === 'msg') return '<p class="kpi-msg"' + src(p.line) + '>' + inline(p.text) + '</p>';
            return '<p' + src(p.line) + '>' + inline(p.text) + '</p>';
          }).join('');
          // a status on the card's title (`{.ok}` `{.warn}` `{.error}`): its top edge and its delta in the status colour, the
          // brand's `status-*` or a green, an orange, a red — never a colour written in the deck
          var st = KPI_STATUS.filter(function (x) { return has(c.attrs, x); })[0];
          return '<div class="card kpi' + (has(c.attrs, 'hero') ? ' is-hero' : '') + (st ? ' kpi--' + st + '" data-status="' + st : '') + '">' + (c.title ? '<h3' + src(c.line) + '>' + inline(c.title) + '</h3>' : '') + html + '</div>';
        }).join('') + '</div>';
      }
    },
    // boxes and arrows: a Mermaid flowchart, read and drawn here (no Mermaid runs); `{.right}` beside an image's column
    diagram: { // its maximum depends on the layout: the linter says it (DIAGRAM_MAX)
      count: function (b) { return diagramForm(b) ? items(b).length : diagram(b).nodes.length; },
      render: function (b, ctx) {
        var form = diagramForm(b);
        if (form && form !== 'tree') return shapedHtml(b, ctx);
        var d = form ? tree(b) : diagram(b);
        if ((!form && DIAGRAM_KINDS.indexOf(d.kind) < 0) || !d.nodes.length || d.nodes.length > DIAGRAM_LAYOUT_MAX || d.edges.length > 3 * DIAGRAM_LAYOUT_MAX) return '<figure class="diagram diagram--none"><pre>' + esc(b.lines.join('\n')) + '</pre></figure>';
        var dir = form ? diagramDir({ dir: has(b.attrs, 'lr') ? 'LR' : 'TD' }, ctx) : diagramDir(d, ctx), g = diagramSvg(d, diagramBox(ctx, has(b.attrs, 'right')), dir);
        return '<figure class="diagram diagram--' + dir.toLowerCase() + '" style="--chart-h:' + Math.round(g.h) + 'px">' + g.svg + diagramText(d) + '</figure>';
      }
    },
    statement: {
      full: true,
      render: function (b, ctx, inPage) {
        var paras = [], attr = null, paraLine = null, attrLine = null;
        b.lines.forEach(function (l, k) {
          if (!l.trim()) return;
          if (/^—\s/.test(l)) { attr = l.replace(/^—\s*/, ''); attrLine = b.map[0] + 1 + k; return; }
          paras.push(l.trim()); if (paraLine == null) paraLine = b.map[0] + 1 + k;
        });
        // a PNG logo is a picture, not a shape: no blob drawn from it (1.31.0)
        return (inPage || (ctx && ctx.brand && ctx.brand['logo-kind'] === 'raster') ? '' : '<svg class="mark-blob mark-blob--statement" aria-hidden="true"><use href="#brand-mark"/></svg>') +
          '<div class="statement' + (inPage ? ' statement--in-page' : '') + '"><div class="mark">&ldquo;</div>' +
          '<p class="q"' + src(paras.length === 1 ? paraLine : null) + '>' + inline(paras.join(' ')) + '</p>' +
          (attr ? '<div class="attr"' + src(attrLine) + '>' + inline(attr) + '</div>' : '') + '</div>';
      }
    },
    // the contents page: written `- Part | a ; b`, or empty and built from the deck's parts (agendaHtml)
    agenda: {
      count: function (b) { return agendaWritten(b).length; },
      render: function (b, ctx) { return agendaHtml(b, ctx); }
    },
    // a divider slide: the part title, centered; `{.numbered}` adds the part number
    section: {
      full: true,
      render: function (b, ctx, inPage) {
        var text = [], textLines = [];
        b.lines.forEach(function (l, k) { if (l.trim()) { text.push(l.trim()); textLines.push(b.map[0] + 1 + k); } });
        ctx.sectionCount = (ctx.sectionCount || 0) + 1;
        // a charter whose chapter pages carry their number large beside the title (`section-number: large`) numbers every one
        var big = (ctx.brand || {})['section-number'] === 'large' && !inPage;
        return '<div class="divider' + (inPage ? ' divider--in-page' : '') + (big ? ' divider--big-n' : '') + '">' +
          (big ? '<div class="divider-n">' + pad2(ctx.sectionCount) + '</div>' : has(b.attrs, 'numbered') ? '<div class="slide-eyebrow">' + pad2(ctx.sectionCount) + '</div>' : '') +
          '<h1 class="slide-h1"' + src(textLines[0]) + '>' + inline(text[0] || '') + '</h1>' +
          (text[1] ? '<p class="slide-lead">' + inline(text.slice(1).join(' ')) + '</p>' : '') + '</div>';
      }
    }
  };

  /* ───────────────────────── render ───────────────────────── */
  /* The prose of a long document (layout doc, spec/doc.md): what a text of twenty pages needs and a slide must not have —
     `##` and `###` inside the chapter, numbered lists, `>` quotes, a paragraph written over several lines read as one.
     Each paragraph, heading, list and quote is one piece the pagination moves — a paragraph may be cut between two of its
     lines. A piece carries its first source line, and `data-span` when it was written over several: a click edits it in
     place, and the editor writes it back on one line. */
  /* Notes (spec/doc.md, step 2): `[^id]` calls a note, `[^id]: its text` on a line of its own gives it, anywhere in the
     chapter. The notes are numbered in the order they are called and gathered at the end of their chapter — never at the foot
     of a page, so a note never moves the pagination. LONG is the chapter being drawn (null outside a doc): its anchor, its
     `##` for the contents, its notes. */
  var NOTE_DEF = /^\s*\[\^([\w-]+)\]:\s+(.*)$/, LONG = null;
  var DOC_INTENTS = ['reveal', 'prove', 'explain', 'decide', 'recap'];
  function chapterNotes(slide) {
    var defs = {};
    slide.nodes.forEach(function (n) {
      if (n.type === 'prose') n.lines.forEach(function (l, k) { var m = NOTE_DEF.exec(l); if (m) defs[m[1].toLowerCase()] = { text: m[2], line: n.map[0] + k }; });
    });
    return defs;
  }
  function noteCall(id) {
    id = id.toLowerCase(); if (!LONG.defs[id]) return null;
    var k = LONG.order.indexOf(id); if (k < 0) { LONG.order.push(id); k = LONG.order.length - 1; }
    return '<sup class="fn"><a href="#' + LONG.anchor + '-n' + (k + 1) + '">' + (k + 1) + '</a></sup>';
  }
  function chapterNotesHtml(lang) {
    if (!LONG.order.length) return '';
    var at = LONG; LONG = null; // a note does not call another: inside one, `[^id]` is text
    var list = at.order.map(function (id, k) { return '<li id="' + at.anchor + '-n' + (k + 1) + '"' + src(at.defs[id].line) + '>' + inline(at.defs[id].text) + '</li>'; });
    LONG = at;
    return '<div class="prose prose--long"><h4 class="doc-h4 doc-notes-h">Notes</h4><ol class="doc-notes">' + list.join('') + '</ol></div>';
  }

  function renderLongProse(node) {
    var html = '', i = 0, L = node.lines, at = node.map[0];
    var isList = function (l) { return /^\s*[-*]\s+/.test(l); }, isNum = function (l) { return /^\s*\d+[.)]\s+/.test(l); };
    var isHead = function (l) { return /^#{2,3}\s+/.test(l); }, isQuote = function (l) { return /^\s*>\s?/.test(l); };
    while (i < L.length) {
      var l = L[i];
      if (!l.trim() || NOTE_DEF.test(l)) { i++; continue; } // a note's text is drawn at the end of its chapter
      var mh = /^(#{2,3})\s+(.*)$/.exec(l);
      if (mh) {
        var hid = ''; // a `##` is a line of the contents: it needs an anchor
        if (LONG && mh[1].length === 2) { hid = LONG.anchor + '-' + (LONG.heads.length + 1); LONG.heads.push({ id: hid, text: mh[2].trim() }); hid = ' id="' + hid + '"'; }
        html += '<h' + (mh[1].length + 1) + ' class="doc-h' + (mh[1].length + 1) + '"' + hid + src(at + i) + '>' + inline(mh[2].trim()) + '</h' + (mh[1].length + 1) + '>'; i++; continue;
      }
      if (isList(l) || isNum(l)) {
        var num = isNum(l), test = num ? isNum : isList, items = [];
        while (i < L.length && test(L[i])) { items.push('<li' + src(at + i) + '>' + item(L[i].replace(num ? /^\s*\d+[.)]\s+/ : /^\s*[-*]\s+/, '')) + '</li>'); i++; }
        html += num ? '<ol>' + items.join('') + '</ol>' : '<ul>' + items.join('') + '</ul>';
        continue;
      }
      var quote = isQuote(l), s0 = i, parts = [];
      while (i < L.length && L[i].trim() && !NOTE_DEF.test(L[i]) && !isHead(L[i]) && !isList(L[i]) && !isNum(L[i]) && isQuote(L[i]) === quote) { parts.push(quote ? L[i].replace(/^\s*>\s?/, '') : L[i].trim()); i++; }
      var text = inline(parts.join(' ').trim()), one = src(at + s0) + (i - s0 > 1 ? ' data-span="' + (i - s0) + '"' : '');
      html += quote ? '<blockquote' + one + '>' + text + '</blockquote>' : '<p' + one + '>' + text + '</p>';
    }
    return '<div class="prose prose--long">' + html + '</div>';
  }

  function renderProse(node) {
    var html = '', list = null;
    function flush() { if (list) { html += '<ul' + (list.length > 7 ? ' class="long"' : list.length <= 4 ? ' class="few"' : '') + '>' + list.map(function (t) { return '<li' + src(t.line) + '>' + item(t.text) + '</li>'; }).join('') + '</ul>'; list = null; } }
    node.lines.forEach(function (l, k) {
      var mI = /^\s*[-*]\s+(.*)$/.exec(l);
      if (mI) { if (!list) list = []; list.push({ text: mI[1], line: node.map[0] + k }); return; }
      flush();
      if (l.trim()) html += '<p' + src(node.map[0] + k) + '>' + inline(l.trim()) + '</p>';
    });
    flush();
    return '<div class="prose">' + html + '</div>';
  }

  // the line of a `key:` in the slide frontmatter (for in-place editing of eyebrow)
  function metaLine(slide, key) {
    if (!slide.metaMap) return null;
    var src = ctx_lines_cache; if (!src) return null;
    for (var i = slide.metaMap[0]; i < slide.metaMap[1]; i++) if (new RegExp('^' + key + ':', 'i').test(src[i])) return i;
    return null;
  }
  var ctx_lines_cache = null;
  // a color white cannot be read on (under 4.5:1); not a hex color (a brand that names none): unknown, the words stay as they were
  function isLight(c) {
    var m = /^#([0-9a-f]{6})$/i.exec(String(c || '').trim()); if (!m) return false;
    var L = [0, 2, 4].reduce(function (sum, at, i) { var v = parseInt(m[1].substr(at, 2), 16) / 255; return sum + [0.2126, 0.7152, 0.0722][i] * (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)); }, 0);
    return 1.05 / (L + 0.05) < 4.5;
  }
  /* `ask` (spec/intents.md): the one intent with a choice of ground, the deep colour or, with `bg: highlight`, the brand's
     highlight; its countdown is `timer:`, whole minutes, 1 to 120. */
  function intentBg(m) { return m.intent === 'ask' && String(m.bg || '').toLowerCase() === 'highlight' ? 'highlight' : INTENT_BG[m.intent]; }
  function askMinutes(v) { var t = /^(\d{1,3})(?:\s*(?:min|mn|minutes?|'))?$/i.exec(String(v == null ? '' : v).trim()); return t && +t[1] >= 1 && +t[1] <= 120 ? +t[1] : null; }
  // the hook of a « ? » whose dot is left out: the deck's glyph comes and stands there (engine.css)
  var ASK_HOOK = '<svg class="wm-ask" viewBox="0 0 400 640"><path d="M70 190C70 95 128 45 204 45C284 45 338 98 338 172C338 262 208 280 208 420" fill="none" stroke="currentColor" stroke-width="76" stroke-linecap="round"/></svg>';
  function renderSlide(slide, idx, ctx) {
    ctx.slideCredits = []; // the stock photos' credits of this slide, gathered by imgTag
    var m = slide.meta, intent = INTENTS.indexOf(m.intent) >= 0 ? m.intent : null;
    if (ctx.layout === 'doc' && isPage(m)) return renderDocPage(slide, idx, ctx);
    /* In a long document an intent is a page's, as everywhere: the engine makes the pages, so a page has to be written to carry
       one — a page of its own (`page: yes`, renderDocPage), or the opening page of a chapter. A chapter's dark intent (hook,
       problem, celebrate, ask, act, fun) gives it an opening page in that form — its title, its lead, a `.cover` picture — and
       the reading goes on on white pages; a light one (reveal, prove, explain, decide, recap) shapes the chapter's blocks.
       A chapter's own pages are white: `bg:` belongs to a page. */
    var opener = ctx.layout === 'doc' && intent && DOC_INTENTS.indexOf(intent) < 0 ? intent : null;
    if (opener) intent = null;
    var memoFlow = ctx.layout === 'doc' && !!ctx.memoFlow;
    if (memoFlow) opener = null; // a memo has no cover: a dark intent opens no page there (`memo-intent`), `page: yes` is the way to one
    var bg = ctx.layout === 'doc' ? 'white' : intent ? intentBg(m) : (m.bg || 'white'); // an intent sets the background itself
    /* The cover's page as the charter sets it (`cover-bg`, 2026-11-12): white — the hook's form, written for a coloured page,
       gives way to the cover's own, its intent still said (data-intent) — or the deep colour. A Slide's, a Story's and a
       webpage's cover; a Doc's cover page is its own. Nothing changes for a brand that leaves it out. */
    var coverBg = ctx.layout !== 'doc' && (intent || !m.bg) && (ctx.brand || {})['cover-bg'];
    if (coverBg && coverBg !== 'intent' && slide.nodes.some(function (n) { return n.type === 'title' && n.level === 1; })) bg = coverBg === 'white' ? 'white' : 'indigo';
    var plainCover = bg === 'white' && coverBg === 'white' && intent && INTENT_BG[intent] !== 'white';
    /* A charter's chapter pages (`section-pages`, 2026-11-18): a chapter page alone — the `section` block and nothing else — takes
       the next of the brand's pages in turn, its colour, its words', its mark's (the build sets them as custom properties, the
       runtime only knows how many and which are dark). Its intent is still said (data-intent), its form gives way; a `bg:`
       written on the slide wins. */
    var secPages = sectionPagesOf(ctx.brand), secAlone = slide.nodes.length === 1 && slide.nodes[0].type === 'block' && slide.nodes[0].name === 'section';
    var secTurn = 0;
    if (secAlone && !m.bg && (ctx.layout === 'slide' || ctx.layout === 'story') && secPages && secPages.length) {
      ctx.secPage = (ctx.secPage || 0) + 1; secTurn = (ctx.secPage - 1) % secPages.length + 1;
      bg = secPages[secTurn - 1].dark ? 'indigo' : 'white'; plainCover = !!intent;
    }
    /* The deck's last page as the charter closes it (`end-page: logo`, 2026-11-18): when the deck ends on a call to act or a recap,
       that page is white, the logo large in its middle, the slide's own words under it and the brand's `end-text` at its foot. */
    var endPage = ctx.layout === 'slide' && idx === ctx.total - 1 && idx > 0 && (ctx.brand || {})['end-page'] === 'logo' && (intent === 'act' || intent === 'recap') && !m.bg;
    if (endPage) { bg = 'white'; plainCover = true; }
    if (bg === 'sky' && isLight(ctx.brand.secondary || ctx.brand.accent)) bg = 'skylight'; // white on a pale secondary cannot be read: the words go dark
    if (m.section) ctx.section = m.section;
    ctx.here = idx; // an agenda built from the deck lights the part it sits in
    var dark = bg === 'indigo' || bg === 'accent' || bg === 'sky';
    // a long document's running head is its chapter: the `section:` written on it, else its title
    var chapter = memoFlow ? '' : ctx.layout === 'doc' ? (m.section || (slide.nodes.find(function (n) { return n.type === 'title'; }) || {}).text || ctx.section || '') : '';
    LONG = ctx.layout === 'doc' ? { anchor: 'ch-' + (idx + 1), heads: [], defs: chapterNotes(slide), order: [] } : null;
    /* A page that turns to the next chapter carries no chapter's name (LAB-70): a `::: section` page is the chapter's title itself,
       and a page written just before the slide that opens a chapter (the question that leads into it) belongs to neither — the
       name the deck carried so far was the chapter it closes. */
    var nextSlide = ctx.doc && ctx.doc.slides[idx + 1], nextSec = nextSlide && nextSlide.meta && nextSlide.meta.section;
    var turning = slide.nodes.some(function (n) { return n.type === 'block' && n.name === 'section'; }) || (!m.section && !!nextSec && nextSec !== ctx.section);
    var chrome = '<div class="slide-chrome"><div class="lockup"><svg><use href="#brand-mark"/></svg>' + esc(ctx.brand.name || '') + '</div>' +
      '<div class="chrome-meta">' + (ctx.layout === 'doc' ? inline(chapter).replace(/<[^>]*>/g, '') : esc(turning ? '' : ctx.section || '')) + '</div></div>';
    // Slide: the number in the corner. Memo, Doc and Story: page n / N — a page reads alone once printed or posted; Memo and Doc add the
    // document's title in the footer. Webpage: no tag, the sections are one page.
    var tag = ctx.layout === 'memo' || ctx.layout === 'doc' ? '<div class="slide-tag">' + pad2(idx + 1) + ' / ' + pad2(ctx.total) + '</div><div class="slide-foot">' + esc(ctx.title || '') + '</div>'
      : ctx.layout === 'story' ? '<div class="slide-tag">' + pad2(idx + 1) + ' / ' + pad2(ctx.total) + '</div>'
      : ctx.layout === 'webpage' ? ''
      : '<div class="slide-tag">' + pad2(idx + 1) + '</div>';
    if (hasBand(ctx)) tag += band(idx, ctx);
    var notes = m.notes ? ' data-notes="' + esc(inline(m.notes)) + '"' : '';

    var title = slide.nodes.find(function (n) { return n.type === 'title'; });
    var images = slide.nodes.filter(function (n) { return n.type === 'image'; });
    // in a doc nothing sits beside the page: a `.right` image or block is drawn where it is written, in the flow (engine.css)
    var flow = ctx.layout === 'doc';
    var right = flow ? null : images.find(function (n) { return has(n.attrs, 'right'); });
    var cover = flow ? null : images.find(function (n) { return has(n.attrs, 'cover'); });
    var ask = intent === 'ask' && !plainCover, askPic = ask && !flow && images[0]; // its picture fills the page, whatever it was marked
    if (askPic) { right = images[0]; cover = null; }
    var rightBlock = flow ? null : slide.nodes.find(function (n) { return n.type === 'block' && has(n.attrs, 'right') && BLOCKS[n.name] && !BLOCKS[n.name].full; });
    var classes = ['slide', 'slide--' + bg].concat(pageLayout(ctx));
    if (intent && !plainCover) classes.push('slide--' + intent, 'slide--intent');
    if (secTurn) {
      classes.push('brand-section', 'brand-section-' + secTurn, secPages[secTurn - 1].dark ? 'brand-section-dark' : 'brand-section-light');
      if (secPages[secTurn - 1].mark) classes.push('brand-section-mark');
    }
    if (endPage) classes.push('brand-end');
    // a short question is written larger still; one with a block or a text beside it gives them the room
    if (ask && slide.nodes.some(function (n) { return n.type === 'block' || n.type === 'prose'; })) classes.push('ask--beside');
    else if (ask && title && title.text.length <= 36) classes.push('ask--short');
    if (right) classes.push('slide--split');
    if (rightBlock) classes.push('slide--split-block');
    if (title && title.level === 1 && ctx.layout !== 'doc') classes.push('slide--cover'); // a long document's `#` is a chapter's title
    /* The charter's cover picture (`cover-image`, 2026-11-18): on the deck's first cover of a Slide, when that slide has no picture
       of its own — the build put it in the picture table under one reserved name, so the exports take it as any picture */
    var brandArt = ctx.layout === 'slide' && !ctx.coverArtDone && classes.indexOf('slide--cover') >= 0 && !images.length && !endPage && ctx.assets && ctx.assets[BRAND_COVER];
    if (brandArt) { ctx.coverArtDone = true; classes.push('brand-cover-image', 'brand-cover-image-' + ((ctx.brand || {})['cover-image-place'] === 'left' ? 'left' : 'right')); }
    if (isShot(slide, ctx.layout)) classes.push('slide--shot');

    /* A statement or a section fills the page alone. Under a title, it keeps its size and the title heads the page; beside
       a text or another block (1.37.1: Circuit's cover — a title, its lead, its cards and a closing quote), it is drawn
       small inside the page — the page never loses what was written on it to make room for one block (until 1.37.1 it
       did, silently), and the linter says so (`full-alone`). */
    var full = !memoFlow && slide.nodes.length === 1 && slide.nodes.find(function (n) { return n.type === 'block' && BLOCKS[n.name] && BLOCKS[n.name].full; });
    var crowded = memoFlow || slide.nodes.filter(function (n) { return n.type !== 'title'; }).length > 1; // in a memo nothing fills a page alone: the text goes on around it
    var inner;
    if (full) {
      inner = BLOCKS[full.name].render(full, ctx);
    } else {
      var head = '';
      var minutes = ask ? askMinutes(m.timer) : null; // drawn at its full time; a click or T starts it (james-jmd.js)
      if (m.eyebrow || title || minutes) {
        var h = title && title.level === 1 && ctx.layout !== 'doc' ? 'h1' : 'h2', hc = memoFlow ? 'slide-h2 doc-title ' + (idx === 0 && title && title.level === 1 ? 'memo-title' : 'memo-section') : ctx.layout === 'doc' ? 'slide-h2 doc-title' : title && title.level === 1 ? 'slide-h1' : 'slide-h2';
        var kicker = m.eyebrow ? '<div class="slide-eyebrow"' + src(metaLine(slide, 'eyebrow')) + '>' + inline(m.eyebrow) + '</div>' : '';
        if (minutes) kicker = '<div class="ask-bar">' + kicker + '<div class="ask-timer" role="timer" data-minutes="' + minutes + '">' + pad2(minutes) + ':00</div></div>';
        head = '<div class="slide-head">' + kicker +
          (title ? '<' + h + ' class="' + hc + '"' + (LONG ? ' id="' + LONG.anchor + '"' : '') + src(title.map[0]) + '>' + inline(title.text) + '</' + h + '>' : '') +
          '</div>';
      }
      if (memoFlow && idx === 0) { // the head of a memo: its title, then what the header says of it. A `#` on the first section is that title
        var own = title && title.level === 1, named = own ? '' : (ctx.memo.title ? '<div class="slide-head"><h1 class="slide-h2 doc-title memo-title">' + inline(ctx.memo.title) + '</h1></div>' : '');
        var memoSub = (ctx.memo.subtitle ? '<p class="memo-sub">' + inline(ctx.memo.subtitle) + '</p>' : '') + (ctx.memo.by ? '<p class="memo-by">' + ctx.memo.by + '</p>' : '');
        head = own ? head + memoSub : named + memoSub + head;
      }
      var body = slide.nodes.map(function (n) {
        if (n.type === 'title') return '';
        if (n.type === 'lead' && memoFlow && n.text.length > 200) return '<div class="prose prose--long"><p' + src(n.map[1] - n.map[0] === 1 ? n.map[0] : null) + '>' + inline(n.text) + '</p></div>'; // a memo keeps its source's sentences: a whole paragraph is read as one, not blown up
        if (n.type === 'lead') return '<p class="slide-lead"' + src(n.map[1] - n.map[0] === 1 ? n.map[0] : null) + '>' + inline(n.text) + '</p>';
        if (n.type === 'prose') return ctx.layout === 'doc' ? renderLongProse(n) : renderProse(n);
        if (n.type === 'image') {
          if (n === right || n === cover) return '';
          var fig = '<figure class="figure' + (has(n.attrs, 'wide') || (flow && has(n.attrs, 'cover')) ? ' figure--wide' : '') + (flow && has(n.attrs, 'right') ? ' figure--right' : '') + '">' + imgTag(n.src, n.alt, ctx) + (n.alt ? '<figcaption>' + inline(n.alt) + '</figcaption>' : '') + '</figure>';
          return flow && has(n.attrs, 'right') ? '<div class="prose prose--long">' + fig + '</div>' : fig; // the text that follows runs around it
        }
        if (n.type === 'block') {
          if (n === rightBlock) return '';
          if (BLOCKS[n.name]) return BLOCKS[n.name].render(n, ctx, !!BLOCKS[n.name].full && crowded); // in a doc's flow, a statement is a pull quote
          return '<div class="prose"><p><em>unknown block: ' + esc(n.name) + '</em></p></div>';
        }
        return '';
      }).join('');
      if (LONG) body += chapterNotesHtml(ctx.lang);
      if (LONG && String(m.columns) === '2') { // the title and the lead span the page; the rest goes in the columns
        var lead = slide.nodes.filter(function (n) { return n.type === 'lead'; }).map(function (n) { return '<p class="slide-lead"' + src(n.map[1] - n.map[0] === 1 ? n.map[0] : null) + '>' + inline(n.text) + '</p>'; }).join('');
        body = lead + '<div class="doc-cols">' + (lead ? body.replace(lead, '') : body) + '</div>';
      }
      if (opener) { // the lead and a `.cover` picture open the chapter on its own page; the body starts on the next
        var openWith = slide.nodes.filter(function (n) { return n.type === 'lead' || (n.type === 'image' && has(n.attrs, 'cover')); });
        var openHtml = openWith.map(function (n) { return n.type === 'lead' ? '<p class="slide-lead"' + src(n.map[1] - n.map[0] === 1 ? n.map[0] : null) + '>' + inline(n.text) + '</p>' : '<figure class="figure figure--wide">' + imgTag(n.src, n.alt, ctx) + '</figure>'; }).join('');
        openWith.forEach(function (n) { var one = n.type === 'lead' ? '<p class="slide-lead"' + src(n.map[1] - n.map[0] === 1 ? n.map[0] : null) + '>' + inline(n.text) + '</p>' : '<figure class="figure figure--wide">' + imgTag(n.src, n.alt, ctx) + (n.alt ? '<figcaption>' + inline(n.alt) + '</figcaption>' : '') + '</figure>'; body = body.replace(one, ''); });
        opener = { head: head + openHtml, intent: opener };
        head = '';
      }
      inner = '<div class="body-pad">' + head + body + '</div>';
      if (right) inner += '<div class="split-media">' + imgTag(right.src, right.alt, ctx) + '</div>';
      if (rightBlock) inner += '<div class="split-block">' + BLOCKS[rightBlock.name].render(rightBlock, ctx) + '</div>';
      if (ask && m.answers) inner += '<p class="ask-answers"><b>' + (/^fr/i.test(ctx.lang || '') ? 'Réponses' : 'Answers') + ' →</b> <span' + src(metaLine(slide, 'answers')) + '>' + inline(m.answers) + '</span></p>';
      if (cover) inner += '<div class="cover-art">' + imgTag(cover.src, cover.alt, ctx) + '</div>';
    }
    if (brandArt) inner += '<div class="brand-cover-art">' + imgTag(BRAND_COVER, '', ctx) + '</div>';
    if (endPage) inner = '<div class="end-mark" aria-hidden="true"><svg><use href="#brand-mark"/></svg></div>' + inner + ((ctx.brand || {})['end-text'] ? '<p class="end-text">' + esc(String(ctx.brand['end-text']).slice(0, 200)) + '</p>' : '');
    // the watermark: a brand feature, never on a slide that has its own decoration. With `mark` it is the deck's glyph — one shape
    // for the whole deck, posed by the intent (engine.css), carried from slide to slide by the presenter; `celebrate` multiplies it
    var wm = ctx.brand.watermark || 'mark', decorated = full || right || cover || brandArt || endPage;
    if (ask && !full) { wm = 'mark'; decorated = false; } // the « ? » is the slide's form, whatever the brand's watermark, and over its picture too
    var glyph = '<use href="#' + (+ctx.brand.glyphs ? 'brand-glyph-1' : 'brand-mark') + '"/>';
    var watermark = wm === 'none' || decorated ? ''
      : '<div class="wm wm--' + esc(wm) + ' wm--' + (idx % 2 ? 'b' : 'a') + '" aria-hidden="true">' + (wm === 'mark' ? '<svg class="wm-g">' + glyph + '</svg>' + (intent === 'celebrate' ? new Array(7).join('<svg class="wm-bit">' + glyph + '</svg>') : '') : '') + (ask ? ASK_HOOK : '') + '</div>';
    // the brand's own elements (decor:, 1.49.0): data the build validated, posed behind everything like the watermark, never on a
    // slide whose photo is its cover. A memo, a long document and a web page are one flow: their corners and page-sized drawings
    // go on the first page only (paginate() keeps the edges on the sheets it adds); the pages a charter names are cover, dark, light
    var opening = classes.indexOf('slide--cover') >= 0, section = !!(full && full.name === 'section');
    var decor = cover || askPic ? '' : decorLayer(ctx, bg, intent, idx, opening || intent === 'hook' || intent === 'celebrate' || section, { opening: opening, section: section });
    // under a cover photo the foot of the slide is the photo: the credit sits on it, in a dark chip, rather than over it in grey
    var credit = ctx.slideCredits.length ? '<div class="img-credit' + (cover ? ' img-credit--cover' : '') + '">' + esc(ctx.slideCredits.join(' · ')) + '</div>' : '';
    var page = decor + watermark + chrome + inner + tag + credit;
    if (ctx.layout === 'doc') {
      page = '<div class="sheet' + (memoFlow ? ' sheet--memo' : '') + '">' + page + '</div>'; // paginate() adds the sheets the chapter needs
      if (opener) page = '<div class="sheet sheet--opener slide--' + INTENT_BG[opener.intent] + ' slide--' + opener.intent + ' slide--intent" data-intent="' + opener.intent + '">' +
        '<div class="wm wm--' + esc(wm === 'none' ? 'none' : wm) + ' wm--a" aria-hidden="true">' + (wm === 'mark' ? '<svg class="wm-g">' + glyph + '</svg>' : '') + '</div>' + chrome +
        '<div class="body-pad">' + opener.head + '</div>' + tag + '</div>' + page;
      ctx.chapters.push({ id: LONG.anchor, text: title ? title.text : chapter, heads: LONG.heads });
      ctx.chapterTitle = chapter;
      LONG = null;
    }
    return '<section class="' + classes.join(' ') + '"' + notes + (intent ? ' data-intent="' + intent + '"' : '') + ' data-start="' + slide.map[0] + '">' + page + '</section>';
  }

  /* The page layout a charter decides once for every page (#73, the brand's `align`, `footer-band`, `cover-logo`, `table-head`,
     `chrome-label`): never in the .jmd, so every deck in that brand wears it without the writer doing anything. Each one is a
     class on the page that engine.css turns into form; a brand that says none of them gets the very same page as before.
     The footer band is a Slide's and a Story's: a Memo and a Doc have their own footer, a webpage has no pages. */
  function pageLayout(ctx) {
    var b = ctx.brand || {}, out = [];
    if (b.align === 'left') out.push('brand-align-left');
    if (b.align === 'right') out.push('brand-align-right');
    // where the logo sits (2026-11-17): on the right, the chapter's name then on the left; inset at the charter's own distance
    if (b['logo-place'] === 'right') out.push('brand-logo-right');
    if (ctx.layout === 'slide' && b['logo-inset'] !== undefined && b['logo-inset'] !== '') out.push('brand-logo-inset');
    // the cover's logo in a bottom corner (iteration 3: VYV3's, large, inside the cover's flower), at its own distance from the corner
    if (ctx.layout === 'slide' && (b['cover-logo-place'] === 'bottom-left' || b['cover-logo-place'] === 'bottom-right')) out.push('brand-cover-logo-bottom', 'brand-cover-logo-' + (b['cover-logo-place'] === 'bottom-left' ? 'bl' : 'br'));
    if (hasBand(ctx)) out.push('brand-band');
    // …a band of colour rather than a rule (2026-11-19, SFIL): on the ordinary pages; a cover, a chapter page and the end page keep none
    if (hasBand(ctx) && b['footer-band'] === 'fill') out.push('brand-band-fill');
    // the logo at the foot, bottom left, none at the top (2026-11-19, SFIL) — a Slide's pages; the cover keeps its own
    if (ctx.layout === 'slide' && b['logo-place'] === 'foot') out.push('brand-logo-foot');
    if (b['cover-logo'] === 'large') out.push('brand-logo-large');
    // the logo at the height the charter draws it (2026-11-16), a share of a Slide's page: the build sets the size, the page says it
    if (ctx.layout === 'slide' && isSize(b['logo-size']) && b['logo-place'] !== 'foot') out.push('brand-logo-sized'); // at the foot, engine.css sizes it there
    if (ctx.layout === 'slide' && isSize(b['cover-logo-size'])) out.push('brand-cover-logo-sized');
    if (b['table-head'] === 'light') out.push('brand-thead-light');
    if (b['chrome-label'] === 'body') out.push('brand-label-body');
    // what a charter decides of its titles (2026-11-12): their own colour on the light pages (the build sets it only when it reads),
    // the cover's title in capitals
    if (b['title-color']) out.push('brand-title');
    if (b['cover-case'] === 'upper') out.push('brand-cover-upper');
    if (b['section-number'] === 'large') out.push('brand-secnum-large');
    if (b['title-mark'] === 'rule') out.push('brand-title-rule'); // a rule beside every title (2026-11-30, GPSA)
    if (b['section-mark'] === 'arrow') out.push('brand-secmark-arrow'); // the chapter's mark drawn as the charter's arrow (2026-11-19, SFIL)
    return out;
  }
  /* The chapter pages of a brand as the page knows them: the build hands [{ dark, mark }] (the colours are custom properties); a
     brand given whole to render() (a test, the linter) still says `#page/#words/#mark` strings, read here by the same shape */
  function sectionPagesOf(b) {
    var v = (b || {})['section-pages'];
    if (!v) return [];
    var list = Array.isArray(v) ? v : String(v).replace(/^\[|\]$/g, '').split(/[\s,]+/).filter(Boolean).map(function (x) { return x.replace(/^["']|["']$/g, ''); });
    return list.slice(0, 6).map(function (p) {
      if (p && typeof p === 'object') return { dark: !!p.dark, mark: !!p.mark };
      var c = String(p).split('/');
      return /^#[0-9a-f]{6}$/i.test(c[0]) ? { dark: !isLight(c[0]), mark: !!c[2] } : null;
    }).filter(Boolean);
  }
  function isSize(v) { var m = /^\s*(\d{1,2}(?:\.\d)?)\s*%?\s*$/.exec(String(v == null ? '' : v)); return !!m && +m[1] >= 3 && +m[1] <= 60; }
  function hasBand(ctx) { var f = (ctx.brand || {})['footer-band']; return (f === 'line' || f === 'fill') && (ctx.layout === 'slide' || ctx.layout === 'story'); }
  /* A thin rule at the foot of the page: the brand's `footer:` on the left (the organisation's full name), the deck's `date:`
     and the page number on the right, in the body font. The number is marked so that the PowerPoint export writes it as the
     slide-number field of the layout the band becomes there (lib/pptx.mjs). */
  function band(idx, ctx) {
    var right = (ctx.date ? '<span class="band-date">' + esc(ctx.date) + '</span><span class="band-sep" aria-hidden="true"> · </span>' : '') + '<span class="band-n" data-px-field="slidenum">' + (idx + 1) + '</span>';
    return '<div class="slide-band"><span class="band-l">' + esc(ctx.brand.footer || '') + '</span><span class="band-r">' + right + '</span></div>';
  }

  /* A page of its own in a long document (`page: yes`): a memo page set in the flow — any of the intents, its `bg:`, one
     sheet, laid out as the memo lays out a page and never cut; a key figure, a quote, a decision, a call to act between two
     stretches of reading. It opens no chapter: it is not in the contents, its running head is the chapter it sits in. */
  function isPage(m) { return m.page != null && !/^(no|false|0)$/i.test(String(m.page)); }
  /* A screen to show (2026-11-02, Pascal's screenshots): a title, at most a lead, and one `.wide` image — nothing else on the page.
     The image takes the height left and is shown whole, never cropped: a screenshot is read, its top and its foot matter.
     Beside anything else `.wide` stays a band, cropped to its height, and the linter says so (`wide-crop`). Not in a doc
     (its pages are laid out by the flow) nor in a webpage (no page height). */
  function isShot(slide, lay) {
    if (lay === 'doc' || lay === 'webpage') return false;
    var rest = slide.nodes.filter(function (n) { return n.type !== 'title' && n.type !== 'lead'; });
    return rest.length === 1 && rest[0].type === 'image' && has(rest[0].attrs, 'wide') && !has(rest[0].attrs, 'right') && !has(rest[0].attrs, 'cover');
  }
  function renderDocPage(slide, idx, ctx) {
    var c = {}; for (var k in ctx) c[k] = ctx[k];
    c.layout = 'memo'; c.section = ctx.chapterTitle || '';
    var html = renderSlide(slide, idx, c), m = /^<section class="slide ([^"]*)"([^>]*)>([\s\S]*)<\/section>$/.exec(html);
    return '<section class="' + ['slide', 'slide--page'].join(' ') + '"' + m[2] + '><div class="sheet sheet--page ' + m[1] + '">' + m[3] + '</div></section>';
  }

  var DECOR_PLACES = ['corner-tl', 'corner-tr', 'corner-bl', 'corner-br', 'edge-top', 'edge-bottom', 'edge-left', 'edge-right', 'full'];
  var DECOR_TINTS = ['primary', 'accent', 'highlight', 'secondary', 'ink', 'lavender', 'wash', 'butter', 'card', 'white', 'chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5', 'chart-6'];
  var DARK_BGS = { indigo: 1, accent: 1, sky: 1 };
  // `opening` is the deck's first cover alone, `section` a chapter page alone (2026-11-17, a charter read from a PowerPoint: its
  // cover and its chapter pages each wear a drawing of their own, which `cover` — both at once — cannot say)
  function decorLayer(ctx, bg, intent, idx, isCover, kind) {
    kind = kind || {};
    var flow = ctx.layout === 'memo' || ctx.layout === 'doc' || ctx.layout === 'webpage';
    var html = (ctx.brand.decorItems || []).filter(function (d) {
      if (!d || DECOR_PLACES.indexOf(d.place) < 0 || DECOR_TINTS.indexOf(d.tint) < 0 || !/^[a-z][a-z0-9-]{0,23}$/.test(d.name)) return false;
      if ((d.layouts || []).indexOf(ctx.layout) < 0) return false;
      if (flow && idx > 0 && !/^edge-/.test(d.place)) return false;
      var is = function (o) { return o === 'all' || (o === 'dark' && DARK_BGS[bg]) || (o === 'light' && !DARK_BGS[bg]) || (o === 'cover' && isCover) || (o === 'opening' && kind.opening) || (o === 'section' && kind.section) || o === intent; };
      if (!(d.on || ['all']).some(is) || (d.off || []).some(is)) return false;
      // turn n/m: the pages this element would go on are counted in the deck's order, and it takes the n-th of every m (2026-11-17)
      if (d.turn && d.turn.length === 2) { var seen = ctx.decorSeen || (ctx.decorSeen = {}); seen[d.name] = (seen[d.name] || 0) + 1; return (seen[d.name] - 1) % d.turn[1] === d.turn[0] - 1; }
      return true;
    }).map(function (d) {
      var size = Math.max(1, Math.min(100, +d.size || 0)), op = Math.max(0.05, Math.min(1, +d.opacity || 1));
      return '<svg class="decor decor--' + d.place + ' decor-tint--' + d.tint + '" style="--ds:' + size + ';opacity:' + op + '" aria-hidden="true"><use href="#brand-decor-' + d.name + '" width="100%" height="100%"/></svg>';
    }).join('');
    return html ? '<div class="decor-layer" aria-hidden="true">' + html + '</div>' : '';
  }
  // `decor: none` in the header takes the brand's elements off this deck — the watermark included, which is one of them (1.49.0)
  function withDeckDecor(brand, d) {
    if (d !== 'none') return brand;
    var b = {}; for (var k in brand) b[k] = brand[k];
    b.decorItems = []; b.watermark = 'none';
    return b;
  }
  // `watermark:` in the header overrules the brand's, for this deck only (R3, 2026-10-20: the agent could not take the shape off a
  // deck shared outside). `mark` on a PNG logo is `circles`, as the brand's own would be (1.31.0): a picture is not a shape
  var WATERMARKS = ['mark', 'circles', 'none'];
  function withWatermark(brand, wm) {
    if (WATERMARKS.indexOf(wm) < 0) return brand;
    var b = {}; for (var k in brand) b[k] = brand[k];
    b.watermark = wm === 'mark' && b['logo-kind'] === 'raster' ? 'circles' : wm;
    return b;
  }
  function render(doc, ctx) {
    ctx_lines_cache = doc.lines || null;
    var c = { doc: doc, here: -1, brand: withWatermark(withDeckDecor((ctx && ctx.brand) || {}, doc.meta.decor), doc.meta.decor === 'none' ? null : doc.meta.watermark), assets: (ctx && ctx.assets) || {}, credits: (ctx && ctx.credits) || {}, section: doc.meta.section || '', sectionCount: 0, layout: layout(doc), total: doc.slides.length, title: doc.meta.title || '', date: doc.meta.date ? String(doc.meta.date) : '', lang: doc.meta.lang || '', chapters: [] };
    c.decorSeen = {}; // the decor elements that take turns count their pages from the deck's first one, at every render
    c.secPage = 0; c.coverArtDone = false; // the chapter pages take the charter's in turn, and its cover picture goes on the first cover, at every render
    if (memoFlows(doc)) { c.memoFlow = true; c.memo = { title: doc.meta.title || '', subtitle: doc.meta.subtitle || '', by: [doc.meta.author, doc.meta.date].filter(Boolean).map(function (x) { return inline(x); }).join(' · ') }; }
    var html = doc.slides.map(function (s, i) { return renderSlide(s, i, c); });
    if (c.layout === 'doc' && !c.memoFlow && html.length) html[0] = html[0].replace(/^(<section[^>]*>)/, function (open) { return open + frontMatter(doc, c); });
    return html.join('\n');
  }

  /* The front of a long document (spec/doc.md, step 2), drawn from its header — no new syntax for what the header already
     says: a cover (`title`, `subtitle`, `author`, `date`), then the contents, its chapters and their `##`, the page numbers
     written by paginate() once it knows where each one landed. Both sit inside the first chapter's section, as sheets before
     its own: the chapters stay the document's slides one for one (the linter, the editor, the versions count them).
     `cover: none` and `contents: none` leave them out; a document of one chapter has no contents. */
  var FRONT_WORDS = { fr: { contents: 'Sommaire' }, en: { contents: 'Contents' } };
  function frontMatter(doc, c) {
    var m = doc.meta, words = FRONT_WORDS[(c.lang || '').slice(0, 2).toLowerCase()] || FRONT_WORDS.en, out = '';
    var lockup = '<div class="slide-chrome"><div class="lockup"><svg><use href="#brand-mark"/></svg>' + esc(c.brand.name || '') + '</div><div class="chrome-meta"></div></div>';
    if (String(m.cover || '').toLowerCase() !== 'none' && m.title) {
      var by = [m.author, m.date].filter(Boolean).map(function (x) { return inline(x); }).join(' · ');
      out += '<div class="sheet sheet--front sheet--cover">' + lockup + '<div class="cover-pad">' +
        '<h1 class="doc-cover-title">' + inline(m.title) + '</h1>' + (m.subtitle ? '<p class="doc-cover-sub">' + inline(m.subtitle) + '</p>' : '') +
        (by ? '<p class="doc-cover-by">' + by + '</p>' : '') + '</div>' +
        '<div class="wm wm--mark wm--a" aria-hidden="true"><svg class="wm-g"><use href="#' + (+c.brand.glyphs ? 'brand-glyph-1' : 'brand-mark') + '"/></svg></div></div>';
    }
    if (String(m.contents || '').toLowerCase() !== 'none' && c.chapters.length > 1) {
      var line = function (cls, id, k, text) { return '<p class="' + cls + '"><a href="#' + id + '">' + (k ? '<span class="toc-k">' + k + '</span>' : '') + '<span class="toc-t">' + inline(text).replace(/<sup class="fn">.*?<\/sup>/g, '') + '</span><span class="toc-n" data-for="' + id + '"></span></a></p>'; };
      var rows = c.chapters.map(function (ch, i) { return line('toc-ch', ch.id, pad2(i + 1), ch.text) + ch.heads.map(function (h) { return line('toc-sec', h.id, '', h.text); }).join(''); }).join('');
      out += '<div class="sheet sheet--front sheet--toc">' + lockup.replace('<div class="chrome-meta"></div>', '<div class="chrome-meta">' + esc(words.contents) + '</div>') +
        '<div class="body-pad"><div class="slide-head"><h2 class="slide-h2 doc-title">' + esc(words.contents) + '</h2></div><div class="prose prose--long toc">' + rows + '</div></div>' +
        '<div class="slide-tag"></div><div class="slide-foot">' + esc(c.title || '') + '</div></div>';
    }
    return out;
  }

  /* ───────────────────────── assets ───────────────────────── */
  // every file a deck references: images alone on a line, logos
  function assets(doc) {
    var out = [];
    doc.slides.forEach(function (s, i) {
      s.nodes.forEach(function (n) {
        if (n.type === 'image') out.push({ slide: i + 1, src: n.src, line: n.map[0] });
        if (n.type === 'block' && n.name === 'logos') n.lines.forEach(function (l, k) {
          var m = /^\s*[-*]\s+!\[[^\]]*\]\(([^)\s]+)\)/.exec(l); if (m) out.push({ slide: i + 1, src: m[1], line: n.map[0] + 1 + k });
        });
      });
    });
    return out;
  }

  /* ───────────────────────── linter ───────────────────────── */
  var BGS = ['white', 'indigo', 'accent', 'sky', 'lavender', 'wash', 'butter'];
  // intents (spec/intents.md): what the slide is for; the theme turns it into form. No intent = the neutral form (bg: applies).
  var INTENTS = ['hook', 'problem', 'reveal', 'prove', 'explain', 'decide', 'recap', 'celebrate', 'fun', 'ask', 'act'];
  var BRAND_COVER = 'jmd:brand-cover'; // the charter's cover picture in the picture table (tools/build.mjs)
  var INTENT_BG = { hook: 'accent', problem: 'indigo', reveal: 'white', prove: 'wash', explain: 'white', decide: 'lavender', recap: 'butter', celebrate: 'accent', fun: 'highlight', ask: 'indigo', act: 'indigo' };
  var INTENT_ABOUT = { hook: 'catch attention, give the vision', problem: 'show what is wrong', reveal: 'the key idea, one hero', prove: 'the evidence, dense and equal', explain: 'how it works, step by step', decide: 'the options and the decision', recap: 'three things to remember', celebrate: 'congratulate, thank, a milestone', fun: 'make people laugh', ask: 'put a question to the room', act: 'who does what, when' };

  /* ───────────────────────── shapes: what one can type ─────────────────────────
     One line of help and a minimal valid snippet per shape — the editor's palette and contextual hint read this table. */
  var SHAPES = [
    { name: 'metrics', hint: '- value | label | comment · 4 max · {.hero} on the one that matters', snippet: '::: metrics\n- 42 % | label | One line of context.\n- 3× | label | One line of context.\n:::' },
    { name: 'timeline', hint: '- date — title | text, or ### date — title + bullets (phases) · 6 max · {.now} {.next} on an item · {.chevrons} on the block', snippet: '::: timeline\n- 2024 — Step one | What happened.\n- 2025 — Step two | What happened. {.now}\n:::' },
    { name: 'cards', hint: '- title | text, or ### Title + bullets · 5 max (3 with a lead, ≤ 3 short bullets each) · {.numbered} {.plain} {.right} on the block · {.wide} on a card', snippet: '::: cards\n- Title | One line of text.\n- Title | One line of text.\n- Title | One line of text.\n:::' },
    { name: 'compare', hint: '### Left + bullets, ### Right + bullets · 2 columns, ≤ 4 one-line bullets each · {.light}', snippet: '::: compare\n### Before\n- One point.\n- Another.\n\n### After\n- One point.\n- Another.\n:::' },
    { name: 'statement', hint: 'one sentence, alone on the slide · optional — attribution line', snippet: '::: statement\nOne sentence that carries the slide.\n— Who said it\n:::' },
    { name: 'agenda', hint: 'empty: the contents built from the deck (its ::: section dividers or section: labels, the slide titles under them) · or - Part | sub-part ; sub-part · {.parts} parts only · {.hero} on a part', snippet: '::: agenda\n:::' },
    { name: 'section', hint: 'a divider: the part title · {.numbered}', snippet: '::: section\nPart title\n:::' },
    { name: 'pills', hint: '- word · 8 max', snippet: '::: pills\n- One\n- Two\n- Three\n:::' },
    { name: 'logos', hint: '- ![Name](file) · 40 max', snippet: '::: logos\n- ![Acme](assets/logo-acme.svg)\n- ![Globex](assets/logo-globex.svg)\n:::' },
    { name: 'table', hint: '| a | b | rows · the row above |---|---| is the header · |--:| aligns right · 12 rows, 6 columns · 13–24 rows of ≤ 3 columns fold in two · {.split} · {.hero} on a row', snippet: '::: table\n| Offer | Users | Price |\n|---|---|---|\n| Starter | 10 | 5 € |\n| Pro | 100 | 9 € | {.hero}\n:::' },
    { name: 'chart', hint: '- label | value · {.bar} {.hbar} {.line} {.pie} {.podium} on the block · unit: € · series: A | B for two columns of values · {.stacked} piles them in one bar · {.podium}: a ranking in order, the first three on steps · {.hero} on an item', snippet: '::: chart {.bar}\nunit: k€\n- Q1 | 120\n- Q2 | 180\n- Q3 | 240 {.hero}\n:::' },
    { name: 'kpi', hint: '### title, then the figure: value | label | delta · ≤ 3 - details · one visual line: stack: cells: dots: bars: hbars: funnel: trend: with label = value | … · unit: target: series: · > message · {.ok} {.warn} {.error} on the title for its status · 4 max', snippet: '::: kpi\n### Engagement\n4,3 / 5 | satisfaction\n- 28 answers out of 68\nstack: Rated 5 = 12 | Rated 4 = 12 | Rated 3 = 4\n> Expectations: shared rituals.\n\n### Pipeline\n179 k€ | in October\nbars: J = 902 | F = 361 | M = 437 | A = 179 {.partial}\nunit: k€\ntarget: 400–550\n> Steady leads, smaller deals.\n:::' },
    { name: 'diagram', hint: 'Mermaid: flowchart LR or TD, then A[Step] --> B{Choice} lines · -->|label| · -.-> dotted · A[Text]{.hero} · or a list with a form: {.tree} (indent) {.cycle} {.radial} {.pyramid} {.funnel} {.steps} {.venn} {.target} {.matrix} · center: x: y:', snippet: '::: diagram\nflowchart LR\n  A[Request] --> B{Approved?}\n  B -->|Yes| C[Publish]{.hero}\n  B -->|No| D[Revise]\n  D -.-> A\n:::' },
    { name: 'image', hint: '![alt](file){.right} beside the text · {.cover} decoration · {.wide} alone under the title: a screen, whole', snippet: '![](assets/image.png){.right}' },
    { name: 'link', hint: '[Label →](url){.cta} a button · [text](url) inline', snippet: '[Learn more →](https://example.com){.cta}' }
  ];
  var CONTEXT_HINTS = {
    frontmatter: 'intent: ' + INTENTS.join(' · ') + '  ·  bg: ' + BGS.join(' · ') + ' (neutral form only — not with an intent)  ·  section: (sticky)  ·  eyebrow:  ·  notes:  ·  with intent: ask, timer: (minutes) · answers: (where to answer) · bg: highlight',
    title: '## slide title, one line · # cover title',
    blank: '::: name opens a block · ![](file){.right} an image · [text](url){.cta} a button · - bullet',
    text: 'lead paragraph · **bold** · [text](url) · keep it to two lines',
    item: '- item · a | b | c for columns · {.mod} at the end'
  };
  // ctx.assets: what is resolvable (Node: files on disk; browser: what is embedded). Missing → error (Node) or warning (browser).
  function lint(doc, ctx) {
    var out = [];
    function err(slide, block, rule, msg, form) { var f = { level: 'error', slide: slide, block: block, rule: rule, message: msg }; if (form) f.form = form; out.push(f); } // form: which shape of the rule this was, a word of ours, never the author's text (the journal counts it)
    function warn(slide, block, rule, msg) { out.push({ level: 'warning', slide: slide, block: block, rule: rule, message: msg }); }
    function info(slide, block, rule, msg) { out.push({ level: 'info', slide: slide, block: block, rule: rule, message: msg }); } // advice, never counted

    var fv = /^jmd\/(\d+)$/.exec(doc.meta.format || '');
    if (!fv) err(0, null, 'format', 'missing or invalid `format: jmd/' + FORMAT_MAX + '` header');
    else if (+fv[1] > FORMAT_MAX) err(0, null, 'format', 'format jmd/' + fv[1] + ': this runtime reads up to jmd/' + FORMAT_MAX);
    (doc.upgraded || []).forEach(function (m) { info(0, null, 'format', 'format jmd/' + fv[1] + ': ' + m + ' — write `format: jmd/' + FORMAT_MAX + '` and the word of today to change it'); });
    if (doc.meta.pages && String(doc.meta.pages).toLowerCase() !== 'fixed') err(0, null, 'pages', '`pages: ' + doc.meta.pages + '`: the one value is `fixed`, one A4 page per `---` on a memo; a memo without it flows');
    if (doc.meta.layout && !PAGES[doc.meta.layout]) err(0, null, 'layout', 'unknown layout `' + doc.meta.layout + '`: ' + LAYOUTS.join(', ') + ' (no layout = slide)');
    else if (!doc.meta.layout && fv) info(0, null, 'layout', 'no `layout:` in the header — write `layout: slide`: one word the user changes to make it a doc, a story or a webpage');
    if (doc.meta.decor && doc.meta.decor !== 'none') err(0, null, 'decor', 'unknown decor `' + doc.meta.decor + '` in the header: `decor: none` takes the brand\'s elements off this deck; left out, the brand decides (its elements are set in the brand, not in the deck)');
    if (doc.meta.watermark && WATERMARKS.indexOf(doc.meta.watermark) < 0) err(0, null, 'watermark', 'unknown watermark `' + doc.meta.watermark + '`: ' + WATERMARKS.join(', ') + ' (no watermark: = the brand\'s)');

    var run = 0, prevBg = null;
    doc.slides.forEach(function (s, i) {
      var n = i + 1, m = s.meta;
      if (m.bg && BGS.indexOf(m.bg) < 0 && !(m.intent === 'ask' && m.bg === 'highlight')) err(n, null, 'bg', 'unknown background `' + m.bg + '`: ' + BGS.join(', '));
      if (m.intent && INTENTS.indexOf(m.intent) < 0) err(n, null, 'intent', 'unknown intent `' + m.intent + '`: ' + INTENTS.join(', '));
      if (m.intent && m.bg && INTENTS.indexOf(m.intent) >= 0 && !(m.intent === 'ask' && m.bg === 'highlight')) info(n, null, 'intent-bg', 'the intent sets the background; `bg: ' + m.bg + '` is ignored');
      var bg = m.intent && INTENT_BG[m.intent] ? intentBg(m) : (m.bg || 'white');
      run = bg === prevBg ? run + 1 : 1; prevBg = bg;
      if (bg !== 'white' && run === 3) warn(n, null, 'same-bg', 'three consecutive slides on the ' + bg + ' background');
      if (!m.notes) info(n, null, 'no-notes', 'no speaker notes');

      var title = s.nodes.find(function (x) { return x.type === 'title'; });
      var blocks = s.nodes.filter(function (x) { return x.type === 'block'; });
      var exempt = blocks.some(function (b) { return b.name === 'statement' || b.name === 'quote' || b.name === 'section'; });
      if (!title && !exempt) err(n, null, 'no-title', 'slide without a title (except statement, quote, section)');
      var fullHere = blocks.find(function (b) { return BLOCKS[b.name] && BLOCKS[b.name].full; });
      // in a doc a chapter is running text: a statement there is a pull quote, drawn in the flow on purpose
      if (fullHere && layout(doc) !== 'doc' && s.nodes.filter(function (x) { return x.type !== 'title'; }).length > 1) warn(n, fullHere.name, 'full-alone', '`::: ' + fullHere.name + '` fills a page alone, or under its title; beside a text or another block it is drawn small inside the page — to give it the whole page, put it on a page of its own after a `---`');
      if (memoFlows(doc) && !isPage(m) && m.intent && INTENTS.indexOf(m.intent) >= 0 && DOC_INTENTS.indexOf(m.intent) < 0) warn(n, null, 'memo-intent', '`intent: ' + m.intent + '`: a memo has no opening page, this intent is not drawn — leave it out, or set `page: yes` to give this section a page of its own');
      if (doc.meta.layout === 'memo' && !memoFlows(doc) && ['accent', 'indigo'].indexOf(m.intent ? INTENT_BG[m.intent] : m.bg) >= 0 && s.nodes.some(function (x) { return x.type === 'prose' || (x.type === 'block' && ['metrics', 'statement', 'section'].indexOf(x.name) < 0); })) warn(n, null, 'memo-dark', 'a colored background on a page of small text is hard to read on paper: keep it for a page of large words (a title, a figure, a sentence), leave the others white');
      if (layout(doc) === 'doc' && !isPage(m) && m.bg && m.bg !== 'white') warn(n, null, 'doc-bg', memoFlows(doc) ? '`bg: ' + m.bg + '` on a section is not drawn: a memo\'s pages are white — a colored page is a page of its own (`page: yes`)' : '`bg: ' + m.bg + '` on a chapter is not drawn: its reading pages are white — a colored page is a page of its own (`page: yes`), or the opening page a dark intent gives the chapter');
      if (layout(doc) === 'doc' && m.columns != null && ['1', '2'].indexOf(String(m.columns)) < 0) err(n, null, 'columns', '`columns: ' + m.columns + '`: a chapter has 1 or 2 columns');
      if (layout(doc) === 'doc') { // notes: a call with no text is an error, a text never called a warning
        var defs = chapterNotes(s), called = {};
        s.nodes.forEach(function (x) {
          (x.lines || [x.text || '']).forEach(function (l) {
            if (NOTE_DEF.test(l)) return;
            (String(l).match(/\[\^[\w-]+\]/g) || []).forEach(function (c) { var id = c.slice(2, -1).toLowerCase(); called[id] = 1; if (!defs[id]) err(n, x.name || null, 'note-missing', 'note `[^' + id + ']` is called but never given: write `[^' + id + ']: its text` on a line of its own in this chapter'); });
          });
        });
        Object.keys(defs).forEach(function (id) { if (!called[id]) warn(n, null, 'note-unused', 'note `[^' + id + ']` is given but never called: put `[^' + id + ']` where it belongs in the text, or remove it'); });
      }
      if (m.intent === 'ask') { // a question to the room is one question, and nothing beside it
        var q = title ? title.text.replace(/[*_`]/g, '').trim() : '';
        if (!/[?？؟]$/.test(q)) warn(n, null, 'ask-question', '`intent: ask` puts one question to the room: the title is that question and ends with `?`');
        else if (/[.!?…？؟]["»”’)]*\s+\S/.test(q.replace(/\s+[?？؟]$/, ''))) warn(n, null, 'ask-question', '`intent: ask` puts one question to the room: the title holds more than one sentence, keep the question and move the rest to the lead or the notes');
        if (blocks.length) warn(n, blocks[0].name, 'ask-alone', '`intent: ask`: the question stands alone; put `::: ' + blocks[0].name + '` on the slide before or after it');
        if (m.timer != null && askMinutes(m.timer) == null) warn(n, null, 'ask-timer', '`timer: ' + cut(String(m.timer), 20) + '` is not drawn: whole minutes, 1 to 120 (`timer: 10`)');
      } else ['timer', 'answers'].forEach(function (k) { if (m[k] != null) info(n, null, 'ask-only', '`' + k + ':` is drawn on a slide with `intent: ask` only'); });
      if (title && title.text.length > 60) warn(n, null, 'title-length', 'title is ' + title.text.length + ' characters, 60 recommended');
      var lead = s.nodes.find(function (x) { return x.type === 'lead'; });
      if (lead && lead.text.length > 200 && !memoFlows(doc)) warn(n, null, 'lead-length', 'lead is ' + lead.text.length + ' characters, 200 recommended');
      var rights = s.nodes.filter(function (x) { return x.type === 'image' && has(x.attrs, 'right'); });
      if (rights.length > 1) err(n, null, 'one-right-image', 'only one image can sit on the right of a slide');
      if (['doc', 'webpage'].indexOf(layout(doc)) < 0 && !isShot(s, layout(doc)) && s.nodes.some(function (x) { return x.type === 'image' && has(x.attrs, 'wide'); }))
        warn(n, null, 'wide-crop', 'a `{.wide}` image beside other content is a band, cropped to its height — to show a screen whole, give it a slide of its own: a title, at most a lead, and the image');

      // HTML in a text is shown as text — the format has no raw HTML (spec/security.md §1). Said once per slide, so `<b>` is not mistaken for formatting.
      var markup = null;
      [title && title.text, lead && lead.text, m.notes].concat(s.nodes.filter(function (x) { return x.type === 'prose' || x.type === 'block'; }).flatMap(function (x) { return x.name === 'diagram' ? x.lines.map(function (l) { return l.replace(/<br\s*\/?>/gi, ' '); }) : x.lines; }))
        .some(function (t) { var mm = t && /<\/?[a-zA-Z][^>]*>/.exec(t); if (mm) markup = mm[0]; return !!mm; });
      if (markup) info(n, null, 'literal-markup', 'the text contains HTML (`' + markup.slice(0, 20) + '`): it is shown as-is, the format has no raw HTML — use **bold**, *italic*, a new line');

      // An image inside a text — a card title, a bullet, a cell — is neither drawn nor printed (inline drops it): an image
      // stands alone on its line. Seen in the field (2026-10-12): an icon put in each card title to replace the theme's
      // marker, printed as `![](img:…)` on the slide; the marker is the block's to remove, `{.plain}`.
      var inImg = null;
      [title && title.text, lead && lead.text].concat(s.nodes.filter(function (x) { return x.type === 'prose' || (x.type === 'block' && x.name !== 'logos'); }).flatMap(function (x) { return x.lines; }))
        .some(function (t) { if (t && t.search(INLINE_IMG) >= 0 && !IMG.test(t)) inImg = t.trim(); INLINE_IMG.lastIndex = 0; return !!inImg; });
      // A chart drawn in characters — block elements, shaded squares, colored emoji squares and dots, four or more on a line.
      // Seen in the field (2026-10-28, issue #33): a KPI cockpit whose every small visual was a line of 🟩🟥 or ▁▃▆, in the
      // system's emoji colors, out of line, and text in the PowerPoint. The format draws them: `kpi` in a card, `chart` alone.
      var drawn = null;
      [lead && lead.text].concat(s.nodes.filter(function (x) { return x.type === 'prose' || x.type === 'block'; }).flatMap(function (x) { return x.lines; }))
        .some(function (t) { if (t && (t.match(TEXT_CHART) || []).length >= 4) drawn = t.trim(); return !!drawn; });
      if (drawn) warn(n, null, 'text-chart', '`' + cut(drawn, 40) + '`: a chart drawn in characters is not on the brand, does not line up and is text in the PowerPoint — in a card, `::: kpi` and its visual line (`stack:` `cells:` `dots:` `bars:` `hbars:` `funnel:` `trend:`); on its own, `::: chart`');
      if (inImg) err(n, null, 'inline-image', '`' + cut(inImg, 60) + '`: an image inside a text is not drawn — an image stands alone on its line, `![caption](src){.right}`; to take the theme\'s marker off cards, `::: cards {.plain}`');

      blocks.forEach(function (b) {
        var def = BLOCKS[b.name];
        if (!def) { err(n, b.name, 'unknown-block', 'block `' + b.name + '` is not in the vocabulary: ' + Object.keys(BLOCKS).join(', ')); return; }
        if (b.lines.some(function (l) { return /^:::\s*[A-Za-z]/.test(l); })) err(n, b.name, 'nested', 'nested block: only one level of `:::`');
        var count = def.count ? def.count(b) : items(b).length;
        if (def.max && count > def.max) err(n, b.name, 'max-items', count + ' items, maximum ' + def.max + ': remove an item or use another block');
        if (b.name === 'compare' && count < 2) err(n, b.name, 'two-columns', 'compare needs exactly two `###` columns');
        if (b.name === 'agenda') { // the contents page (#75): a part without sub-parts is fine; too many parts is a page nobody reads
          var ag = agendaParts(b, doc, i);
          var stray = b.lines.filter(function (l) { return l.trim() && !/^\s*[-*]\s+/.test(l); })[0];
          if (stray) warn(n, b.name, 'agenda-line', '`' + cut(stray.trim(), 40) + '`: an agenda line is `- Part | sub-part ; sub-part` — anything else is not drawn; leave the block empty to list the deck\'s own parts');
          if (!ag.parts.length) warn(n, b.name, 'agenda-empty', 'nothing to list: the deck has no part yet — give its parts a `::: section` divider (or a `section:` label), or write them, `- Part | sub-part ; sub-part`');
          else if (ag.parts.length > AGENDA_PARTS || ag.lines > AGENDA_LINES) warn(n, b.name, 'agenda-long', ag.parts.length + ' parts and ' + (ag.lines - ag.parts.length) + ' sub-parts' + (ag.auto ? ' found in the deck' : '') + ': more than ' + AGENDA_PARTS + ' parts or ' + AGENDA_LINES + ' lines overflow a page — ' + (has(b.attrs, 'parts') ? 'group the slides into fewer parts' : 'keep the parts alone with `::: agenda {.parts}`, group the slides into fewer parts') + ', or write a shorter one, `- Part | sub-part ; sub-part`');
        }
        if (b.name === 'table') {
          var t = table(b);
          if (!t.rows.length) err(n, b.name, 'table-rows', 'a table without rows: write `| a | b |` lines, the header above a `|---|---|` line');
          if (t.width > 6) err(n, b.name, 'table-columns', t.width + ' columns, maximum 6: split the table, or keep the columns that carry the point');
          else if (tableSplit(b, t) && t.width > TABLE_SPLIT_COLS) err(n, b.name, t.rows.length > TABLE_MAX ? 'max-items' : 'table-columns', (t.rows.length > TABLE_MAX ? t.rows.length + ' rows: past ' + TABLE_MAX + ' a table folds in two, side by side, and ' : 'a `{.split}` table folds in two, side by side, and ') + 'each half holds ' + TABLE_SPLIT_COLS + ' columns at most, this one ' + t.width + ': keep the columns that carry the point, or two slides');
          if (has(b.attrs, 'split') && t.rows.length < 4) warn(n, b.name, 'table-split', '`{.split}` on ' + t.rows.length + ' rows: a fold is for a long list');
          b.attrs.classes.forEach(function (m) { if (['compact', 'split', 'right'].indexOf(m) < 0) warn(n, b.name, 'table-modifier', '`{.' + m + '}` is not a table modifier: {.compact} {.split}'); });
        }
        if (b.name === 'diagram' && diagramForm(b)) {
          var sf = diagramForm(b), sn = items(b).length, sr = DIAGRAM_FORMS[sf];
          if (sn < sr[0] || sn > sr[1]) err(n, b.name, 'max-items', 'a ' + sf + ' holds ' + (sr[0] === sr[1] ? sr[0] : sr[0] + ' to ' + sr[1]) + ' items, this one ' + sn + (sf === 'matrix' ? ': one per quadrant, top left, top right, bottom left, bottom right' : ''));
          if (/^\s*(flowchart|graph)\b/i.test(b.lines.join('\n').trim())) warn(n, b.name, 'diagram-form', '`{.' + sf + '}` draws `- title | text` items: the Mermaid lines are not read — remove the modifier to draw the flowchart');
          if (sf === 'tree' && sn >= sr[0]) {
            var tl = layout(doc), tmax = DIAGRAM_MAX[tl] || DIAGRAM_MAX.slide;
            if (sn > tmax) err(n, b.name, 'max-items', sn + ' people or boxes, maximum ' + tmax + ' on a ' + tl + ': show one branch per slide, or the levels that carry the point');
            else { var tf = diagramSvg(tree(b), diagramBox({ layout: tl }, has(b.attrs, 'right')), diagramDir({ dir: has(b.attrs, 'lr') ? 'LR' : 'TD' }, { layout: tl })); if (tf.fs * tf.scale < DIAGRAM_MIN_TYPE) err(n, b.name, 'diagram-dense', 'drawn at ' + Math.round(tf.fs * tf.scale) + ' px to fit, too small to read: fewer boxes on the widest level, shorter names, or one branch per slide'); }
          }
          if (sf === 'radial' && !shaped(b).opts.center) err(n, b.name, 'diagram-center', 'a radial hangs its items on a hub: name it with a `center:` line');
          b.attrs.classes.forEach(function (m) { if (m !== 'right' && !(m === 'lr' && sf === 'tree') && !DIAGRAM_FORMS[m]) warn(n, b.name, 'diagram-form', '`{.' + m + '}` is not a form: ' + Object.keys(DIAGRAM_FORMS).join(', ') + ' (`{.tree .lr}` left to right), or none for a Mermaid flowchart'); });
        } else if (b.name === 'diagram') {
          var dg = diagram(b), lay = layout(doc), dmax = DIAGRAM_MAX[lay] || DIAGRAM_MAX.slide;
          if (!dg.kind) err(n, b.name, 'diagram-empty', 'an empty diagram: write `flowchart TD` (or LR), then `A[Step] --> B[Next]` lines — or `- title | text` items under a form, `::: diagram {.cycle}`: ' + Object.keys(DIAGRAM_FORMS).join(', '));
          else if (dg.kind === '-') err(n, b.name, 'diagram-form', 'a list without a form: say which, `::: diagram {.cycle}` — ' + Object.keys(DIAGRAM_FORMS).join(', '));
          else if (DIAGRAM_KINDS.indexOf(dg.kind) < 0) err(n, b.name, 'diagram-type', DIAGRAM_ROUTE[dg.kind] ? 'a Mermaid `' + dg.kind + '` is drawn by ' + DIAGRAM_ROUTE[dg.kind] + ': use that block' : 'a Mermaid `' + dg.kind + '` is not drawn: only `flowchart` (or `graph`) — draw it as boxes and arrows, or bring an image');
          else {
            if (!dg.nodes.length) err(n, b.name, 'diagram-empty', 'a diagram without nodes: write `A[Step] --> B[Next]` lines under `' + dg.kind + '`');
            dg.bad.forEach(function (x) { err(n, b.name, 'diagram-syntax', 'line ' + x.line + ': `' + cut(x.text, 60) + '` is not read — write `A[Text] --> B[Text]`, a label as `-->|label|`, one statement a line'); });
            dg.refused.forEach(function (x) { err(n, b.name, 'diagram-click', 'line ' + x.line + ': `' + x.text.split(/\s+/)[0] + '` binds code to a node, and a deck is data — remove the line'); });
            var ign = dg.ignored.filter(function (w, i) { return dg.ignored.indexOf(w) === i; });
            dg.toFrame.forEach(function (x) { warn(n, b.name, 'diagram-subgraph', 'line ' + x.line + ': an arrow to the frame `' + x.frame.id + '` is not drawn — point it at a box inside the frame'); });
            ign = ign.filter(function (w) { return w !== 'direction'; });
            if (ign.length) warn(n, b.name, 'diagram-style', ign.join(', ') + ' ignored: the brand colors the diagram — `{.hero}` (or `:::hero`) is the one mark read');
            if (dg.nodes.length > dmax) err(n, b.name, 'max-items', dg.nodes.length + ' nodes, maximum ' + dmax + ' on a ' + lay + ': split the diagram over two ' + (lay === 'story' ? 'screens' : 'slides') + ', or keep the steps that carry the point');
            else if (dg.nodes.length) {
              var dctx = { layout: lay }, fit = diagramSvg(dg, diagramBox(dctx, has(b.attrs, 'right')), diagramDir(dg, dctx));
              fit.clash.forEach(function (c) { warn(n, b.name, 'diagram-subgraph', 'the frame `' + (c.frame.title || c.frame.id) + '` covers ' + (c.box ? 'the box `' + c.box.label.replace(/\n/g, ' ') + '`, which is not in it' : 'the frame `' + (c.other.title || c.other.id) + '`') + ' — link its boxes to each other, or move that box into it'); });
              if (fit.fs * fit.scale < DIAGRAM_MIN_TYPE) err(n, b.name, 'diagram-dense', 'drawn at ' + Math.round(fit.fs * fit.scale) + ' px to fit, too small to read: fewer nodes, shorter labels, or the other direction (' + (/LR|RL/.test(dg.dir) ? 'TD' : 'LR') + ')');
            }
          }
        }
        if (b.name === 'chart') {
          var c = chart(b, decOf(doc.meta.lang)), cmax = CHART_MAX[c.type];
          if (!c.items.length) err(n, b.name, 'chart-items', 'a chart without values: write `- label | value` lines');
          if (c.items.length > cmax) err(n, b.name, 'max-items', c.items.length + ' values, maximum ' + cmax + ' for a ' + c.type + ' chart' + (c.type === 'pie' ? ': group the small ones in one slice' : ': keep the ones that carry the point'));
          if (c.n > SERIES_MAX) err(n, b.name, 'chart-series', c.n + ' series, maximum ' + SERIES_MAX);
          if (c.type === 'pie' && c.n > 1) err(n, b.name, 'chart-series', 'a pie has one series: one value per slice');
          if (CHART_ONE.indexOf(c.type) > 0 && c.n > 1) err(n, b.name, 'chart-series', 'a ' + c.type + ' has one value per line: `- Jalios | 24`');
          if ((c.type === 'balance' || c.type === 'versus') && c.items.length && c.items.length !== 2) err(n, b.name, 'chart-items', 'a ' + c.type + ' weighs two lines against each other: ' + (c.type === 'balance' ? '`- Dépensés | 112` and `- Gagnés | 100`' : 'the before, then the after (`- 2025 | 3 560` then `- 2026 | 3 100`)'));
          if (c.type === 'podium' && c.items.length && c.items.length < 3) warn(n, b.name, 'chart-podium', 'a podium shows three places: write the first three in order (and more under them if you like), or use `{.bar}`');
          c.items.forEach(function (it) {
            if (!it.raw.length) err(n, b.name, 'chart-value', '`' + it.label + '` has no value: write `- ' + it.label + ' | 42`');
            it.raw.forEach(function (r, k) {
              if (it.values[k] == null && r !== '') err(n, b.name, 'chart-value', '`' + r + '` (' + it.label + ') is not a number: write the number alone, the unit once in `unit:`');
              else if (numAmbiguous(r, decOf(doc.meta.lang))) warn(n, b.name, 'chart-number', '`' + r + '` (' + it.label + ') is read as ' + String(it.values[k]) + ': a deck without `lang:` cannot tell a thousand from a decimal — write `lang: en` (or `fr`) in the header, or the number without doubt (`' + r.replace(/[.,]/, ' ') + '` or `' + String(it.values[k]) + '`)');
              else if (c.type === 'pie' && it.values[k] < 0) err(n, b.name, 'chart-value', 'a pie slice cannot be negative (' + it.label + '): use a bar chart');
            });
          });
          if (has(b.attrs, 'stacked')) {
            if (c.type !== 'bar' && c.type !== 'hbar') warn(n, b.name, 'chart-stacked', '`{.stacked}` piles the bars of a `{.bar}` or `{.hbar}` chart: a ' + c.type + ' chart ignores it');
            else if (c.n < 2) warn(n, b.name, 'chart-stacked', '`{.stacked}` needs two series or more to pile up: `series: A | B` and two values a line (`- 2026 | 5,5 | 2,2`)');
          }
          b.attrs.classes.forEach(function (m) { if (['right', 'donut', 'stacked'].indexOf(m) < 0 && CHART_TYPES.indexOf(m) < 0) warn(n, b.name, 'chart-type', '`{.' + m + '}` is not a chart type: ' + CHART_TYPES.join(', ') + ' (bar when none)'); });
        }
        if (b.name === 'kpi') kpis(b, decOf(doc.meta.lang)).forEach(function (c) {
          var who = '`' + (c.title || 'a card') + '`';
          if (!c.figure) err(n, b.name, 'kpi-figure', who + ' has no figure: write it on the first line under the title, `4,3 / 5 | satisfaction` (value | label | delta)');
          if (c.details > KPI_DETAILS) warn(n, b.name, 'kpi-details', who + ': ' + c.details + ' details, ' + KPI_DETAILS + ' at most — the figure and the visual carry the card');
          if (c.visuals.length > 1) err(n, b.name, 'kpi-visual', who + ' has ' + c.visuals.length + ' visuals: one per card');
          var msgs = c.parts.filter(function (p) { return p.t === 'msg'; });
          if (msgs.length > 1) warn(n, b.name, 'kpi-message', who + ' has ' + msgs.length + ' `>` messages: one sentence closes a card');
          var tg = kpiTarget(c.opts.target, decOf(doc.meta.lang));
          if (tg && tg.bad) err(n, b.name, 'kpi-visual', who + ': `target: ' + tg.bad + '` is not a number: one value (`5`) or a band (`400–550`)');
          c.visuals.forEach(function (v) {
            if (!v.segs.length) { err(n, b.name, 'kpi-visual', who + ': `' + v.kind + ':` without values — write `' + v.kind + ': label = 12 | label = 4`'); return; }
            v.segs.forEach(function (s) {
              s.values.forEach(function (x, q) { if (x == null) err(n, b.name, 'kpi-visual', who + ': `' + s.parts[q] + '`' + (s.label ? ' (' + s.label + ')' : '') + ' is not a number — write `label = 12`, the unit once in `unit:`'); });
              if (s.values.length > 1 && v.kind !== 'bars') err(n, b.name, 'kpi-visual', who + ': `' + s.raw + '` — values joined by ` + ` are series, and only `bars:` stacks them');
            });
            var units = v.segs.reduce(function (a, s) { return a + Math.max(0, Math.round(s.values[0] || 0)); }, 0);
            var count = v.kind === 'cells' || v.kind === 'dots' ? units : v.segs.length;
            if (count > KPI_MAX[v.kind]) err(n, b.name, 'max-items', who + ': ' + count + (v.kind === 'cells' || v.kind === 'dots' ? ' units' : ' values') + ', maximum ' + KPI_MAX[v.kind] + ' in `' + v.kind + ':`' + (v.kind === 'cells' || v.kind === 'dots' ? ' — one unit each: for a bigger count, `stack:`' : ''));
          });
          if (c.opts.target && !c.visuals.some(function (v) { return v.kind === 'bars' || v.kind === 'hbars'; })) warn(n, b.name, 'kpi-visual', who + ': `target:` is drawn on `bars:` and `hbars:` only');
        });
      });

      // Syntax printed as words. The deck builds and shows it to the audience: a code fence, a modifier on a line of its own, an
      // image whose brackets do not close, a slide's setting under its title, a line of HTML. Seen in the field (Nicolas, 2026-11-04,
      // « des erreurs de code qui traînent », with models one step under the largest). In a block only what no block item can mean;
      // a diagram, a chart and a kpi have a grammar of their own. A setting counts only with a value the format knows, so that
      // « Page: 12 » or « Notes : voir plus bas » stay ordinary sentences.
      var debris = function (t, line, isProse) {
        var said = debrisOf(t, line, isProse); return said && { message: said[1], form: said[0] };
      };
      var debrisOf = function (t, line, isProse) {
        var where = 'line ' + line + ': `' + cut(t, 50) + '` is printed on the page';
        if (/^(```|~~~)/.test(t)) return ['fence', where + ' — the format has no code block: remove the fence, and write a block with `:::` or plain text'];
        if (/^\{[.#\w][^{}]*\}$/.test(t)) return ['modifier', where + ' — a modifier goes at the end of its image or its fence, `![caption](src){.right}`, `::: cards {.plain}`, never alone on a line'];
        if (/^!\[/.test(t) && t.search(INLINE_IMG) < 0) return ['image', where + ' — an image is written whole on one line: `![caption](src){.right}`'];
        if (!isProse) return null;
        var set = /^(intent|bg|layout|page|notes):\s*(\S.*)$/i.exec(t), key = set && set[1].toLowerCase(), val = set && set[2].trim().toLowerCase();
        if (set && (key === 'intent' ? INTENTS.indexOf(val) >= 0 : key === 'bg' ? BGS.indexOf(val) >= 0 : key === 'layout' ? LAYOUTS.indexOf(val) >= 0 : key === 'page' ? val === 'yes' || val === 'no' : set[1] === 'notes'))
          return [key, where + ' — a slide\'s settings go above its title, between two `---` lines'];
        if (/^<\/?[a-z][^>]*>(.*<\/?[a-z][^>]*>)?$/i.test(t)) return ['html', where + ' — the format has no HTML: use **bold**, *italic*, or a block with `:::`'];
        return null;
      };
      s.nodes.forEach(function (p) {
        if (p.type === 'block' && ['diagram', 'chart', 'kpi'].indexOf(p.name) >= 0) return;
        if (p.type !== 'prose' && p.type !== 'lead' && p.type !== 'block') return;
        (p.type === 'lead' ? doc.lines.slice(p.map[0], p.map[1]) : p.lines).forEach(function (l, k) {
          var said = debris(l.trim(), p.map[0] + 1 + k + (p.type === 'block' ? 1 : 0), p.type !== 'block');
          if (said) err(n, p.type === 'block' ? p.name : null, 'code-debris', said.message, said.form);
        });
      });

      // Content that fell out of its block. A fence written with anything but three ASCII colons (`:: cards`, `:[ip 1] cards`
      // after a channel replaced the `:::`) is prose to the parser, and so are the `###` under it: the deck builds and prints
      // them as text. Seen in the field — an agent copied a mangled contract six times and the lint said clean.
      var strays = 0, fenceMark = null;
      s.nodes.forEach(function (p) { // the lead too: a mangled opener right under the title lands there
        if (p.type !== 'prose' && p.type !== 'lead') return;
        (p.type === 'lead' ? [p.text] : p.lines).forEach(function (l, k) {
          var t = l.trim(), line = p.map[0] + 1 + k;
          var mOpen = /^([^a-z0-9\s#*\-!\[`(<]\S*(?:\s+\S+)*?)\s+([a-z][\w-]*)\s*(\{[^}]*\})?$/i.exec(t);
          if (mOpen && BLOCKS[mOpen[2].toLowerCase()]) {
            strays++; fenceMark = mOpen[1];
            err(n, null, 'stray-fence', 'line ' + line + ' looks like a block opener: write `::: ' + mOpen[2].toLowerCase() + '` — three ASCII colons, nothing else before the name');
          } else if (t === ':::') {
            strays++;
            err(n, null, 'stray-fence', 'line ' + line + ': a `:::` that closes nothing — remove it, or open a block above it with `::: name`');
          } else if (t && (t === fenceMark || /^[:\s]+$/.test(t))) {
            strays++;
            err(n, null, 'stray-fence', 'line ' + line + ' looks like a block closer: write `:::` alone on its line');
          }
        });
      });
      if (!strays) {
        var loose = 0;
        var heads = layout(doc) === 'doc' ? /^(#|#{4,6})\s/ : /^#{1,6}\s/; // a long document's chapter holds `##` and `###`
        s.nodes.filter(function (x) { return x.type === 'prose'; }).forEach(function (p) { p.lines.forEach(function (l) { if (heads.test(l)) loose++; }); });
        if (loose) err(n, null, 'loose-heading', loose + ' `#` heading' + (loose > 1 ? 's' : '') + ' outside a block, printed as text: one `##` title per slide; other headings live in a block (`cards`, `compare`)');
      }
    });

    // the story: warnings on the arc, only once the deck uses intents at all
    var arc = doc.slides.map(function (s) { return INTENTS.indexOf(s.meta.intent) >= 0 ? s.meta.intent : null; });
    if (arc.some(Boolean) && doc.slides.length >= 4) {
      var N = arc.length, firstTitle = doc.slides[0].nodes.find(function (x) { return x.type === 'title'; });
      if (arc[0] !== 'hook' && !(firstTitle && firstTitle.level === 1)) warn(1, null, 'story-open', 'the deck opens without a hook (or a cover)');
      if (['act', 'recap', 'ask'].indexOf(arc[N - 1]) < 0) warn(N, null, 'story-close', 'the deck closes without act or recap (or a question to the room, ask)');
      arc.forEach(function (a, i) { if (a === 'problem' && arc[i + 1] === 'problem' && arc[i + 2] !== 'reveal') warn(i + 2, null, 'story-tension', 'two problem slides in a row with no reveal after them'); });
      var counts = {}; arc.forEach(function (a) { if (a) counts[a] = (counts[a] || 0) + 1; });
      Object.keys(counts).forEach(function (a) { if (counts[a] > N / 2) warn(0, null, 'story-monotone', counts[a] + ' of ' + N + ' slides are `' + a + '`'); });
      if ((counts.fun || 0) > Math.max(1, Math.floor(N / 10))) warn(0, null, 'story-fun', counts.fun + ' fun slides in ' + N + ': one per ten is plenty');
      if ((counts.hook || 0) > 1) warn(0, null, 'story-hook', counts.hook + ' hook slides: one opens the deck');
    }
    /* Monotony (LAB-75, the S15E01 deck): sixteen slides of figures, nearly all bars, and never a diagram or a picture — the
       models reach for the chart first. Three data slides in a row in the same form (bars and horizontal bars are one form; the
       slides without figures in between do not break the row), or more than half of a deck's data slides in bars, and the
       linter names the other forms by what the numbers tell. A warning, never an error: the deck is right, it is only flat. */
    if (['slide', 'story'].indexOf(layout(doc)) >= 0) {
      var DATA = ['chart', 'kpi', 'metrics', 'table', 'diagram'], forms = [];
      doc.slides.forEach(function (s, i) {
        var b = s.nodes.find(function (x) { return x.type === 'block' && DATA.indexOf(x.name) >= 0; });
        if (!b) return;
        var key = b.name;
        if (b.name === 'chart') { var t = chartType(b); key = t === 'bar' || t === 'hbar' ? 'bars' : 'chart {.' + t + '}'; }
        else if (b.name === 'diagram') key = 'diagram' + (b.attrs.classes[0] ? ' {.' + b.attrs.classes[0] + '}' : '');
        else if (b.name === 'metrics' && s.meta.intent) key = 'metrics ' + s.meta.intent; // an intent gives the figures a form of its own (hook, problem, reveal draw them apart)
        forms.push({ n: i + 1, key: key });
      });
      var ALT = 'if the numbers tell the top three of a ranking → `chart {.podium}`, a cost against a gain → `chart {.balance}`, done against a target → `chart {.gauge}`, one number then and now → `chart {.versus}`, tiers by size → `diagram {.pyramid}`, a headcount → `kpi` with `dots:`, two sides → `compare`';
      var said = {};
      for (var q = 2; q < forms.length; q++) {
        if (forms[q].key === forms[q - 1].key && forms[q].key === forms[q - 2].key && !said[q - 1]) {
          said[q] = true;
          warn(forms[q].n, null, 'monotony', 'the third ' + (forms[q].key === 'bars' ? 'bar chart' : '`' + forms[q].key + '`') + ' in a row (slides ' + forms[q - 2].n + ', ' + forms[q - 1].n + ', ' + forms[q].n + '): the audience stops reading the form — ' + ALT);
        }
      }
      var bars = forms.filter(function (f) { return f.key === 'bars'; }).length;
      if (forms.length >= 6 && bars > forms.length / 2) warn(0, null, 'monotony', bars + ' of the ' + forms.length + ' slides of figures are bar charts: ' + ALT);
    }
    /* The deck's name written as a quote (2026-11-24, #145): a first slide that is a `statement` or a `quote` and nothing else
       is drawn as a quotation — its mark, no title page — and the theme's cover (its picture, its logo, its title page) never
       comes: a charter's cover is drawn on a `#` title only. Said whether or not the deck uses intents. */
    var first = doc.slides[0];
    if (first && ['slide', 'story'].indexOf(layout(doc)) >= 0 && doc.slides.length > 1 && first.nodes.length === 1 && first.nodes[0].type === 'block' && ['statement', 'quote'].indexOf(first.nodes[0].name) >= 0)
      warn(1, first.nodes[0].name, 'cover-quote', 'the deck opens on a `::: ' + first.nodes[0].name + '`, drawn as a quotation: the theme\'s cover (its title page, its picture, its logo) is drawn on a `#` title — open with `# ' + cut(String(first.nodes[0].lines.find(function (l) { return l.trim(); }) || 'Title').trim(), 50) + '` and its lead on the next line');

    if (ctx && ctx.assets) {
      assets(doc).forEach(function (a) {
        if (ctx.assets[a.src]) return;
        // ctx.refused (Node): why a file is not embedded — not found, outside the deck folder, not an image; never embedded silently
        if (ctx.refused && ctx.refused[a.src] && /^(img:|up:|https?:\/\/)/.test(a.src)) err(a.slide, null, 'missing-asset', ctx.refused[a.src] + ': ' + a.src);
        else if (ctx.assetsAuthoritative) err(a.slide, null, 'missing-asset', ((ctx.refused && ctx.refused[a.src]) || 'file not found') + ': ' + a.src + ' (paths are relative to the .jmd, inside its folder)');
        else warn(a.slide, null, 'asset-not-embedded', a.src + ' is not embedded in this file: build it next to its images');
      });
    }
    return out;
  }

  // Auto-fit, before the overflow is measured: a slide whose content runs a little past the limit is shown with its body
  // reduced (CSS zoom on .body-pad, the rendered width kept), down to FIT_MIN — beyond that the slide is really too full and
  // the overflow stays an error. What fits this way is a warning (`fit`): the file is made, the type is a little smaller, the
  // author is told. Why: the model writes without measuring; nine overflows out of ten are a few lines over, and a second
  // build for them is a call some hosts do not leave. A statement or a divider is one sentence: never fitted.
  var FIT_MIN = 0.85;
  /* A flowchart takes the height its slide has left (1.30.0): drawn for a fixed box, it is shrunk when the slide runs over — never
     under DIAGRAM_MIN_TYPE — and grown into the room left below, within its column and DIAGRAM_GROW. Its own size first, the
     whole slide's zoom (fit) only after. Measured in design px; the size it was drawn at is kept to start from on every pass. */
  function roomDiagrams(body, measure, limit, scale) {
    var svgs = [].slice.call(body.querySelectorAll('svg.diagram-svg[data-fs]'));
    if (!svgs.length) return;
    svgs.forEach(function (g) {
      if (!g.dataset.w) { g.dataset.w = g.getAttribute('width'); g.dataset.h = g.getAttribute('height'); }
      g.setAttribute('width', g.dataset.w); g.setAttribute('height', g.dataset.h);
    });
    var size = function (g, k) { g.setAttribute('width', (g.dataset.w * k).toFixed(1)); g.setAttribute('height', (g.dataset.h * k).toFixed(1)); };
    var floor = function (g) { return DIAGRAM_MIN_TYPE / (g.dataset.fs * g.dataset.s); }, ceil = function (g) { return DIAGRAM_GROW / g.dataset.s; };
    var bottom = measure(), tall = svgs.reduce(function (t, g) { return t + +g.dataset.h; }, 0);
    if (bottom > limit) {
      for (var pass = 0; pass < 3 && bottom > limit; pass++) { // side by side, two diagrams do not add up: measured again after each try
        var k = Math.max(0, (tall - (bottom - limit)) / tall);
        svgs.forEach(function (g) { size(g, Math.min(1, Math.max(floor(g), k * (g.getAttribute('height') / g.dataset.h)))); });
        bottom = measure();
      }
    } else if (svgs.length === 1) { // one diagram, room below: it grows into it, as wide as its column lets it
      var g = svgs[0], col = g.parentNode.getBoundingClientRect().width / scale, w = +g.dataset.w, h = +g.dataset.h;
      var grow = Math.min(1 + (limit - bottom) / h, col / w, ceil(g));
      if (grow > 1.02) { size(g, grow); if (measure() > limit) size(g, 1); }
    }
  }
  /* A table is never wider than its frame (#119): the frame clips, so a column past it is text cut off the page, and nothing
     measured it — the linter reads heights. A word still too long for its column after the breaks at `/` (it depends on the
     brand's face) lets that table's cells break inside a word: rare, and better than a cut. Before pagination, which reads heights. */
  function fitTables(track) {
    Array.prototype.forEach.call(track.querySelectorAll('.table-wrap'), function (w) {
      w.classList.remove('is-tight');
      var t = w.querySelector('table');
      if (t && t.scrollWidth > w.clientWidth + 1) w.classList.add('is-tight');
    });
  }
  /* A figure is never cut in two (LAB-67): « 3 100 » on two lines reads « 3 » then « 100 », and « 7,7 » over « M€ » is no longer
     a figure. The CSS keeps it on one line; a row whose widest figure runs past its card is set smaller, every figure of the row
     by the same ratio so they still read as one row. Before pagination and the overflow fit, which read sizes. */
  function fitMetrics(track) {
    Array.prototype.forEach.call(track.querySelectorAll('.metrics'), function (row) {
      var vs = [].slice.call(row.querySelectorAll('.metric .v'));
      vs.forEach(function (v) { v.style.fontSize = ''; });
      var r = vs.reduce(function (min, v) { return v.scrollWidth > v.clientWidth + 1 ? Math.min(min, v.clientWidth / v.scrollWidth) : min; }, 1);
      if (r >= 1) return;
      vs.forEach(function (v) { v.style.fontSize = Math.floor(parseFloat(getComputedStyle(v).fontSize) * r * 0.98) + 'px'; });
    });
  }
  /* A card is never narrower than its longest word (#135): five cards beside a `.right` picture got some 100px each, and
     « Pseudonymisation » ran out of its card over the next one — the linter read heights only. A row of cards with a word wider
     than its card is set again on fewer columns (half as many, down to two), and a word still too long after that breaks inside
     itself rather than cross into the next card. Said as a `fit` warning: the slide is shown, not as it was written. */
  function fitCards(track, out) {
    var slides = [].slice.call(track.querySelectorAll('.slide'));
    Array.prototype.forEach.call(track.querySelectorAll('.cards'), function (c) {
      c.style.gridTemplateColumns = ''; c.classList.remove('is-tight');
      var cards = [].slice.call(c.children).filter(function (el) { return el.classList.contains('card'); });
      var over = function () {
        return cards.some(function (k) {
          return [].some.call(k.querySelectorAll('h3, p, li'), function (t) { return t.scrollWidth > t.clientWidth + 1; });
        });
      };
      if (cards.length < 3 || !over()) return;
      var cols = getComputedStyle(c).gridTemplateColumns.split(' ').filter(Boolean).length, k = cols;
      while (k > 2 && over()) { k = Math.max(2, Math.ceil(k / 2)); c.style.gridTemplateColumns = 'repeat(' + k + ', minmax(0, 1fr))'; }
      if (over()) c.classList.add('is-tight');
      if (out) out.push({ level: 'warning', slide: slides.indexOf(c.closest('.slide')) + 1, block: 'cards', rule: 'fit', message: 'a word is wider than its card: the ' + cards.length + ' cards are shown on ' + k + ' columns' + (c.classList.contains('is-tight') ? ', the word broken' : '') + ' — fewer cards, shorter titles, or the picture on a slide of its own keeps the row' });
    });
    return out;
  }
  function fitOverflow(track, out, lay) {
    var page = PAGES[lay] || PAGES.slide, slides = track.querySelectorAll('.slide');
    if (!page.limit || page.sheets) return out; // a long document is never shrunk: its text goes on to the next sheet
    Array.prototype.forEach.call(slides, function (sec, i) {
      var body = sec.querySelector('.body-pad'); if (!body) return;
      body.style.zoom = ''; body.style.width = ''; sec.classList.remove('is-fit'); delete sec.dataset.fit;
      var last = body.lastElementChild; if (!last) return;
      var r0 = sec.getBoundingClientRect(), scale = r0.width / page.w;
      var measure = function () { return (last.getBoundingClientRect().bottom - r0.top) / scale; };
      roomDiagrams(body, measure, page.limit, scale);
      var rb = body.getBoundingClientRect();
      var top = (rb.top - r0.top) / scale, bottom = measure(), width = rb.width / scale;
      if (bottom <= page.limit) return;
      var s = Math.floor(((page.limit - top) / (bottom - top)) * 0.99 * 100) / 100; // a hair under, so the measure that follows is clean
      if (s < FIT_MIN) return;
      body.style.zoom = String(s); body.style.width = Math.round(width / s) + 'px';
      /* shrunk, the text wraps anew and may still cross by a hair (an agenda in Segoe UI: 664 for 660, Nicolas 2026-11-16) —
         measured again, a step smaller each time, down to FIT_MIN; past it, the overflow lint says what is left */
      while (measure() > page.limit && s - 0.01 >= FIT_MIN) { s = Math.round((s - 0.01) * 100) / 100; body.style.zoom = String(s); body.style.width = Math.round(width / s) + 'px'; }
      sec.classList.add('is-fit'); sec.dataset.fit = String(s);
      out.push({ level: 'warning', slide: i + 1, block: null, rule: 'fit', message: 'content reached ' + Math.round(bottom) + 'px, limit ' + page.limit + ': shown at ' + Math.round(s * 100) + ' % — shorten a text or remove an item to keep the type at full size' });
    });
    return out;
  }

  /* A long document (layout doc, spec/doc.md) is laid out by the browser, where the text can be measured: each flow — the
     contents, then each chapter — arrives drawn on one sheet, and its pieces (the title, a paragraph, a heading, a list, a
     quote, a block, a figure) are put back one after the other, a new sheet opened when the next one would cross the page's
     limit. A block is never cut; a list is cut between two items; a paragraph between two of its lines, two at least on
     each side; a heading never stays alone at the foot of a sheet; a piece taller than a whole sheet stays where it is, and
     lintOverflow says so. A chapter in two columns (`columns: 2`) fills a box the height of what is left of the sheet,
     column after column: a piece is out when a part of it reaches past the foot or into a third column; its last sheet is
     balanced. Then every sheet is numbered `n / N`, and the contents get their page numbers. Run again on a track that was
     already paginated, it starts over from what render() made — only on a fresh render, so it is called after each one. */
  function paginate(track, lay) {
    var page = PAGES[lay]; if (!page || !page.sheets) return 0;
    var slice = function (x) { return Array.prototype.slice.call(x); };
    var isHead = function (el) { return /^H[34]$/.test(el.tagName); };
    var carry = null; // a memo: the sheet its next section goes on, where the last one stopped
    slice(track.querySelectorAll('.sheet')).forEach(function (first) {
      var body = first.querySelector('.body-pad'); if (!body || first.classList.contains('sheet--page')) { carry = null; return; } // a page of its own is one page, as written
      var memo = first.classList.contains('sheet--memo'), section = first.parentNode;
      // the pieces, in order: a prose opened into its paragraphs, headings, lists and quotes, each keeping the class of its
      // box (the contents' `toc`) and whether it lives in the columns
      var pieces = [];
      (function take(box, cols) {
        slice(box.children).forEach(function (el) {
          if (el.classList.contains('doc-cols')) take(el, true);
          else if (el.classList.contains('prose--long')) slice(el.children).forEach(function (c) { pieces.push({ el: c, prose: el.className, cols: cols }); });
          else pieces.push({ el: el, prose: '', cols: cols });
        });
      })(body, false);
      if (memo) { var of = String(slice(track.querySelectorAll('.slide')).indexOf(section)); pieces.forEach(function (pc) { pc.el.setAttribute('data-of', of); }); } // it may land in another section's sheet: the editor reads whose it is
      body.textContent = '';
      var shell = first.cloneNode(true); // an empty sheet: the chrome, the watermark, the foot — the body to fill, on white
      slice(shell.querySelectorAll('.decor:not(.decor--edge-top):not(.decor--edge-bottom):not(.decor--edge-left):not(.decor--edge-right)')).forEach(function (d) { d.remove(); }); // the next sheets keep the brand's edges, not its corners
      shell.className = shell.className.split(' ').filter(function (c) { return !/^slide--|^sheet--opener$/.test(c); }).join(' '); shell.removeAttribute('data-intent');
      var sheet = first, cur = body, here = []; // `here`: the pieces on the current sheet
      if (memo && carry) { first.remove(); sheet = carry.sheet; cur = carry.cur; here = carry.here; }
      var frame = function () { var r = sheet.getBoundingClientRect(); return { top: r.top, k: r.width / page.w }; };
      var colsOf = function (pc) { return pc.cols ? pc.el.closest('.doc-cols') : null; };
      var outRect = function (r, f, box) { return (r.bottom - f.top) / f.k > page.limit + 0.5 || (box && r.left > box.right - 1); };
      var out = function (pc) {
        var f = frame(), c = colsOf(pc), box = c && c.getBoundingClientRect();
        return slice(pc.el.getClientRects()).some(function (r) { return outRect(r, f, box); });
      };
      var into = function (pc) {
        if (!pc.cols) return cur;
        var c = cur.lastElementChild;
        if (!c || !c.classList.contains('doc-cols')) {
          c = document.createElement('div'); c.className = 'doc-cols'; cur.appendChild(c);
          var f = frame(); c.style.height = Math.max(0, page.limit - (c.getBoundingClientRect().top - f.top) / f.k) + 'px';
        }
        return c;
      };
      var place = function (pc) {
        var box = into(pc);
        if (pc.prose) {
          var last = box.lastElementChild;
          if (!last || last.className !== pc.prose) { last = document.createElement('div'); last.className = pc.prose; box.appendChild(last); }
          last.appendChild(pc.el);
        } else box.appendChild(pc.el);
        here.push(pc);
      };
      var tidy = function () { slice(cur.querySelectorAll('.prose--long, .doc-cols')).reverse().forEach(function (p) { if (!p.children.length) p.remove(); }); };
      var newSheet = function () {
        var next = shell.cloneNode(true);
        if (sheet.parentNode === section) section.insertBefore(next, sheet.nextSibling); else section.appendChild(next); // a section that began on the last one's sheet holds what goes past it
        sheet = next; cur = next.querySelector('.body-pad'); here = [];
      };
      /* A paragraph that crosses the foot is cut between two lines: its words are read off the page, the first one out
         marks the cut, moved back to the start of its line; two lines at least stay, two at least go on (no orphan, no
         widow), or the paragraph moves whole. The tail is the same paragraph — the same source line, the next `data-part`. */
      var cut = function (pc, back) {
        back = back || 0;
        var p = pc.el, f = frame(), c = colsOf(pc), box = c && c.getBoundingClientRect(), words = [], walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT), t;
        var colOf = function (r) { return box ? Math.floor((r.left - box.left) / (box.width / 2)) : 0; };
        while ((t = walk.nextNode())) { var re = /\S+/g, m; while ((m = re.exec(t.data))) { var rg = document.createRange(); rg.setStart(t, m.index); rg.setEnd(t, m.index + 1); var r = rg.getBoundingClientRect(); words.push({ node: t, at: m.index, line: colOf(r) + ':' + Math.round(r.top), out: outRect(r, f, box) }); } }
        var k = 0; while (k < words.length && !words[k].out) k++;
        if (k === 0 || k === words.length) return null;
        var lines = function (ws) { var seen = []; ws.forEach(function (w) { if (seen.indexOf(w.line) < 0) seen.push(w.line); }); return seen.length; };
        while (k > 0 && words[k - 1].line === words[k].line) k--; // the cut is at the start of a line
        for (var b = (lines(words.slice(k)) < 2 ? 1 : 0) + back; b > 0 && k > 0; b--) { var prev = words[k - 1].line; while (k > 0 && words[k - 1].line === prev) k--; } // two lines go on (and `back` more)
        if (k === 0 || lines(words.slice(0, k)) < 2 || lines(words.slice(k)) < 2) return null; // two lines stay
        var rg2 = document.createRange(); rg2.setStart(words[k].node, words[k].at); rg2.setEndAfter(p.lastChild);
        var tail = p.cloneNode(false); tail.appendChild(rg2.extractContents());
        p.classList.add('p-cut'); tail.classList.add('p-cont'); tail.setAttribute('data-part', String((+p.getAttribute('data-part') || 0) + 1));
        if (!p.hasAttribute('data-part')) p.setAttribute('data-part', '0');
        /* A word hyphenated across the cut leaves its end on a line of its own, past the foot: the tail goes back and the
           cut is made a line higher. */
        if (out(pc)) { while (tail.firstChild) p.appendChild(tail.firstChild); p.normalize(); p.classList.remove('p-cut'); if (p.getAttribute('data-part') === '0' && !p.classList.contains('p-cont')) p.removeAttribute('data-part'); return back < 3 ? cut(pc, back + 1) : null; }
        return tail;
      };
      for (var k = 0; k < pieces.length; k++) {
        var pc = pieces[k];
        place(pc);
        if (!out(pc)) continue;
        // a list: the items that fit stay, the others go on in a list of the same kind on the next sheet — first on its sheet too
        if (/^(UL|OL)$/.test(pc.el.tagName) && pc.el.children.length > 1) {
          var rest = pc.el.cloneNode(false), items = slice(pc.el.children);
          while (pc.el.children.length > 1 && out(pc)) rest.insertBefore(pc.el.lastElementChild, rest.firstChild);
          if (!out(pc)) {
            if (pc.el.tagName === 'OL') rest.style.setProperty('--ol-start', String((+pc.el.style.getPropertyValue('--ol-start') || 1) + pc.el.children.length)); // the numbering goes on
            pieces.splice(k + 1, 0, { el: rest, prose: pc.prose, cols: pc.cols });
            continue;
          }
          items.forEach(function (li) { pc.el.appendChild(li); }); // not even one item fits here: the whole list moves
        }
        if (pc.el.tagName === 'P' && pc.prose) { var tail = cut(pc); if (tail) { pieces.splice(k + 1, 0, { el: tail, prose: pc.prose, cols: pc.cols }); continue; } }
        if (here.length === 1) continue; // alone on its sheet and still too tall: it stays, and lintOverflow says so
        pc.el.remove(); here.pop();
        // a heading goes with what it heads — unless it would leave the sheet empty
        var moved = [pc];
        // and in a memo, where a section can start low on a sheet, its title and its lead go with what they open
        while (here.length > 1 && ((here[here.length - 1].prose && isHead(here[here.length - 1].el)) || (memo && /(^| )(slide-head|slide-lead)( |$)/.test(here[here.length - 1].el.className)))) { var h = here.pop(); h.el.remove(); moved.unshift(h); }
        tidy(); newSheet();
        moved.slice(0, -1).forEach(place); // the headings that go with it
        k--; // and the piece itself is laid out again on the new sheet, where a long list or paragraph is cut again
      }
      tidy();
      var last = cur.querySelector('.doc-cols'); if (last) { last.style.height = ''; last.classList.add('doc-cols--end'); } // the last sheet of a chapter in columns: balanced
      carry = memo ? { sheet: sheet, cur: cur, here: here } : null;
    });
    var sheets = Array.prototype.slice.call(track.querySelectorAll('.sheet')), n = sheets.length, pad = function (x) { return x < 10 ? '0' + x : String(x); };
    sheets.forEach(function (sh, i) { var t = sh.querySelector('.slide-tag'); if (t) t.textContent = pad(i + 1) + ' / ' + pad(n); });
    Array.prototype.forEach.call(track.querySelectorAll('.toc-n'), function (el) {
      var to = track.querySelector('[id="' + el.getAttribute('data-for') + '"]'), sh = to && to.closest('.sheet');
      el.textContent = sh ? String(sheets.indexOf(sh) + 1) : '';
    });
    return n;
  }

  // The glyph's poses that depend on where things landed: `act` beside its button, `decide` behind the recommended option
  // (the `.hero` item, else the last — the rule engine.css applies). Numbers read off the DOM, never off the source; in design
  // px, so the screen's scale does not matter. Run after fitOverflow (a fitted body moves its button).
  function placeGlyphs(track, lay) {
    var page = PAGES[lay] || PAGES.slide;
    Array.prototype.forEach.call(track.querySelectorAll('.slide'), function (sec) {
      var g = sec.querySelector('.wm--mark .wm-g'); if (!g) return;
      ['--gx', '--gy', '--gs', '--gr', '--gc', '--go'].forEach(function (p) { g.style.removeProperty(p); });
      var it = sec.getAttribute('data-intent'), el, pose = null;
      var r0 = sec.getBoundingClientRect(), k = r0.width / page.w;
      var box = function (e) { var r = e.getBoundingClientRect(); return { x: (r.left - r0.left) / k, y: (r.top - r0.top) / k, w: r.width / k, h: r.height / k }; };
      if (it === 'act' && (el = sec.querySelector('a.cta'))) {
        var b = box(el); pose = { gx: b.x + b.w + 64, gy: b.y + b.h / 2, gs: 72, gr: -20, gc: 'var(--jp-yellow-500)', go: 1 };
      } else if (it === 'decide' && (el = sec.querySelector('.card.is-hero, .col.is-hero') || [].slice.call(sec.querySelectorAll('.cards > .card, .compare > .col')).pop())) {
        var d = box(el); pose = { gx: d.x + d.w / 2, gy: d.y + d.h / 2, gs: Math.min(Math.max(d.w, d.h) * 1.4, page.w * 0.6), gr: 45, gc: 'var(--brand-accent)', go: 0.24 };
      }
      if (!pose) return;
      g.style.setProperty('--gx', Math.round(pose.gx) + 'px'); g.style.setProperty('--gy', Math.round(pose.gy) + 'px');
      g.style.setProperty('--gs', Math.round(pose.gs / (parseFloat(getComputedStyle(g).getPropertyValue('--wm-k')) || 1)) + 'px');
      g.style.setProperty('--gr', pose.gr + 'deg'); g.style.setProperty('--gc', pose.gc); g.style.setProperty('--go', String(pose.go));
    });
  }

  // Overflow measured in the DOM: the last body element must stay above the bottom margin of the page (the rects are read at
  // screen scale, so the zoom that makes a Memo page A4 is already in them). A webpage has no bottom: only the boxes are checked.
  function lintOverflow(track, out, lay) {
    // `decor-crowds` (1.49.0): a brand element, other than a page-sized drawing, that lies under the words — the lines of text measured
    // against the element's box; past a tenth of the page's words it is said, once per element and page
    Array.prototype.forEach.call(track.querySelectorAll('.slide'), function (sec, i) {
      Array.prototype.forEach.call(sec.querySelectorAll('.decor:not(.decor--full)'), function (d) {
        var r = d.getBoundingClientRect(), words = 0, hit = 0; if (!r.width || !r.height) return;
        // the words themselves, line by line (a centred title is not as wide as its box), wherever they sit on the page
        var walk = document.createTreeWalker(sec, NodeFilter.SHOW_TEXT, null), t, range = document.createRange();
        while ((t = walk.nextNode())) {
          if (!/\S/.test(t.nodeValue) || !t.parentElement || t.parentElement.closest('.decor-layer, .wm, .slide-chrome, .slide-tag, .slide-foot')) continue;
          range.selectNodeContents(t);
          Array.prototype.forEach.call(range.getClientRects(), function (q) { var x = Math.max(0, Math.min(r.right, q.right) - Math.max(r.left, q.left)), y = Math.max(0, Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top)); hit += x * y; words += q.width * q.height; });
        }
        var name = ((d.querySelector('use') || { getAttribute: function () { return ''; } }).getAttribute('href') || '').replace('#brand-decor-', '');
        if (words && hit / words > 0.1) out.push({ level: 'warning', slide: i + 1, block: null, rule: 'decor-crowds', message: 'the brand element `' + name + '` lies under ' + Math.round(hit / words * 100) + ' % of the words of this page: in the brand, a smaller size, another corner, or `layouts:` without ' + lay });
      });
    });
    var page = PAGES[lay] || PAGES.slide, slides = track.querySelectorAll('.slide');
    if (page.sheets) { // a long document: only a piece taller than a whole sheet can still cross its foot
      Array.prototype.forEach.call(slides, function (sec, i) {
        Array.prototype.forEach.call(sec.querySelectorAll('.sheet'), function (sh) {
          var body = sh.querySelector('.body-pad'), last = body && body.lastElementChild; if (!last) return;
          var r0 = sh.getBoundingClientRect(), scale = r0.width / page.w, bottom = (last.getBoundingClientRect().bottom - r0.top) / scale;
          if (bottom > page.limit) out.push({ level: 'error', slide: i + 1, block: null, rule: 'overflow', message: 'a piece taller than a page (it reaches ' + Math.round(bottom) + 'px, limit ' + page.limit + '): split the block, or shorten it' });
          var cols = sh.querySelector('.doc-cols'), edge = cols && cols.getBoundingClientRect().right;
          if (cols && Array.prototype.some.call(cols.querySelectorAll('*'), function (e) { return e.getBoundingClientRect().left > edge - 1; })) out.push({ level: 'error', slide: i + 1, block: null, rule: 'overflow', message: 'a piece taller than a column: split the block, or shorten it' });
        });
      });
      return out;
    }
    Array.prototype.forEach.call(slides, function (sec, i) {
      var body = sec.querySelector('.body-pad, .statement, .divider');
      if (!body) return;
      var last = body.lastElementChild; if (!last) return;
      var r0 = sec.getBoundingClientRect(), r1 = last.getBoundingClientRect();
      var scale = r0.width / page.w;
      var bottom = (r1.bottom - r0.top) / scale;
      if (page.limit && bottom > page.limit) out.push({ level: 'error', slide: i + 1, block: null, rule: 'overflow', message: 'content reaches ' + Math.round(bottom) + 'px, limit ' + page.limit + ': shorten a text or remove an item' + (page.flow === 'scroll' ? ', or start a new page with `---`' : lay === 'story' ? ', or split the screen in two with `---`' : '') });
      // a designed page that stops halfway reads as a page left unfinished: the text may flow (take `pages: fixed` off) or two pages may be one
      if (lay === 'memo' && bottom < page.h * 0.5 && !sec.classList.contains('slide--cover') && !sec.classList.contains('slide--intent') && sec.querySelector('.body-pad')) out.push({ level: 'warning', slide: i + 1, block: null, rule: 'page-empty', message: 'the page stops at ' + Math.round(bottom / page.h * 100) + ' % of its height: join it with the next page, or let the memo flow (remove `pages: fixed`)' });
      Array.prototype.forEach.call(sec.querySelectorAll('.metric, .card, .col, .tl-step'), function (el) {
        if (el.scrollHeight > el.clientHeight + 1) out.push({ level: 'error', slide: i + 1, block: el.className.split(' ')[0], rule: 'overflow', message: 'text overflows its box (' + el.className + ')' });
      });
      Array.prototype.forEach.call(sec.querySelectorAll('.table-wrap'), function (el) {
        if (el.scrollWidth > el.clientWidth + 1) out.push({ level: 'error', slide: i + 1, block: 'table', rule: 'overflow', message: 'the table is wider than the page: fewer columns, or shorter cells' });
      });
    });
    return out;
  }

  return { VERSION: VERSION, FORMAT_MAX: FORMAT_MAX, upgrade: upgrade, LAYOUTS: LAYOUTS, PAGES: PAGES, layout: layout, layoutWord: layoutWord, memoFlows: memoFlows, fileName: fileName, withTitle: withTitle, withChapter: withChapter, withoutChapter: withoutChapter, withHeader: withHeader, parse: parse, render: render, lint: lint, fitOverflow: fitOverflow, fitTables: fitTables, fitCards: fitCards, fitMetrics: fitMetrics, lintOverflow: lintOverflow, paginate: paginate, placeGlyphs: placeGlyphs, FIT_MIN: FIT_MIN, assets: assets, BLOCKS: BLOCKS, BGS: BGS, INTENTS: INTENTS, INTENT_BG: INTENT_BG, INTENT_ABOUT: INTENT_ABOUT, SHAPES: SHAPES, CONTEXT_HINTS: CONTEXT_HINTS, esc: esc, inline: inline };
})();
