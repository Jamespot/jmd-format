# `.jmd` — the format, version 1

> `.jmd` is a **Markdown profile**, not a language. Standard Markdown, one slide-separator convention (the one Marp and Slidev use), one family of single-level `:::` blocks. Any text editor opens it, any LLM writes it without training.
>
> **What the format doesn't say, the theme decides.** No position, no size, no color in the source.

Status: **J1 (V1 read-only)** — the blocks below (nine, `table` / `chart` since 1.15.0, `diagram` since 1.25.0, `kpi` since 1.39.0, `agenda` next), images, links, four layouts (Slide, Doc, Story, Webpage); validated on the reference deck (pixel test) and on a 26-slide sales deck (zero linter error).

## File structure

```markdown
---
format: jmd/3              ← required
layout: slide              ← always written: slide | doc | story | webpage — see "Layouts"; one word to change to switch
title: Deck title
brand: mono                ← brand: an id (themes/brands/<brand>.yaml) or the https URL of a brand.yaml; `theme:` and `template:` are synonyms
lang: en
date: 2026-08-25
author: Jane Doe            ← optional; `source:` too, set by the importer
decor: none                ← optional: `none` takes the brand's graphic elements off this deck (1.49.0); left out, the brand decides
watermark: none            ← optional, its old name for the engine's shape: none | mark | circles (1.35.0)
---

---                        ← new slide
bg: white                  ← slide frontmatter, optional
section: Who Jamespot is   ← top-right chrome label, inherited by the following slides
eyebrow: Kicker
notes: Speaker notes, inline Markdown allowed.
---
## Slide title
Optional lead: the first paragraph after the title.

::: metrics
- 300+ | customers | Sixty percent in the private sector.
:::
```

**Case does not matter for what the format names**: keys (`Layout:`), the values it enumerates (`Doc`, `Hook`, `Lavender`, `JMD/1`), a brand id (`Jamespot-Basic`), a block (`::: Cards`) and a modifier (`{.Hero}`) are read in lowercase. What the author writes — a title, notes, a `section:` label, a URL — keeps its case.

A slide starts at a `---` alone on its line. If every line that follows, up to the next `---`, is of the form `key: value`, that's the slide frontmatter; otherwise it's already content.

## Layouts

The same source, the same blocks, the same intents — a different page. `layout:` in the document frontmatter; absent = `slide`. Every layout is drawn in the slide's units (the CSS the reference deck validated) and zoomed to its own paper.

| Layout | Page | One `---` is… | Reading | Print / render |
|---|---|---|---|---|
| `slide` (default) | 1280 × 720, landscape | one screen | one at a time, `←` `→`, motion | one 1280 × 720 px page per slide |
| `memo` | **A4 portrait**, as many pages as the text takes | one section, going on on the same page | the pages stack and scroll; no motion | one A4 page per sheet the engine laid out; 794 × 1122 PNGs; no PowerPoint |
| `memo` + `pages: fixed` | **A4 portrait** (210 × 297 mm) | one page | the pages stack and scroll; no motion | one A4 page per `---`; 794 × 1122 PNGs |
| `doc` | **A4 portrait**, as many pages as the text takes | one chapter | the pages stack and scroll; no motion | one A4 page per sheet the engine laid out; 794 × 1122 PNGs; no PowerPoint |
| `story` | **9:16 vertical**, 1080 × 1920 px | one screen | one at a time, `←` `→`, motion | one 1080 × 1920 page per `---` (a carousel PDF); 1080 × 1920 PNGs |
| `webpage` | one **continuous page**, 1280 wide | one section, as tall as its content | scrolls | flows onto A4 sheets; one PNG per section |

**Memo** *(jmd/3)* is the note, the review, the brief, the report of a meeting or an incident: a few pages read to the end, sent or printed rather than presented. It is the long document's engine with no cover and no contents: the header gives the title, `subtitle:`, `author:` and date at the top of the first page; a `---` opens a section that goes on where the last one stopped, `##` its title; the pages are white, the blocks set at reading size (10 pt and up on the sheet), and a dark intent or a `bg:` is not drawn (`memo-intent`, `doc-bg`) unless the section is a page of its own (`page: yes`).

**Memo with `pages: fixed`** is the one-pager, the leaflet: one designed page per `---`, the memo of `jmd/2`. A page holds a title, a lead and two to four blocks; the blocks keep their grammar and adapt their density to the portrait (four `metrics` go 2 × 2, four or five `cards` two abreast, a `timeline` of five or six runs down the page, a `.right` image sits below the text at full width). The page chrome carries the brand and the `section:` at the top, the document title and `n / N` at the foot. The linter measures each page against the A4 height and, on overflow, says to shorten or to start a new page with `---`.

