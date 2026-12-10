# Multi-select and Batch Delete Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps
> use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Piece 2 of the write operations: a multi-select mode (long
press, the toolbar's Select, the item menu's Select) with a compact
details line under each item, the title bar holding the actions, and
batch delete with "Undo all".

**Architecture:** A new `POST FOLDER/?details` (write_details.go)
answers the details line's facts for up to 200 names from the cached
media info. The page gains `mode.js` (the mode, selection, title-bar
actions) and grows `details.js` (batching and the line's text); both
are included only with writes on. Batch delete reuses `trashItems` and
the server's queue from piece 1.

**Tech Stack:** Go 1.24+, plain JavaScript in the page templates,
`node:test`, Playwright browser tests.

**Spec:** `docs/superpowers/specs/2026-12-10-write-operations-design.md`
(piece 2: `POST FOLDER/?details`, Gestures, The mode, The details line,
Running an operation's "Many items"). Builds on PR #533 (piece 1).

## Global Constraints

- With writes off, `testdata/test-modernindex.html` is byte for byte
  unchanged: no edits to files every page includes (`util.js`,
  `data.js`, `density.js`, `list.js`, `grid.js`, `main.js`,
  `page-theme/*`). New page code lives in `mode.js`, `details.js`,
  `select.js`, `write.js`, `write.css`, inside `{{if .Write}}`.
- `?details` exists only when `write.enabled` and any operation is on;
  at most 200 names a request; it never fails as a whole (a name it
  can't read gets just its size); same request checks as `?write`
  (POST, `application/json`, same origin), and it's a read, so a
  read-only folder still answers.
- Details line formats (spec): size `850K` `4.2M` `12M` `1.3G` `2T`;
  frame `480p` `720p` `1080p` `1440p` `4K` `8K` by the shorter side
  ±2%, else `4032×3024`; length `0:42` `1:02:05` `26:03:10`; bitrate
  `24.5Mb/s` `850Kb/s`. Lines: file `4.2M`; photo `4032×3024 · 3.8M`;
  video `4K · 24.5Mb/s · 0:42 · 412M`; audio `3:12 · 320Kb/s · 7.4M`.
- Long press: 500 ms, moving < 10 px, mouse or touch; it cancels the
  click it would end in.
- Folders can hold tens of thousands of entries: selection is a `Set`
  of names; Select all covers items not in the DOM; details are asked
  only for items within ~300 px of the screen, a few batches at a time;
  nothing walks every entry per frame or per DOM mutation.
- Every spring, stagger and bounce has a reduced-motion form (an
  instant change).
- Nothing permanently deletes; a batch delete is one `?write` delete
  request (≤ 1000 names), each item queued with its own id and
  tombstone, as in piece 1.
- US spelling; markdown ≤ 80 columns; don't commit `make lint`'s
  reformatting of `docs/superpowers/`.

## Review Focus

1. Select all with a filter typed: only the filtered items, including
   ones not in the DOM; clearing the filter doesn't select the rest. →
   Task 4 test.
2. A long press that turns into a scroll (moves ≥ 10 px) neither enters
   the mode nor blocks the scroll; a long press never opens the item. →
   Task 3 test.
3. Batch delete of a mix where some are refused (a missing name, a
   mount point): the refused ones stay selected, shake, and the toast
   counts them; the queued ones get tombstones and "Undo all" undoes
   only those. → Task 5 test.
4. Rows rebuilt by scrolling keep their checkbox state and their
   details line without a new request (cached per name). → Task 3 and
   Task 2 tests.
5. Names needing escaping (`Trip #1`, `a&b "c".txt`, `<b>x</b>.txt`)
   through `?details`, the selection, the title bar count and the
   toast. → Task 1 and Task 5 tests.

---

### Task 1: `POST FOLDER/?details`

**Files:**

- Create: `pkg/gowebserver/write_details.go`
- Modify: `pkg/gowebserver/customindex.go` (mount the handler beside
  the write handler), `pkg/gowebserver/request_metrics.go` (handler
  label `details`), `install/prometheus/README.md` (the label)
- Test: `pkg/gowebserver/write_details_test.go`

**Interfaces:**

- Consumes: piece 1's request checks in `write.go` (`sameOrigin`, the
  content type and method checks, `writeJSON`), `mediaInfoHandler.build`
  (`mediainfo.go`, cached, headers only; ffmpeg only when the parsers
  lack length or frame size and ffmpeg is there).
- Produces: `POST FOLDER/?details` `{"names":[...]}` →
  `{"results":[{"name","size","w"?,"h"?,"duration"?,"bitrate"?,"taken"?}]}`
  in request order. `duration` in seconds (float), `bitrate` in bits/s,
  `taken` RFC 3339. A name that is invalid (`/`, `\`, `..`, NUL) or
  missing gets `{"name","error":"not-found"|"invalid"}`.

- [ ] **Step 1: Write the failing tests:** `TestDetailsPhoto` (a photo
  from `MustMediaFile()` → `w`, `h`, `size`, `taken`), `TestDetailsVideo`
  (a video fixture → `duration`, `w`, `h`), `TestDetailsPlainFile`
  (size only), `TestDetailsNames` (`Trip #1`, `a&b "c".txt` round-trip;
  `../x` → `invalid`; missing → `not-found`; order kept),
  `TestDetailsLimit` (201 names → 400 `invalid`), `TestDetailsChecks`
  (GET → 405, text/plain → 415, cross-site → 403, writes off → no
  handler: the listing answers), `TestDetailsReadOnly` (inside an
  archive folder → 200 with results), `TestDetailsCached` (the second
  request for a name doesn't parse the file again: count `build` calls
  through a seam).
- [ ] **Step 2: Run** `go test -race -run TestDetails ./pkg/gowebserver/`
  — FAIL.
- [ ] **Step 3: Implement.** Diagnostics: one line per request
  (`server details`, counts only, no names).
- [ ] **Step 4: Run** the same, then `make test`.
- [ ] **Step 5: Commit** "Writes: FOLDER/?details, the select mode's
  facts per item".

### Task 2: The details line (page)

**Files:**

- Modify: `pkg/gowebserver/template/custom-index/details.js`
- Test: `template/custom-index/test/details.test.js`

**Interfaces:**

- Consumes: Task 1's answer; piece 1's `fmtSize`, `fmtFrame`,
  `fmtLength`, `fmtBitrate`.
- Produces:
  - `detailsLine(entry, facts) -> string` (`' · '` joined; kind from
    the entry: file, photo, video, audio; only `size` until facts
    arrive).
  - `detailsWanted(names)`: queues names; sends `?details` batches of
    ≤ 200, at most 2 in flight; skips names already cached or in
    flight.
  - `detailsCached(name) -> facts | undefined`, and an event the mode
    listens to (`gows-details`, `detail: {names}`) when facts arrive.

- [ ] **Step 1: Write the failing tests:** `detailsLine` for the four
  spec examples exactly (`4.2M`; `4032×3024 · 3.8M`;
  `4K · 24.5Mb/s · 0:42 · 412M`; `3:12 · 320Kb/s · 7.4M`); size only
  before facts; absent fields left out; `detailsWanted` batches 450
  names as 200+200+50 with at most 2 in flight; a name asked twice is
  sent once; a cached name isn't sent; a failed batch can be asked
  again; names are sent as given (`Trip #1`).
- [ ] **Step 2: Run** `make test-js` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `make test-js`, then `make test` (regenerate the
  writes-on golden).
- [ ] **Step 5: Commit** "File browser: the details line and its
  batched requests".

### Task 3: The mode

**Files:**

- Create: `pkg/gowebserver/template/custom-index/mode.js` (included
  after `details.js` inside `{{if .Write}}` in `custom-index.html`)
- Modify: `select.js` (the menu's Select; long press beside the swipe
  handling), `write.css`
- Test: `template/custom-index/test/mode.test.js`

**Interfaces:**

- Consumes: Task 2; `list.restyle(list.anchor())` (list.js's existing
  re-measure, which density.js uses); `gowsHoverPanel.close()`; piece
  1's `itemElement`, `itemName`, `tombstones`.
- Produces: `enterMode(firstName?)`, `leaveMode()`, `inMode()`,
  `selected` (a `Set` of names), `toggle(name)`, `selectRange(from,
  to)`; `html.selecting` while in the mode.

Behavior (spec, The mode):

- Enter by long press on a row or tile (that item selected), the
  toolbar's Select button (added by `mode.js` to the toolbar when
  writes are on and the folder is writable), or the item menu's Select.
  Leave by Done or Escape (Escape first closes an open menu).
- **Rows** grow to make room for the details line under the name
  (CSS under `html.selecting`), then `list.restyle(list.anchor())` so
  the virtualized list re-measures and keeps its place. **Tiles**
  can't change their layout (`grid.js` isn't edited): they shrink a
  little in place (`transform: scale(.94)`, so they spread apart) and
  show the details line as a band inside the tile's bottom.
