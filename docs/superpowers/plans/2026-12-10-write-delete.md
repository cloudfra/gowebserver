# Write Operations, Piece 1: Delete One Item — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps
> use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With `write.enabled` and `write.delete.enabled` on, a person
right-clicks, swipes or uses the context-menu key on a file or folder in
the file browser, picks Trash, confirms, and the item goes to the OS
trash through ufs, with playful animations; with writes off nothing of
this exists.

**Architecture:** Local mounts are opened with ufs's trash mode
(`ufs.localfs.trash=true`) when delete is on. A new `writeHandler`,
outermost in `newHandlerFromFS`'s chain, answers `POST FOLDER/?write`
with `op: "delete"` by calling the mount filesystem's `Remove`. The page
gets `GOWS.write` and two new scripts, `write.js` (requests, list
patching, toast, trash animation) and `select.js` (gestures, the
single-item menu, the confirmation sheet), included only when writes
are on.

**Tech Stack:** Go 1.27, `github.com/cloudfra/ufs` v0.18.2, `html/template`,
plain browser JavaScript (one shared scope), CSS animations,
`node:test` with `template/harness.js`, Playwright via
`template/browser.js`.

**Spec:** `docs/superpowers/specs/2026-12-10-write-operations-design.md`
(PR #530). Read its sections Intent, Anti-goals, Which paths are
writable, The endpoints (Request checks, `POST FOLDER/?write`), Trash,
Multi-select and the menu (What the page is told, Gestures), Running an
operation (Trash), Server pieces (Metrics, Tracing, Diagnostics).

## Global Constraints

- All off by default; with `write.enabled` off, the page and the
  listing are byte-for-byte as today (the golden
  `testdata/test-modernindex.html` is unchanged) and `?write` is not
  answered by a write handler.
- A user's file or folder is only ever removed through a ufs filesystem
  opened as `file:///DIR?ufs.localfs.trash=true`. Never `os.Remove`,
  `os.RemoveAll`, or `Remove` on a filesystem without trash mode. No
  trash code or fallback in gowebserver.
- `.gowebserver`, `.Trash`, `.Trashes`, `.Trash-*` (any depth) are
  hidden from listings, never served (404), and never writable.
- Error codes: `not-found`, `exists`, `permission`, `locked`,
  `no-trash`, `no-metadata`, `read-only`, `invalid`, `io`. Messages
  never carry absolute disk paths.
- Read-only reasons: `archive`, `git`, `proxy`, `server`.
- Handlers sit behind `http.StripPrefix`; build nothing from
  `r.URL.Path` except names relative to the folder.
- File browser stays fast for tens of thousands of entries: lists stay
  virtualized; no per-entry work at load for the write features.
- Animations respect `prefers-reduced-motion: reduce` (instant, no
  movement).
- US spelling (misspell, codespell run in CI); markdown lines ≤ 80
  columns.
- Commit messages end with:

  ```text
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01CPdRxk65TxP621XJYNATKx
  ```

## Plan decisions (not in the spec)

- **Only the switches piece 1 uses exist:** `write.enabled`,
  `write.allowedOrigins`, `write.delete.enabled`. `upload`, `rename`,
  `mkdir` sections arrive with their pieces, so no switch exists that
  does nothing.
- **Long press and the multi-select mode are piece 2.** The menu's
  "Select" entry is not shown yet.
- **Every delete asks first** (the sheet says "Move NAME to the
  trash?"), as the spec's confirmation sheet does with a count.

## Review Focus

1. **A folder with a name that needs escaping** (spaces, `#`, `%`,
   `?`, non-ASCII, `'`): the menu, the request and the patch must use
   the decoded name, and the row must go. Tested in Task 6 and Task 7.
2. **The filter is active when an item is trashed:** the item leaves
   and counts update without the filter resetting. Tested in Task 6.
3. **Deleting a video with sidecars:** the subtitle/chapter files go
   too, and a failure on one sidecar doesn't report the video as failed
   but is logged. Tested in Task 4.
4. **A path through an archive** (`x.zip.d/…`) or a hidden trash folder
   is refused before `Remove` is called, so the archive's own filesystem
   never gets a `Remove`. Tested in Task 3 and Task 4.
5. **Double-submit:** clicking Trash twice or pressing Enter twice
   sends one request; a second Remove on a gone item would report
   `not-found` and confuse the toast. Tested in Task 7.

---

### Task 1: The `write` config block

**Files:**

- Modify: `pkg/gowebserver/config.go`
- Modify: `pkg/gowebserver/config_test.go`
- Modify: `README.md` (the configuration section and flag list)

**Interfaces:**

- Produces:

  ```go
  type Write struct {
      Enabled        bool        `yaml:"enabled"`
      AllowedOrigins []string    `yaml:"allowedOrigins"`
      Delete         WriteDelete `yaml:"delete"`
  }
  type WriteDelete struct { Enabled bool `yaml:"enabled"` }
  // Config gains: Write Write `yaml:"write"`
  func (w Write) DeleteOn() bool // Enabled && Delete.Enabled
  ```

  Flags: `-write.enabled`, `-write.allowedorigins` (comma-separated,
  empty items dropped), `-write.delete.enabled`.

- [ ] **Step 1: Write failing tests** in `config_test.go`:
  `TestWriteConfigDefaultsOff` (loadFromFlags with defaults:
  `Write{}`, `DeleteOn()` false); `TestWriteConfigYAML` (YAML
  `write: {enabled: true, allowedOrigins: [https://a.example],
  delete: {enabled: true}}` loads to those values, `DeleteOn()` true);
  `TestWriteDeleteNeedsMaster` (`delete.enabled: true`,
  `enabled: false` → `DeleteOn()` false); `TestWriteConfigString`
  (`String()` contains `write:` and `delete:`). Follow the patterns of
  `TestPopulatedYamlConfig` and `TestDefaultConfiguration`.
- [ ] **Step 2: Run** `make test` → the new tests fail to compile.
- [ ] **Step 3: Implement** the types, flags and `loadFromFlags`
  wiring. README: a `write:` YAML example with the three keys and the
  flags table rows, saying writes have no login and belong behind a
  proxy that controls access.
- [ ] **Step 4: Run** `make test` → PASS.
- [ ] **Step 5: Commit** "Config: a write block with delete, off by
  default".

### Task 2: Open local mounts in ufs trash mode

**Files:**

- Modify: `go.mod`, `go.sum` (`github.com/cloudfra/ufs v0.18.2`)
- Create: `pkg/gowebserver/write_mounts.go`
- Create: `pkg/gowebserver/write_mounts_test.go`
- Modify: `pkg/gowebserver/httpserver.go` (`Serve`, `New`,
  `webServerImpl` gains `write Write`)
- Modify: `pkg/gowebserver/customindex.go` (`newHandlerFromFS` signature)

**Interfaces:**

- Consumes: `Write`, `Write.DeleteOn()` (Task 1).
- Produces:

  ```go
  // trashURI returns the ufs URI that opens localPath, a local
  // directory, in trash mode: file:///ABS?ufs.localfs.trash=true
  // (Windows: file:///C:/...). ok is false for anything that isn't a
  // local directory (archive file, git, http, null://, missing).
  func trashURI(localPath string) (uri string, ok bool)

  // mountReason is why a serve entry can't be written: "" (writable),
  // "archive" (the source is an archive file), "git", "proxy".
  func mountReason(localPath string) string

  // writeSetup is what newHandlerFromFS needs for writes; nil when
  // write.enabled is off.
  type writeSetup struct {
      cfg Write
      // mounts maps a mount point ("" for the root, else the httpPath
      // without slashes, as the keys given to ufs.CreateURI) to its
      // read-only reason, "" when writable.
      mounts map[string]string
  }

  func newHandlerFromFS(fsSpec string, mc *monitoringContext,
      thumbs *thumbnailer, ff *ffmpeg.FFmpeg, ws *writeSetup,
  ) (http.Handler, func() error, error)
  ```

  In `Serve`, when `DeleteOn()`, each writable local path is replaced
  by its `trashURI` both for `rootPath`/`mounts` given to
  `ufs.CreateURI` and for the per-mount `newHandlerFromFS` calls. When
  writes are on but delete is off, mounts open as today (no trash mode)
  and the write handler refuses delete with `disabled`.

- [ ] **Step 1: Bump ufs**: `go get github.com/cloudfra/ufs@v0.18.2 &&
  make deps`; `make test` still passes.
- [ ] **Step 2: Write failing tests** in `write_mounts_test.go`:
  - `TestTrashURI`: temp dir → `ok`, URI has scheme `file` and query
    `ufs.localfs.trash=true`; a zip from `MustZipFilePath()`, a
    `https://` URL, a `.git` URL, `null://` and a missing path → not ok.
  - `TestTrashURIRemoveGoesToTrash`: `t.Setenv("XDG_DATA_HOME",
    t.TempDir())` on the same temp root; write `a.txt` and folder `d/b`;
    `ufs.New(ctx, uri)`, `Remove("a.txt")`, `Remove("d")`; both gone
    from the dir; `$XDG_DATA_HOME/Trash/files/a.txt` and
    `.../files/d/b` exist; `info/a.txt.trashinfo` exists. Skip on
    non-Linux.
  - `TestTrashURIAsMount`: `ufs.CreateURI(trashURI(root),
    {"m": trashURI(other)})`, `Remove("m/x.txt")` lands in the trash.
    If ufs refuses a root URI that has both its own parameter and mount
    parameters, stop and report it (don't work around it).
  - `TestMountReason`: dir → `""`, zip → `"archive"`, git URL →
    `"git"`, http URL → `"proxy"`.
- [ ] **Step 3: Run** `make test` → FAIL (undefined).
- [ ] **Step 4: Implement** `write_mounts.go` (`isSupportedGit`,
  `isSupportedHTTP` exist in `customindex.go`; use `url.URL{Scheme:
  "file", Path: ..., RawQuery: "ufs.localfs.trash=true"}` from
  `filepath.Abs` + `filepath.ToSlash`, with a leading `/` before a
  Windows drive). Wire `Serve` and pass `nil` `writeSetup` everywhere
  when `!cfg.Enabled`.
- [ ] **Step 5: Run** `make test` → PASS (all existing tests too).
- [ ] **Step 6: Commit** "Open local mounts in ufs trash mode when
  delete is on".

### Task 3: Hide trash and server folders

**Files:**

- Create: `pkg/gowebserver/hidden.go`, `pkg/gowebserver/hidden_test.go`
- Modify: `pkg/gowebserver/customindex.go` (listing loop, `listed`)
- Modify: `pkg/gowebserver/subfolders.go`, `pkg/gowebserver/folderpreview.go`
  (skip hidden names wherever they read a directory)

**Interfaces:**

- Produces:

  ```go
  // isHiddenName reports a folder name the server keeps out of sight:
  // .gowebserver, .Trash, .Trashes, .Trash-<anything>.
  func isHiddenName(name string) bool
  // hasHiddenComponent reports whether any slash-separated element of
  // p is hidden.
  func hasHiddenComponent(p string) bool
  // hideHandler answers 404 for any request whose path has a hidden
  // component, else passes to next. Outermost in newHandlerFromFS.
  func hideHandler(next http.Handler) http.Handler
  ```

  Always on (writes or not): ufs's trash mode can create `.Trash-$uid`
  inside a served tree.

- [ ] **Step 1: Write failing tests**: `TestIsHiddenName` (true:
  `.gowebserver`, `.Trash`, `.Trashes`, `.Trash-0`, `.Trash-1000`;
  false: `Trash`, `.trash` on Linux semantics is still false — names
  are case-sensitive, `.Trashy`, `x.Trash-1`); `TestHiddenNotListed`
  (a temp dir with `.Trash-0/`, `.gowebserver/`, `a.jpg`; the listing
  page's `GOWS.files`/`media` mention only `a.jpg`);
  `TestHiddenNotServed` (GET `/.Trash-0/files/a.jpg`,
  `/sub/.gowebserver/x`, `/.Trash-0/?folders` → 404);
  `TestHiddenNotInFolders` (`/?folders` and `/?preview` skip them).
- [ ] **Step 2: Run** `make test` → FAIL.
- [ ] **Step 3: Implement.** `isHiddenName`: `name == ".gowebserver"
  || name == ".Trash" || name == ".Trashes" ||
  strings.HasPrefix(name, ".Trash-")`.
- [ ] **Step 4: Run** `make test` → PASS; golden unchanged.
- [ ] **Step 5: Commit** "Hide trash and server folders from listings
  and requests".

### Task 4: `POST FOLDER/?write` with `op: "delete"`

**Files:**

- Create: `pkg/gowebserver/write.go` (handler, checks, dispatch,
  results), `pkg/gowebserver/trash.go` (delete op),
  `pkg/gowebserver/write_test.go`, `pkg/gowebserver/trash_test.go`
- Modify: `pkg/gowebserver/customindex.go` (`newHandlerFromFS` wraps
  with `newWriteHandler` when `ws != nil`)
- Modify: `pkg/gowebserver/request_metrics.go` (`handlerWrite =
  "write"`)
- Modify: `pkg/gowebserver/upload.go` (`isSameOrigin` moves to
  `write.go` as `sameOrigin(r, allowed []string) bool`; upload keeps
  calling it with `nil`)
- Modify: `install/prometheus/README.md`,
  `install/prometheus/rules/gowebserver-alerts.yaml` and its test in
  `install/prometheus/tests/`, `install/grafana/dashboards/gowebserver.json`

**Interfaces:**

- Consumes: `writeSetup` (Task 2), `hasHiddenComponent` (Task 3),
  `findSidecars(fsys fs.FS, name string) ([]videoSidecar, error)`
  (videometa.go), `DirEntry.ListJS`.
- Produces:

  ```go
  type writeRequest struct {
      Op    string   `json:"op"`
      Paths []string `json:"paths"`
  }
  type writeResult struct {
      Path    string `json:"path"`
      OK      bool   `json:"ok"`
      Error   string `json:"error,omitempty"`
      Message string `json:"message,omitempty"`
  }
  type writeResponse struct {
      Results []writeResult `json:"results"`
  }
  func newWriteHandler(base http.Handler, fsys fs.FS, ws *writeSetup,
      mc *monitoringContext) http.Handler
  // folderReason is the read-only reason for the folder dir (a path
  // relative to the handler's fsys, "" for its root): the mount's
  // reason from ws.mounts (first path element, or "" for the root
  // mount), else "archive" when any prefix of dir is a mounted archive
  // folder (types.MountedArchiveDirFS.IsMountedArchiveDir), else
  // "server" when hasHiddenComponent(dir), else "".
  func (h *writeHandler) folderReason(dir string) string
  // errCode maps an error from Remove to a code: fs.ErrNotExist →
  // not-found, errors.ErrUnsupported → no-trash, fs.ErrPermission →
  // permission, fs.ErrExist → exists, fs.ErrInvalid → invalid, a
  // Windows sharing violation → locked, else io.
  func errCode(err error) string
  ```

  The handler takes a request only when the path is a folder (ends in
  `/` or is empty) and the query has `write`; everything else goes to
  `base`. Checks, in this order, each answering JSON
  `{"error": "..."}`: method POST else 405; `Content-Type`
  `application/json` (parameters allowed) else 415; same origin else
  403 `cross-origin`; op `delete` and `ws.cfg.DeleteOn()` else 403
  `disabled` (an unknown op: 400 `invalid`); `folderReason` non-empty
  → 403 `{"error":"read-only","reason":R}`. Body limit 1 MiB, at most
  1000 paths, else 400 `invalid`.

  Same origin: `Sec-Fetch-Site` present → must be `same-origin`; else
  `Origin` present → its host equals `r.Host` or the origin is in
  `AllowedOrigins` (compare scheme+host, case-insensitive); neither →
  allowed.

  Delete per path: reject (`invalid`) empty, `.`, `..`, containing
  `/`, `\`, or NUL, or a hidden name; `fs.Stat` first (missing →
  `not-found`, because ufs `RemoveAll`-style "gone is fine" must not
  hide it); a name that is a mounted archive folder (`x.zip.d`) →
  `read-only`; then `Remove(dir/name)` via `types.RemoveFS`; for a
  video (`isVideo`), then each of `findSidecars` (failures logged with
  `anon`, not reported). Answer 200 with one result per path, in
  order.

  Metrics: `write_operations_total{op,result}` (result `ok`,
  `partial`, `failed`, `rejected`) and
  `write_items_total{op,result}` (result is the item's code or `ok`),
  plus `write_operation_duration_seconds{op}`, through the meter
  provider as the others in `request_metrics.go` are named (the
  exported names gain the `gowebserver_` prefix as the existing
  metrics do; check `install/prometheus/README.md`). A span per
  operation and per item. A diagnostics line per operation and per
  failed item, with `anon` names and `errCategory`, only when
  `diagEnabled()`. Alert `GowebserverWriteFailures`: items with result
  `no-trash` or `io` in the last 15 minutes, warning, with its
  `promtool` test; a dashboard panel of `write_items_total` by result.

- [ ] **Step 1: Write failing tests** in `write_test.go` (a handler
  built through `newHandlerFromFS` on a temp dir opened with
  `trashURI`, `XDG_DATA_HOME` in a temp dir; Linux-only where the trash
  is checked):
  - `TestWriteMethod` GET → 405; `TestWriteContentType` text/plain →
    415; `TestWriteCrossOrigin`: `Sec-Fetch-Site: cross-site` → 403
    `cross-origin`; `Sec-Fetch-Site: same-origin` with a different
    `Origin` → allowed; no `Sec-Fetch-Site`, `Origin:
    https://evil.example` → 403; same with `AllowedOrigins:
    ["https://evil.example"]` → allowed; neither header → allowed.
  - `TestWriteDisabled`: `DeleteOn()` false → 403 `disabled`, file
    still there.
  - `TestWriteReadOnly`: a folder inside `archive.zip.d/` → 403
    reason `archive`; a mount with reason `git` → 403 `git`.
  - `TestWriteNotAFolder`: `POST /a.txt?write` → passed to base (not
    a write answer).
  - `TestWriteOffNoHandler`: `ws == nil` → `POST /?write` gets what
    the base gives today (not 403 `disabled`).
- [ ] **Step 2: Write failing tests** in `trash_test.go`:
  - `TestDeleteFileAndFolder`: paths `["a.txt", "d"]` → both `ok`,
    gone, in `$XDG_DATA_HOME/Trash/files`.
  - `TestDeleteEscapingName`: a file `a #1 %20 ü.txt` → `ok`.
  - `TestDeleteBadPaths`: `""`, `".."`, `"x/y"`, `"x\\y"`, `"a\x00"`,
    `".Trash-0"` → each `invalid`, others in the same request still
    done.
  - `TestDeleteMissing` → `not-found`.
  - `TestDeleteVideoTakesSidecars`: `v.mp4`, `v.en.vtt`,
    `v.chapters.vtt`, `w.vtt` → paths `["v.mp4"]` → `v.mp4` and both
    `v.*.vtt` in the trash, `w.vtt` stays.
  - `TestDeleteArchiveFolder`: `["x.zip.d"]` → `read-only`, `x.zip`
    stays.
  - `TestDeleteNoTrash`: a stand-in `fs.FS` + `types.RemoveFS` whose
    `Remove` returns an error wrapping `errors.ErrUnsupported` →
    `no-trash`, message without any absolute path.
  - `TestErrCode`: table of the mapping above.
  - `TestWriteMetrics`: after one ok and one not-found item, the
    counters have `{op=delete,result=ok}` 1 and `not-found` 1 (use the
    test meter pattern already in `request_metrics_test.go`).
- [ ] **Step 3: Run** `make test` → FAIL.
- [ ] **Step 4: Implement** `write.go` and `trash.go`; move
  `isSameOrigin` and keep `upload.go`'s tests passing.
- [ ] **Step 5: Run** `make test` and `promtool test rules` through
  the existing make target or `install/prometheus` README command →
  PASS.
- [ ] **Step 6: Commit** "?write: delete through ufs's trash, with
  request checks and metrics".

### Task 5: Tell the page, and include the write scripts

**Files:**

- Modify: `pkg/gowebserver/customindex.go` (`customIndexReport.Write`,
  set per request; `newCustomIndex` takes `*writeSetup`)
- Modify: `pkg/gowebserver/template/custom-index/custom-index.html`
- Create (empty shells, filled by Tasks 6–7):
  `template/custom-index/write.js`, `template/custom-index/select.js`
- Modify: `pkg/gowebserver/customindex_test.go`

**Interfaces:**

- Consumes: `writeHandler.folderReason` logic (share it as a function
  `folderReason(fsys fs.FS, ws *writeSetup, dir string) string` in
  `write.go`, used by both).
- Produces: `window.GOWS.write`, present only when writes are on:

  ```js
  { ops: { delete: true },
    readOnly: false | "archive" | "git" | "proxy" | "server" }
  ```

  Template: after `media: [...]`,
  `{{if .Write}}, write: {{.Write}}{{end}}` (a Go struct marshaled by
  `html/template`'s JS context); after `{{include "slideshow.js"}}`:

  ```text
  {{if .Write}}
        {{include "write.js"}}

        {{include "select.js"}}
  {{end}}
  ```

  (each `{{include}}` alone on its line, as `loadTemplate` requires).

- [ ] **Step 1: Write failing tests**: `TestListingWriteOff` (no
  `write:` in `GOWS`, no write.js marker; golden test still passes
  unchanged); `TestListingWriteOn` (`write: {"ops":{"delete":true},
  "readOnly":false}` and a marker comment from write.js present);
  `TestListingWriteReadOnlyArchive` (`/x.zip.d/` →
  `"readOnly":"archive"`).
- [ ] **Step 2: Run** `make test` → FAIL.
- [ ] **Step 3: Implement.** write.js and select.js start with a
  one-line comment naming the file (the marker).
- [ ] **Step 4: Run** `make test` and `make test-js` → PASS; golden
  unchanged (`git diff --exit-code
  pkg/gowebserver/testdata/test-modernindex.html`).
- [ ] **Step 5: Commit** "Tell the file browser what it may write".

### Task 6: `write.js` — request, patch, toast, the trash animation

**Files:**

- Modify: `pkg/gowebserver/template/custom-index/write.js`
- Modify: `pkg/gowebserver/template/custom-index/custom-index.css`
- Modify: `pkg/gowebserver/template/custom-index/data.js` (a
  `dropEntries` helper next to `applyFilter`)
- Create: `pkg/gowebserver/template/custom-index/test/write.test.js`
- Modify: `pkg/gowebserver/template/harness.js` if `fetch` or
  `animate` needs a stand-in

**Interfaces:**

- Consumes: `CFG.write`, `listEntries`, `all`, `vis`, `applyFilter`,
  `lastQuery`, `fileList.rows()`, `grid.tileFor` (expose it in grid's
  returned object if it isn't), `$('filter').value`.
- Produces (shared scope):

  ```js
  // POSTs {op, paths} to './?write' (relative: the folder's URL),
  // JSON, credentials same-origin; resolves to the parsed body
  // {results:[...]} or rejects with {status, error, reason}.
  function writeRequest(op, paths)
  // Removes the entries named (decoded names) from listEntries and
  // all, keeps the current filter, and re-lays out list and grid.
  function dropEntries(names)
  // A message at the bottom; kind 'ok' | 'error' | 'info'. One at a
  // time; a new one replaces the old with a bounce. Gone after 4 s,
  // or on click. role="status", aria-live polite.
  function toast(text, kind)
  // Plays the trash animation on the row and/or tile of each name,
  // then calls dropEntries(names). Returns a Promise.
  function animateTrash(names)
  // Plays a shake on el (read-only or a failed item).
  function shake(el)
  // trashItems(names): writeRequest('delete', names), animateTrash
  // the ok ones, shake the failed ones, toast a summary.
  function trashItems(names)
  ```

  **Playful trash animation** (CSS keyframes, `.trash-out`): the row or
  tile squashes (scale 1.05, 0.9), tips a few degrees, then shrinks to
  0.2 and drops toward the bottom corner, fading, over ~420 ms with an
  overshoot easing; a small trash-can glyph (`#ui-trash` symbol, added
  to the page's sprite) pops up there (scale 0 → 1.15 → 1), its lid
  flips open when the item arrives and shut with a bounce, then the can
  sinks away. The list closes the gap with a short spring
  (`cubic-bezier(.34,1.56,.64,1)`). A failed item shakes (±6 px, 3
  times, 300 ms) and keeps a red ring for 2 s. Reduced motion: the
  item fades in 120 ms, no can, no movement.

  Toast copy: one ok → "Moved NAME to the trash"; several →
  "Moved N items to the trash"; failures → "Couldn't move NAME: MESSAGE"
  or "N items couldn't be moved"; read-only →
  "Read-only: this folder is inside an archive" / "… a git
  repository" / "… a proxied site" / "… the server's own folder";
  `disabled` → "Deleting is turned off on this server"; network
  failure → "Couldn't reach the server".

- [ ] **Step 1: Write failing tests** in `write.test.js` (harness page
  with `GOWS.files` of a folder `Trip #1`, files `a b.txt`, media
  `v.mp4`; stub `fetch`):
  - `writeRequest posts JSON to ./?write`: method, URL `./?write`,
    `Content-Type: application/json`, body `{"op":"delete",
    "paths":["Trip #1"]}`.
  - `dropEntries keeps the filter`: filter `a`; `dropEntries(['a
    b.txt'])` → `listEntries` lacks it, `#filter` value still `a`,
    summary text updated.
  - `dropEntries removes media`: `dropEntries(['v.mp4'])` → `all` and
    `vis.videos` lack it.
  - `trashItems ok`: fetch answers ok → row gets `.trash-out`, after
    `animationend` the entry is gone, toast "Moved Trip #1 to the
    trash".
  - `trashItems failure`: answers `{ok:false,error:"locked",
    message:"in use"}` → row has `.shake`, entry stays, toast
    "Couldn't move Trip #1: in use".
  - `trashItems read-only`: 403 `{error:"read-only",reason:"archive"}`
    → toast "Read-only: this folder is inside an archive".
  - `reduced motion`: `page.media('(prefers-reduced-motion: reduce)',
    true)` → class `.trash-fade`, no `.trash-can` element.
- [ ] **Step 2: Run** `make test-js` → FAIL.
- [ ] **Step 3: Implement** write.js, the CSS keyframes, the `ui-trash`
  symbol, `dropEntries` in data.js.
- [ ] **Step 4: Run** `make test-js` → PASS.
- [ ] **Step 5: Commit** "File browser: trash an item with a playful
  exit".

### Task 7: `select.js` — gestures, the menu, the confirmation sheet

**Files:**

- Modify: `pkg/gowebserver/template/custom-index/select.js`
- Modify: `pkg/gowebserver/template/custom-index/custom-index.css`
- Create: `pkg/gowebserver/template/custom-index/test/select.test.js`

**Interfaces:**

- Consumes: `CFG.write`, `trashItems`, `shake`, `toast` (Task 6);
  `row._file` (list.js), `tile._item` (grid.js); `gowsHoverPanel`'s
  open panels must close when the menu opens.
- Produces:

  ```js
  // Opens the menu for the item named name at (x, y) (client
  // coordinates), from the element el (row or tile).
  function openItemMenu(el, name, x, y)
  function closeItemMenu()
  // Asks "Move NAME to the trash?"; resolves true on Trash, false on
  // Cancel/Escape/click outside.
  function confirmTrash(name)
  ```

  Gestures, on `#files-body` and the grid, delegated (no per-row
  listeners): `contextmenu` on a row/tile → `preventDefault`, open the
  menu at the pointer; touch `pointerdown` → `pointerup` moving more
  than 40 px sideways and less than 20 px vertically on a row → open
  the menu at the row's end, with the row sliding 24 px aside and
  springing back; `ContextMenu` key or Shift+F10 with focus in a row
  or tile → open at the element's bottom-left. With `CFG.write.readOnly`
  set, these gestures instead `shake(el)` and `toast` the read-only
  message and do **not** prevent the browser's own menu. With
  `ops.delete` false the gestures do nothing.

  **Menu:** a `role="menu"` popover with one item "Move to trash"
  (`role="menuitem"`, trash glyph); pops in from the pointer with a
  spring (scale 0.6 → 1.04 → 1, 180 ms), items slide in staggered;
  arrow keys, Enter, Escape; focus returns to the row on close;
  clamped inside the viewport.

  **Confirmation sheet:** a `<dialog>`-free panel sliding up from the
  bottom with a bounce: "Move NAME to the trash?" with the item's icon
  or thumbnail wiggling once; buttons "Cancel" and "Move to trash"
  (default focus Cancel, Enter on the focused button). "Move to
  trash" is disabled after the first press (one request only).

- [ ] **Step 1: Write failing tests** in `select.test.js`:
  - `contextmenu on a row opens the menu` and prevents default.
  - `menu Move to trash asks, then trashes`: choose the item → sheet
    text "Move Trip #1 to the trash?"; click "Move to trash" →
    `trashItems` called once with `['Trip #1']`.
  - `double press sends one request`: two clicks on "Move to trash"
    → one fetch.
  - `Cancel and Escape do nothing`: no fetch, sheet gone, focus back
    on the row.
  - `swipe opens the menu`: synthetic touch pointer events 60 px
    sideways → menu open; 30 px → not.
  - `Shift+F10 on a focused tile opens the menu` for that tile's item.
  - `read-only shakes and toasts`: `CFG.write.readOnly = 'git'` →
    `contextmenu` not prevented, row `.shake`, toast "Read-only: this
    folder is inside a git repository".
  - `hover panels close`: an open strip bubble closes when the menu
    opens.
  - `reduced motion`: the menu and sheet get no transform animation.
- [ ] **Step 2: Run** `make test-js` → FAIL.
- [ ] **Step 3: Implement** select.js and its CSS.
- [ ] **Step 4: Run** `make test-js` → PASS.
- [ ] **Step 5: Commit** "File browser: right-click, swipe or the menu
  key to move an item to the trash".

### Task 8: In a real browser, docs, and the PR

**Files:**

- Create: `pkg/gowebserver/template/custom-index/browser/trash.browser.js`
- Modify: `pkg/gowebserver/template/browser.js` (`serve(opts)` passes
  `opts.env` to `spawn`, merged over `process.env`)
- Modify: `CLAUDE.md` (Core Components: `write.go`, `trash.go`,
  `write_mounts.go`, `hidden.go`; Page templates: `write.js`,
  `select.js` included only when writes are on)

- [ ] **Step 1: Write the browser test** (server with `args:
  ['-write.enabled', '-write.delete.enabled']`, `env: {XDG_DATA_HOME:
  <temp>}`, a folder with `a b.txt`, a photo and a subfolder `Trip
  #1`):
  - right-click `a b.txt` → menu → Move to trash → sheet → confirm →
    row gone within 1 s, file exists in `<temp>/Trash/files/`, toast
    text.
  - right-click a photo tile → same, tile gone, grid count down by
    one.
  - inside `x.zip.d/`: right-click → browser menu not prevented
    (`event.defaultPrevented` false via an injected listener), toast
    "Read-only: this folder is inside an archive".
  - without the flags: no `.item-menu` after right-click, and
    `window.GOWS.write` undefined.
- [ ] **Step 2: Run** `make test-browser` and
  `HEADLESS_BROWSERS=firefox make test-browser` → PASS except the known
  `player.browser.js` "without ffmpeg the preview is the video's own
  frame".
- [ ] **Step 3: Full checks**: `make test`, `make test-js`, `make lint`;
  misspell and codespell on changed files (see the scratch tools
  pattern in the repo's CI: US locale).
- [ ] **Step 4: Commit** "Browser tests for trashing an item; document
  the write files".
- [ ] **Step 5: Open the PR** against main: what it does, the config
  to turn it on, that it needs a proxy for access control, test
  results per suite and browser, screenshots (menu open, sheet, the
  trash can mid-animation, the read-only toast) taken with Playwright
  and hosted on an orphan branch `write-delete-screenshots`, linked as
  `https://github.com/cloudfra/gowebserver/blob/<sha>/<path>?raw=true`.
  End the body with:

  ```text
  🤖 Generated with [Claude Code](https://claude.com/claude-code)

  https://claude.ai/code/session_01CPdRxk65TxP621XJYNATKx
  ```

  Never merge.
