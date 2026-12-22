# Search Engine Design

**Date:** 2026-12-05
**Status:** Draft — pending the open questions at the end

## Overview

Two background workers feed a Bleve index: a collector walks each mount and
keeps every file's metadata in a cache, and an indexer turns what is cached
into index documents. A `:search` verb on any folder, `FOLDER/:search?q=…`,
answers for that folder and everything below it, and the file browser's
filter box becomes the search box: hits show in the page as the rows and
tiles it already has, so thumbnails, icons, `?view=rich` and the info panel
keep working on a result exactly as they do on a listing row.

Scope agreed up front:

- **Engine:** `github.com/blevesearch/bleve/v2`, behind an interface.
- **What is indexed:** paths, names, descriptions and the metadata
  gowebserver already extracts, including text found in unusual places in a
  video. Document *contents* are not read or tokenized.
- **Freshness:** incremental, keyed on each file's size and modification
  time, with a periodic rescan.
- **Query:** words, `"quoted phrases"` and `-excluded` words. Everything
  else (kind, size, dates) is a control, not syntax.

Three constraints shape the design and are recorded first.

---

## Constraints found in research

### 1. The index cannot live in a bbolt file, but the metadata can

The original idea was to store the index in a bbolt database, reachable
through ufs as `bolt://path/to/index.db`. **Bleve cannot be backed that
way.** Its scorch backend writes a *directory* of segment files through
raw OS calls, never through a pluggable interface:

- `zapx/v17/build.go:79` and `zapx/v17/merge.go:101` call `os.OpenFile`
  directly on segment paths.
- Index metadata is a real file too: `index_meta.json`, written with
  `os.OpenFile` and `os.Rename` (`index_meta.go:145`, `218-251`).
- Bleve *does* define a `Directory` abstraction
  (`bleve_index_api@v1.4.1/directory.go:21`), which looks like the hook
  this needed — but scorch uses it **only** for `CopyTo`
  (`index/scorch/snapshot_index.go:999`, `persister.go:574`). The main
  write path never touches it.

So the index is an OS directory. It follows the thumbnail cache's
convention instead: `<user cache dir>/gowebserver/search/`, overridable,
with a `"memory:"` sentinel — the same shape as
`Thumbnails.CachePath` (`config.go`), which today defaults to
`<user cache dir>/gowebserver/thumbnails.db` (`thumbnail.go`).

Worth stating plainly: this means the index is **not** portable through
ufs. It cannot be served from a zip, a GCS bucket, or an archive, and it
cannot be mounted read-only into another process. It is a local cache,
exactly like the thumbnail cache.