**Doc** is the long document — the white paper, the report, the study, 10 to 30 pages and more *(jmd/2, 1.38.0; spec/doc.md)*. A `---` opens a chapter, which starts on a new page: `#` is its title (never a cover), the first paragraph its lead, then `##` sections and `###` sub-sections, `1.` numbered lists, `>` quotes, and a paragraph may be written over several lines. The blocks keep the Memo's A4 density. The engine lays the chapter out on as many sheets as it takes, in the browser where the text is measured: a block is never cut, a list is cut between two items and keeps its numbering, a heading never stays alone at the foot of a page. The running head is the chapter (its `section:` if it has one), the foot the document title and `n / N` counted over the whole document. Set for reading: left-aligned, from the top of the page. The linter has no page to measure a chapter against; it reports a single block taller than a page.

The front comes from the header, no new syntax: a **cover** (`title`, `subtitle:`, `author:`, `date`) and, from two chapters on, the **contents** — each chapter and its `##`, with the page it landed on and a link to it. `cover: none` and `contents: none` leave them out. **Notes**: `[^id]` calls a note, `[^id]: its text` on a line of its own anywhere in the chapter gives it; the notes are numbered in the order they are called and gathered at the end of their chapter, never at the foot of a page. A call with no text is an error (`note-missing`), a text never called a warning (`note-unused`). Outside a doc, `[^id]` is text.

A chapter may be set in **two columns** (`columns: 2` in its frontmatter): its title and lead span the page, the rest fills a box the height of what is left of each sheet, column after column, the last sheet balanced; a block sits in one column. A paragraph that crosses the foot of a page is **cut between two lines** (two at least on each side). **Images** stay in the flow: alone on their line they take the column, `{.right}` floats beside the text that follows, `{.cover}` spans the column — nothing sits beside or behind a page. **Intents are a page's**, as everywhere — and since the engine makes the pages, a page is written to carry one. A **page of its own**: a `---` with `page: yes` in its frontmatter sets a page in the flow, laid out as a memo page and never cut, with any of the ten intents and any `bg:` — a key figure revealed, a pull quote filling the page, a decision, a call to act; it opens no chapter, is not in the contents, and its running head is the chapter it sits in. **On a chapter**, a dark intent (`hook`, `problem`, `celebrate`, `act`, `fun`) gives it an opening page in that form — its title, its lead, a `{.cover}` picture — and the reading goes on on white pages; a light one (`reveal`, `prove`, `explain`, `decide`, `recap`) shapes the chapter's blocks. A chapter's `bg:` is not drawn (`doc-bg`): its reading pages are white. Written chapter by chapter through the MCP, the header alone sent with the document's id replaces the header and keeps the chapters.

**Story** is the carousel, the story, the mobile read: narrow and tall, one idea per screen, big type. Everything stacks in one column (a `compare` becomes two bands, a `timeline` runs down, four `metrics` go 2 × 2, a `.right` image sits below the text); the content sits in the middle of the screen; `n / N` in the corner. A screen holds a title and one block, two at most; the linter says to split the screen with `---` when it overflows. `jmd render` gives the 1080 × 1920 images, `jmd pdf` the carousel PDF.

