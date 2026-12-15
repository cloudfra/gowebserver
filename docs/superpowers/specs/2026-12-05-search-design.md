# Search Engine Design

**Date:** 2026-12-05
**Status:** Draft — pending the open questions at the end

## Overview

A background indexer walks every mounted source, reads the metadata each
file already carries, and stores it in a Bleve index. A `/search` endpoint
queries that index and returns hits; a results page renders them as the
same rows the file browser already produces, so thumbnails, icons,
`?view=rich` and the info panel keep working on a search result exactly as
they do on a listing row.

Scope agreed up front:

- **Engine:** `github.com/blevesearch/bleve/v2`.
- **What is indexed:** paths, names and the structured metadata gowebserver
  already extracts. File *contents* are not read or tokenized.
- **Freshness:** incremental, keyed on each file's size and modification
  time, with a periodic rescan.
- **UI:** a JSON endpoint plus a results page reusing the listing rows.

Two constraints discovered during research reshape the design and are
recorded first, because they contradict the original premise.

---

## Constraints found in research

### 1. The index cannot live in a bbolt file behind `bolt://`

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
`<user cache dir>/gowebserver/thumbnails.db` (`thumbnail.go:1675`).

Worth stating plainly: this means the index is **not** portable through
ufs. It cannot be served from a zip, a GCS bucket, or an archive, and it
cannot be mounted read-only into another process. It is a local cache,
exactly like the thumbnail cache.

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

**Consequence:** search is gated out of `js/wasm`, `wasip1/wasm` and
`plan9/*` at the file level, following the pattern the repo already uses
for tracing (`monitoring_with_tracing.go:17` /
`monitoring_without_tracing.go:17`). Those builds keep working and simply
report search as unavailable.

### 3. Dependency cost

Bleve v2.6.4 pulls **53 modules** — eight `zapx` versions, `go-faiss`,
`snowballstem`, `stempel`, `vellum`, `gtreap`, `mmap-go`, `segment`,
`geo`, plus bbolt. This is a large addition against `AGENTS.md`'s "smallest
change that satisfies the request". It is accepted deliberately, for the
analysis, phrase, fuzzy, facet and geo query support it provides.

---

## Architecture

### Where it sits

Search is cross-tree, so it is **not** part of the per-mount handler chain
in `newHandlerFromFS` (`customindex.go:57-84`). It is registered on the
root mux beside upload and diagnostics (`httpserver.go:212-228`), via the
existing `addHandler` (`httpserver.go:83`), so it gets the same request
metrics and tracing as every other endpoint. That needs a new handler-kind
constant beside the others in `request_metrics.go:34-45`.

```text
serverMux
  ├─ /<mount>       → newHandlerFromFS(...)   (per serve entry)
  ├─ /upload.asp    → uploadHandler
  ├─ /search        → searchHandler           (new)
  └─ /metrics
```

**Reaching every mount is not one code path.** `Serve` partitions the
configured serve entries into a root and a mount table
(`httpserver.go:151-158`), and then branches:

- **Single root** (`httpserver.go:188-202`), the normal case:
  `ufs.CreateURI(rootPath, mounts)` builds one URI encoding the root *and
  every nested mount*, so a single `fs.FS` already spans all of them. One
  walk covers everything.
- **Mounts only, no root** (`httpserver.go:160-187`): no single filesystem
  is created at all. Each mount gets its own ufs and its own handler chain
  behind `http.StripPrefix`. Here the indexer must open each mount's spec
  itself and walk them one at a time.

So "search every mount" needs the mount list plumbed into the handler from
`Serve`, and the indexer needs both branches. Two smaller notes: `http.ServeMux`
matches `/search` exactly, so `/search/` and other variants need Go 1.22+
patterns (`go.mod` is on go 1.27.4); and a mux-level route has no mounted
`fs.FS` in hand, unlike the `?preview` and `?folders` branches inside
`serveListing`, which do.

Search inherits the server's lack of authentication — the only access check
anywhere is `isSameOrigin`, on the upload endpoint alone (`upload.go:226`).
That is not a new exposure: every indexed file is already reachable by
browsing. It does make cross-tree *discovery* easier, which is worth saying
out loud in the README rather than leaving implicit.

### Components