What *does* belong in bbolt is the metadata the index is made from. It is
expensive to collect and cheap to index, so it is kept in the store that
already holds the thumbnails and the ffmpeg probes; see
[The metadata cache](#the-metadata-cache).

### 2. Bleve breaks three of this repo's build targets

Bleve imports bbolt unconditionally — `config_disk.go:25` imports the
boltdb store at package init regardless of which API is called, so even
`bleve.NewMemOnly` pulls it in. bbolt does not compile for every target
this repo builds. Verified by building bbolt **v1.5.0** — the version this
repo resolves through ufs, not the v1.4.0 a scratch module picks — across
the full matrix in `Makefile_build.mk:87-101`:

| Target                                                                                      | bbolt v1.5.0 | Failure                                                             |
| ------------------------------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------- |
| linux, windows, darwin, aix, solaris, illumos, dragonfly, freebsd, netbsd, openbsd, android | OK           | —                                                                   |
| `js/wasm`                                                                                   | **FAIL**     | `internal/common/unsafe.go:26: undefined array length MaxAllocSize` |
| `wasip1/wasm`                                                                               | **FAIL**     | same                                                                |
| `plan9/*`                                                                                   | **FAIL**     | `db.go: undefined flock / mmap / munmap`                            |

Two findings correct an earlier over-estimate:

- **`ios/amd64` is fine.** It fails with a default PIE build but builds
  clean with `-buildmode=exe`, which is exactly what the repo sets for it
  (`Makefile_build.mk:178`). Not a real constraint.
- **`aix/ppc64` is fine**, so unlike the existing tracing gate this one
  must *not* exclude aix.

And because `ALL_APPS = gowebserver` (`Makefile:20`) with wasm assets built
for every app (`Makefile_build.mk:105`), these are targets the real binary
is built for. This is precisely why ufs works today where raw bbolt does
not: ufs ships `boltfs_wasm.go` as a stub for this exact problem. Adding
bleve imports bbolt raw.

**Consequence:** search does not ship on `js/wasm`, `wasip1/wasm` and
`plan9/*`. The rest of the server only knows an interface, and on those
three its constructor returns an error saying the feature is not supported:

```go
// searchEngine finds files by what is known about them.
type searchEngine interface {
	Put(docs []searchDocument) error
	Delete(ids []string) error
	Search(ctx context.Context, q searchQuery) (searchResult, error)
	Close() error
}
```

- `search_bleve.go` (`//go:build !(js || wasip1 || plan9)`) holds
  `newSearchEngine` and is the only file that imports Bleve.
- `search_unsupported.go` (`//go:build js || wasip1 || plan9`) holds a
  `newSearchEngine` that returns `errSearchUnsupported`.

`Serve` logs that error once and goes on without search: no collector, no
indexer, no `:search` verb, and the page's box stays the filter it is
today. Nothing else needs a build tag, and a fake engine is what the tests
of the handler and the workers use.

### 3. Pure Go

Bleve v2.6.4 pulls 53 modules, eight `zapx` versions, `vellum`, `segment`
and `geo` among them, plus bbolt. The number is not a concern. What matters
is that the server stays pure Go, and it does: `go-faiss` is in the module
list but is compiled only under Bleve's `vectors` build tag, which this
design does not set. That tag is how Bleve does vector (semantic) search,
and it needs cgo and the FAISS library, so semantic search would be a
decision of its own and not something to slide in here.

---

## Architecture

### Where it sits

Search belongs to a folder, so it is a verb **inside** the mount's handler
chain, answered in `serveListing` (`customindex.go`) next to `?preview` and
`?folders`, where the mount's `fs.FS` is already in hand:

```text
GET /:search?q=beach             everything the server serves
GET /photos/2026/:search?q=beach photos/2026 and below
```

A separate `/search` endpoint would take the place of a folder called
`search` at the root. `:search` cannot be confused with one in practice, and
where a file or folder really is called `:search` (possible on Linux, not on
Windows) the real one wins, so nothing served today changes.

`Serve` has two shapes, and the verb covers both without special plumbing:

- **Single root**, the normal case: `ufs.CreateURI(rootPath, mounts)` builds
  one filesystem that spans the root *and every nested mount*. One collector
  walks it, and `/:search` covers everything.
- **Mounts only, no root:** each mount has its own filesystem and handler
  chain behind `http.StripPrefix`, so each has its own collector and answers
  `:search` for itself. The generated root page lists mounts and has no
  files, so it has no search either; that can be added if it is missed.

A mount that is a reverse proxy has no filesystem and is not indexed.

`:search` sits behind the same authentication as the folder it is asked of.
Every indexed file is already reachable by browsing, but search does make
finding one easier, which is worth saying in the README. A folder's hits
come only from below that folder.

### Components

```text
collector (background)      indexer (background)        query path
  walk the mount              read cached metadata        parse q and filters
    → fingerprint check         → build a document          → engine.Search
    → extract metadata          → batch into the index      → rows for the page
    → metadata cache
```

The collector and the indexer are separate because they are slow for
different reasons and restart for different reasons. The collector reads
files and may run ffmpeg; the indexer only turns cached JSON into documents.
A changed index schema, a lost index or a new Bleve version is then a
rebuild from the cache that opens none of the served files.

### The metadata cache

The cache is the thumbnail store (`thumbnailStore`, `thumbnail.go`), not a
second database. It is already a bbolt file reached through ufs as `bolt:`,
laid out beside the path each entry was made from, and already holds more
than thumbnails: ffmpeg's descriptions of videos live there as
`<source>/<name>/probe2@<hash>`. Search adds one more entry of the same
shape:

```text
<source>/photos/a.jpg/512x512-cover@<version>   the thumbnail
<source>/clips/b.mp4/probe2@<version>           ffmpeg's description
<source>/clips/b.mp4/info1@<version>            the metadata document (new)
```

- `info1` is the JSON `?info` answers with. The info panel reads it too, so
  a file described once opens at once, across restarts. The number goes up
  when the document's shape does, as `probe2` did.
- Storing a new version already removes the older ones (`put`).
- The store has to open when search is on even if thumbnails are off.
- bbolt locks its file, so a second server on the same cache already falls
  back to memory. It then collects for itself.

If measuring shows that reading the files again is as fast as reading the
cache, the cache goes and the two workers talk over a channel; nothing else
in the design depends on it being on disk.

---

## Index schema

One Bleve document per file. Field types use bleve's mapping
constructors (`mapping/field.go`): `NewTextFieldMapping`,
`NewKeywordFieldMapping`, `NewNumericFieldMapping`,
`NewDateTimeFieldMapping`, `NewGeoPointFieldMapping`.

| Field                                        | Type            | Notes                                                                                          |
| -------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------- |
| `path`                                       | keyword         | Cleaned path within the mount. Part of the document ID, and what a folder's search filters by. |
| `name`                                       | text            | Filename, split at `_`, `-`, `.` and case changes. The strongest match.                        |
| `dir`                                        | text            | The folder names above it, so `italy` finds `2026 Italy/IMG_0001.jpg`.                         |
| `ext`                                        | keyword         | Lowercased extension.                                                                          |
| `kind`                                       | keyword         | `image`, `video`, `audio`, `text`, `archive`, `doc`, `other`. Counted for the filters.         |
| `size`                                       | numeric         | Range filter and sort.                                                                         |
| `modified`                                   | datetime        | Range filter and sort.                                                                         |
| `title`                                      | text            | XMP `dc:title`, ID3 `TIT2`, the MP4 name item.                                                 |
| `description`                                | text            | What the file says it shows or is about; see below.                                            |
| `people`                                     | text            | Artist, album artist, composer, author, copyright holder, cast.                                |
| `keywords`                                   | text            | XMP `dc:subject`, IPTC keywords, genre, album, show, season.                                   |
| `lyrics`                                     | text            | Lyrics and other long embedded text (`mediaInfo.Text`).                                        |
| `captions`                                   | text            | Chapter titles, marker names and subtitles from the sidecars; see below.                       |
| `place`, `country`                           | text, keyword   | XMP place names; the country from the offline `countryAt` lookup.                              |
| `location`                                   | geopoint        | From `mediaInfo.Location`. Stored now, used by a later "near here".                            |
| `taken`                                      | datetime        | When it was shot or recorded, or a song's year.                                                |
| `width`, `height`                            | numeric         | As shown, after orientation.                                                                   |
| `duration`                                   | numeric         | Seconds.                                                                                       |
| `camera`, `lens`                             | text            | Make and model, so `pixel 9` finds its photos.                                                 |
| `iso`, `aperture`, `exposure`, `focal`       | numeric         | From EXIF.                                                                                     |
| `videoCodec`, `audioCodec`, `fps`, `bitrate` | keyword/numeric | From the container, or the ffmpeg probe when there is one.                                     |
| `hdr`, `channels`                            | keyword         | `HDR10`, `HLG`, `Dolby Vision`; `stereo`, `5.1`.                                               |
| `format`                                     | keyword         | Container format, e.g. `JPEG`, `MPEG-4`.                                                       |
| `unstructured`                               | text            | Everything else readable in the file; see below. The weakest match.                            |
| `generated`                                  | text            | Words a local model wrote about the file, when that is on; see below.                          |
| `fingerprint`                                | keyword, stored | `fileVersion(info)`, for incremental updates.                                                  |

A file that lacks a field simply has none. Which of these the parsers
already read and which need a tag added is checked per format when the
schema is implemented, against the fixtures in
`mediainfo_fixtures_test.go`.

### Descriptions

Cameras, editors and download tools each write a description somewhere
else. They all go in the one `description` field, in this order, each text
once:

| Kind  | Read from                                                                                                                    |
| ----- | ---------------------------------------------------------------------------------------------------------------------------- |
| Image | XMP `dc:description`, EXIF `ImageDescription` and `UserComment`, IPTC caption                                                |
| Video | MP4 `desc`, `ldes`, `©des` and `©cmt`, Matroska `DESCRIPTION`, `SYNOPSIS` and `COMMENT`                                      |
| Audio | ID3 `COMM`, `TIT3` and podcast `TDES`, Vorbis `DESCRIPTION` and `COMMENT`                                                    |
| Any   | A sidecar beside it: `NAME.txt`, `NAME.description` (yt-dlp), the `plot` of a Kodi `NAME.nfo`, `NAME.xmp`'s `dc:description` |

The description also shows with the hit (see [User
experience](#user-experience)), because it is often the reason the file was
found.

### Metadata in unusual places

Videos carry text where no list of known tags will look: action cameras and
phones write private `uuid` and `udta` boxes, editors leave project names in
`free` boxes, encoders put their settings in SEI messages, and some tools
append text after the last box. It is indexed as **unstructured** data: the
readable text goes in `unstructured`, with no attempt to say what it means.

The parsers already collect much of this for the info panel's raw view
(`mediaInfo.Raw`, `mediaInfo.Structures`, the unknown boxes of
`mediainfo_timed.go`). The field is filled from those plus a scan of the
boxes nothing recognized:

- Runs of at least four printable characters, in UTF-8 or UTF-16, that hold
  a letter. Hex, base64 and repeated padding are dropped.
- Never the media itself: `mdat` is skipped, apart from the SEI messages
  already read from it.
- At most 32 KB a file, inside the `mediaInfoReadMax` (16 MB) already kept.
- A match here ranks below every other field, so a serial number that
  happens to hold the word does not push a real title down.

**Document ID** is `<source>/<cleaned-path>`, the key the metadata cache
uses, so it is unique across mounts. The URL of a hit is the folder's own
URL plus the path below it.

### Sidecar text is already metadata

Videos carry sidecars recognized **by name alone**, with no file read to
discover them: `.chapters.vtt`, `.markers.json`, `.thumbs.vtt`, and
`[.LANG].vtt` / `[.LANG].srt` subtitles (`videometa.go`, found by
`listingSidecars` and `findSidecars`). Chapter titles, marker names and
subtitle labels are real searchable text, and they are the only per-file
*content* signal in the codebase today — the listing's `Badges` field is a
bitmask of which sidecar kinds exist, computed from names at zero I/O
(`customindex.go`).

Their text is indexed as `captions`. Reading it is a deliberate step beyond
"metadata only": it means opening sidecar files during the walk. It is cheap
— they are small, and `parseVTT` and `parseMarkers` already exist.

### Words from a local model

A photo with no description can only be found by its name, date and place.
A model running on the same machine or network can write the missing words,
and the cache is what makes that affordable: each file is described once.

This is a second step, after search itself ships, and off by default:

- **How it is reached:** an HTTP endpoint the owner configures, spoken to in
  the OpenAI-compatible form that Ollama, llama.cpp's `llama-server` and LM
  Studio all serve. No model is bundled or downloaded, no cgo is added, and
  with no endpoint set nothing is ever sent.
- **What it is sent:** for a photo, the 512 px thumbnail the server already
  makes; for a video, its few preview frames. Never the original.
- **What comes back:** a sentence, up to ten keywords and any text readable
  in the picture. It is stored beside the metadata as
  `ai1@<version>-<model>`, so another model does not mix with the first.
- **How it is used:** in the `generated` field only, ranked below what the
  file says about itself, and marked as generated wherever it is shown. A
  model gets things wrong, and its words must not pass for the file's own.
- **Order:** a third worker, one request at a time, after a file is already
  indexed without it. A slow or absent model delays nothing.

Speech to text for videos fits the same worker and cache and is the likely
next use. Semantic search is not planned: it needs an embedding for each
query and Bleve's `vectors` build, which is cgo (see [Pure
Go](#3-pure-go)).

### Reusing existing metadata extraction

`mediaInfoHandler.build` (`mediainfo.go`) already produces the whole
document: EXIF, XMP, ICC, ID3, MP4 boxes, timed metadata, SEI, dimensions,
duration, GPS and the offline country lookup. It is reachable given an
`fs.FS` — it opens through `h.fsys.Open(name)` and parses via
`parseMedia(newMediaSource(f, size), c)`.

The parsers themselves are already ufs-agnostic, so less has to change than
it first appears. Every `parseXXX` takes a `*mediaSource` and a
`*mediaCollector` — no `http`, no `fs.FS` — and `mediaSource`
(`mediainfo.go`) accepts any `io.Reader`, treating `io.Seeker` as
optional and discarding a seeker that fails, because an archive member may
claim to seek. On the video side `videoMetaHandler.buildMeta` is already
factored out of `serveMeta`, and `findSidecars`, `readSidecar` and `probe`
all take a context and an `fs.FS`.

So one thing must change:

**Lift `mediaInfoHandler.build` off the handler.** It is a method that
reaches ffmpeg probing through `h.vm.probe`. Extract a free function taking
`(ctx, fsys, name, kind, info)` with the probe as an optional dependency, so
the handler and the collector share one implementation, and both go through
the metadata cache. Two calls in it are load-bearing and easy to drop when
moving the body: `finishMP4` and `finish` must both run, or the document's
`Groups` come back empty.

Existing guards to inherit: `mediaInfoReadMax` (16 MB) and `mediaInfoSkipMax`
(64 MB) cap how much of a file is read, and `mediaInfoCacheMax` (5000) bounds
the documents kept in memory.

### Cached ffmpeg probes are already on disk

`videoMetaHandler.probe` persists each `ffmpeg.Info` as JSON into the
thumbnail store under `probe2@<hash>` (`videometa.go`), and reads it
back with `json.Unmarshal` (`videometa.go`). Durable video metadata
therefore already exists for any video that has been viewed.

This matters for the `useFfmpeg` decision: the collector can read those records
instead of re-running ffmpeg, so probing during a pass costs nothing for
videos already described. Failures are cached negative for
`thumbnailUnsupportedFor` (1 hour), so the same guard applies.

### File kind

Two classifiers exist and they disagree, so the collector needs both.

`nameToIconClass` (`filetypes.go`) resolves an extension against
`mimeIconMap` (`filetypes.go`), then falls back to the *host's* MIME table
via `mime.TypeByExtension`, then to `unknown`. It is the right source for the
`icon` field a result row already renders.

But `parseMedia` (`mediainfo.go`) dispatches on the **first 12 magic
bytes**, not the name, deliberately: the comment at `mediainfo.go`
says the host MIME table is untrustworthy in a small container image. For the
`kind` facet, which drives filters, prefer the magic-byte dispatch — it is
correct for HEIC, FLAC and AVIF where the extension route is not.

---

## Collector and indexer

Two background goroutines per mount, started after the handlers are wired
and stopped on shutdown.

**Pass structure.** Walk the mount with `fs.WalkDir` over the ufs
filesystem — ufs is a drop-in for `fs.FS`, so the standard walker works
across local dirs, archives, GCS and git alike. For each file:

1. `Stat` → fingerprint.
2. Look up the stored fingerprint. Unchanged → skip.
3. Changed or new → extract metadata into the cache, then tell the indexer.
4. Paths seen in the index but not in this walk → delete.

**Fingerprint.** Use the existing `fileVersion(info)` (`videometa.go`),
which is `"<size>:<mtime-unixnano>"` and is already the house key for every
metadata cache — `?info`, `?meta`, the ffmpeg probe and the sprite layout
all key on it. Don't invent a second key format. (The thumbnail store uses a
SHA-256 of the same two values, but that is for embedding a short version
into a path, not for comparison.)

**Fingerprint lookup.** Store the fingerprint as a stored Bleve field and
read it back with `Index.Document(id)`. For a large tree that is one read
per file per pass; keep an in-memory map for the duration of a pass to
avoid repeating it, and accept the startup cost on the first pass.

**Three walker traps.**

- **`.d` directories.** `nestedDirSuffix = ".d"` (`customindex.go`): a
  `NAME.d` directory is the mount point of the archive `NAME`, and the
  listing shows the archive as a folder *in place of* that directory. A
  naive walk indexes both, double-counting every archived file. The walker
  must recognize the suffix and pick one representation.
- **`null://`.** The comment at `customindex.go` warns it "calls
  every path a directory while its open handles say otherwise", so a
  `Stat`-based directory check can disagree with `Open`. Decide which one
  the walker trusts before it relies on either.
- **`.gowebserver`.** Files waiting to join a folder (`write.upload`) are
  kept in a directory of this name under the served one. The walker must skip
  it, and any trash folder the write operations use there, or half-written
  and deleted files would be found.

**Write path.** Bleve's `Batch` (`Index.NewBatch` / `Index.Batch`) is the
only writer. Extraction is the expensive part, so the collector runs it on a
bounded worker pool, and the indexer is a single goroutine that reads the
cache and applies batches — mirroring the thumbnailer's `sem chan struct{}` sized to `runtime.NumCPU()`
(`thumbnail.go`).

**Not starving the server.** Metadata extraction reads file bytes and, for
video, may run ffmpeg. The collector must be throttled: bounded concurrency,
and a pause between batches. This is the main risk to request latency on
a large tree and needs a benchmark before shipping.

**Interval.** Configurable. A pass runs at startup and then on the
interval; `"memory:"` or a failed open means the index is not kept, and it
is rebuilt from the metadata cache each run.

**Changes made through the page** (delete, rename, new folder) are known at
once, so the write operations tell the indexer directly and do not wait for
a pass.

**Change notifications.** ufs exposes a `Watcher` interface
(`drivers/types/notify.go:43`) for recursive change events. It is *not*
used in the first version: local directories can support it, but archives,
GCS and git generally cannot, so a rescan path is needed regardless. Adding
watching later is an optimization over the same code.

---

## Query API

`GET FOLDER/:search` — JSON, for `FOLDER` and everything below it.

| Parameter                | Meaning                                                       |
| ------------------------ | ------------------------------------------------------------- |
| `q`                      | The words typed.                                              |
| `kind`                   | `image`, `video`, `audio`… Several are allowed.               |
| `minsize`, `maxsize`     | Bytes, inclusive (`NewNumericRangeInclusiveQuery`).           |
| `after`, `before`        | Dates: when it was taken, or modified when that is not known. |
| `minlength`, `maxlength` | A video's or song's length in seconds.                        |
| `sort`                   | `relevance` (default), `name`, `size`, `date`, with `-desc`.  |
| `limit`, `offset`        | Paging, mapped to `SearchRequest.Size` / `From`.              |

**What can be typed** is what people already type into a web search, and no
more:

| Typed            | Finds                                                                       |
| ---------------- | --------------------------------------------------------------------------- |
| `beach sunset`   | Files that have both words, in any field.                                   |
| `"golden gate"`  | The words together, in that order.                                          |
| `beach -sunset`  | Files with `beach` and without `sunset`. `-"golden gate"` works the same.   |

- Case, accents and word endings do not matter: `photos` finds `Photo`.
- The last word also matches as a prefix, because the person may still be
  typing it.
- Nothing typed is an error. An unclosed quote is closed at the end, a lone
  `-` is ignored, and `kind:video` is searched for as the words it is.

Each word becomes a disjunction over the text fields, boosted `name` and
`title`, then `description`, `people`, `keywords`, `place`, `camera` and
`dir`, then `lyrics` and `captions`, then `generated`, then `unstructured`;
the words are joined by a conjunction, and excluded ones go in a boolean
query's must-not. Bleve's `NewQueryStringQuery` would add Lucene syntax, but
that is a large surface nobody asked for and is not used.

**Response shape.** Each hit is a `DirEntry` (`customindex.go`) emitted
through the existing `DirEntry.ListJS`, which already marshals
`[kind, url, name, icon, size, date]`, the array `data.js` decodes. A hit
adds the folder it is in, its description, and the fragment that matched.
The answer also has the total, how many hits each `kind` has, and whether
the first pass is still running.

---

## User experience

The box in the page's header that says *Filter* today becomes the search
box. There is no second box and no separate results page.

**Typing.** The current folder narrows at once, in the browser, exactly as
the filter does now. After a short pause the page asks `:search` for the
folders below and adds those hits under a heading of their own, *In folders
below*, so nothing already on the screen jumps. Enter asks at once. Escape or
the box's X clears it and brings the folder back as it was, at the same
scroll position.

**Filters.** A row of controls appears under the box once something is typed
or the box's filter button is pressed. Each works alone, without any words:

| Control  | Choices                                                                             |
| -------- | ----------------------------------------------------------------------------------- |
| Kind     | Photos, Videos, Music, Documents, Archives, each with its number of hits            |
| Size     | Under 1 MB, 1–100 MB, 100 MB–1 GB, over 1 GB, or a from and to with a unit          |
| Date     | Today, past week, past month, past year, or a from and to                           |
| Length   | Under 1 minute, 1–20 minutes, over 20 minutes; only when there are videos or music  |
| Where    | This folder and below (default), this folder only, everywhere                       |
| Sort     | Best match, name, size, date                                                        |

A control that is set shows its value and its own X; *Clear all* appears when
two are set.

**Results.** Photos and videos are tiles and everything else rows, as in any
folder, and a slideshow opened from a hit steps through the hits. Each hit
also shows the folder it is in, as a link, and, when something other than
the name matched, one line saying what: `Description: …the golden gate at
dusk…`, with the words marked. Words a model wrote are labeled as such.

**States.**

| State                       | The page says                                                             |
| --------------------------- | ------------------------------------------------------------------------- |
| Nothing found               | `No matches for “beach”`, and a button to drop the filters if any is set  |
| First pass still running    | The hits so far, and `Still indexing: 12,400 files so far`                |
| The search fails            | The current folder's own matches stay, with a line saying the rest failed |
| Search off or not supported | The box is the filter it is today, and still says *Filter*                |

**Address.** The words and filters are in the page's URL
(`/photos/?q=beach&kind=image`), so a search can be linked to, reloaded and
left with Back.

**Keyboard and touch.** `/` goes to the box, Down goes from it into the
results. The number of hits is announced to a screen reader when it settles.
On a phone the controls are one row that scrolls sideways, and size and date
open as a sheet from the bottom.

**In the code** this stays inside `template/custom-index/`: a new
`search.js` beside `main.js`, which holds the filter today, feeding hits to
`list.js` and `grid.js` as the entries they already draw. `loadTemplate`
needs no change.

---

## Configuration

Following the flag-plus-YAML pattern in `config.go`:

```yaml
search:
  enabled: true        # on by default, matching the zero-config posture
  indexPath: ""        # empty: <user cache dir>/gowebserver/search
                       # "memory:" keeps the index for the life of the server
  interval: 1h         # rescan period
  maxFileSize: 0       # skip files larger than this for metadata; 0 = no cap
  useFfmpeg: false     # probe videos during indexing; off by default
```

Flags mirror it: `-search.enabled`, `-search.indexpath`, `-search.interval`,
`-search.maxfilesize`, `-search.useffmpeg`.

**Search is on by default and takes its first pass at startup**, so a fresh
`./gowebserver` is searchable with no configuration. The cost is a full walk
plus a metadata read per file on first start, throttled as described above so
it does not stall the first requests.

**ffmpeg during indexing is opt-in** (`useFfmpeg`, off by default). Videos are
indexed from the container metadata the existing parsers already read — MP4 and
QuickTime boxes, ID3, FLAC and Ogg comments — with no binary required. Turning
`useFfmpeg` on adds the probe-derived fields (duration, codecs, frame rate) to
every video during the pass, which is slower per file and needs ffmpeg present.
Following the thumbnailer's lead, ffmpeg being unavailable is logged once and
indexes without it rather than failing.

The metadata cache has no setting of its own: it is wherever
`thumbnails.cachePath` says. The local model's endpoint and model name are
added with that step, not before.

Where search does not ship (see [Bleve breaks three of this repo's build
targets](#2-bleve-breaks-three-of-this-repos-build-targets)) the settings
still parse, so one configuration file works everywhere.

---

## Error handling

Graceful degradation, matching the thumbnail store's behavior
(`thumbnail.go`), which logs and falls back to memory rather
than failing to start:

| Scenario                                              | Behavior                                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Index directory can't be opened                       | Log, rebuild in memory from the metadata cache, serve search from memory                   |
| Index directory already in use by another gowebserver | Refuse to open it and fall back to memory, guarded by our own lock file (see below)        |
| The index's schema is not this version's              | Delete it and rebuild from the metadata cache                                              |
| A file's metadata can't be read                       | Index what the filesystem gives (name, size, mtime); log at debug, as `build` already does |
| ffmpeg unavailable                                    | Index video without probe-derived fields; log once                                         |
| `newSearchEngine` says search isn't supported         | Log once; no workers and no `:search`, so asking for it is a 404 like any missing file     |
| No words and no filter                                | 400                                                                                        |
| First pass still running                              | Answer with what is indexed so far, and say so in the answer                               |

### The index needs our own lock

Bleve takes **no inter-process lock**. There is no `Flock`, no `LOCK_EX`
and no lock file anywhere in bleve or zapx; scorch's `rootLock` is an
in-process `sync.RWMutex` (`index/scorch/scorch.go:458`). Two gowebserver
processes pointed at the same index directory would therefore both write
it and corrupt it, with no error to notice.

This is a cost the `bolt://` idea would not have carried: bbolt takes an
`flock`, which is exactly why the thumbnail store can detect a held
database and fall back to memory (`thumbnail.go`). Bleve gives
us no such signal, so we must add one — a lock file in the index
directory, taken with `flock` on the platforms that support it, and the
same refuse-and-use-memory fallback the thumbnail store already
establishes.

---

## Testing

Following the repo's existing split:

- **Unit:** fingerprint keying; query parsing (words, quotes, minus, and
  that nothing typed is an error); mapping construction; kind
  classification; the extraction function lifted off the handler; the text
  scan of unrecognized boxes.
- **Integration** (`gowebserver_test.go`): start a server over a small
  tree, wait for the first pass, `GET /:search`, assert hits, filters and
  paging; that a folder's search stays below it; that a real `:search` file
  is still served; and that an engine that reports itself unsupported leaves
  the page as it is.
- **Browser** (`template/custom-index/browser/`): typing, the filters, the
  states above and Back, at phone, tablet and desktop sizes.
- **Golden/fixture:** the repo already has media fixtures
  (`mediainfo_fixtures_test.go`, `mediainfo_timed_fixtures_test.go`);
  reuse them to assert the fields each file type contributes.
- **Benchmark:** collector and indexer throughput, with and without the
  metadata cache, and, critically, request latency while
  an index pass is running. This is the number that decides whether the
  default interval is safe.
- **Cross-compile gate:** confirm `js/wasm`, `wasip1/wasm` and `plan9`
  still build with the gate in place. `make presubmit` builds every
  platform, so it should catch a missed gate.

---

## Dependencies

```text
github.com/blevesearch/bleve/v2 v2.6.4
```

53 modules transitively. No cgo.

---

## File inventory

| Action | File                                                                                            |
| ------ | ----------------------------------------------------------------------------------------------- |
| Create | `pkg/gowebserver/search.go` — the `searchEngine` interface, query and result types              |
| Create | `pkg/gowebserver/search_bleve.go` — `newSearchEngine`, the mapping, the lock file               |
| Create | `pkg/gowebserver/search_unsupported.go` — `newSearchEngine` that returns `errSearchUnsupported` |
| Create | `pkg/gowebserver/search_query.go` — words, quotes and minus                                     |
| Create | `pkg/gowebserver/search_collector.go` — walk, extract, throttle                                 |
| Create | `pkg/gowebserver/search_indexer.go` — cached metadata to index documents                        |
| Create | `pkg/gowebserver/search_handler.go` — the `:search` verb                                        |
| Create | `pkg/gowebserver/template/custom-index/search.js` (+ css)                                       |
| Modify | `pkg/gowebserver/config.go` — `Search` struct, flags                                            |
| Modify | `pkg/gowebserver/httpserver.go` — open the engine, start and stop the workers                   |
| Modify | `pkg/gowebserver/customindex.go` — answer `:search` in `serveListing`                           |
| Modify | `pkg/gowebserver/mediainfo.go` — lift `build` into a free function, read and fill the cache     |
| Modify | `pkg/gowebserver/thumbnail.go` — open the store when search is on                               |
| Modify | `go.mod` / `go.sum`                                                                             |

Per `AGENTS.md` this is several changes, in this order: the lifted `build`
with its cache, the engine and its interface, the two workers, the verb, the
page, and later the local model.

---

## Decided

Recorded in the sections above:

- **Where it is asked:** a `:search` verb on a folder, for that folder and
  below, not a `/search` endpoint (Where it sits).
- **Metadata cache:** in the thumbnail store, filled by one worker and read
  by another (The metadata cache).
- **Unsupported systems:** an interface whose constructor returns an error;
  search does not ship there (Bleve breaks three of this repo's build
  targets).
- **Query:** words, quotes and minus; the rest are controls (Query API).
- **Page:** the filter box is the search box, and hits show in the same page
  (User experience).
- **Dependencies:** their number does not matter; staying pure Go does (Pure
  Go).
- **Default:** search is on, with a first pass at startup (Configuration).
- **ffmpeg:** opt-in through `search.useFfmpeg`, off by default
  (Configuration).

## Open questions

1. **Index location and lifetime.** The index is a local directory now, so
   it cannot travel with a served archive or bucket. Is a cache-directory
   default acceptable, or should the path be required when search is on?
2. **Throttling target.** What request-latency regression during an index
   pass is acceptable? This sets the concurrency limit and needs a
   benchmark to answer. It matters more now that the first pass runs at
   startup by default.
3. **Stale results.** A file deleted outside the page stays in the index
   until the next pass. Should `:search` verify each hit still exists before
   returning, at the cost of a stat per result?
4. **Local model.** Is an endpoint the owner runs the right shape, and are
   photo descriptions the right first use, or is speech to text for videos
   worth more?
