# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Go Web Server is a static file HTTP/HTTPS server that can serve content from local directories, archives (zip, tar, 7z, rar), git repositories, and HTTP reverse proxy. It includes auto-generated HTTPS certificates, Prometheus metrics, and OpenTelemetry tracing.

## Build Commands

```bash
make all              # Build binaries for all platforms
make clean            # Clean build artifacts
make test             # Run unit tests with race detection
make test-10          # Run tests 10 times (CI standard)
make benchmark        # Run benchmarks
make coverage         # Generate coverage report
make lint             # Run go fmt and go vet
make deps             # Download and tidy dependencies
make run              # Build and run locally on port 8181
make test-js          # Run the templates' JavaScript tests (also part of make test)
make benchmark-js     # Run the templates' JavaScript benchmarks
make test-browser     # Run the pages in headless Chromium and Firefox
make benchmark-browser  # Time the file browser in a headless browser
make browse TARGET=.  # Open a URL or folder headless: logs, timings, screenshot
make presubmit        # Run complete CI checks locally
```

Go version: 1.24+

## Running a Single Test

```bash
go test -race -v -run TestName ./pkg/gowebserver/
```

## Architecture

```bash
cmd/                      # CLI entry points
└── gowebserver/          # Main web server binary

pkg/                      # Public libraries
├── ffmpeg/               # Runs ffmpeg; finds or downloads (on demand, after license acceptance) the binary
└── gowebserver/          # Core server implementation

internal/gowebserver/testing/  # Test utilities and embedded test archives
```

### Core Components (pkg/gowebserver/)