```text
indexer (background)          query path (per request)
  walk mount                   parse query
    → fingerprint check          → bleve.Search
    → extract metadata             → map hits to DirEntry
    → batch into index             → render rows
```

---

## Index schema

One Bleve document per file. Field types use bleve's mapping
constructors (`mapping/field.go`): `NewTextFieldMapping`,
`NewKeywordFieldMapping`, `NewNumericFieldMapping`,
`NewDateTimeFieldMapping`, `NewGeoPointFieldMapping`.

| Field                         | Type            | Notes                                                                           |
| ----------------------------- | --------------- | ------------------------------------------------------------------------------- |
| `path`                        | keyword         | Cleaned path within the mount. Part of the doc ID.                              |
| `name`                        | text            | Filename; the primary match field.                                              |
| `dir`                         | keyword         | Parent directory, for prefix filters.                                           |
| `ext`                         | keyword         | Lowercased extension.                                                           |
| `kind`                        | keyword         | `image`, `video`, `audio`, `text`, `archive`, `doc`, `other`. Faceted.          |
| `size`                        | numeric         | Range filters and sort.                                                         |
| `modified`                    | datetime        | Range filters and sort.                                                         |
| `taken`                       | datetime        | From `mediaInfo.Taken`.                                                         |
| `width`, `height`, `duration` | numeric         | From `mediaInfo`.                                                               |
| `location`                    | geopoint        | From `mediaInfo.Location`. Enables distance queries.                            |
| `country`                     | keyword         | From the offline `countryAt` lookup. Faceted.                                   |
| `place`                       | text            | XMP place names.                                                                |
| `tags`                        | text            | Camera, lens, artist, album, title, keywords — flattened from `mediaInfo.Tags`. |
| `text`                        | text            | Embedded text: lyrics, descriptions, comments (`mediaInfo.Text`).               |
| `format`                      | keyword         | Container format, e.g. `JPEG`, `MPEG-4`.                                        |
| `fingerprint`                 | keyword, stored | `fileVersion(info)`, for incremental updates.                                   |
| `sidecars`                    | keyword         | Sidecar kinds beside a video; see below.                                        |

**Document ID** must be unique across mounts, so it is
`<mount-slug>/<cleaned-path>`, where the mount slug derives from the
source URI. Results carry enough to rebuild the serving URL: the mount's
`httpPath` plus the file path.

### Sidecar text is already metadata

Videos carry sidecars recognised **by name alone**, with no file read to
discover them: `.chapters.vtt`, `.markers.json`, `.thumbs.vtt`, and
`[.LANG].vtt` / `[.LANG].srt` subtitles (`videometa.go:69-74`, found by
`listingSidecars` and `findSidecars`). Chapter titles, marker names and
subtitle labels are real searchable text, and they are the only per-file
*content* signal in the codebase today — the listing's `Badges` field is a
bitmask of which sidecar kinds exist, computed from names at zero I/O
(`customindex.go:150-155`).

Reading their contents is a deliberate step beyond "metadata only": it means
opening sidecar files during the walk. It is cheap — they are small, and
`parseVTT` and `parseMarkers` already exist — but it is the one place this
design reads something other than a file's own metadata, so it is worth
cutting first if the scope needs trimming.

### Reusing existing metadata extraction

`mediaInfoHandler.build` (`mediainfo.go:422`) already produces the whole
document: EXIF, XMP, ICC, ID3, MP4 boxes, timed metadata, SEI, dimensions,
duration, GPS and the offline country lookup. It is reachable given an
`fs.FS` — it opens through `h.fsys.Open(name)` and parses via
`parseMedia(newMediaSource(f, size), c)`.

The parsers themselves are already ufs-agnostic, so less has to change than
it first appears. Every `parseXXX` takes a `*mediaSource` and a
`*mediaCollector` — no `http`, no `fs.FS` — and `mediaSource`
(`mediainfo.go:457`) accepts any `io.Reader`, treating `io.Seeker` as
optional and discarding a seeker that fails, because an archive member may
claim to seek. On the video side `videoMetaHandler.buildMeta` is already
factored out of `serveMeta`, and `findSidecars`, `readSidecar` and `probe`
all take a context and an `fs.FS`.

So one thing must change:

