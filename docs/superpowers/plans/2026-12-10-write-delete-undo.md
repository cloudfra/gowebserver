# Delete with Undo Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps
> use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rework PR #533's delete to the updated design: a 15 s
server-side undo queue, no confirmation, a fall-and-tombstone
animation, and the touch gestures by direction (swipe right: actions in
line; swipe left: a photo's or video's details in line).

**Architecture:** A process-wide `writeQueue` (new `write_pending.go`)
holds queued deletes with a commit closure each, behind a clock
interface. `writeHandler` queues instead of trashing, adds `op: "undo"`
and `GET ?write&ids=`, and the listing carries the folder's queued
deletes in `GOWS.write.pending`. The page (`write.js`, `select.js`, new
`details.js`) draws a tombstone as an overlay inside the item's own row
or tile, reapplied whenever the virtualized list or grid rebuilds it.

**Tech Stack:** Go 1.24+ (`net/http`, OpenTelemetry), ufs
`c3ac4ba`, plain JavaScript in the page templates, `node:test`,
Playwright browser tests.

**Spec:** `docs/superpowers/specs/2026-12-10-write-operations-design.md`
(piece 1, and the sections Undo, Gestures, Running an operation). It
replaces the earlier plan `2026-12-10-write-delete.md`'s page flow; the
server's checks, trash and metrics from that plan stay.

## Global Constraints

- Anti-goal: a user's file or folder is only ever removed through a ufs
  filesystem opened in trash mode (`ufs.localfs.trash=true&ufs.localfs.trashUnavailable=error`),
  never `os.Remove`/`os.RemoveAll`.
- Anti-goal: a delete can't be taken back in its window. Time crosses
  the wire only as `remaining` milliseconds; the page ends the window
  1 s early (`UNDO_MARGIN_MS = 1000`).
- `write.delete.undo` default `15s`, flag `-write.delete.undo`, field
  `Config.Write.Delete.Undo time.Duration`; `0` trashes at once (no
  tombstone); negative refuses to start.
- A finished queued item's state is kept for 10 minutes
  (`writeQueueKeep = 10 * time.Minute`).
- States: `pending`, `committed`, `canceled`, `failed`; an id the
  server doesn't know answers `unknown`.
- Graceful stop commits what's queued; nothing about the queue is
  written to disk.
- No confirmation before a delete. Ctrl/Cmd+Z undoes the page's latest
  queued delete.
- With writes off, `testdata/test-modernindex.html` is byte for byte
  unchanged. All new page code lives in `write.js`, `select.js`,
  `details.js` and `write.css`, included only inside `{{if .Write}}`.
  `list.js`, `grid.js`, `data.js` and `main.js` are not edited.
- Folders can hold tens of thousands of entries: the list and grid stay
  virtualized; nothing in this plan walks every entry per frame or per
  DOM mutation.
- Every motion has a reduced-motion form (a fade or an instant change).
- Diagnostics lines stay free of names (`anon`, `errCategory`); error
  messages never carry absolute paths.
- Metrics keep their names (`write_operations_total{op,result}`,
  `write_items_total{op,result}`, `write_operation_duration_seconds{op}`);
  `op` gains `undo`. Rules, dashboard and `install/prometheus/README.md`
  change with them.
- US spelling; markdown lines ≤ 80 columns; don't commit `make lint`'s
  reformatting of `docs/superpowers/`.

## Review Focus

1. A queued item disappears from disk during its window (someone else
   deleted it): the commit fails `not-found`, and the page drops the
   item with a toast instead of bringing it back. → Task 3 and Task 5
   tests.
2. Undo pressed as the server commits: the server answers `committed`;
   the page collapses the tombstone and says "Already in the trash", no
   error. → Task 5 test.
3. The server crashed or restarted mid-window: the page's status poll
   gets `unknown`; the item is restored with "The delete was canceled".
   → Task 5 test.
4. Two pages: page B, opened before page A's delete, trashes the same
   item: it gets page A's id and the time left, not a second delete. →
   Task 3 test.