**Webpage** is the landing page, the article, the one page put online: `---` opens a section whose background (`bg:`, the intent's) becomes a band, and the section is as tall as its content — no overflow, no page number, the brand chrome once at the top. A `.right` image keeps the feature layout, a `statement` or a `section` is a band of its own. Printed, the page flows onto A4 sheets, each section kept whole.

**On a phone** *(1.18.0)*: held upright, a Slide deck is read as a Story — the same source drawn in the other layout in the browser, one screen at a time, a tap or a swipe to turn and the story bar to jump; turned sideways, the slides again. Nothing is written back: the source keeps `layout: slide`. Doc, Webpage and Story are read as they are.

`notes:` are kept in every layout (never printed).

## Slide keys

| Key | Values | Rendering |
|---|---|---|
| `intent` | `hook` `problem` `reveal` `prove` `explain` `decide` `recap` `celebrate` `fun` `ask` `act` | what the slide is for — the theme turns it into form (background, density, emphasis, alignment); see `intents.md`. No intent = the neutral form below |
| `bg` | `white` (default) `indigo` `accent` `sky` `lavender` `wash` `butter` | background of the neutral form (ignored when an intent is set); `indigo`, `accent` and `sky` turn text white and the title into an `h1` (`sky` uses the brand's `secondary`; where white cannot be read on it, under 4.5:1, the text stays dark) |
| `section` | text | top-right chrome; **sticky**: holds until a later slide redefines it |
| `eyebrow` | text | mono kicker above the title, 16 px between the two |
| `timer` | whole minutes, 1 to 120 | with `intent: ask`: a countdown beside the eyebrow, started by a click or `T` |
| `answers` | text, a link | with `intent: ask`: where to answer, at the foot of the slide. `ask` also takes `bg: highlight` |
| `notes` | text | speaker notes (`N` key) |

## Slide content

| Element | Syntax | Rule |
|---|---|---|
| Title | first `#`, `##` or `###` of the slide | one only; `#` makes a **cover** (centered, 84 px), `##` the regular title; white on `indigo`/`accent`/`sky` |
| Lead | first paragraph after the title | `.slide-lead` |
| Block | `::: name` … `:::` | never nested; one block per component family — two blocks of different families stack on a slide (a `timeline` over `cards`, a `metrics` over a `table`), the linter measures the whole. `::: cards {.right}` puts the block in a right column next to the text (any non-full block) |
| Item | `- a | b | c` | columns separated by `|`; `\|` for a literal pipe |
| Modifier | `{.hero}` at the end of an item | component class |
| Inline | `*italic*` `**bold**` `` `code` `` `[text](url)` | nothing else; **no raw HTML**. `[Label →](url){.cta}` renders as a button |
| Image | `![caption](file.png){.right \| .cover \| .wide}` **alone on its line** — inside a text (a card title, a bullet, a cell) it is neither drawn nor printed: `inline-image` | paths are **relative to the `.jmd`**, or `img:<bank>/<slug>` from one of the brand's image banks, or an `https://` URL (spec/images.md); all embedded as data URIs at build, the deck loads nothing. `.right`: the feature layout (text left, image bleeding right); `.cover`: art under a level-1 title; `.wide`: full width — **alone under its title** (at most a lead, nothing else on the page) it is a **screen to show**: it takes the height left and is shown whole, never cropped, in its own proportions; beside other content it is a band cropped to its height (`wide-crop`); none: in a soft frame |
| Plain Markdown | paragraphs, lists | rendered as a single column (`.prose`) |
| Owner | `@name` at the very end of a bullet, one or more: `- **Netbox** : à supprimer @PBA @GDE` | a small pill per name on the right of the item's first line (1.44, #45) — in any bullet: a plain list, cards, columns. Only at the end and after a space: `alain@jamespot.com` inside a sentence is text, and an item that is nothing but `@names` stays words. At most 4, each up to 24 letters, digits, `.`, `_`, `-` |

## Blocks — V1

### `metrics` — up to 4 items
```markdown
::: metrics
- 300+ | customers | Sixty percent in the private sector.
- 350,000 | users | The installed base. {.hero}
- €5.2M | ARR | Growing 11%.
:::
```
Columns: **value | label | comment** (comment optional). `{.hero}` puts the item in color.

### `timeline` — up to 6 steps, two forms
```markdown
::: timeline
- 1995 — Origins | Founded by two engineers, sold to a large group in 2003.
- The Google pivot | Delisted. A blow that forced us to reinvent ourselves.
- Eight acquisitions, and Contoso | Eight companies joined us. {.now}
:::
```
Columns: **title | text**, or **date | title | text** (rendered "date — title"). Implicit numbering 01, 02… `{.now}` = current step (yellow dot), `{.next}` = upcoming step (dashed dot). `::: timeline {.chevrons}` renders the steps as colored chevrons.

**Phases** (1.26.0) — the heading form, as `cards` has it, for a step that carries detail: a project plan, a roadmap.
```markdown
::: timeline
### January to June — Scoping and setup
- Kick-off
- Workshop 1 · Brainstorm
### July — Pilot {.now}
A restricted group before the general rollout.
### September — Rollout {.next}
- Training plan
:::
```
`### date — title` opens a phase (the date under the dot, the title in its card; no ` — `, the whole heading is the title), `-` lines are its details, plain lines its text; `{.now}` `{.next}` `{.hero}` on the heading. The dots and their line stay on top, each phase's detail in a card under its dot.

### `cards` — up to 5, two forms
```markdown
::: cards
- Security | Hosted on a qualified infrastructure.
- Backups | Daily automatic backups to a second zone.
:::

::: cards {.numbered}
### Prepare
- **Ready-made plans**, tested.
- **Drills** on a schedule.

### React
Free text is allowed too. {.wide}
:::
```
One-line form: **title | text**. Heading form: `###` opens a card, `-` lines are its bullets, plain lines its text. `{.numbered}` on the block numbers the cards; `{.plain}` takes the theme's marker off (the shape or icon a brand puts on each card) — a marker is never replaced by an image in the title; `{.wide}` on a card spans the row; `{.right}` on the block puts the cards in a right column next to the text.

### `compare` — exactly 2 columns
```markdown
::: compare
### What I know
- We buy to build.

### What I don't know yet
- The fine detail of roles.
:::
```
Each `###` opens a column (the first light, the second dark; `{.light}` on the block makes both light); the `-` lines below are its bullets, plain lines its text.

### `statement` — the whole slide
```markdown
---
bg: lavender
---
::: statement
We are a product company that took twenty years to build.
— Jane Doe, CEO, September 4
:::
```
A statement fills the page alone, or under its title (`## A title` then the block). Beside a text or another block it is drawn small inside the page, in its flow — nothing written on the page is dropped — and the linter warns (`full-alone`). The same holds for `section`. *(1.37.1; until then the rest of the page was silently not drawn.)*
One paragraph, an optional attribution introduced by `— `. No title on this slide.

### `section` — a divider slide
```markdown
::: section
Why Northwind Ops?
:::
```
The part title, centered; a second line becomes a lead. `{.numbered}` adds the part number. No other content on the slide.

### `pills` — up to 8 short words
```markdown
::: pills
- Sovereign
- Modular
:::
```

### `logos` — a wall of images, up to 40
```markdown
::: logos
- ![Acme](assets/logo-acme.svg)
- ![Globex](assets/logo-globex.svg)
:::
```
Aligned on one height; denser above 18 logos. The alt text is the name.

## Blocks — data (1.15.0)

### `table` — a Markdown pipe table, up to 12 rows and 6 columns; 24 rows folded in two
```markdown
::: table
| Offer | Customers | Revenue |
|---|--:|--:|
| Starter | 1 240 | 0.4 M€ |
| Enterprise | 42 | 2.9 M€ | {.hero}
:::
```
Rows are `|`-separated cells (the edge pipes are optional). The row right above a `|---|` line is the **header**; without one, every row is a body row. `:--` `:--:` `--:` align a column left, center, right; a column whose cells all read as numbers aligns right by itself. `{.hero}` at the end of a row puts it forward (written before the closing pipe, it is read the same and never printed); `{.compact}` on the block tightens it (automatic above 7 rows). **Past 12 rows the table folds in two** (1.26.0): two tables of equal width side by side, the header repeated, the order running down the first half then the second; `{.hero}` lights its row alone. A folded half holds 3 columns at most, 24 rows in all; `{.split}` folds a shorter list on demand. Never fold a table by hand into pairs of columns. A cell is inline Markdown. Errors: no row (`table-rows`), more than 6 columns (`table-columns`), more than 24 rows, or past 12 with more than 3 columns (`max-items`), wider than the page (`overflow`, measured).

### `chart` — numbers drawn: `bar` (default), `hbar`, `line`, `pie`
```markdown
::: chart {.line}
series: 2025 | 2026
unit: k
- Jan | 12 | 14
- Feb | 12 | 15
- Mar | 13 | 17 {.hero}
:::
```
One item per bar, point or slice: **label | value**, and one more value per extra series (≤ 4), named by an optional `series: A | B` line. A value is a **number alone** — spaces as thousands separators, a `,` or `.` decimal mark, a unit around it tolerated (`42 %`, `€5.2M` read as 42 and 5.2); the thousands also in the deck's language: with both marks the last one is the decimal (`1,234.5`, `1.234,5`), a mark repeated groups thousands (`1,020,000`), and the other language's mark before exactly three digits too (`1,020` in `lang: en`, `1.020` in `lang: fr`) — and the unit is said once by `unit:`, printed after every value when it is a symbol (`%`, `€`, `k€`, `ETP`); a unit in words (`clients`, `PR par ETP et par mois`: a space, or more than four letters) is written once over the chart instead, and the values and ticks stand alone (since 1.70.0). `{.hero}` on an item: the bar in color and the others quiet, the slice forward with its share in the hole of the donut, a bigger dot on the line.

| Type | For | Max |
|---|---|---|
| `bar` | a few periods or categories, values on top of the bars | 12 |
| `hbar` | a ranking, long labels | 8 |
| `line` | a trend over many points; ticks on the left, one area under a single series | 24 |
| `pie` (`donut`) | the parts of one whole, with their shares listed beside | 6, one series |

**`{.podium}`** (since 1.71.0) draws a ranking: the items written in order, best first, one value each. The first three stand on the steps of a podium — the first in the middle, highest and lit, the second on its left, the third on its right — with their name and value over the step and their rank on it; the steps have a podium's heights, not the values'. The items after the third (8 at most in all) go on one line under it, « 4. Interstis 10 · 5. Talkspirit 9 ». Fewer than three: a warning.

```
::: chart {.podium}
unit: batailles
- Jalios | 24
- Wimi | 20
- LumApps | 17
- Interstis | 10
:::
```

**`{.balance}`**, **`{.gauge}`** and **`{.versus}`** (since 1.71.0) draw a number as a picture. `{.balance}` weighs two lines on a scale, the heavier pan down (the beam tilts with the ratio, 14° at most): a cost against a gain. `{.gauge}` gives each line (1–3) a half-circle dial filled to its value, the value in its middle; `target:` marks the dial, `max:` ends it (else 100 for a share in %, or a round step above the largest value), the same scale for every dial of the block. `{.versus}` reads two lines as before → after: the before small, an arrow with the change over it (the difference and its %, in points when the unit is %), the after large. One value per line for the three; two lines exactly for `{.balance}` and `{.versus}`.

```
::: chart {.gauge}
unit: %
target: 100
- CA | 97
- Dépenses | 103
:::
```

**`{.stacked}`** next to `{.bar}` or `{.hbar}` (since 1.69.0) piles the series in one bar per item instead of setting them side by side: each bar is a sum, its parts from the axis outwards in the order of `series:` (the first one at the base), its **total** at its end with the unit, each part's value written inside it when it has room (number alone, in white or ink as the part's colour asks), the series named in the legend, `{.hero}` on an item putting its whole bar forward. A negative part goes the other way from the axis and counts in the total. Same maxima (12 bars, 8 horizontal, 4 series), values numbers alone. `{.stacked}` with one series, or on a line or a pie, is the warning `chart-stacked` and draws nothing piled.

```markdown
::: chart {.bar .stacked}
unit: M€
series: Jamespot | Alinto
- 2025 | 5,46 | 2,2
- 2026 | 5,49 | 2,2 {.hero}
:::
```

The runtime draws it as SVG in the brand's colors (series: accent, deep, secondary, highlight), at the size of the layout (a Story screen, a Doc page, the right column of `{.right}`), with the decimal mark of `lang:`. It **arrives with motion** — bars grow from the axis, the line draws itself, the donut opens, the values land last — following the deck's motion mode; never in a Doc, a webpage, print, the editor, or for reduced motion. The numbers are also in the page as text (a hidden table), for a screen reader or a copy. Errors: no item (`chart-items`), a value that is not a number (`chart-value`, and `1,2,3`), too many items for the type (`max-items`), more than 4 series or more than one on a pie (`chart-series`), a negative slice; an unknown `{.type}` is a warning, and so is `{.stacked}` with one series or off bars (`chart-stacked`), and a value like `1,020` in a deck without `lang:`, which cannot say whether it is a thousand or a decimal (`chart-number`).

### `kpi` — the cockpit card: a figure, its details, one small visual, a message — up to 4 (1.39.0)
```markdown
::: kpi
### 🙂 Key roles covered
83 % | 10 roles out of 12 | ↗ +8 pts vs September
- Critical: no backup for the lead dev
dots: Covered = 10 | In progress = 1 | No backup = 1 {.empty}
> Last priority: name a backup.

### 😞 Pipeline
179 k€ | in October · 56 leads
bars: J = 122 + 780 | F = 151 + 210 | M = 215 + 222 | O = 87 + 92 {.partial}
series: Product A | Product B
unit: k€
target: 400–550
> Steady leads, smaller deals.
:::
```
`### title` opens a card (an emoji in it is the card's mood: the cards carry no theme marker). The first plain line under it is **the figure**, `value | label | delta`, drawn very big; `-` lines are details (3 at most); a **visual line** draws one small chart; `> ` is the closing message, in italics at the foot of the card. Everything else comes **in the order written** — a bullet under the visual stays under it.

| Visual | Draws | Values |
|---|---|---|
| `stack:` | one bar split into its parts: ratings, a split of a whole | `Rated 5 = 12 \| Rated 4 = 12 \| Rated 3 = 4`, 6 parts |
| `cells:` | one square per unit, in a row: 1 of 8 delivered | `Done = 1 \| In progress = 2 \| Planned = 5`, 40 units |
| `dots:` | one dot per unit, in a grid (12 → 4 × 3): roles covered, seats taken | as `cells:` |
| `bars:` | small columns over periods; `a + b` stacks the series named by `series:` | `J = 122 + 780 \| F = 151 + 210`, 12 columns |
| `hbars:` | a few horizontal bars with their value: a ranking against a threshold | `ColCom = 6,1 \| Sfb = 4,1`, 5 bars |
| `funnel:` | stages that narrow | `Pipeline = 90 \| Orders = 26`, 4 stages |
| `trend:` | a sparkline, the last value said | `J = 12 \| F = 14 \| M = 17`, 24 points |

A part is `label = value`, parts separated by `|`; a value is a number alone, the unit said once by `unit:`. `{.empty}` draws a part hollow (nothing there yet), `{.partial}` half fills a part of `stack:` `cells:` `dots:` (on its way) and hatches a column of `bars:` (a period not closed), `{.hero}` puts one column forward with its value. `{.ok}`, `{.warn}` or `{.error}` on a card's `###` title gives the card a **status**: its top edge in the brand's status colour (green, orange, red unless the brand says otherwise) and its delta in a colour that reads — the status is the deck's meaning, the colour stays the brand's. `target:` is one value (`5`, a dashed line) or a band (`400–550`): on `bars:` it is a band behind the columns, on `hbars:` a line, and the part of a bar past it takes the brand's highlight. Colors are the brand's chart series, on light and dark slides; the visuals are boxes, so the PowerPoint export has them as native shapes. On a Story screen, one or two cards. Errors: a card without a figure (`kpi-figure`), two visuals in a card, a value or a target that is not a number, ` + ` outside `bars:` (`kpi-visual`), more units or parts than the visual holds, more than 4 cards (`max-items`); warnings: more than 3 details (`kpi-details`), two messages (`kpi-message`).

A chart drawn in characters — `█ ▃ ▆`, `●●◐○`, `🟩🟥🟦`, four or more on a line, anywhere on a slide — is the warning **`text-chart`**: it is not on the brand, does not line up, and is text in the PowerPoint. In a card, `kpi`; on its own, `chart`.

## Blocks — diagrams (1.25.0)

### `diagram` — boxes and arrows (a Mermaid flowchart), or a list given a form

Two grammars in one block, told apart by the modifier. **No form**: the body is a **Mermaid flowchart** — the text Docs, GitHub and Notion draw — read and drawn by the runtime; no Mermaid runs.

```
::: diagram
flowchart LR
    A([Request]) --> B{Approved?}
    B -->|Yes| C[Ship]:::hero
    B -->|No| D[Revise]
    D -.-> A
:::
```

The first line is `flowchart` or `graph`, with `TD` (default), `LR`, `BT` or `RL`; a Story screen draws `LR` top-down. Then statements, one a line or separated by `;`. Nodes: `A[box]` `A(round)` `A([stadium])` `A((circle))` `A{decision}` `A{{hexagon}}` `A[(cylinder)]` `A[[subroutine]]`, a label in quotes when it holds brackets, `<br/>` for a new line; `A{.hero}` — the format's modifier — or Mermaid's own `A:::hero` puts a node forward (the one class read). In the editor a press on a box opens the source on its line. Edges: `-->` `---` `-.->` (dotted) `==>` (strong) `<-->` `~~~` (places, draws nothing), labelled `-->|Yes|` or `-- Yes -->`, chained `A --> B --> C`, grouped `A & B --> C`. Laid out in layers (ranks by longest path, order by barycenters, positions by least squares), drawn as SVG in the brand's colors, as tall as the slide has room for (it shrinks before the slide is zoomed, never under 14 px type, and grows into the room left, within its column; 1.30.0): a decision in the warm tint, a terminal (stadium, circle) in the deep color, the hero in the accent; a dark slide turns it. It arrives with motion — the nodes rank after rank, each edge drawing itself — within the deck's motion mode. The relations are also in the page as text, for a screen reader or a copy.

**Frames** — `subgraph id [Title]` … `end` draws a frame around the boxes named inside it, its title on top (wrapped to the frame's width down a top-down flow), frames in frames. A box sits in the frame it is first named in: a frame may list ids whose boxes and arrows are written elsewhere. The layout keeps a frame's boxes side by side in every rank and pushes the boxes that are not in it out of its width; a frame holds the labels of the arrows inside it. (1.30.0)

**With a form**, the body is a list of `- title | text` items, `{.hero}` on one:

| Form | For | Items |
|---|---|---|
| `{.tree}` | an org chart, a hierarchy: the indent is the parent, `- name \| role`; `{.tree .lr}` grows left to right | 2–14, and the layout's maximum |
| `{.cycle}` | a loop: cards on a ring, an arrow between each; `center:` names the whole | 3–6 |
| `{.radial}` | a hub and what hangs on it: `center:` names the hub (required), a spoke to each card | 3–8 |
| `{.pyramid}` | levels: the first item is the top; the bands left, the words beside | 2–6 |
| `{.funnel}` | stages that narrow: the first item is the widest | 2–6 |
| `{.steps}` | a staircase: each step a level higher — a maturity, a progression | 2–6 |
| `{.venn}` | sets that overlap; `center:` names what they share | 2–3 |
| `{.target}` | rings from the core out, the first item the core, each named by a leader | 2–5 |
| `{.matrix}` | four cases on two criteria: top left, top right, bottom left, bottom right; `x: left \| right`, `y: top \| bottom`, `center:` a label on the crossing | 4 |

A form's words are HTML (inline Markdown, edited in place like a card's); a tree's are drawn like a flowchart's, with elbow connectors.

**The intent changes the drawing**, as it does a card's: `explain` shows the diagram click by click (a flowchart node by node, each with the edges that reach it; a form card by card); `reveal` leaves the hero lit and the rest quiet, `decide` the same more gently; `prove` tightens the corners; a dark intent (`hook`, `problem`, `celebrate`, `act`) turns the colors.

Errors: `diagram-center` — a radial without its hub; `diagram-empty`; `diagram-type` — another Mermaid family, with the block that draws it (`pie` → `chart {.pie}`, `timeline`/`journey` → `timeline`, `mindmap` → `cards`…) or none; `diagram-syntax` — a line not read; `diagram-click` — `click`/`call`/`href` bind code to a node, and a deck is data; `diagram-form` — a list without a form; `max-items` — more than 10 nodes on a slide (7 on a Story screen, 14 on a Doc page or a webpage), or a form's count; `diagram-dense` — the drawing would need type under 14 px to fit. Warnings: `diagram-style` — `style`, `classDef`, `linkStyle`, `class`, `%%{init}%%` ignored, the brand colors the diagram; `diagram-subgraph` — an arrow to a frame's id (not drawn: an arrow goes to a box), or a frame that covers a box it does not hold or another frame; `diagram-form` — Mermaid lines under a form, an unknown form.

## Blocks — the contents page (next, #75)

### `agenda` — numbered parts and their sub-parts, built from the deck or written

```markdown
## Contents

::: agenda
:::
```

**Empty, it is the deck's own contents**, read again at every render — it never goes out of date when a slide moves, is added or renamed. The parts are the deck's `::: section` dividers (their first line); in a deck that has none, its `section:` labels (a part opens where the label changes). The sub-parts are the titles of the slides under each part. Never listed: the slide that holds an agenda, a divider, a `#` cover, or a title that repeats the one before it. A deck with neither dividers nor labels lists its slide titles as parts. An agenda that sits inside a part (repeated before each part, « where we are ») lights that part and quiets the others.

```markdown
::: agenda
- Results of the year | Revenue ; Customers ; Incidents handled
- The 2027 plan | Offer ; Hiring ; Budget
- Decisions to take {.hero}
- Annex {.plain}
:::
```

**Written, it says what the author wrote** — a contents page that is not the deck's (a meeting's agenda, a programme): one item per part, **part | sub-part ; sub-part**, the sub-parts optional. `{.hero}` on an item lights that part, `{.plain}` leaves it unnumbered (an annex). As soon as one item is written, the deck is not read.

Parts are numbered `1.` `2.`, sub-parts lettered `a.` `b.` — the numbers are the block's, never written. One to three columns by length (up to 8 lines one, up to 18 two, more three; one on a Story screen or beside a text with `{.right}`, two on an A4 page); a part never splits across two columns. `{.parts}` on the block keeps the parts alone, without their sub-parts. The look is the brand's: numbers and letters in its primary, words in its ink, a rule above each part; on a dark slide, white words and highlight numbers. The numbers are text, so the PowerPoint export has them as native text.

Warnings: `agenda-long` — more than 8 parts or 30 lines, a page nobody reads (keep the parts with `{.parts}`, group the slides into fewer parts, or write a shorter one); `agenda-empty` — an empty agenda in a deck with nothing to list; `agenda-line` — a line in the block that is not `- Part | sub-part ; sub-part`, not drawn. A part without sub-parts is fine. An agenda past the page is the measured `overflow`, as for any block.

In a long document (`layout: doc`) the contents come by themselves from the chapters (above); `agenda` is for slides, a memo, a story or a webpage.

### Not yet: `principles`, `quote`
Reserved names; a block outside the vocabulary is **a linter error**, not a warning. See the PRD for the V2 families (data, rhythm) and V3 (Jamespot graph, interaction).

## Brand decor (1.49.0)

A charter is more than colours: a corner shape, a band along an edge, curves on the dark pages, a glow. The brand brings them once, under `decor:`, and every deck in that brand wears them. The deck never names one; `decor: none` in its header takes them all off.

```yaml
decor: quarter waves          # ready elements, by name: quarter glow waves band dots — and mark circles, the engine's shape (the old watermark)
```

```yaml
decor:                        # or named elements of the charter's own, 10 at most
  halo:
    svg: halo.svg             # an SVG beside the brand.yaml (or its https URL), or a ready element's name
    place: corner-br          # corner-tl corner-tr corner-bl corner-br | edge-top edge-bottom edge-left edge-right | full
    size: 40                  # % — of the page's short side for a corner, the thickness of an edge; `full` covers the page
    tint: accent              # a colour of the brand: primary accent highlight secondary ink lavender wash butter card white, or chart-1 … chart-6 (its chart-colors)
    fade: highlight           # optional: a second colour of the brand — the drawing's gradients go from the tint (their dark stops) to it (their light ones)
    on: light cover           # the pages: all | cover | opening | section | dark | light | an intent (hook, act…), several with spaces
    layouts: slide memo       # optional; all of them by default, except that `full` leaves story out (a 16:9 drawing cropped to a phone)
    opacity: .5               # 0.05 to 1
    off: section              # optional: pages it never goes on, in the words of `on`
    turn: 1/5                 # optional: of the pages it goes on, the 1st of every 5 — elements that take turns (five chapter pages)
```

- **An element is an SVG file — never a PNG, never a JPEG**: a drawing takes the brand's colours and stays sharp at every size, a picture can do neither. It is rebuilt by the logo's allowlist (no script, no handler, no link out, no picture inside) and **every colour it carries is replaced by its `tint`** — a charter element is always drawn in the brand's colours. Its gradients and opacities stay.
- **A corner element is drawn for the bottom-right corner**, anchored there whatever its proportions; the engine mirrors it for the other three.
- **Taking turns.** Several elements with the same pages and `turn: 1/3`, `2/3`, `3/3` share them: the pages are counted in the deck's order, each element takes its own of every three — a charter's chapter pages each in another colour. `off` takes pages away from `on` (`on: all` + `off: opening section`).
- **Where it goes.** `cover` is the opening `#`, `hook`, `celebrate` and a `section`; `opening` the opening `#` alone, `section` a `section` page alone (a charter that draws its cover and its chapter pages each their own way); `dark` is a page on `indigo`, `accent` or `sky`; `light` every other page. Never on a slide whose photo is its `.cover`. On a memo, a long document and a web page — one flow — the corners and the page-sized drawings go on the first page only, half the size a slide gives a corner; the edges go on every page.
- **Exports.** PDF and images are the page as drawn; in a PowerPoint the decor is the slide's background picture, behind the native text; a story screen is a phone page like any other.
- **`watermark:` is the old name.** A brand that says `watermark: mark | circles | none` keeps its look: it reads as `decor: mark | circles | none`. When both are written, `decor:` wins.

## Brand colours and cover (2026-11-12)

What a charter decides of its colours beyond the four, and of its cover — once in the brand, never in the deck. Left out, each one is the look every brand had before.

| Key | Value | What it does |
|---|---|---|
| `title-color` | `"#rrggbb"` | The titles (`#`, `##`) of the light pages — white, wash, lavender, butter — in their own colour, beside the text's `ink`. A dark page, a sheet of colour and the quiet title of `reveal` keep theirs. Kept only when it reads at **3:1** on all four light pages (large text); under it the titles keep the `ink` and the linter says why (`brand-contrast`). |
| `chart-colors` | up to six `#hex`: `["#1F3A68", "#2E7D9A", "#6A9F3B"]` or `"#1F3A68,#2E7D9A,#6A9F3B"` (no space before a `#`: the brand file reads ` #` as a comment) | The colours of `chart` and `kpi` visuals on a light page, in that order: the series take the first four, a pie's slices all six. A place left empty keeps the theme's colour; a dark page keeps its own, drawn to be read on it. The PowerPoint export makes them its theme's six accents. |
| `status-ok` · `status-warn` · `status-error` | `"#rrggbb"` | The colours a `kpi` card wears when its title says `{.ok}`, `{.warn}` or `{.error}` (default a green, an orange, a red that read on white). The card's delta takes the colour when it reads at 4.5:1 on white, else the same hue darkened until it does. |
| `cover-case` | `normal` · `upper` | `upper`: the cover's title in capitals (a Slide's, a Story's, a Doc's cover page). The source keeps the words as written; the PowerPoint writes them with its own capitals setting. Dividers keep their case. |
| `cover-bg` | `intent` · `white` · `primary` | the cover's page: the colour its intent gives (default), a white page, or the deep colour. A Doc's cover page keeps its own. |