**Lift `mediaInfoHandler.build` off the handler.** It is a method
(`mediainfo.go:422`) that reaches ffmpeg probing through `h.vm.probe`.
Extract a free function taking `(ctx, fsys, name, kind, info)` with the
probe as an optional dependency, so the handler and the indexer share one
implementation. Two calls in it are load-bearing and easy to drop when
moving the body: `finishMP4` and `finish` must both run, or the document's
`Groups` come back empty.

Existing guards to inherit: `mediaInfoReadMax` (16 MB) and `mediaInfoSkipMax`
(64 MB) cap how much of a file is read, and `mediaInfoCacheMax` (5000) bounds
the documents kept in memory.

### Cached ffmpeg probes are already on disk

`videoMetaHandler.probe` persists each `ffmpeg.Info` as JSON into the
thumbnail store under `probe2@<hash>` (`videometa.go:878-884`), and reads it
back with `json.Unmarshal` (`videometa.go:841-848`). Durable video metadata
therefore already exists for any video that has been viewed.

This matters for the `useFfmpeg` decision: an indexer can read those records
instead of re-running ffmpeg, so probing during a pass costs nothing for
videos already described. Failures are cached negative for
`thumbnailUnsupportedFor` (1 hour), so the same guard applies.

### File kind

Two classifiers exist and they disagree, so the indexer needs both.

`nameToIconClass` (`filetypes.go:121`) resolves an extension against
`mimeIconMap` (`filetypes.go:23`), then falls back to the *host's* MIME table
via `mime.TypeByExtension`, then to `unknown`. It is the right source for the
`icon` field a result row already renders.

But `parseMedia` (`mediainfo.go:546`) dispatches on the **first 12 magic
bytes**, not the name, deliberately: the comment at `mediainfo.go:327-329`
says the host MIME table is untrustworthy in a small container image. For the
`kind` facet, which drives filters, prefer the magic-byte dispatch — it is
correct for HEIC, FLAC and AVIF where the extension route is not.

---

## Indexer

A background goroutine per mount, started after handlers are wired and
stopped on shutdown.

**Pass structure.** Walk the mount with `fs.WalkDir` over the ufs
filesystem — ufs is a drop-in for `fs.FS`, so the standard walker works
across local dirs, archives, GCS and git alike. For each file:

1. `Stat` → fingerprint.
2. Look up the stored fingerprint. Unchanged → skip.
3. Changed or new → extract metadata, add to the batch.
4. Paths seen in the index but not in this walk → delete.

**Fingerprint.** Use the existing `fileVersion(info)` (`videometa.go:657`),
which is `"<size>:<mtime-unixnano>"` and is already the house key for every
metadata cache — `?info`, `?meta`, the ffmpeg probe and the sprite layout
all key on it. Don't invent a second key format. (The thumbnail store uses a
SHA-256 of the same two values, but that is for embedding a short version
into a path, not for comparison.)

**Fingerprint lookup.** Store the fingerprint as a stored Bleve field and
read it back with `Index.Document(id)`. For a large tree that is one read
per file per pass; keep an in-memory map for the duration of a pass to
avoid repeating it, and accept the startup cost on the first pass.

**Two walker traps, both documented in-tree.**

- **`.d` directories.** `nestedDirSuffix = ".d"` (`customindex.go:45`): a
  `NAME.d` directory is the mount point of the archive `NAME`, and the
  listing shows the archive as a folder *in place of* that directory. A
  naive walk indexes both, double-counting every archived file. The walker
  must recognise the suffix and pick one representation.
- **`null://`.** The comment at `customindex.go:281-284` warns it "calls
  every path a directory while its open handles say otherwise", so a
  `Stat`-based directory check can disagree with `Open`. Decide which one
  the walker trusts before it relies on either.

**Write path.** Bleve's `Batch` (`Index.NewBatch` / `Index.Batch`) is the
only writer. Extraction is the expensive part, so it runs on a bounded
worker pool and batches are applied by a single goroutine — mirroring the
thumbnailer's `sem chan struct{}` sized to `runtime.NumCPU()`
(`thumbnail.go:373`).

**Not starving the server.** Metadata extraction reads file bytes and, for
video, may run ffmpeg. The indexer must be throttled: bounded concurrency,
and a pause between batches. This is the main risk to request latency on
a large tree and needs a benchmark before shipping.

**Interval.** Configurable. A pass runs at startup and then on the
interval; `"memory:"` or a failed open means no persistence, and the index
is rebuilt each run.