- Checkboxes pop in with a spring and a 20 ms stagger, only for items
  on screen; the details fade up. Leaving reverses it.
- Tap or click toggles (with a scale bounce and a drawn checkmark);
  Shift+click selects the range in the list's or grid's order;
  Ctrl/Cmd+click toggles; Space toggles the focused item. In the mode
  nothing opens: not the slideshow, not a folder, not a file.
- Hover previews and hover panels are closed on entering and stay shut
  in the mode (capturing listeners on the list and grid containers stop
  the events the hover panels start from; no edit to page-theme).
- Rows and tiles rebuilt by the virtualized list and grid get their
  checkbox and details line again (the MutationObserver piece 1 uses
  for tombstones, a lookup per added node), from `selected` and
  `detailsCached` — no new request (Review Focus 4).
- A tombstoned item can't be selected.
- A read-only folder: no Select button; a long press shakes and toasts
  as piece 1's right-click does.

- [ ] **Step 1: Write the failing tests:** long press (500 ms, still)
  enters with the item selected and no click; a press that moves 10 px
  doesn't enter and doesn't stop the scroll (Review Focus 2); the
  toolbar Select and the menu's Select enter; Escape and Done leave;
  toggling, Shift range, Ctrl toggle, Space; nothing opens in the mode;
  a rebuilt row keeps its check and line with no request; details are
  asked for on entering for the items on screen; hover panels stay
  shut; read-only: no button, a long press shakes; reduced motion: no
  springs.
