# Write Operations Design

**Date:** 2026-12-10
**Status:** Draft, for review (updated for the PR #533 review)
**Issue:** [#528](https://github.com/cloudfra/gowebserver/issues/528) and its comments

## Intent

`gowebserver` is a read-only browser for folders of photos, videos and
files. People curating a library through it (weeding out burst shots
and duplicate encodes, tidying names, grouping files, adding new ones)
have to leave the browser for a file manager to do any of it. This adds
opt-in writes to the file browser:

- **Trash:** move files and folders to the OS trash, never delete them,
  after a 15 second wait in which the delete can be undone, even from a
  reloaded page.
- **Rename:** rename files to a deterministic name made from their own
  metadata, with a scheme per kind of file (image, video, audio).
- **New folder from a selection:** sweep selected items into a new
  folder named from them.
- **Upload:** drop files onto the page to add them to the folder,
  optionally held for a while before they're committed, so an upload
  can still be canceled after it has arrived.

Multi-select mode, entered by a long press, shows a compact line of
details under each item (size, frame size, length, bitrate), so
near-identical files can be told apart before acting on them. On touch,
swiping an item right shows its actions in line with it, and swiping a
photo or video left shows its details.

### Access control

There are no logins or ACLs, and none are added. A server with writes
on is expected to sit behind a proxy that controls who reaches it. The
gate is the configuration: with writes off (the default) nothing in this
design exists: no endpoints, no menus, no gestures, no extra data in the
page.

Writes do need one protection the proxy can't give: another web site
must not be able to make a visitor's browser send write requests. Every
write request is checked for same origin (as `upload.go`'s
`isSameOrigin` already does) and must be JSON or the upload form; see
[Request checks](#request-checks).

## Goals

- Opt-in writes, off by default, gated globally and per operation, in
  YAML, CLI flags and `gowebserver.Config`.
- Trash and rename for single items and batches through one code path,
  with a result per item, and continuing past failures. Rename gives the
  name a rule makes, or one typed in the slide's details panel.
- **Undo is critical** (PR #533 review): a delete is queued on the
  server for 15 seconds before it's committed, and can be undone until
  then, from the page that asked or from any page showing the folder,
  reloaded or not. No confirmation before a delete: undo replaces it.
- Multi-select with a playful entrance (spring, settle, checkboxes
  popping in, the title bar turning into the actions) and compact
  per-item details.
- New folder from a selection, upload by drag and drop with optional
  delayed commit.
- Writes only where the files are real: a folder on the local disk.
  Archives, git sources, HTTP proxies and archive contents shown as
  folders are read-only, and the UI says so when someone tries.

## Non-goals

- Authentication, users, ACLs, per-user trash.
- WebDAV or mounting the server as a drive.
- Rename to a name typed anywhere but the slide's details panel: nothing
  else asks for text. (A new folder's name may be edited; see
  [New folder](#new-folder-from-a-selection).)
- Move between folders, copy, tag editing, restore from trash: listed as
  follow-ups in the issue. The design leaves room for them (one
  endpoint, an `op` field, the same menus) but doesn't build them.
- Uploading folders. Dropped folders are refused with a message.
- Keeping the old upload page. It goes once the new upload lands (see
  [Upload](#upload-by-drag-and-drop)).

## Anti-goals (a failure even if everything else works)

- **Anything permanently deletes a user's file.** A user's file or
  folder is only ever removed through a ufs filesystem opened in trash
  mode, never with `os.Remove`/`os.RemoveAll` or a filesystem without
  it. The only files the server may delete outright are its own staging
  files for a canceled upload.
- **Anything is overwritten.** Rename, new folder, upload and trash
  never replace an existing file. Collisions get a suffix.
- **Writes leak when off.** With `write.enabled: false` there's no
  write handler (`POST ?write` gets the folder's listing, as any unknown
  query does); with a specific operation off, `?write` answers 403 for
  it. Either way the page carries no write configuration and no write
  listeners are attached.
- **A delete can't be taken back in its window.** Anything that makes
  an undo arrive too late while the page still shows Undo (a page clock
  that runs fast, a commit before the window ends) is a failure.
- **A write escapes its mount,** through `..`, an absolute path, a
  symlink, or a name that differs only on a case-insensitive disk.
- **Writes reach virtual content:** files inside an archive (`NAME.zip`
  shown as `NAME.zip.d/`), a git clone, an HTTP proxy mount.
- **Folders of tens of thousands of files get slow.** Multi-select,
  details and patches after a write keep the list and grid virtualized
  (see CLAUDE.md); nothing loads details for the whole folder at once.

## Constraints from the code as it is

- **Every mount is a `ufs` filesystem** (`ufs.New` in
  `newHandlerFromFS`; with a root path and other mounts, one combined
  filesystem from `ufs.CreateURI(rootPath, mounts)`). The file handlers
  read through it, and it already writes: `Remove`, `RemoveAll`,
  `Create`, `MkdirAll` (`types.WriteFS`) and `Rename` (`types.RenameFS`),
  validating paths, walking them down to the filesystem that holds them,
  and refusing the folders it mounts for archives
  (`IsMountedArchiveDir`). Its `Rename` fails with `fs.ErrExist` rather
  than replace a file; its `Create` replaces, so the design never
  creates at a final name. **Writes go through the same ufs filesystem
  the handler reads**, not around it to disk paths.
- **ufs has a trash mode** ([cloudfra/ufs#813](https://github.com/cloudfra/ufs/pull/813),
  merged after v0.18.1): a local filesystem opened as
  `file:///DIR?ufs.localfs.trash=true` sends `Remove` to the OS trash
  instead of deleting, and returns an error when it can't. Delete is
  built on it; see [Trash](#trash).
- **Archives inside real folders are listed as folders** (`NAME.d`,
  `nestedDirSuffix` in `customindex.go`). So writability is per path,
  not per mount: a writable folder can hold read-only ones.
- **Links and redirects are relative to the request** (`relativeURL`,
  `redirectRelative`). Endpoints hang off the folder's URL, as
  `?preview`, `?folders` and `?info` do.
- **CORS is wide open** (`cors.Default()` in `httpserver.go`), so CORS
  is no protection for writes; the same-origin check is.
- **Metadata is already parsed:** `mediaInfoHandler.build`
  (`mediainfo.go`) gives `Width`, `Height`, `Duration`, `Taken`, and
  tags (EXIF `Make`/`Model`, ID3/Vorbis title, artist, album, track).
  It's cached by name and file version. Bitrate is size × 8 / duration.
- **A video's sidecars** (`NAME.chapters.vtt`, `NAME.markers.json`,
  `NAME[.LANG].vtt|srt`, `NAME.thumbs.vtt`, `videometa.go`) are hidden
  in the listing and shown as badges on the video. They belong to the
  video and must move with it.
- **The page embeds its listing** (`DirEntry.ListJS`, the media array).
  After a write the page patches those arrays from the server's answer
  rather than reloading.
- **The thumbnail cache is keyed by name** (`thumbnail.go`): after a
  rename or trash its old entries are orphaned, not wrong.
- **The old upload page** (`upload.go`, `template/upload/`,
  `-upload.path`, `-upload.httppath`, `Config.Upload`) has metrics
  (`upload_request_duration_seconds`, `uploaded_bytes_total`,
  `uploaded_files_total`), an alert (`GowebserverUploadFailures`),
  dashboard panels, and settings in `install/compose*`.

## Approaches

How the browser asks the server to write:

- **A. One write endpoint per folder URL (chosen).** `POST
  FOLDER/?write` with `{op, paths}` and a result per path; upload as a
  multipart `POST FOLDER/?upload`. It follows the existing pattern of
  query endpoints on folder URLs, works under any mount and proxy
  prefix, ties each request to one folder (so writability is checked
  where the files are), and gives single items and batches one path.
- **B. A separate API at the server root** (`/api/write/trash` with the
  mount and path in the body). Easier to name in proxy rules, but it
  breaks the request-relative convention and needs its own mapping from
  mount to folder.
- **C. WebDAV.** Standard and mountable, but its DELETE is permanent,
  it has no metadata rename or batches, and a DELETE through a mounted
  drive would bypass the trash: against the point of the feature.

The person who asked picked **A**.

## Configuration

`pkg/gowebserver/config.go`, camelCase YAML keys, dotted flags, all off
by default. **Every operation is a section with its own `enabled`**, so
each has room for more options later (review comment).

```yaml
write:
  enabled: false          # master switch
  allowedOrigins: []      # extra origins for browsers that send no Sec-Fetch-Site
  delete:
    enabled: false        # move to trash
    undo: 15s             # wait before a delete is committed, undoable; 0: at once
  upload:
    enabled: false
    delay: 0s             # wait before committing an upload; 0: at once
    maxBytes: 0           # largest single file; 0 is no limit
  rename:
    enabled: false
    zone: ""              # time zone for dates stored as UTC only; empty: the server's
    rules:                # first match wins; unmatched files aren't renamed
      - file: images
        pattern: "YYYY-MM-DD $original"
      - file: [".xlsx", ".xls"]
        pattern: "$original"
  mkdir:
    enabled: false        # new folder from a selection
```

| Flag                          | Go field                                  |
| ----------------------------- | ----------------------------------------- |
| `-write.enabled`              | `Config.Write.Enabled bool`               |
| `-write.allowedorigins` (a,b) | `Config.Write.AllowedOrigins []string`    |
| `-write.delete.enabled`       | `Config.Write.Delete.Enabled bool`        |
| `-write.delete.undo`          | `Config.Write.Delete.Undo time.Duration`  |
| `-write.upload.enabled`       | `Config.Write.Upload.Enabled bool`        |
| `-write.upload.delay`         | `Config.Write.Upload.Delay time.Duration` |
| `-write.upload.maxbytes`      | `Config.Write.Upload.MaxBytes int64`      |
| `-write.rename.enabled`       | `Config.Write.Rename.Enabled bool`        |
| `-write.rename.zone`          | `Config.Write.Rename.Zone string`         |
| (YAML only)                   | `Config.Write.Rename.Rules []RenameRule`  |
| `-write.mkdir.enabled`        | `Config.Write.Mkdir.Enabled bool`         |

**Rename rules** (review comment: rules by kind of file, as a list):

- `file` is a kind, `images`, `videos` or `audio` (as `isImage`,
  `isVideo` and the audio types decide), or a list of extensions
  (`[".xlsx", ".xls"]`, case-insensitive). In YAML it's either a
  string or a list.

- `pattern` is the new name without its extension (see
  [Rename](#rename) for what it may hold).

- Rules are tried in order; the first whose `file` matches wins. A file
  no rule matches can't be renamed (the menu doesn't offer it).

- Rules are YAML only: a list doesn't fit a flag. With
  `-write.rename.enabled` and no rules, the built-in rules apply:

  ```yaml
  - file: images
    pattern: "YYYY-MM-DD"
  - file: videos
    pattern: "YYYY-MM-DD $res"
  - file: audio
    pattern: "$artist - $title"
  ```

- Rules are validated at startup (unknown `$` names, path separators,
  an empty pattern, an unknown kind) and the server refuses to start on
  a bad one.

An operation is on when `write.enabled` and its own `enabled` are on.
The config's `String()` lists them. `README.md` and the compose
configs in `install/` show the block.

## Which paths are writable

Writes go through the mount's ufs filesystem (the one the handler reads
from), so ufs decides most of it. A request path is writable when:

1. The filesystem holding it writes: the mount's ufs filesystem
   implements `types.WriteFS` and `types.RenameFS`, and the path's own
   backend is the local filesystem. Archive contents, git clones and HTTP
   proxy mounts aren't, and ufs refuses writes to them (and to an
   archive's mount folder, `IsMountedArchiveDir`). The page is told
   which, to say why (below). The server asks ufs before offering
   writes, not only when one fails.
2. ufs validates the path (`fs.ValidPath`: no `..`, no absolute paths).
   A symlink that leads out of the mount is refused: this is a
   requirement on ufs's local filesystem, and the tests check it.

The listing tells the page whether the folder is writable (below), so
the UI knows before anyone acts.

## The endpoints

All live on folder URLs, behind the same handler chain as `?preview`,
added only when `write.enabled`. The write handler sits outside the
file handlers in `newHandlerFromFS`, like `mediaInfoHandler`.

### Request checks

Every write request (`?write`, `?upload`, `?details` is a read and only
needs the first):

- The operation's switch is on, or **403** `{"error": "disabled"}`.

- The folder is writable, or **403** `{"error": "read-only", "reason":
  "archive" | "git" | "proxy"}`.

- Same origin, decided so that a proxy rewriting `Host` doesn't break
  it:
  1. `Sec-Fetch-Site` present (every current browser sends it): it must
     be `same-origin`. The browser works this out from the page's and
     the request's URLs as the person sees them, through the proxy, so
     a rewritten `Host` doesn't matter, and a web page can't forge it.
  2. Else `Origin` present (older browsers): its host must equal the
     request's `Host`, or be listed in `write.allowedOrigins`.
     `X-Forwarded-Host` is not trusted.
  3. Neither (curl and other tools through the proxy): allowed, as the
     upload page allows them. They aren't the cross-site threat.

  Otherwise **403** `{"error": "cross-origin"}`.

- `?write` requires `Content-Type: application/json`, and `?upload`
  `multipart/form-data`; otherwise **415**.

- Method POST, otherwise **405**.

### `POST FOLDER/?write`

```json
{"op": "delete" | "rename" | "mkdir" | "undo",
 "paths": ["IMG_0001.jpg", "Clips"],
 "dryRun": false,
 "to": "optional, rename only: one name's typed new name",
 "name": "optional, mkdir only",
 "ids": ["optional, undo only"]}
```

`paths` are names in this folder (the page only selects within one
folder). Each is checked on its own: no `/`, `\`, `..`, NUL, and it
exists. A path that fails gets its own error and the rest go on.

Answer, always 200 when the request itself was valid:

```json
{"results": [
  {"path": "IMG_0001.jpg", "ok": true, "to": "2024-05-01_14-03-22.jpg",
   "entry": [0, "2024-05-01_14-03-22.jpg", "...", "image", 4012345, "May 1"]},
  {"path": "Clips", "ok": false, "error": "locked", "message": "..."}
],
 "folder": {"name": "...", "entry": [2, "...", "...", "folder", 0, "..."]}}
```

- `entry` is the new or changed item in `DirEntry.ListJS`'s format (and,
  for media, also its media-array form), so the page patches its lists.
  Trashed items have no entry: the page drops them.
- A queued delete (see [Undo](#undo)) answers
  `{"path", "ok": true, "id", "remaining": 15000}` instead: queued, not
  yet trashed. `undo` takes `ids` and answers per id its state after
  the undo (`canceled`, or `committed` / `failed` when it came too
  late). `GET FOLDER/?write&ids=ID,ID` answers each id's state:
  `pending` (with `remaining`), `committed`, `canceled`, or `failed`
  (with `error` and `message`). The same ids, `undo` and states serve
  uploads waiting for their commit.
- Error codes are a small fixed set (`not-found`, `exists`,
  `permission`, `locked`, `no-trash`, `no-metadata`, `read-only`,
  `invalid`, `io`, `pending`) plus a human message. Messages never carry
  absolute disk paths. `pending`: the item is waiting to be trashed, so
  it can't be renamed or moved until it's undone.
- `dryRun: true` (rename, mkdir) computes the same answer, changing
  nothing, for a preview; the page asks neither today.

### `POST FOLDER/?details`

`{"names": [...]}`, at most 200 a request. Answers per name what the
details line shows: `{"size", "w", "h", "duration", "bitrate", "taken"}`,
fields absent when unknown. It runs `mediaInfoHandler.build` (cached),
headers only; video length and frame size come from ffmpeg only when
the parsers don't have them and ffmpeg is there. It never fails as a
whole: a name it can't read gets just its size. Present only when
`write.enabled` and any operation is on (it serves only the select mode).

### `POST FOLDER/?upload`

Multipart, one or more files (field `file`). Each file:

- Name sanitized (base name only, no control characters or reserved
  Windows names, trimmed); larger than `maxBytes` refused with `too-big`.
- Written to `TOP/.gowebserver/staging/ID/NAME`, `TOP` being the highest
  directory inside the serve root on the **target folder's device**, so
  committing is always a rename, with a small `ID.json` manifest:
  target folder, name, size, `commitAt`.
- With `delay` 0, committed at once. Otherwise the server commits it at
  `commitAt` (a timer, and on startup for any manifest whose time has
  passed; a manifest whose target folder is gone is left and logged).
- Commit is a rename into the folder; on a name collision, a suffix
  (below). The answer per file: `{"id", "name", "ok", "remaining"}`.
- `GET FOLDER/?write&ids=ID,ID` answers each upload's state, as for a
  queued delete: `pending` (with `remaining`), `committed` (with the
  final name and its `entry`), `canceled` or `failed`. The page polls
  it, every couple of seconds while it has uploads waiting, to learn of
  commits.
- `undo` with `ids` before the commit removes the staging files (the
  one place the server deletes: its own staging, never a user's file).
  After commit, undo answers `committed` and the page offers to trash
  it instead.

## Trash

Nothing fancy (review decision): delete is ufs's `Remove` with trash
mode on.

- When `write.delete.enabled` is on, `httpserver.go` opens each local
  mount as `file:///DIR?ufs.localfs.trash=true`. With delete off,
  mounts open as today.
- `op: "delete"` calls the mount's ufs `Remove` on each file and
  `RemoveAll` on each folder (in trash mode either goes to the trash
  whole), then `Remove` on the video's sidecars, each reported.
- Where the trash goes is ufs's business: the freedesktop trash on
  Linux, `~/.Trash` or the volume's `.Trashes` on macOS, the Recycle Bin
  on a fixed drive on Windows.
- The trash URI spells out `ufs.localfs.trashUnavailable=error`: an
  item the trash can't take (on Windows, one too big for the Recycle
  Bin, a full bin, or a drive with the bin turned off) is refused as
  `no-trash`, never deleted, whatever ufs's default (ufs #819, #820).
- gowebserver has **no trash code of its own** and no fallback. When
  `Remove` fails, the item fails and stays: `no-trash` when the error
  wraps `errors.ErrUnsupported` (no trash on that OS or volume),
  `not-found`, `permission` and `io` otherwise, by `errors.Is`.
- The server hides nothing: trash folders ufs makes inside a served
  tree (`.Trash-$uid`, `.Trashes`) are listed like any other folder
  (review decision).
- Needs ufs with #813 and #820 (`c3ac4ba`, until a release after
  v0.18.2 has it).
- With `delete.undo` above 0, `Remove` runs when the delete is
  committed, not when it's asked for (next section).

## Undo

PR #533 review: "We need to support undo. This is critical. Undo
basically queue the operation for 15 second and then commit the
change." The person chose the queue on the server, so that a reloaded
page can still undo.

- **The queue** (`write_pending.go`) is the server's, one for the
  whole process, shared with uploads waiting for their commit. A delete
  is checked as now (exists, writable, not a mount point), then queued
  with an id and a commit time `undo` from now; nothing on disk
  changes. The answer is immediate.
- **Commit:** at its time, the item is checked again and trashed as in
  [Trash](#trash). Its result is kept for 10 minutes, for `GET
  ?write&ids=` and a late `undo`.
- **Undo** before the commit takes it off the queue; nothing happened.
  After it, undo answers `committed` (the item is in the trash, where
  the person can restore it) or `failed`.
- **Time is sent as `remaining` milliseconds,** never as a clock time,
  so a page whose clock is off counts down right. The page treats the
  window as ending 1 s early, so an Undo it shows never arrives late,
  and counts `remaining` from before the server did: from when it sent
  the delete, or, on a reloaded page, from the start of its load.
- **`unknown`** (the server restarted, or forgot the item after 10
  minutes) may mean committed, as a graceful stop commits: the page
  asks `HEAD` of the item's URL. Gone: buried, "Moved to the trash";
  there: it comes back; no answer: still locked, asked at the next
  poll. An undo answered `unknown` does the same.
- **A reloaded page:** the listing carries the folder's queued deletes
  in `GOWS.write.pending` (`[{id, name, remaining}]`), and the page
  draws their tombstones with the time left. Any page showing the
  folder does: the queue isn't per visitor (there are no visitors, only
  the proxy's access).
- **Asked twice:** a delete for an item already queued answers the
  existing id and time. Rename or new folder of a queued item fails
  with `pending`.
- **Shutdown:** a graceful stop commits the queued deletes at once (the
  person asked for them); a crash drops them, and the items stay.
  Nothing is written to disk to recover them. A delete asked for once
  the stop has begun is refused whole, 503 `{"error":"stopping"}`,
  and nothing is touched.
- **Undo 0** trashes at once, as before, and the page shows no
  tombstone (only the fall).
- The item is still served while queued (its URL, thumbnails, the
  folder preview); only the listing shows it as a tombstone.

## Rename

`rename.go`. The file's rule (see [Configuration](#configuration))
gives a pattern: the new name without its extension, made of literal
text, date tokens and `$` names (review comment's example:
`"YYYY-MM-DD $original"`).

Names carry **a date, never a time**, unless a time is needed to tell
files apart (see Collisions). There is no time token.

| In a pattern                         | Value                                                                            | Example          |
| ------------------------------------ | -------------------------------------------------------------------------------- | ---------------- |
| `YYYY` `MM` `DD`                     | year, month, day taken (below)                                                   | `2024` `05` `01` |
| `$original`                          | the name before this pattern renamed it, no ext.                                 | `IMG_0001`       |
| `$res`                               | frame name: `4K`, `1080p`... (see [Details line](#the-details-line)), else `WxH` | `1080p`          |
| `$camera`                            | EXIF `Model` (or `Make Model`)                                                   | `iPhone 15 Pro`  |
| `$duration`                          | length as `1h02m03s`                                                             | `3m12s`          |
| `$artist` `$album` `$title` `$track` | audio tags, track 2 digits                                                       | `07`             |

- Date tokens are the uppercase runs `YYYY`, `MM`, `DD` only (so
  `Summer` is literal text); `\\` before a character makes it literal.
- **Which date:** `Taken` from the file's metadata, in the file's own
  local time when it has an offset or a camera wall clock. A time the
  file stores only as UTC (common in videos) is converted to the zone in
  `write.rename.zone` (an IANA name such as `Europe/Paris`; default: the
  server's zone). With no `Taken` (a spreadsheet, or a photo without
  EXIF), the file's modification time, in the same zone. A partial date
  goes as far as it's known (a song with only a year: `MM` and `DD` are
  dropped with the separator before them).
- The extension is kept, lower-cased.

Rules:

- **Fallbacks:** a `$` name with no value is dropped with the separator
  before it; a pattern that comes out empty uses `YYYY-MM-DD`, which
  always has a value. Values are sanitized (path separators, control
  characters and characters Windows refuses replaced with `-`).

- **Deterministic and idempotent:** the target depends only on the
  file's metadata, its current name and the folder's other names. A
  file already at its target is a no-op (`ok`, `to` equal to `path`).

- **`$original` stays idempotent:** before rendering, the current name
  is matched against the pattern itself (date tokens as digits, the
  other `$` names as any text, a time and a `_N` suffix allowed after
  the date). If it matches, `$original` is the part that matched it, so
  `2024-05-01 IMG_0001.jpg` renamed again by `"YYYY-MM-DD $original"`
  stays `2024-05-01 IMG_0001.jpg`, not `2024-05-01 2024-05-01 IMG_0001`.

- **Collisions, batches included,** in three steps. A name here is the
  whole name, stem and extension, so a RAW and its JPEG never collide.
  The names in use are the folder's names minus the batch's own current
  names.
  1. Each file gets its pattern's name: `2024-05-01.jpg`.
  2. **The time, only to tell files apart:** a file gets
     `_HH-MM-SS` (its taken time, same zone as the date) right after
     the pattern's last date token when its step-1 name is shared by
     another file of the batch, or is in use, or the folder already has
     that name with a time after the date (an earlier rename of the same
     day by the same pattern). So a lone photo of a day is
     `2024-05-01.jpg`, five photos of that day are
     `2024-05-01_09-14-03.jpg` and so on, and a sixth added later joins
     them with its time. A pattern without date tokens never gets a
     time.
  3. **Still the same** (a burst within one second, no time known, or a
     pattern without dates): `_1`, `_2`… in order of (taken time,
     current name).

  Re-running on the result gives the same names, so it's a no-op. The
  outcome depends on the folder: if the other files of a day are
  trashed, a re-run on the one left drops its time. That's still
  deterministic for the folder as it is.

- **Renames go through ufs `Rename`,** which fails rather than replace
  a file; a race with another writer is reported as `exists`.

- **Case-only renames** on a case-insensitive disk go through a
  temporary name.

- **Moves with it:** a video's sidecars (`NAME.chapters.vtt` becomes
  `NEW.chapters.vtt`). Sidecars are hidden in the listing and shown as
  the video's badges, so they're part of the item the person chose.
  Nothing else moves with a file: an operation never touches an item
  the person can see but didn't select. A RAW and its JPEG
  (`IMG_1.CR2`, `IMG_1.JPG`) are two items in the listing; selected
  together, they get the same stem from the same metadata and keep
  their own extensions, so they stay a pair without any special case.

- A file whose kind has no pattern, or a folder, gets `invalid` and
  stays.

- Every rename of the batch is checked (dry run) before any is done; the
  renames are then done one by one, each reported. A failure midway
  leaves the earlier ones done (that's the partial-failure contract).

## New folder from a selection

`op: "mkdir"` with the selected `paths`, and optionally `name`.

- **Name heuristic** when `name` is absent:
  1. The longest common prefix of the items' stems, cut back to the
     last separator (space, `_`, `-`, `.`), trailing digits and
     separators trimmed, if it's at least 3 characters (`Trip to
     Rome_001.jpg`, `Trip to Rome_002.jpg` → `Trip to Rome`).
  2. Plus the date, or date range, of their `Taken` times (`Trip to
     Rome 2024-05-01` or `… 2024-05-01 – 2024-05-03`).
  3. With no common prefix, the date or range alone; with no dates
     either, `New folder`.
  4. A collision gets a suffix.
- There is no sheet asking first (issue comment: "Don't use a
  dialog"). The folder is made under the suggested name, its row joins
  the listing, and the name is edited there, inline, as a rename of the
  folder: the row's name turns into a field, Enter asks for what was
  typed, Esc or walking away keeps the suggestion. A folder's name is
  typed the same way from its own menu. (Designer's call: an editable
  name is harmless and saves a rename later. It's sanitized like an
  upload's name.)
- The folder is created through ufs (after checking the name is free;
  `MkdirAll` would reuse an existing folder, so a folder that exists by
  then counts as a collision), then the items are moved into it (with
  sidecars) one by one with ufs `Rename`, each reported. Answer
  includes `folder.entry`, and `folder.previews`: the moved photos and
  videos in a `?preview` answer's shape, so the page fills the new
  row's filmstrip without asking for it.

## Multi-select and the menu (the page)

New scripts in `template/custom-index/`, included in `main`'s order
after `slideshow.js`: `select.js` (gestures, mode, selection, batch
bar, menu, details), `write.js` (requests, patches, results),
`upload.js` (drop, staging panel). Only included in the page when
writes are on: the template wraps their `{{include}}` lines in a
condition, so a read-only page carries no write code.

### What the page is told

`window.GOWS.write`, only when writes are on:

```js
{ ops: {delete: true, rename: ["images", ".xlsx", ".xls"], mkdir: true,
        upload: true},
  undo: 15000, uploadDelay: 30,
  pending: [{id: "...", name: "IMG_0001.jpg", remaining: 12400}],
  readOnly: false | "archive" | "git" | "proxy" | "unsupported" }
```

`rename` lists what the rules match (kinds and extensions), so the menu
offers Rename only for files a rule covers. `readOnly` set means writes
are on but this folder isn't writable.

### Gestures

PR #533 review:

> With mouse: 1. Right click bring up context menu 2. Long press
> activate multi select. The title bar houses the context items.
>
> With touch: 1. Swipe right brings up context menu in line with the
> object. 2. Long press activate multi select. The title bar houses the
> context items.
>
> Also swipe left to reveal metadata about the file that's only
> available for preview media.

| Gesture                      | Input        | Does                                           |
| ---------------------------- | ------------ | ---------------------------------------------- |
| Right-click                  | mouse        | the item's menu, at the pointer                |
| Long press (500 ms, < 10 px) | mouse, touch | multi-select                                   |
| Swipe right (> 40 px)        | touch        | the item's actions, in line                    |
| Swipe left (> 40 px)         | touch, media | the item's details, in line                    |
| Context-menu key, Shift+F10  | keyboard     | the item's menu, at the item                   |
| Ctrl/Cmd+Z                   | keyboard     | undo the latest queued delete                  |
| Shake                        | iPad, phone  | undo the latest queued delete                  |
| "Select" button              | toolbar      | multi-select (for keyboards)                   |
| Escape                       | anywhere     | close a menu or open item, else leave the mode |

- The long press cancels the click it would end in, and the hover
  previews and hover panels (video tile previews, the row's strip
  slideshow, the strip bubble) are suppressed while in the mode.
- With writes on, rows and tiles get `-webkit-touch-callout: none` and
  `user-select: none` so the OS menu doesn't fight the long press.
- **The item's menu** (right-click, keys): a small popover that
  springs in: the operations on for that item's kind (Trash, Rename),
  and Select. An operation that doesn't apply (rename on a folder)
  isn't shown. Trash acts at once: no confirmation (undo replaces it).
- **Swipe right** (touch): the row or tile follows the finger; past
  40 px it springs open, showing the same actions in line, under the
  item, at its left edge. Short of it, it springs back. Tapping an
  action runs it; a tap elsewhere, a swipe back, or scrolling closes it.
  Only one item is open at a time.
- **Swipe left** (touch, photos and videos, the items that have a
  preview): the item opens the other way, showing its details in line:
  frame size, length, bitrate, size, date taken, camera, as the
  [details line](#the-details-line) formats them, from the item's
  `?info` (asked when the swipe starts, cached). Any other item
  rubber-bands a few pixels and springs back: there's nothing to show.
  With writes off, swipes do nothing (the page carries no write code).
- **Shake to undo** (review: "Undo on iPad can be done by shake as
  well"): shaking the device while a delete is in its window undoes the
  latest one, as Ctrl/Cmd+Z does. The page listens to `devicemotion`
  only while a tombstone is up. Where the browser asks permission for
  motion (iPad and iPhone Safari), the page asks on the first Trash tap,
  which is the gesture the permission needs; refused, shaking does
  nothing and Undo still works.
- **Read-only folder** (issue comment: micro feedback): the long press,
  right-click or swipe right plays a short shake on the item and a
  toast at the bottom (swipe left still shows details): "Read-only:
  this folder is inside an archive" (or a git
  repository / proxied site / the server's own folder). The browser's
  own context menu then isn't suppressed. With writes off, none of this
  exists.

### The mode

- **Entering:** rows and tiles spread apart to make room for a details
  line under each (issue comment: "the items need to spread out a
  little bit"). Checkboxes pop in with a spring and a short stagger,
  only for items on screen. The details fade up into the new room, and
  the title bar becomes the action bar: the title gives way to "3
  selected", and the actions spring in beside it. Leaving reverses it.
- **Selecting:** tap or click toggles. Shift+click selects a range,
  Ctrl/Cmd+click toggles. Each toggle gets a small scale bounce and an
  animated checkmark. Space toggles the focused item.
- **The title bar holds the actions** (review: "The title bar houses
  the context items"): the page's header, where the folder's title is
  (and the toolbar, once the title has traveled into it on scrolling),
  shows "3 selected", Select all (in this folder, as filtered), Clear,
  the operations that apply to every selected item, and Done.
  Operations that apply to only some are shown disabled with a reason
  in their tooltip. There's no separate bar at the bottom.
- **Reduced motion:** every spring, wiggle, stagger and bounce is
  replaced by an instant change.
- **Virtualization stays.** The list's rows become one taller height in
  the mode (`list.js` re-measures, as it does for density); the grid
  lays out with a caption band under each tile. Selection is a `Set` of
  names on the page, so off-screen items stay selected as rows are
  dropped and rebuilt. Select all covers items not in the DOM.
- **The slideshow** can't be opened while in the mode; a tap selects.

### The details line

Asked from `?details` for the items near the screen (as `folders.js`
asks for previews: a few batches at a time, rows within ~300 px),
kept per entry, so a row built again shows its line at once. Until it
arrives the line shows the size, which the page already has.

Formats (issue comment on compactness):

- **Size:** binary units, one letter, one decimal under 10: `850K`,
  `4.2M`, `12M`, `1.3G`, `2T`.
- **Frame size:** named by the shorter side when it matches a common
  height (±2%): `480p`, `720p`, `1080p`, `1440p`, `4K` (2160), `8K`
  (4320); otherwise `4032×3024`. A portrait 1080×1920 is `1080p`.
- **Length:** `m:ss` or `h:mm:ss`; past a day, hours keep counting
  (`26:03:10`).
- **Bitrate:** `24.5Mb/s`, `850Kb/s`.
- Lines: file `4.2M`; photo `4032×3024 · 3.8M`; video
  `4K · 24.5Mb/s · 0:42 · 412M`; audio `3:12 · 320Kb/s · 7.4M`.

### Running an operation

- **Trash, no confirmation** (review: undo replaces it): the item
  **falls out of its place**: it lifts, tips and drops off the bottom
  of the screen under gravity. In its slot a **tombstone** rises: the
  slot's size, a small headstone, the name struck through, a ring
  counting down the undo window, and **Undo**. Focus moves to Undo.
  - **Undo:** the item flies back up into its slot, lands with a
    bounce, and the tombstone sinks away.
  - **Committed:** the tombstone crumbles and its slot closes, the list
    and grid springing together.
  - **Failed at commit** (`no-trash`, `permission`...): the item comes
    back as for undo, shakes with a red ring, and the toast says why.
  - **Many items:** each gets its tombstone; a toast offers "Undo all".
  - A tombstone is a row or tile like any other to the virtualized list
    and grid (the list's rows keep one height), so it survives
    scrolling away and back. It can't be opened in the slideshow.
  - With `undo: 0` there's no tombstone: the item falls and its slot
    closes.
- **Rename:** the sheet shows a dry run, before → after, with the
  no-ops greyed. On confirm, names morph to their new text and the
  list re-sorts.
- **New folder:** the folder is made at once, its row springs into the
  listing where it sorts, and the selected items swoop into that row's
  filmstrip of thumbnails, which the answer's `folder.previews` fill
  (issue comments: "they should move to be bundled together inside the
  bundled directory that's being created as an animation", "specifically
  they come together into the filmstrip of the new directory"). Its
  name stands in the row as a field to type over.
- After any operation the page patches its file list and media array
  from the answer's entries; the listing is never reloaded.

## Upload by drag and drop

No select mode needed (issue comment).

- Dragging files over the page (only files: a `dragenter` with `Files`
  in its types) shows a full-page drop target. Dropping starts the
  uploads; dropped folders are refused with a toast.
- An upload panel slides in at the bottom corner, one card a file: a
  preview (an object URL for images and videos, the file icon
  otherwise), name, size, progress. When it has arrived, with a delay,
  it shows "Adding in 0:28 · Cancel"; then "Added", and the file joins
  the list or grid with a small pop. The panel collapses to a chip when
  everything is done, and goes on its own a little later.
- Cancel during the transfer aborts it; during the delay it sends
  `undo`; after commit it's replaced by "Undo", which trashes
  the file (when trash is on).
- With upload off, or a read-only folder, a drop shows the read-only
  toast (when writes are on) or the browser's default behavior (when
  off).
- Leaving the page during the delay doesn't stop the commit: the timer
  is the server's.

### The old upload page goes

Review comment: the old page goes away once this upload lands. In the
same PR:

- Remove `upload.go`, `template/upload/`, the `-upload.path` and
  `-upload.httppath` flags, `Config.Upload`, and its wiring in
  `httpserver.go`. A config that still sets `upload:` fails to start
  with a message pointing at `write.upload` (rather than silently
  ignoring it). `README.md` and the `install/compose*` configs move to
  `write.upload`.
- **The metrics keep their names** (`upload_request_duration_seconds`
  with `result`, `uploaded_bytes_total`, `uploaded_files_total`),
  now counted by the new upload, with a `canceled` result added; so
  `GowebserverUploadFailures`, its `promtool` test, the Grafana panels
  and `install/prometheus/README.md` keep working, and are updated only
  for `canceled`. The `upload` handler label stays.
- The same-origin check (`isSameOrigin`) moves into the write checks.

## Server pieces

| File                            | What                                                    |
| ------------------------------- | ------------------------------------------------------- |
| `config.go`                     | `Write` block, flags, validation, `String()`            |
| `write.go`                      | writability, request checks, `?write`, per-item results |
| `write_details.go`              | `?details`                                              |
| `write_upload.go`               | `?upload`, staging, timers, startup recovery            |
| `trash.go`                      | delete: ufs `Remove` on items and sidecars, error codes |
| `rename.go`                     | rules, patterns, `$original`, collisions, sidecars      |
| `mkdir.go`                      | name heuristic, create and move                         |
| `customindex.go`                | `GOWS.write` in the page; hide trash folders            |
| `httpserver.go`                 | open local mounts in ufs trash mode when delete is on   |
| `upload.go`, `template/upload/` | removed with the upload piece                           |
| `request_metrics.go`            | handler labels `write`, `upload`, `details`             |

- **Metrics:** `gowebserver_write_operations_total{op, result}` and
  `gowebserver_write_items_total{op, result}`, an upload bytes counter,
  and a histogram of operation time. Per CLAUDE.md, the Prometheus
  rules, Grafana dashboards and `install/prometheus/README.md` change
  with them (an alert on a rising `no-trash` or `io` rate is enough).
- **Tracing:** a span per operation and one per item.
- **Diagnostics** (`diagnostics.go`): one line per operation and per
  failed item, names through `anon`, errors through `errCategory`.
- **Logs** never contain absolute paths at info level.
- **Caches:** after a rename or trash, the folder preview and
  subfolders caches key on the folder's modification time, so they
  refresh. The thumbnail cache's entries for old names are left (they
  age out; deleting them is the builder's call).

## Testing

- **Config:** defaults all off; YAML and flags parse; bad patterns
  refuse startup.
- **Writability:** `..`, absolute, NUL, backslash, a symlink out of
  the mount, a symlink inside it, an archive folder (`x.zip.d/y`) and
  the archive's own `x.zip.d`, git and HTTP mounts, trash folders at
  any depth, both mount arrangements in `httpserver.go`.
- **Request checks:** 403 for off and read-only, 403 cross-origin, 415,
  405; nothing written in any of them.
- **Trash:** with mounts opened in trash mode, in a temporary `HOME`
  and `XDG_DATA_HOME`: a file, a folder and a video with sidecars end up
  in the trash and are gone from the folder; an error wrapping
  `errors.ErrUnsupported` from a stand-in filesystem gives `no-trash`
  and the item stays; and **no user file is ever removed** otherwise:
  with delete off, mounts open without the trash parameter and `?write`
  refuses delete.
- **Rename:** each rule match (kind, extension list, first wins), each
  `$` name and date token, `$original` re-rendered, fallbacks,
  sanitizing, determinism,
  idempotence on re-run, batch collisions, case-only, sidecars, RAW+JPEG
  pairs, partial failure (a locked file midway). Test files from
  `MustMediaFile()` and the synthetic fixtures.
- **Mkdir:** heuristic cases, collisions, partial failure.
- **Upload:** staging, commit after delay (the clock behind an
  interface), cancel before and after, startup recovery, `maxBytes`,
  name sanitizing, collisions.
  The old page's routes answer 404 and an `upload:` config refuses to
  start; the kept metrics count the new upload.
- **Page (Node tests):** gestures (long press, right-click, swipe,
  keys), mode entry and exit, selection across virtualized rows, select
  all, details batching, formatting rules, patches after each
  operation, read-only feedback, nothing attached when writes are off,
  reduced motion.
- **Undo:** with the clock behind an interface: queued, not on disk
  changed; undo before the commit leaves the item; commit trashes it;
  undo after answers `committed`; a failed commit answers `failed` with
  its code; asking twice gives the same id; rename of a queued item is
  `pending`; graceful shutdown commits; the listing's `pending` carries
  `remaining`; a page reloaded mid-window draws the tombstone and its
  Undo works.
- **Browser tests:** the full flows in Chromium and Firefox against a
  temporary folder: trash (and the trash's contents), undo, the
  tombstone after a reload, swipe right and left on touch, rename, new
  folder, upload with and without delay, read-only archive folder.
- **The PR shows the animations as GIFs** (review: "I want a gif of
  the animations in the pr description"): recorded from the browser
  tests' flows (Playwright's frames, made into a GIF with ffmpeg), one
  per animation: the menu, the fall and tombstone, undo, the commit,
  swipe right, swipe left, the mode's entrance.
- **Golden:** `testdata/test-modernindex.html` (writes off) shouldn't
  change; add a second golden with writes on.

## Order of work

Review comment: **delete first, then upload, then the rest; every
delete PR is merged before upload starts.**

1. **Delete, one item** (PR #533). The `write` config block's delete
   switches, writability through ufs, the request checks, `?write` with
   `op: "delete"` and `undo`, the server's queue and the tombstone, the
   read-only feedback, the item's menu (right-click, keys), swipe right
   (actions in line) and swipe left (details in line), with GIFs of
   each in the PR. Needs ufs with #813 and #820.
2. **Delete, many items.** Multi-select mode (long press, the toolbar
   button, the title bar's actions, the entrance), `?details` and the
   details line, batch delete with "Undo all".
3. **Upload,** after 1 and 2 are merged: drag and drop, staging,
   delayed commit, cancel and undo, and the old upload page removed.
4. **Rename:** rules, patterns, `$original`, collisions, the dry-run
   sheet.
5. **New folder from a selection.**

Each lands behind its own switch, so the server is releasable after
every one.

## Left to the builder

- Animation curves and timings within the descriptions above (use the
  page's `--ease`, `--ease-out` tokens), exact spacing and the look of
  the title bar's actions, menu, tombstone, sheets, toast and upload
  panel (from the existing design tokens).
- Internal type and function names, batch sizes, poll intervals.
- Whether to delete old thumbnail cache entries after a write.

## Calls made in this design (not stated in the issue)

- The rename rules' pattern language: `YYYY`/`MM`/`DD` tokens and `$`
  names after the review's example, the `$` names offered, and the
  built-in rules when none are given.
- `$original` is recovered from a name the same pattern made, so
  renaming twice changes nothing.
- Names carry a date only; a time is added only to tell files of the
  same day apart (the person's decision). The date is the local date
  where the file was taken; UTC-only times go through
  `write.rename.zone` (my call).
- A partial date is used as far as it goes (`2019` for a song).
- Sidecars always move with their video (they're hidden, part of the
  video's item); nothing else is ever moved along, so RAW+JPEG pairs
  get no special case.
- A new folder's proposed name is editable before confirming.
- Uploads wait in `TOP/.gowebserver/staging/` (on the target's device)
  with server-side timers; pending ones commit after a restart.
- Windows uses the Recycle Bin only on fixed drives, and an item the bin
  can't take is refused, not deleted (`trashUnavailable=error`).
- The undo queue is in memory: a graceful stop commits what's queued, a
  crash drops it (the items stay, nothing lost). Nothing is written to
  disk for it.
- Times cross the wire as `remaining` milliseconds; the page ends the
  window 1 s early.
- The queue is the folder's, not the visitor's: every page showing the
  folder sees a queued delete's tombstone and can undo it.
- Ctrl/Cmd+Z or a shake undoes the latest delete; "Undo all" for a
  batch. A shake is about 2.5 g of motion (gravity left out) twice
  within 800 ms; motion permission is asked on the first Trash tap.
- Swipe left uses the item's `?info`, so it needs no new endpoint; like
  every gesture here it exists only with writes on.
- Rename and new folder ask for nothing first: a rename is what the
  rule says, and a new folder is named by the selection and then typed
  in its own row.
- One queue (`undo`, `GET ?write&ids=`) for queued deletes and uploads
  waiting for their commit, replacing `cancelUpload` and
  `GET ?upload&ids=`.
- `?details` exists only while writes are on.
- Same origin by `Sec-Fetch-Site` first, then `Origin` against `Host` or
  `write.allowedOrigins`; `X-Forwarded-Host` isn't trusted.
- A config still setting the old `upload:` block refuses to start, with
  a pointer to `write.upload`; the old upload metrics keep their names.
- Delete is ufs `Remove` in trash mode with no fallback (the person's
  decision); errors wrapping `errors.ErrUnsupported` are `no-trash`.
- Write scripts are only in the page when writes are on.