## The linter

Errors (block the PDF export): unknown or higher `format`; unknown `layout`; unknown `bg`; block outside the vocabulary; nested block; slide without a title except `statement`/`quote`/`section`; too many items for the block; `compare` without two columns; **`code-debris`** — syntax that would be printed as words: a code fence, a modifier alone on a line, an image that does not close, a slide's setting under its title (only with a value the format knows), a line of HTML; **`stray-fence`** — a fence written with anything but three ASCII colons (`:: cards`, `:[x] cards`), or a `:::` that closes nothing; **`loose-heading`** — a `#` heading outside a block, printed as text; more than one `.right` image; **`missing-asset`** — a referenced file that does not exist next to the `.jmd` (CLI and MCP, which see the disk); **overflow measured in the DOM** (content reaches below 660 px on a slide, below 1730 of the 1810 units of a Doc page, or text overflows its box) — once the auto-fit has given up: a body that would fit at 85 % or more is shown at that zoom (its rendered width kept) and the finding is the **`fit` warning** instead, with the zoom in its message.

Warnings: title > 60 characters; lead > 200; an agenda too long, empty, or with a line it does not read (`agenda-long`, `agenda-empty`, `agenda-line`); three consecutive slides on the same colored background; slide without notes; **`decor-crowds`** — a brand element (other than a page-sized drawing) lies under more than a tenth of a page's words, measured line by line in the DOM; `fit` — the body shown smaller so that it fits (in edit mode, a dotted line at the limit with the zoom); `asset-not-embedded` — in the browser, a dropped deck that references files it cannot read; **`brand-contrast`** — the brand's `title-color` does not read at 3:1 on a light page, so the titles keep the text colour (the DOM lint, which knows the brand).