- [ ] **Step 2: Run** `make test-js` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `make test-js`, `make test` (writes-on golden).
- [ ] **Step 5: Commit** "File browser: multi-select, entered by a long
  press".

### Task 4: The title bar holds the actions

**Files:**

- Modify: `mode.js`, `write.css`
- Test: `template/custom-index/test/mode.test.js`

**Interfaces:**

- Consumes: Task 3.
- Produces: the action bar in the page header (over `#title`) and in
  the toolbar (over `#tb-title`, once the title has traveled into it):
  the count ("3 selected"), Select all, Clear, Trash (Task 5 wires it),
  Done.

Behavior:

- Entering: the title gives way to the count, the actions spring in
  beside it; leaving reverses it. The count animates when it changes.
  Both places show the same bar; the one on screen is the one the
  title-travel shows (read page-theme.js's title travel; follow it, don't
  edit it).
- Select all selects every item the filter shows now, in the list and
  the grid, including items not in the DOM (Review Focus 1); Clear
  empties the selection; an empty selection disables Trash.
- An operation that applies to only some selected items is disabled
  with the reason in its tooltip (Trash: tombstoned items are never
  selected, so it applies to all).

- [ ] **Step 1: Write the failing tests:** the count text and
  pluralization ("1 selected", "3 selected"); Select all with a filter
  selects only the filtered items, including ones beyond the rendered
  rows, and clearing the filter afterwards doesn't add the rest; Clear;
  Trash disabled when empty; the bar mirrors into the toolbar; names in
  the selection never reach the bar as HTML.