- **config.go**: CLI flags and YAML config loading
- **datadir.go**: Finds `gowebserver.config.yaml` (working directory, then beside the program) and places what the server writes itself in `dataDir`; a default only, under explicit paths, and what is already at the old default stays used there
- **httpserver.go**: `WebServer` interface, HTTP/HTTPS listener setup, handler registration
- **httpsredirect.go**: Wraps the HTTPS listener: a connection whose first byte starts an HTTP method (TLS starts with 0x16) gets a redirect to `https://` on the same host, port, path and query; everything else goes on to TLS untouched. Sniffed per connection under `httpsFirstByteTimeout`, then `httpsRedirectTimeout` for a plain request, so `Accept` never waits on a client. Both ports serve through `newHTTPServer` (httpserver.go), whose `ReadHeaderTimeout` also bounds the TLS handshake; it sets no read or write timeout, which would cut off large uploads and downloads
- **filesystem.go**: `FileSystem` interface for content sources
- **filesystem_*.go**: Implementations for local dirs, archives, git repos, nested archives
- **index.go / customindex.go**: The file browser's directory listing
- **monitoring.go**: Prometheus metrics, OpenTelemetry tracing, pprof endpoints
- **upload.go**: Multi-file upload with MD5 token validation
- **write.go**: `POST FOLDER/?write` (`{op, paths}`, or `{op: "undo", ids}`; JSON), off unless `write.enabled` (and an op's own switch, `write.delete.enabled`, `write.rename.enabled`, `write.mkdir.enabled`): checks the request (same origin or `write.allowedOrigins`, JSON, names relative to the folder), refuses a read-only folder (`folderReason`: `archive`, `git`, `proxy`, `unsupported`) before touching anything, answers a result per name with a fixed error code and message (never a disk path) and, for a name that moved, its new name (`to`) and its place in the folder (`entry`, the same array as the listing's), counts `write_*` metrics, and refuses a name still waiting in the undo queue (`pending`, as its tombstone stands for that file). `dryRun: true` (rename, mkdir) answers the names a batch would get, changing nothing; mkdir also takes `name` and answers the new folder itself (`folder: {name, entry}`). `GET FOLDER/?write&ids=` answers what became of queued deletes. Also what the page is told (`GOWS.write`, customindex.go, with the folder's queued deletes as `pending` and `ops.rename` as the kinds and extensions its rules cover)
- **write_pending.go**: The undo queue: a delete waits `write.delete.undo` (`writeQueue`), then commits; `undo` cancels it within that time. States `pending`, `committed`, `canceled`, `failed` (`unknown` for an id it doesn't have); a finished item's state is kept `writeQueueKeep`. Time reaches the page only as `remaining` ms. Process wide and never written to disk: a graceful stop commits what's queued (`Close`), and a delete asked for after it is refused (503 `stopping`); a commit that panics fails (`io`)
- **write_details.go**: `POST FOLDER/?details` (`{names}`, at most `maxDetailsNames`; JSON), only with writes on and any op on, under `?write`'s request checks but a read (a read-only folder answers too): each name's size and, for a photo, video or song, its frame, length, bitrate and time taken, for the select mode's details line. Headers only (`mediaInfoHandler.detailsFacts`, `detailsParallel` names at a time, a small cache of its own, never `?info`'s), ffmpeg only when they lack a video's frame or length, or a song's length. Never fails as a whole: an unreadable name gets just its size, a missing or bad one an `error` code
- **rename_pattern.go**: What the rename rules mean. A rule's `file` is a kind (`images`, `videos`, `audio`) or an extension (`.pdf`), and the first rule covering a name wins; its `pattern` is literal text (`\` escapes), the date tokens `YYYY`, `MM`, `DD` and `$original`, `$res`, `$camera`, `$duration`, `$artist`, `$album`, `$title`, `$track`. A token with no value drops the literal text beside it; a pattern of only dates and no date falls back to the file's modification time (`renameTaken`, `renameDateTokens`), so a rename always names something. The date a file says nothing about is its contents' last change; a date stored in UTC is read in `write.rename.zone`, one with an offset at that offset. A name is made safe for the disk (`renameSanitized`: no path separators, control characters or `<>:"|?*`, no trailing dots and spaces). `Config.validate` parses every pattern at startup, so `write_rename.go` can't meet a bad rule; `RenameTokens` is what the page is told its rules cover
- **write_rename.go**: op `rename`: for each name, the rule, the file's metadata (`mediaInfoHandler.document`, the same reader as `?info`), the tokens' values and the new name, then `types.RenameFS.Rename` through a temporary name when only the case changes (`renameTo`, since a case-insensitive disk takes that for a file replacing itself). A whole batch is named before anything moves (`renameSetNames`): the pattern's name, then its taken time after the date when another file of the batch or the folder wants the same name or the day is already there with a time, then a counter when even the time is the same, so re-renaming the same files gives the same names. An item renamed onto another of the batch goes after it (`planHolds`), and a pair that would swap names gives the second `exists`. The file's own name, a folder, a file no rule covers, one whose metadata says nothing to name it from and a folder whose filesystem can't move within answer `no-metadata` or `no-rename`, and every name gets its own result. A video's sidecars (`.chapters.vtt`, `.markers.json`, its subtitles, `renameSidecars`) follow it, each keeping its role, and a sidecar left behind is logged, not failed (`sidecarFailed`). A typed name (`renameManualPlan`, the info panel's Name or a row's inline field) needs no rule: it's kept as typed but for what a name can't hold, keeps the file's own suffix when it has none, and a name the folder has answers `exists`; a folder takes the typed name as it comes, with no suffix to keep and no sidecars to follow
- **write_mkdir.go**: op `mkdir`: gather the names into one new folder. `name` when the page chose one, else the selection names it itself: the longest stem they share cut to a separator and trailing digits (`mkdirPrefix`: `Trip to Rome_001.jpg`/`_002.jpg` → `Trip to Rome`, three chars at least), then the day or span of their `Taken` days (`mkdirDates`, `takenTime`, `write.rename.zone`; `oldest – newest`), the date alone with no shared stem, `New folder` with no dates; a suggested name counts up `_1`, `_2` when it's already a folder (`mkdirName`), while a name the page chose that's taken answers `exists` rather than joining it. The folder is made through `types.MkdirFS.Mkdir` (not `MkdirAll`, so a folder that appeared since the check is `exists`, not joined), then each name is moved into it through `types.RenameFS.Rename` (`moveInto`), a video with its sidecars, each its own result; the ok ones answer `to` as `folder/name` and the answer carries the folder itself (`folder: {name, entry, previews}`, empty `entry` on a dry run, and `previews` the moved photos and videos in a `?preview` answer's shape, so the page fills the new row's filmstrip without asking); the page asks once, without `name` and without a dry run. A filesystem that can't make folders answers `no-mkdir`; a name that fails the request's own checks gets its code and doesn't name the folder
- **certificate_reload.go**: The HTTPS certificate as `tls.Config.GetCertificate`: its files are read again when a connection comes and the last look is older than `certificateReloadInterval`, and a pair that is broken or missing leaves the old one served
- **trash.go**: op `delete`: moves each name (and a video's sidecars) to the OS trash through the filesystem's `Remove`/`RemoveAll`. gowebserver has no trash of its own and never removes a file any other way: the filesystem is ufs opened in trash mode
- **write_mounts.go**: With writes on, local folders are mounted as `file:///DIR?ufs.localfs.trash=true` (`trashURI`), and each mount gets its read-only reason (`mountReason`): archives, git, proxies, paths with `#` or `?` (which that URI can't carry), and everything on Windows (`trashGOOS`: its Recycle Bin deletes for good what it can't take) can't be written
- **secrets.go**, **secrets_webdav.go**: `security.hideSecrets`. The policy is ufs's `restrictfs` with its defaults; `secretOptions` adds the server's own files and `withMounts` the mount points, whose names don't count. `openServed` wraps the served file system under every handler, so a handler never opens a served file by its disk path. A secret stays in listings with a zero size and date (`ListJS` leaves the date out) and opening it is `fs.ErrPermission`, answered with 403 (`openErrorStatus`). WebDAV works on the disk itself, so `secretDAV` asks `restrictfs.Check` or `CheckTree` first
- **richview.go**: Syntax-highlighted text viewer (`?view=rich`). A Markdown file also gets a rendered prose view beside the source (`richview_markdown.go`, goldmark with GFM; raw HTML stays escaped), and the page can toggle between them
- **videometa.go**: A video's metadata from the files beside it (`NAME.chapters.vtt`, `NAME.markers.json`, `NAME[.LANG].vtt|srt`, `NAME.thumbs.vtt`) and, with ffmpeg, its container (chapters, length): `NAME.EXT?meta` (JSON), `NAME.EXT?sprite` (scrub preview sprite, stored like a thumbnail) and `NAME.srt?vtt`. Sets the Content-Type of videos and captions from its own table (never the global `mime` table) and `nosniff` on what the content handler serves. Every URL it gives is relative to the video, so the content works under any mount. The listing hides a video's sidecars and puts badges on its tile (`listingSidecars`); `player.js` is the gallery's dock that shows it all, and asks for `?meta` only when a video becomes the current slide. Its timeline preview shows the sprite only once loaded, and until then (or without one) a frame from a muted second copy of the video, never an empty box
- **mediainfo_timed.go**: Generic metadata past an MP4's tags, for `?info`: every box as it is (`Raw`: unknown boxes, `mdta` keys, UUID boxes, XMP), timed metadata tracks (AMF0, JSON or text) and SEI user data of sampled frames. Structured values (JSON, AMF0, zlib+base64 JSON, XMP) are kept whole as `Structures`, a message sent many times once with each changing field's range and a series. Nothing is read as vendor-specific: `metaview.js` (the info panel's "All metadata") shows them as a tree, values drawn by its `MV_DETECTORS` table. Test fixtures are synthetic (`mediainfo_timed_fixtures_test.go`, `sensor-data.mp4`)
- **thumbnail.go**: Resized images and video frames (`?width=`/`?height=`), made once and stored
- **mediainfo.go** (with **mediainfo_image.go**, **mediainfo_media.go**): A photo's, video's or song's details for the slideshow's info panel (`info.js`), from the file's own metadata: `NAME.EXT?info` (JSON). Its own parsers read only the headers (EXIF, XMP, ICC from JPEG/PNG/WebP/TIFF/HEIF; MP4 and QuickTime boxes; ID3v2, FLAC and Ogg tags), seeking past media data, or reading past it up to `mediaInfoSkipMax` when the filesystem can't seek (archives); a video adds what ffmpeg says (`videoMetaHandler.probe`). The document is ranked (`mediaGroupRank`, `mediaFieldRank`). A location's country is looked up offline in `geodata/worldmap.json` (Natural Earth, made by `internal/tools/worldmap`), which `FOLDER/?worldmap` serves for the panel to draw: the page never asks another server for a map
- **thumbnail_metrics.go**: Where thumbnail time goes: `thumbnail_*` Prometheus metrics, a span per stage (wait, decode, scale, encode, store), and a `Server-Timing` header on each thumbnail for the browser's network panel
- **folderpreview.go**: A folder's preview for the file browser's list (`folder/?preview`, JSON): its first `folderPreviewItems` photos and videos by name, or, with none, the nearest ones below it within `folderPreviewDepth` levels and `folderPreviewBudget` entries read. Kept per folder and modification time for `folderPreviewFor`. `folders.js` shows it as a strip in the row, loading only as many as fit, and tints the folder's icon (never the row) with the strip's `vividColor`; resting the pointer on one of the strip's pictures bubbles it out larger (a video plays) and holds the row's strip slideshow still (`stripBubble`); the pointer can go on onto the bubble (hover-panel.js's `aim`), and pulling it detaches it into a floating picture in picture, moved, resized up to a quarter of the window and closed on its own, as many as wanted (`stripPips`)
- **subfolders.go**: A folder's subfolders, in its listing's order (`folder/?folders`, JSON; the root index answers `/?folders` with its serve paths). The breadcrumb's panel asks a crumb's parent for it, when the panel opens
- **diagnostics.go**: `-debug.diagnostics=FILE` (`debug: diagnostics:` in YAML), off by default: the server's and the file browser's events (thumbnails, ffmpeg runs, what the page loads and shows) as one readable line each, with every file and folder name replaced by an HMAC token and errors by a category. Anything new written there must stay free of names: tokens via `anon`/`anonPath`/`anonDir`, errors via `errCategory`, and a page field only with a validator in `diagClientText`. Gather an event's fields only when `diagEnabled()`
- **request_metrics.go**: What otelhttp's request metrics leave out: the `handler` label (file, listing, thumbnail, videometa, mediainfo, richview, upload, write, details, proxy, index) on them, time to first byte, requests in progress; and `stageMetrics`, the span-and-histogram per stage that listings and the text viewer use. A handler says what it is with `setRequestHandler`
- **templates.go**: Loads the page templates; see below

### Page templates (pkg/gowebserver/template/)

Each template has a directory, `template/NAME/NAME.html`, with its CSS and JavaScript in files beside it. A page is served as one response, so `loadTemplate` puts them back inline: a line that is only `{{include "FILE"}}` becomes that file's content. Included files are plain CSS or JavaScript; anything that needs a template action stays in the HTML (an action in an included file is an error).

- **custom-index/**: Enhanced file browser. Its scripts (`util.js`, `diag.js`, `density.js`, `thumbs.js`, `data.js`, `pip.js`, `folders.js`, `accent.js`, `list.js`, `grid.js`, `scrubber.js`, `scenes.js`, `player.js`, `metaview.js`, `info.js`, `slideshow.js`, `main.js`) are included in that order inside one function, so they share a scope. Media is emitted as a compact JS array and rendered by a virtualized grid (only rows near the viewport are in the DOM); the folders and files likewise (`DirEntry.ListJS`), rendered by a virtualized list (`list.js`, every row one height); the slideshow mounts only the current slide and its neighbors; a video's strip of scenes (`scenes.js`, a frame a minute, the timeline stretched up when held and pulled) keeps only the scenes near its view in the DOM, drawn from the sprite or the preview's second copy of the video. Pictures in picture (`pip.js`, one shared `pip = pips()`) float over the page: a folder strip's bubble pulled off (`folders.js`), or a grid tile torn off by its top frame (a mouse, `TEAR_BAND`; the picture stretches until `PIP_TEAR_PX`, then snaps free), lifted by a two-finger pinch out (`LIFT`), its `P` key or the item menu (`grid.js`, `select.js`); never in the select mode. A PIP owns a copy of the picture or video, never a tile, which the grid recycles. The toolbar's density control (`density.js`, `html[data-density]`, remembered as `gows-density`) sets the list's row height, the strips' thumbnails and the grid's tile size from `DENSITIES` in `util.js`, which the stylesheet's `--row-pad-y`/`--chip`/`--strip-thumb` must match. Keep these properties when editing, since folders can hold tens of thousands of files and photos. With writes on (`GOWS.write`), `write.js` (the request, the toast; a deleted item falls and leaves a tombstone with Undo for its undo window, kept by name and put back on rows the list builds again; Ctrl/Cmd+Z and a shake undo the latest; the page ends the window `UNDO_MARGIN_MS` early; `renameable` (what `GOWS.write.ops.rename` covers: a kind word or an extension) and `renameItems` do the same for a rename, which has no undo, takes the name from the result's `to` and patches the row or tile in place from its `entry`, staying where it is in the order until the folder is loaded again; `nameable` (a folder, where `GOWS.write.ops.renameOn` is on) and `renameInline` put the name in a text field inside the row or tile (`info.js`'s Name does the same in the panel): Enter asks `renameTo`, Esc or walking away leaves it, and the item menu's Rename opens it for a folder; `mkdirItems` asks one mkdir for the selection, and its answer's folder entry joins the lists where it sorts (`mkdirInsert`, `folderEntry`), its row springs in with the answer's `previews` already on the entry (`folders.js`'s `previewNow` fills the strip at once), the on-screen items swoop out of their rows into that strip, and its name opens in the inline field), `select.js` (an item's menu from a right-click or the menu key, whose Trash and Rename act at once; on touch, a swipe right shows the actions in line and a swipe left a photo's or video's details; a long press, 500 ms still, mouse or finger, enters the select mode and its click is swallowed wherever it lands), `details.js` (those details, compactly, from `?info`; and the select mode's details line, from `?details`, `DETAILS_BATCH` names a request, `DETAILS_INFLIGHT` out at once, kept by name and told as `gows-details`) and `mode.js` (the select mode: the selection is a Set of names, so Select all takes items the list and grid haven't built; a click, tap, Enter or Space toggles and nothing opens, Shift+click takes a run; rows grow for the details line (the item pressed, or below the list the first tile, stays where it is on the screen), asked only within `MODE_NEAR_PX` of the screen once scrolling settles; the title bar becomes the count, Select all, Clear, Trash, Rename (for what of the selection a rule covers), New folder (when `ops.mkdir`) and Done; a rename moves the names in the selection (`modeRenamed`); every change told as `gows-selection`) come before `main.js`, and `write.css` after `custom-index.css`; with writes off none of them is included, so the page is byte for byte what it was (the golden render checks it). A Trash of a selection is one `?write` request (`WRITE_MAX_NAMES` names each); its tombstones are a batch that the toast's Undo all (and Ctrl/Cmd+Z) takes back whole, unselected (a tombstone takes its item out of the selection, and the selection was what went); after a reload the pending tombstones are batches of one (no Undo all; Ctrl/Cmd+Z undoes one at a time); changes to many go through `quietly`/`holdChecks`, so the status poll is planned once, not once an item; the toast's words are read out from an always-present live node (`toastLive`). The write scripts add listeners to the list and the grid, never to each row or tile. `testdata/test-modernindex.html` is a golden render of it, and `testdata/test-modernindex-write.html` the same page with delete on; regenerate with the `cp` command `TestIndexHTTPHandlerServeHTTP` (`TestIndexHTMLWrite`) prints.
- **page-theme/**: Templates both pages include (`page-style`, `page-script`): design tokens, header, toolbar, button hover, theme switcher, the title that travels into the toolbar. Change shared look and behavior there, not in either page; `createTemplate` parses it into every page's template set. `hover-panel.js` there is the one dwell, pointer gate and reveal for panels that open when the pointer rests on something (`crumb-panel.js`, the breadcrumb's sibling folders; `folders.js`, a row's strip slideshow, and a strip picture's bubble, which `nest`s over the slideshow); it's `window.gowsHoverPanel` to the file browser's scripts. An owner with `aim` has a panel the pointer travels to across other anchors (the bubble): while it heads there, nothing it crosses opens or closes. A new hover panel goes through it
- **rich-view/**: The text viewer's page
- **upload/**: The upload page

JavaScript tests come in two kinds, both driven by `javascript.mk` (Node and npm are assumed installed; nothing is installed beside the sources):

- `template/NAME/test/*.test.js` and `template/NAME/bench/*.bench.js` run on Node alone (`node:test`, no packages) against the stand-in browser in `template/harness.js`, which has no layout: a test sets the sizes it needs. `make test-js` (part of `make test`, through `TEST_TARGETS`) and `make benchmark-js`.
- `template/NAME/browser/*.browser.js` run in real headless browsers (Playwright, installed with the browsers into the toolchain cache, `TOOLCHAIN_CACHE`) against the real server, through `template/browser.js`. `make test-browser` runs them in each of `HEADLESS_BROWSERS` (chromium and firefox; webkit needs system libraries). It is not part of `make test`.

To see how a page actually behaves, use the browser rather than guessing: `make browse TARGET=<url or folder> [SCREENSHOT=file.png] [BROWSER=firefox]` prints what the page logged, what failed, timings and grid counts and saves a screenshot (read it with the Read tool); `make benchmark-browser [PHOTOS=5000] [PHOTO_SIZE=3000x2000] [THUMBNAILS=off]` times loading and scrolling a generated folder, cold and warm. It scrolls twice: `fling` is too fast for the grid to load anything, and `browse` is slow with pauses, which is when pictures load, fade in and color the backdrop, so judge scrolling by `browse`. These rebuild the server first, since the templates are embedded in it.

Only `template/*/*.{html,css,js}` is embedded, so keep tests in those subdirectories.

Filesystem handlers are mounted with `http.StripPrefix`, so `r.URL.Path` lacks the serve path (e.g. `/e`). Build links and redirects relative to the request (`relativeURL`, `redirectRelative`), never from `r.URL.Path`.

### Monitoring (install/prometheus, install/grafana)

`install/prometheus/rules` holds the alerts (with `promtool test rules` tests beside them) and `install/grafana/dashboards` the dashboards; both name the server's metrics, and `install/prometheus/README.md` lists them. When a metric or label is added, renamed or removed, change them together. `install/compose` mounts both.

### Request Flow

1. `cmd/gowebserver/gowebserver.go` calls `gowebserver.Run()`
2. `Run()` loads config, initializes logging, creates `WebServer`
3. `WebServer.Serve()` sets up handlers and listens on configured ports

## Testing

Tests use Go's standard `testing` package with `testify` for assertions. Test archives are embedded in `internal/gowebserver/testing/` and accessed via helper functions:

- `MustZipFilePath()`, `MustRarFilePath()`, `Mus7ZipFilePath()`, etc.
- `MustCreateTempFile()`, `MustWriteTempFile()` for temp file creation with auto-cleanup
- `MustMediaFile()`: photos and videos with metadata in them (`internal/gowebserver/testing/media`, remade by `TestWriteMediaFixtures`), also read by the browser tests

## CI/CD

GitHub Actions (`deploy.yaml`) runs on push to main and PRs:

- Build: `make clean deps lint all`
- Test: `make test-10 benchmark coverage.txt`
- Code quality: misspell, hadolint, codespell, CodeQL
- Release: `create-release.yaml`, on a `v*` tag push, runs `make test` once, then publishes the multi-platform binaries and the container images