The linter speaks the format an agent reads:

```json
{ "slide": 4, "block": "metrics", "rule": "max-items", "message": "5 items, maximum 4: remove an item or use another block" }
```

## Editing

The runtime edits a slide by editing its source lines (`E`), in a panel or in place (click a text). The rewrite is a line-range replacement: the parser keeps every slide's and every node's line range (`start`, `map`), and the renderer stamps `data-line` / `data-col` on each text, so what is not edited is never touched. A file opened, untouched and saved is byte-identical.

## Versioning

`format: jmd/3` at the top. The runtime reads any version ≤ its own and refuses a higher one with a clear message.

**A word that changes meaning moves the format up; adding a word, a block or a modifier never does.** The runtime keeps what the words of each past format meant (`UPGRADES` in `runtime/jmd-core.js`): `parse()` brings a document written in an older format up to the current meaning, step after step, and every reader — the render, the linter, the exports, the store's measures — sees the current meaning. The source is never rewritten by reading it: a `jmd/1` deck edited in place stays `jmd/1` and reads as it always did; the linter says, as an info, what it read differently. Moving a deck up is an explicit act (the editor's layout chip writes today's format with today's word). Each step has a frozen fixture in `tools/test.mjs`, so a missing step breaks a test, not a deck. The runtime's version (`1.38.0`) says what draws; the format's (`jmd/2`) what the words mean — only the second is in the file, and the latest runtime reads every past format.

| Format | Since | What changed meaning |
|---|---|---|
| `jmd/1` | 0.1 | — |
| `jmd/2` | 1.38.0 | `layout: doc` is the long document; the A4 page per `---` of `jmd/1`'s `doc` is `memo` |
| `jmd/3` | next | `layout: memo` flows over its pages, with no cover and no contents; the A4 page per `---` of `jmd/2`'s `memo` is `memo` with `pages: fixed` |