5. Names that need escaping (`Trip #1`, `a&b "c".txt`, `café`) through
   delete, undo, `GET ?write&ids=`, `GOWS.write.pending` and the
   tombstone's text. → Task 4 and Task 5 tests.

---

### Task 1: The undo setting

**Files:**

- Modify: `pkg/gowebserver/config.go` (`WriteDelete`, flags, validation,
  `String()`)
- Modify: `README.md` ("Writing" section)
- Test: `pkg/gowebserver/config_test.go`

**Interfaces:**

- Produces: `WriteDelete.Undo time.Duration` (yaml `undo`), default
  `15 * time.Second`.

- [ ] **Step 1: Write the failing tests** `TestWriteDeleteUndoDefault`
  (`Load` with no flags → `conf.Write.Delete.Undo == 15*time.Second`),
  `TestWriteDeleteUndoYAML` (`undo: 3s` → 3 s; `undo: 0s` → 0),
  `TestWriteDeleteUndoFlag` (`-write.delete.undo=2s` → 2 s),
  `TestWriteDeleteUndoNegative` (`-1s` → `Load` returns an error naming
  `write.delete.undo`).
- [ ] **Step 2: Run**
  `go test -race -run TestWriteDeleteUndo ./pkg/gowebserver/` — FAIL.