- [ ] **Step 2: Run** `make test-js` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `make test-js`, `make test` (writes-on golden).
- [ ] **Step 5: Commit** "File browser: the title bar holds the
  selection's actions".

### Task 5: Batch delete and Undo all

**Files:**

- Modify: `write.js`, `mode.js`, `write.css`
- Test: `template/custom-index/test/write.test.js`, `mode.test.js`

**Interfaces:**

- Consumes: piece 1's `trashItems(names)`, `tombstone`, `undoDelete`,
  `undoLatest`; Task 4's Trash button.
- Produces: `undoAll(ids) -> Promise` (one `undo` request with every
  id); the toast "3 items moved to the trash · Undo all".

Behavior:

- Trash in the bar calls `trashItems([...selected])` (one request;
  more than 1000 names go as several). Each queued item falls (a 30 ms
  stagger, at most 12 animated; the rest just become tombstones) and
  gets its tombstone; the queued ones leave the selection; the mode
  stays.
- Refused items stay selected and shake; the toast counts them with
  `refusalWords` of the first reason ("2 couldn't be moved: …")
  (Review Focus 3).
- The toast offers **Undo all** for the batch's ids while any of them
  is undoable; it undoes them in one request; each item flies back (a
  stagger, at most 12 animated). Ctrl/Cmd+Z and a shake undo the latest
  batch whole (a single delete is a batch of one).
- The window's end is per item, as in piece 1.

- [ ] **Step 1: Write the failing tests:** three selected → one delete
  request with three names, three tombstones, the toast with Undo all;
  Undo all → one undo request with three ids, three items back; a mixed
  batch (one refused) → two tombstones, the refused one still selected
  and shaken, the toast counts 1 refused, Undo all sends two ids
  (Review Focus 3); 1001 names → two requests; Ctrl+Z undoes the whole
  latest batch; only 12 falls animate for 40 items; escaped names in
  the toast are text.
- [ ] **Step 2: Run** `make test-js` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `make test-js`, `make test` (writes-on golden).
- [ ] **Step 5: Commit** "File browser: trash a selection, undo it
  all".

### Task 6: Browser tests, docs, GIFs

**Files:**

- Create: `pkg/gowebserver/template/custom-index/browser/select.browser.js`
- Modify: `CLAUDE.md` (`mode.js`, `details.js`, `write_details.go`),
  `README.md` (Writing: multi-select, Undo all)
- GIFs (not committed): the plan workspace's `gifs/`

- [ ] **Step 1: Browser tests** (Chromium and Firefox; touch ones in
  Chromium): long press enters (mouse; touch); the details line shows
  real facts for a photo and a video; Select all with a filter; select
  three and Trash → three tombstones, the files still on disk, then in
  `<XDG_DATA_HOME>/Trash/files`; Undo all → all back, the trash
  unchanged; a reload mid-window keeps the three tombstones; Done
  leaves and the rows are their usual height; nothing opens in the
  mode; writes off: no Select button. The server runs with
  `-write.delete.undo=5s`.
- [ ] **Step 2: Run** `make test-browser HEADLESS_BROWSERS=chromium`
  then `HEADLESS_BROWSERS=firefox` (a make variable). Known failure:
  player.browser.js "without ffmpeg the preview is the video's own
  frame".
- [ ] **Step 3: Docs,** then `make lint`; revert its reformatting of
  `docs/superpowers/`.
- [ ] **Step 4: GIFs** with a throwaway Playwright script in the
  scratchpad and Pillow from the scratchpad's venv (no ffmpeg on
  PATH), 720×450, under 3 MB each, looping: entering the mode (long
  press), selecting with a range, Select all with a filter, Trash of a
  selection with Undo all, and one in the dark theme. Read a frame of
  each.
- [ ] **Step 5: Commit** "File browser: browser tests for multi-select;
  docs".