**Change notifications.** ufs exposes a `Watcher` interface
(`drivers/types/notify.go:43`) for recursive change events. It is *not*
used in the first version: local directories can support it, but archives,
GCS and git generally cannot, so a rescan path is needed regardless. Adding
watching later is an optimization over the same code.

---

## Query API

`GET /search` — JSON.

| Parameter                | Meaning                                                     |
| ------------------------ | ----------------------------------------------------------- |
| `q`                      | The query.                                                  |
| `limit`, `offset`        | Paging, mapped to `SearchRequest.Size` / `From`.            |
| `sort`                   | `relevance` (default), `name`, `size`, `modified`, `taken`. |
| `kind`, `ext`, `country` | Exact filters.                                              |
| `minSize`, `maxSize`     | `NewNumericRangeInclusiveQuery`.                            |
| `after`, `before`        | `NewDateRangeInclusiveQuery` on `modified`.                 |
| `near`, `radius`         | `NewGeoDistanceQuery` around a lat/lon.                     |

**Query syntax, v1.** Deliberately small and unambiguous: whitespace-
separated terms, `"quoted phrases"` for `NewMatchPhraseQuery`, and
`field:value` / `field:range` for filters. Terms combine with
`NewDisjunctionQuery` across `name`, `tags`, `place` and `text`, with a
`BoostVal` favouring `name` — bleve's `MatchQuery` carries
`BoostVal *Boost` and `Operator` (`search/query/match.go:27`), and there
is no `FieldValMap` in this version, so per-field weighting goes through
the boost on each clause.

`NewQueryStringQuery` exists and would give Lucene syntax for free, but it
is a large surface to validate against user input. Deferred.

**Scope.** One query searches **every mounted source**, and each hit is
labelled with the endpoint it came from. Searching all is what makes the
feature useful across a server hosting several trees; the label is what
stops a result from an unrelated mount being confusing. A hit's URL is
built from that mount's `httpPath` plus the file's path, so it opens
through the same handler as a listing row.

**Response shape.** Each hit is a `DirEntry` (`customindex.go:142`) emitted
through the existing `DirEntry.ListJS` (`customindex.go:184`), which
already marshals `[kind, url, name, icon, size, date]` — the exact array
`data.js:15` decodes into `{kind, dir, url, name, icon, size, date}`. So
the server side of row reuse costs nothing new; a hit carries that array
plus its endpoint label and a score.

---

## Results page

`template/search/search.html`, following the embedded-template convention
in `templates.go:30`: a page is `template/NAME/NAME.html` with its CSS and
JS beside it, pulled in by `{{include "FILE"}}` lines and inlined at load.
Included files must not contain template actions. There is no JS build
step — `Makefile_javascript.mk` runs Node's own test runner and Playwright
over the sources as they are, and nothing bundles or minifies.

**Server-side reuse is free; front-end reuse is the cost.** Because every
hit is a `ListJS` array, `list.js`'s `buildRow(f)` (`list.js:31`) renders a
search result exactly as it renders a listing row — icon, thumbnail, size,
date and the `?view=rich` link all come along. Search results are files,
never folders, so `ListKind()` yields `listKindFile` or `listKindViewable`.

But `loadTemplate` resolves an include **only inside the page's own
directory** (`templates.go:57-66`: `dir := path.Join("template", name)`,
then every read is `path.Join(dir, file)`). A `template/search/` page
therefore cannot `{{include "../custom-index/list.js"}}`.

**Decision: teach `loadTemplate` to allow an include that names another
directory.** One copy of the row code, so it cannot drift from the browser
as the browser evolves. The alternatives were copying the row JS into
`template/search/` (two copies that drift) and rendering results inside
the existing `custom-index` page (no new template, but that page is
per-mount while search is cross-tree).

This is the one part of the design that touches machinery every embedded
page depends on, so it is worth its own change and its own review: the
edit is confined to how an include path resolves, and the existing
`TestLoadTemplate` plus the JS tests cover the pages that do not use it.
An include that still escapes the template tree (a `..` past the root)
must stay an error.

A search box goes in the existing page header.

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

**Build-tag gating** (`js || wasip1 || plan9`): those builds report search
as unavailable. The config still parses; the indexer does not start and
`/search` returns 501 with a message naming the platforms.