- [ ] **Step 3: Implement** the field, the flag
  (`"How long a delete waits, undoable, before it goes to the trash; 0: at once."`),
  the default, the check, and `String()`. README: one sentence under
  Writing on the 15 s undo and the flag; replace "which asks first"
  (there's no confirmation now).
- [ ] **Step 4: Run** the same command — PASS; then `make test`.
- [ ] **Step 5: Commit** "Writes: write.delete.undo, how long a delete
  can be undone".

### Task 2: The queue

**Files:**

- Create: `pkg/gowebserver/write_pending.go`
- Test: `pkg/gowebserver/write_pending_test.go`

**Interfaces:**

- Produces (exact):

```go
type writeClock interface {
    Now() time.Time
    AfterFunc(d time.Duration, f func()) writeTimer
}
type writeTimer interface{ Stop() bool }

// pendingStatus is one queued item's state, as the page is told it.
type pendingStatus struct {
    ID        string `json:"id"`
    Name      string `json:"name,omitempty"`
    // State: pending, committed, canceled, failed, unknown.
    State     string `json:"state"`
    Remaining int64  `json:"remaining,omitempty"` // ms, pending only
    Error     string `json:"error,omitempty"`     // failed only
    Message   string `json:"message,omitempty"`
}

func newWriteQueue(clock writeClock) *writeQueue // realClock{} in production
// Enqueue queues commit to run after d. scope is the writeSetup the
// item belongs to (one per handler); a pending item with the same scope,
// dir and name is returned instead of queuing a second.
func (q *writeQueue) Enqueue(scope any, dir, name string,
    d time.Duration, commit func() writeResult) pendingStatus
func (q *writeQueue) Undo(id string) pendingStatus
func (q *writeQueue) Status(id string) pendingStatus
// Pending is by commit time; never nil.
func (q *writeQueue) Pending(scope any, dir string) []pendingStatus
// Close commits all pending now and waits for them; a later Enqueue
// commits at once.
func (q *writeQueue) Close()
```

- Ids: 16 random bytes, hex (`crypto/rand`). Finished states are kept
  for `writeQueueKeep` (10 min) after they finish, then `Status`
  answers `unknown`.
- A commit runs on its own goroutine (the timer's), outside the queue's
  lock; `committed` when the result is `OK`, else `failed` with its
  `Error`/`Message`. An `Undo` that arrives while a commit runs answers
  the commit's outcome (it waits for it), never `canceled`.

- [ ] **Step 1: Write the failing tests** with a fake clock whose
  `Advance(d)` fires due timers synchronously:
  - `TestQueueCommitsAfter`: Enqueue `d=15s` → status `pending`,
    `Remaining == 15000`; Advance 14 s → still pending, `Remaining ==
    1000`, commit not called; Advance 1 s → commit called once, status
    `committed`.
  - `TestQueueUndo`: Undo before → `canceled`, commit never called,
    even after Advance 20 s.
  - `TestQueueUndoTooLate`: after commit → Undo answers `committed`.
  - `TestQueueFailed`: commit returns `{OK:false, Error:"not-found",
    Message:"..."}` → `failed` with both.
  - `TestQueueSameItem`: Enqueue same scope/dir/name twice → same ID,
    commit runs once; a different scope with the same names → two ids.
  - `TestQueuePending`: two items in `("", "a")`, one in `("", "b")` →
    `Pending(scope, "a")` gives the two by commit time with names; after
    one commits it isn't listed; `Pending` of an empty folder is `[]`,
    not nil.
  - `TestQueueForgets`: Advance past 10 min after commit → `unknown`;
    an id never issued → `unknown`.
  - `TestQueueClose`: Close commits every pending item before
    returning; Enqueue after Close commits at once and answers
    `committed` or `failed`.
  - `TestQueueUndoDuringCommit`: a commit that blocks on a channel;
    Undo in another goroutine returns only after it's released, with
    `committed`.
- [ ] **Step 2: Run** `go test -race -run TestQueue ./pkg/gowebserver/` — FAIL.
- [ ] **Step 3: Implement** `write_pending.go` (a mutex, a map by id,
  an index by scope+dir+name for pending items; `realClock` wraps
  `time.Now`/`time.AfterFunc`).
- [ ] **Step 4: Run** the same command with `-count=20` — PASS.
- [ ] **Step 5: Commit** "Writes: a queue that commits a delete after
  its undo window".

### Task 3: Queued deletes, undo and status on the server

**Files:**

- Modify: `pkg/gowebserver/write.go`, `pkg/gowebserver/trash.go`,
  `pkg/gowebserver/write_mounts.go` (`writeSetup.queue`),
  `pkg/gowebserver/httpserver.go` (one queue; `Close` after `wait()`)
- Modify: `install/prometheus/rules/*`, its test,
  `install/grafana/dashboards/*`, `install/prometheus/README.md` (only
  for `op="undo"`, if any of them list ops)
- Test: `pkg/gowebserver/trash_test.go`, `write_test.go`,
  `httpserver_test.go`

**Interfaces:**

- Consumes: Task 1's `Undo`, Task 2's queue.
- Produces:
  - `writeSetup.queue *writeQueue` (shared by all setups `writeSetups`
    returns; created there with `realClock{}`; tests may set their own).
  - `writeResult` gains `ID string json:"id,omitempty"` and
    `Remaining int64 json:"remaining,omitempty"`.
  - `writeRequest` gains `IDs []string json:"ids"`; `writeOpUndo = "undo"`.
  - `POST ?write {"op":"delete"}` with `Undo > 0`: each item is checked
    now (valid name, exists by `Lstat`, not a mount point or archive
    folder: the same refusals as today, answered at once), then queued;
    its result is `{"path", "ok": true, "id", "remaining"}`. The commit
    closure re-runs `folderReason` and the item checks, then trashes as
    today (`trash`, sidecars).
  - `POST ?write {"op":"undo","ids":[...]}` (needs `DeleteOn`, ≤ 1000
    ids, ids from any folder of this handler's scope) answers
    `{"results":[pendingStatus...]}`.
  - `GET FOLDER/?write&ids=ID,ID` (same-origin check, no content type,
    ≤ 1000 ids) answers `{"results":[pendingStatus...]}`. Other methods
    keep 405 with `Allow: GET, POST`.
  - Metrics: `undo` is an op on `write_operations_total`; each commit
    adds to `write_items_total{op="delete",result}`; a commit gets its
    own `write.commit` span (a new root, linked to the request's span)
    and a diagnostics line `server write-commit` (anon names).

- [ ] **Step 1: Write the failing tests** (a write test server whose
  setup has a fake-clock queue; `XDG_DATA_HOME` temp as today):
  - `TestDeleteQueued`: delete `a.txt` → 200, `ok`, `id` set,
    `remaining == 15000`; the file is still in the folder and not in
    the trash; Advance 15 s → it's in `Trash/files/a.txt`; `GET
    ?write&ids=ID` → `committed`.
  - `TestDeleteUndo`: delete then undo → `canceled`; Advance 20 s → the
    file is still there and the trash is empty.
  - `TestDeleteUndoLate`: undo after the commit → `committed`.
  - `TestDeleteQueuedGone` (Review Focus 1): delete, remove the file
    with `os.Remove` (the test's own doing), Advance → status `failed`,
    `error == "not-found"`.
  - `TestDeleteTwice` (Review Focus 4): two deletes of `a.txt` → the
    same id; the second's `remaining` is the time left.
  - `TestDeleteUndoZero`: `Undo: 0` → trashed in the request, as before,
    no `id` in the result.
  - `TestDeleteRefusedNow`: a missing name and a mount point are
    refused in the answer itself (`not-found`, `read-only`), never
    queued.
  - `TestWriteStatusChecks`: `GET ?write&ids=` cross-origin → 403;
    `PUT` → 405 with `Allow: GET, POST`; 1001 ids → 400; an unknown id
    → `unknown`; undo with delete off → 403 `disabled`.
  - `TestServeCommitsOnStop`: through `serveAsync` (as
    `TestServeWriteNoRoot`), queue a delete, stop the server → the file
    is in the trash when `Serve` returns.
  - `TestWriteMetrics` extended: an `undo` op counted; a commit adds
    `write_items_total{op="delete",result="ok"}` and a `write.commit`
    span.
- [ ] **Step 2: Run**
  `go test -race -run 'TestDelete|TestWrite|TestServe' ./pkg/gowebserver/`
  — FAIL.
- [ ] **Step 3: Implement.** Split `deleteItem` into
  `checkItem(dir, name string) (writeResult, bool)` (refusals now) and
  the trash step; queue with `h.ws.queue.Enqueue(h.ws, dir, name,
  h.ws.cfg.Delete.Undo, commit)`. In `Serve`, call the shared queue's
  `Close` after `wait()` returns, before the other cleanups.
- [ ] **Step 4: Run** the same command, then `make test`; if
  `install/prometheus` changed, run `promtool test rules` if promtool
  is on PATH, otherwise say so in the report.
- [ ] **Step 5: Commit** "Writes: a delete waits for its undo window on
  the server".

### Task 4: The listing tells the page

**Files:**

- Modify: `pkg/gowebserver/customindex.go` (`pageWrite`)
- Modify: `pkg/gowebserver/template/custom-index/custom-index.html`
  (include `details.js` after `select.js`, inside `{{if .Write}}`; the
  file is created empty-but-valid here with a marker
  `function detailsFromInfo(` stub that Task 6 fills)
- Modify: `pkg/gowebserver/testdata/test-modernindex-write.html`
  (regenerate)
- Test: `pkg/gowebserver/customindex_test.go` (or where `TestListingWriteOff`
  lives), `index_test.go`

**Interfaces:**

- Consumes: Task 3's `writeSetup.queue`, `pendingStatus`.
- Produces: `GOWS.write = {ops:{delete}, undo: <ms>, pending: [{id, name,
  state:"pending", remaining}], readOnly}`; `pageWrite` gains `Undo
  int64 json:"undo"` and `Pending []pendingStatus json:"pending"`
  (`[]` when none).

- [ ] **Step 1: Write the failing tests:**
  - `TestListingWritePending`: queue a delete of `Trip #1` and
    `a&b "c".txt` (Review Focus 5) through the handler, then GET the
    folder → the page's `GOWS.write` JSON (parse it out) has `undo:
    15000` and both pending with their exact names and `remaining` ≤
    15000; a subfolder's listing has `pending: []`.
  - `TestListingWriteOff` still finds no `write:`.
  - The writes-off golden unchanged; the writes-on golden regenerated
    (`TestIndexHTMLWrite`).
- [ ] **Step 2: Run**
  `go test -race -run 'TestListing|TestIndex' ./pkg/gowebserver/` — FAIL.
- [ ] **Step 3: Implement**; regenerate the write golden with the
  printed `cp` command.
- [ ] **Step 4: Run** the same, then `make test`.
- [ ] **Step 5: Commit** "File browser: the page is told the folder's
  queued deletes".

### Task 5: Fall, tombstone, undo (page)

**Files:**

- Modify: `pkg/gowebserver/template/custom-index/write.js`,
  `write.css`, `select.js` (drop the confirmation sheet)
- Test: `template/custom-index/test/write.test.js`, `select.test.js`

**Interfaces:**

- Consumes: Task 3's answers, Task 4's `GOWS.write.undo` and `pending`.
- Produces (in the scripts' shared scope):
  - `trashItems(names) -> Promise` (kept name): sends delete; for each
    queued result calls `fall(name)` then `tombstone(name, id,
    remaining)`; with no `id` (undo 0) falls and closes the gap as
    today; refused results shake and toast as today.
  - `tombstone(name, id, remainingMs)`, `undoDelete(id) -> Promise`,
    `undoLatest()` (Ctrl/Cmd+Z), `tombstones` (a `Map` name →
    `{id, deadline}`).
  - The menu's Trash calls `trashItems([name])` at once. `confirmTrash`
    and `.trash-sheet` are removed, with their CSS and tests.
  - The trash-can flight (`animateTrash`, `trashCan`) is removed.

Behavior (spec, Running an operation):

- **Fall:** a fixed-position clone of the row or tile, at its rect,
  lifts, tips (±8–14°, by side) and drops off the bottom of the
  viewport with gravity (an ease-in), fading at the end; the original
  stays in place and becomes the tombstone.
- **Tombstone:** an overlay inside the item's own element (so its
  height and the virtualized layout don't change): a small headstone
  icon (an SVG symbol beside `ui-trash`), the name struck through
  (`textContent`), a ring that drains over the window, and an **Undo**
  button that gets focus. The ring and Undo end `UNDO_MARGIN_MS` before
  the server's time; after that Undo is disabled and shows "Moving to
  the trash…".
- **Survives virtualization:** a `MutationObserver` on the list's and
  the grid's containers reapplies the overlay to any added row or tile
  whose name is in `tombstones` (a lookup per added node, never a walk
  of all entries). Tombstoned items don't open in the slideshow (click
  and Enter on them do nothing but focus Undo).
- **Status:** at `remaining + 250 ms` the page asks `GET
  ./?write&ids=` for its tombstones due by then (one request for all),
  and again each second while any stay `pending`:
  - `committed` → the tombstone crumbles (scale/opacity, a few
    fragments) and the gap closes (`closeGap`, `dropEntries`).
  - `failed` with `not-found` → dropped as committed, toast
    "NAME was already gone".
  - other `failed` → the item comes back (as undo), shakes, toast with
    `refusalWords`.
  - `canceled` (another page undid it) or `unknown` → the item comes
    back, toast "The delete was canceled".
- **Undo:** `POST {"op":"undo","ids":[id]}`; `canceled` → a clone flies
  up from below the viewport into the slot and lands with a bounce
  (`cubic-bezier(.34,1.56,.64,1)`), the tombstone sinks away, focus
  returns to the item; `committed` → handled as committed, toast
  "Already in the trash".
- **Reload:** at start, each `GOWS.write.pending` entry becomes a
  tombstone with its `remaining`, without the fall.
- **Ctrl/Cmd+Z** (not while typing in an input) undoes the tombstone
  with the latest deadline still undoable.
- **Shake to undo** (iPad, phones): `undoLatest()` on a shake: two
  `devicemotion` samples whose `acceleration` (gravity left out; fall
  back to `accelerationIncludingGravity` minus 9.81 when it's null)
  exceeds `SHAKE_G = 2.5 * 9.81` m/s² within `SHAKE_WINDOW_MS = 800`,
  then ignored for 1 s. The listener is attached only while a tombstone
  is up. When `DeviceMotionEvent.requestPermission` exists, call it once,
  synchronously inside the first Trash tap's handler (iOS needs the
  gesture); `denied` or a throw: no listener, nothing else changes.
- **Reduced motion:** the fall, flight back, ring and crumble become
  fades; the ring shows the seconds left as text instead.

- [ ] **Step 1: Write the failing Node tests** (stub `fetch` and timers
  with the harness):
  - `trash queues: the item falls and a tombstone with Undo takes its
    place` (no request beyond one delete; no `.trash-sheet` anywhere).
  - `undo brings the item back and focuses it`.
  - `the tombstone survives the row being rebuilt` (remove and re-add
    the row element as `list.js` would; the overlay is back).
  - `Undo is disabled UNDO_MARGIN_MS before the end`.
  - `committed: the tombstone goes and the entry is dropped`.
  - `failed not-found: dropped with "was already gone"` (Review Focus 1).
  - `undo answered committed: "Already in the trash"` (Review Focus 2).
  - `unknown at the poll: the item comes back, "The delete was canceled"`
    (Review Focus 3).
  - `one status request for tombstones due together`.
  - `a reloaded page draws GOWS.write.pending as tombstones`.
  - `Ctrl+Z undoes the latest; not while typing in the filter`.
  - `a shake undoes the latest; one jolt doesn't; no listener without
    a tombstone`.
  - `motion permission is asked once, in the first Trash tap; denied:
    no shake listener, Undo still works`.
  - `names needing escaping show as text` (`<b>x</b>.txt`, `Trip #1`).
  - `undo 0: no tombstone, the gap closes`.
  - `reduced motion: no transform animations run`.
- [ ] **Step 2: Run** `make test-js` — the new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `make test-js` — PASS; `make test` (goldens:
  writes-off unchanged; regenerate the writes-on golden).
- [ ] **Step 5: Commit** "File browser: a deleted item falls and leaves
  a tombstone to undo it".

### Task 6: Swipes by direction and the details

**Files:**

- Modify: `pkg/gowebserver/template/custom-index/select.js`,
  `write.css`
- Create (filled): `pkg/gowebserver/template/custom-index/details.js`
- Test: `template/custom-index/test/select.test.js`,
  `test/details.test.js`

**Interfaces:**

- Consumes: Task 5's `trashItems`; `info.js`'s `NAME?info` document
  (read `info.js` for its shape).
- Produces (`details.js`, pure, reused by piece 2's details line):
  `fmtSize(bytes)`, `fmtFrame(w, h)`, `fmtLength(seconds)`,
  `fmtBitrate(bitsPerSecond)`, `detailsFromInfo(info, entry) ->
  string[]` (lines: frame, length, bitrate, size, date taken, camera;
  absent fields left out).
- `select.js`: `openSwipe(el, name, 'actions' | 'details')`,
  `closeSwipe()`.

Behavior (spec, Gestures):

- Touch only. The row or tile follows the finger horizontally; past
  `SWIPE_X` (40 px) it springs open, short of it springs back. One item
  open at a time; a tap elsewhere, a swipe back, scrolling or Escape
  closes it.
- **Right:** the item slides right, revealing at its left the actions
  for it (Trash now; the list the menu would show), as buttons in line.
  Tapping Trash runs `trashItems([name])` and closes.
- **Left, photo or video:** slides left, revealing at its right the
  details: `detailsFromInfo` of `NAME?info` (fetched when the swipe
  starts, cached per name; a spinner until it arrives; on failure just
  the size).
- **Left, anything else:** rubber-bands (at most 12 px) and springs
  back; no request.
- A swipe never fires the item's click (keep today's guard). Mouse
  right-click and the keys still open the popover menu.
- Read-only folder: swipe right shakes and toasts as today; swipe left
  still shows details.

- [ ] **Step 1: Write the failing tests:**
  - `details.test.js`: `fmtSize(870400) == "850K"`, `fmtSize(4404019)
    == "4.2M"`, `fmtSize(12582912) == "12M"`, `fmtSize(1395864371) ==
    "1.3G"`, `fmtSize(2199023255552) == "2T"`; `fmtFrame(3840, 2160) ==
    "4K"`, `fmtFrame(1080, 1920) == "1080p"`, `fmtFrame(1280, 720) ==
    "720p"`, `fmtFrame(7680, 4320) == "8K"`, `fmtFrame(4032, 3024) ==
    "4032×3024"`; `fmtLength(42) == "0:42"`, `fmtLength(3725) ==
    "1:02:05"`, `fmtLength(93790) == "26:03:10"`;
    `fmtBitrate(24500000) == "24.5Mb/s"`, `fmtBitrate(850000) ==
    "850Kb/s"`; `detailsFromInfo` with a video document gives frame,
    length, bitrate, size in that order and leaves out what's absent.
  - `select.test.js`: `swipe right opens the actions in line, not the
    popover`; `Trash in the swipe actions queues the delete`; `swipe
    left on a photo fetches ?info once and shows the details`; `swipe
    left on a text file rubber-bands and fetches nothing`; `opening one
    closes the other`; `a short swipe springs back`; `a swipe never
    clicks`; `read-only: swipe right shakes, swipe left shows details`.
- [ ] **Step 2: Run** `make test-js` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `make test-js`, `make test` (regenerate the
  writes-on golden) — PASS.
- [ ] **Step 5: Commit** "File browser: swipe right for actions, left
  for a photo's or video's details".

### Task 7: Browser tests, docs, GIFs

**Files:**

- Modify: `pkg/gowebserver/template/custom-index/browser/trash.browser.js`
- Modify: `CLAUDE.md` (custom-index scripts: `details.js`; the queue in
  `write_pending.go`), `README.md` (Writing: undo, gestures)
- GIFs (not committed): `.superpowers/sdd/<plan workspace>/gifs/`

**Interfaces:**

- Consumes: everything above. The server runs with
  `-write.delete.undo=3s` in the browser tests for speed.

- [ ] **Step 1: Rewrite the browser tests** (Chromium and Firefox; touch
  ones skip in Firefox as today):
  - right-click → Trash → a tombstone; the file is still on disk; after
    the window it's in `<XDG_DATA_HOME>/Trash/files` and the row is
    gone.
  - Undo → the row is back, the file never left, the trash is empty.
  - delete, reload mid-window → the tombstone is there with its Undo,
    which works.
  - Ctrl+Z undoes.
  - `Trip #1` folder end to end.
  - touch: swipe right on a row → actions in line → Trash queues it;
    swipe left on a photo tile → its details; swipe left on a text row
    → nothing opens; no click, no slideshow.
  - read-only archive and writes off, as today.
- [ ] **Step 2: Run** `make test-browser HEADLESS_BROWSERS=chromium`
  then `HEADLESS_BROWSERS=firefox` (a make variable, not an env var).
  Known failure: player.browser.js "without ffmpeg the preview is the
  video's own frame".
- [ ] **Step 3: Docs** (CLAUDE.md, README), then `make lint`; revert its
  reformatting of `docs/superpowers/`.
- [ ] **Step 4: GIFs.** A throwaway script outside the repo (the
  scratchpad) drives the same flows with Playwright, taking screenshots
  every ~40 ms (720×450 viewport, light and one dark), and assembles
  each flow into a looping GIF with Pillow in the scratchpad's venv
  (`venv/bin/pip install pillow`; there's no ffmpeg on PATH): menu,
  fall-and-tombstone, undo, commit (crumble), swipe right, swipe left,
  reload-with-tombstone. Each under 3 MB. Look at a frame of each with
  the Read tool before handing them over.
- [ ] **Step 5: Commit** "File browser: browser tests for undo and the
  swipes; docs".