---

## Error handling

Graceful degradation, matching the thumbnail store's behaviour
(`thumbnail.go:1692-1700`), which logs and falls back to memory rather
than failing to start:

| Scenario                                              | Behaviour                                                                                  |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Index directory can't be opened                       | Log, rebuild in memory, serve search from memory                                           |
| Index directory already in use by another gowebserver | Refuse to open it and fall back to memory, guarded by our own lock file (see below)        |
| A file's metadata can't be read                       | Index what the filesystem gives (name, size, mtime); log at debug, as `build` already does |
| ffmpeg unavailable                                    | Index video without probe-derived fields; log once                                         |
| Search on a gated platform                            | 501, naming the platforms                                                                  |
| Empty query                                           | 400                                                                                        |
| Index not built yet                                   | 503 with the indexer's progress                                                            |

### The index needs our own lock

Bleve takes **no inter-process lock**. There is no `Flock`, no `LOCK_EX`
and no lock file anywhere in bleve or zapx; scorch's `rootLock` is an
in-process `sync.RWMutex` (`index/scorch/scorch.go:458`). Two gowebserver
processes pointed at the same index directory would therefore both write
it and corrupt it, with no error to notice.

This is a cost the `bolt://` idea would not have carried: bbolt takes an
`flock`, which is exactly why the thumbnail store can detect a held
database and fall back to memory (`thumbnail.go:1692-1700`). Bleve gives
us no such signal, so we must add one — a lock file in the index
directory, taken with `flock` on the platforms that support it, and the
same refuse-and-use-memory fallback the thumbnail store already
establishes.

---

## Testing

Following the repo's existing split:

- **Unit:** fingerprint keying; query parsing; mapping construction;
  kind classification; the extraction function lifted off the handler.
- **Integration** (`gowebserver_test.go`): start a server over a small
  tree, wait for the first pass, `GET /search`, assert hits, filters,
  paging and the 501 on gated builds.
- **Golden/fixture:** the repo already has media fixtures
  (`mediainfo_fixtures_test.go`, `mediainfo_timed_fixtures_test.go`);
  reuse them to assert the fields each file type contributes.
- **Benchmark:** indexer throughput and, critically, request latency while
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

| Action | File                                                                            |
| ------ | ------------------------------------------------------------------------------- |
| Create | `pkg/gowebserver/search.go` — engine open/close, shared surface                 |
| Create | `pkg/gowebserver/search_enabled.go` — `//go:build !(js \|\| wasip1 \|\| plan9)` |
| Create | `pkg/gowebserver/search_disabled.go` — `//go:build js \|\| wasip1 \|\| plan9`   |
| Create | `pkg/gowebserver/searchindex.go` — mapping, document ID, fingerprint            |
| Create | `pkg/gowebserver/searchindexer.go` — walk, batch, throttle                      |
| Create | `pkg/gowebserver/searchhandler.go` — `/search`                                  |
| Create | `pkg/gowebserver/template/search/search.html` (+ css/js)                        |
| Modify | `pkg/gowebserver/config.go` — `Search` struct, flags                            |
| Modify | `pkg/gowebserver/httpserver.go` — register `/search`, start indexer             |
| Modify | `pkg/gowebserver/mediainfo.go` — lift `build` into a free function              |
| Modify | `pkg/gowebserver/templates.go` — allow an include to name another directory     |
| Modify | `go.mod` / `go.sum`                                                             |

`customindex.go` needs no change: `DirEntry.ListJS` already emits the row
array the browser decodes, so hits reuse it as they are.

Per `AGENTS.md`, the `loadTemplate` include change is a separate concern
from the search feature and should be its own small change, stacked below
the rest.

---

## Decided

Recorded in the sections above:

- **Row reuse:** teach `loadTemplate` to allow an include naming another
  directory, so the row code has one copy (Results page).
- **Default:** search is on, with a first pass at startup (Configuration).
- **Mount scope:** one query spans every mount, each hit labelled with its
  endpoint (Query API).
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
3. **Query syntax.** Is the small v1 grammar enough, or is Lucene syntax
   via `NewQueryStringQuery` wanted early despite the validation surface?
4. **Stale results.** A deleted file stays in the index until the next
   pass. Should `/search` verify each hit still exists before returning,
   at the cost of a stat per result?
