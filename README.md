# Go Web Server

A simple, convenient, reliable, well tested HTTP/HTTPS web server to host static files.
It can host a local directory or contents of a zip file.

```bash
# Download (linux amd64, see Downloads for other builds)
curl -o gowebserver -O -L https://github.com/cloudfra/gowebserver/releases/download/v3.8.1/gowebserver-linux_amd64; chmod +x gowebserver

# Host the current directory.
./gowebserver

# Host your home directory.
./gowebserver --path=${HOME}

# Host a zip file from the internet.
./gowebserver --path=https://github.com/cloudfra/gowebserver/archive/v3.8.1.zip

# Install in your Kubernetes Cluster.
kubectl apply -f https://raw.githubusercontent.com/cloudfra/gowebserver/main/install/kubernetes.yaml
```

## Windows Service

```powershell
sc.exe create gowebserver DisplayName= "Go Web Server" start= delayed-auto binpath= "C:\apps\gowebserver.exe -configfile=C:\apps\gowebserver.yaml"
sc.exe description gowebserver "Web server for files on your hard drive with a rich browsing experience. Change settings in C:\apps\gowebserver.yaml"
sc.exe failure gowebserver reset= 0 actions= restart/1000
sc.exe start gowebserver
```

## Running from one folder

Without `-configfile`, the server uses `gowebserver.config.yaml` in the working directory or, failing that, beside the program, if there is one. With `dataDir` set there, everything it writes itself goes into that folder, so one folder holds the whole installation:

```text
gowebserver/
├── gowebserver                 # the program
├── gowebserver.config.yaml
├── data/                       # web.cert, web.key, thumbnails.db, uploaded-files
└── files/                      # what is served
```

```yaml
dataDir: data                   # beside this file when relative (-datadir, relative to the working directory)
serve:
  - source: /srv/gowebserver/files
    endpoint: /
```

Only `dataDir` is relative to the configuration file; other relative paths are still relative to the working directory, which for a service is seldom the program's folder, so write those in full. Serve a folder beside `data`, not the one around it: that would serve the private key in it.

A path you set yourself, such as `https.certificate.path`, `upload.source` or `thumbnails.cachePath`, stays as it is. So does what an earlier run left at the default places (`web.cert`, `web.key` and `uploaded-files` in the working directory, thumbnails in the user's cache folder): the server goes on using it there and logs that it does. To take it along, stop the server and move it into the data folder. An ffmpeg the server downloads stays in the user's cache folder.

A `gowebserver.config.yaml` that was found but can't be read stops the server, rather than starting it with other settings.

## Features

* Zero-config required, hosts on port 80 or 8080 based on root and supports Cloud9's $PORT variable.
* HTTP and HTTPs serving
* Automatic HTTPs certificate generation, or a certificate of your own, renewed without a restart (see [HTTPS certificate](#https-certificate)).
* A plain `http://` request sent to the HTTPS port is redirected to the same URL over `https://` (302, or 307 for methods other than GET and HEAD; temporary, so browsers don't remember it once the port serves plain HTTP again) instead of failing with "Client sent an HTTP request to an HTTPS server". A request without a usable `Host` header still gets a 400.
* Optional configuration by flags or YAML config file.
* Host local or HTTP served static files from:
  * Local directory (current directory is default)
  * ZIP archive
  * Tarball archive (.tar, .tar.bz2, .tar.gz, .tar.lz4, .tar.xz)
  * 7-zip
  * RAR
  * Git repository (HTTPS, SSH)
* Thumbnails: add `width` and/or `height` to an image or video URL to get a resized copy (see [Thumbnails](#thumbnails)).
* Folder previews: in the enhanced file browser, a folder's row shows a strip of its first photos and videos between its name and its size (or, when it has none, from the nearest folders below it, up to three levels down), as many as fit, fading in as they load, and the folder's icon takes their most vivid color (the row itself is left as it is). A folder's URL with `?preview` lists them as JSON.
* Density: the enhanced file browser's toolbar chooses how dense the listing is (compact, comfortable or spacious: the rows' height, their strips' thumbnails and the photo grid's tiles); the browser remembers the choice.
* Metrics export to Prometheus.
* Basic Auth and API key access control (see [Authentication](#authentication)).
* QR code of the server's LAN address on startup, so a phone can scan its way in (see [QR code](#qr-code)).
* WebDAV, so the served folder can be mounted as a network drive (see [WebDAV](#webdav)).
* Prebuild binaries for all major OSes.

## ffmpeg

Some features use [ffmpeg](https://ffmpeg.org). gowebserver doesn't ship it. It uses, in order:

1. The program set with `ffmpeg.path` (`-ffmpeg.path`), or the folder it's in: gowebserver looks for `ffmpeg` (`ffmpeg.exe` on Windows) there and in the folder's `bin` folder. When `ffmpeg.path` is set, the server won't start unless it finds ffmpeg there and ffmpeg runs, and the error says why.
2. The `ffmpeg` installed on `PATH`.
3. A copy downloaded the first time it's needed, only when both `ffmpeg.installOnDemand` and `ffmpeg.acceptLicense` are set.

The downloadable builds are GPL, so gowebserver won't download one until you accept [ffmpeg's license](https://ffmpeg.org/legal.html). By default the download is the current build of ffmpeg's master branch from [FFmpeg-Builds](https://github.com/FFmpeg-Builds/FFmpeg-Builds) for Linux or Windows on amd64 or arm64, checked against the SHA-256 that release publishes. `ffmpeg.sourceUrl` names another build instead: a `.tar.xz`, `.tar.gz` or `.zip` holding an `ffmpeg` binary. Append `#sha256=<hex>` to the URL to have it verified. Downloads, with their license files, are kept in the user cache directory (`~/.cache/gowebserver/ffmpeg` on Linux) and reused.

```yaml
ffmpeg:
  acceptLicense: true
  path: ""            # empty: use the installed ffmpeg, if any
  installOnDemand: true
  sourceUrl: ""       # empty: the latest release for this platform
```

Without ffmpeg, the features that need it are turned off.

## Thumbnails

Request an image or video with `width` and/or `height` query parameters to get a thumbnail instead of the file, e.g. `photo.jpg?width=512&height=512`. The enhanced index uses these for its photo grid, slideshow and video posters.

| Parameter         | Meaning                                                                                                                                                                                                                                                                                                                |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `width`, `height` | Size in pixels, 1 to 4096. With only one, the other follows the file's aspect ratio (never enlarged).                                                                                                                                                                                                                  |
| `fit`             | How the file fills a `width` x `height` box: `cover` fills it and crops the overflow (default), `contain` fits inside and pads with `background`, `fill` stretches, `inside` fits inside at the file's ratio without padding or enlarging, `outside` covers the box at the file's ratio without cropping or enlarging. |
| `format`          | `webp`, `jpeg`, `png` or `gif`. Defaults to `webp` when the browser accepts it and [ffmpeg](#ffmpeg) can write it, otherwise `png` for images with transparency and `jpeg` for the rest. `webp` needs ffmpeg; without it the default is used.                                                                          |
| `background`      | Padding color for `fit=contain`: `RRGGBB`, `RRGGBBAA` or `transparent`. Defaults to transparent for webp, png and gif, black for jpeg.                                                                                                                                                                                 |
| `quality`         | WebP or JPEG quality, 1 to 100 (default 75).                                                                                                                                                                                                                                                                           |

Images in JPEG, PNG, GIF, WebP, BMP and TIFF are supported, and JPEG EXIF orientation is applied. Other image formats are served unchanged. Video thumbnails are the first keyframe 10 seconds or more into the video (or an earlier frame of a shorter one), made with [ffmpeg](#ffmpeg). When that frame is too dark to show anything (a black intro, a fade, titles on black), up to three later ones are tried (30 seconds and a minute in, a quarter and half way through) and the first bright one is used. Without ffmpeg, or while it can't be started, video thumbnail requests return 415 and the file browser shows the videos themselves. A video ffmpeg can't make a thumbnail of gets 415 too, and that's remembered for an hour, so it isn't tried again for every size or page load. Thumbnails are cached in a BoltDB file, so they survive restarts; a thumbnail is replaced when its file changes. Set the file with `thumbnails.cachePath` (`-thumbnails.cachepath`). By default it's in the user cache directory (`~/.cache/gowebserver/thumbnails.db` on Linux), and `memory:` keeps thumbnails in memory only. If the file can't be opened, for example because another gowebserver is using it, thumbnails are kept in memory instead, after waiting up to a minute for the lock. Turn the feature off with `-thumbnails.enabled=false`.

With ffmpeg, thumbnails are cheaper and smaller. It decodes JPEG photos several times faster than Go, and at a half, a quarter or an eighth of their size when the thumbnail needs no more. When the browser accepts WebP (all current browsers do), a thumbnail that only shrinks the file (`fit=outside` or `inside`, or one side given) is made in one run of ffmpeg, from the file to the WebP image. For 12-megapixel photos at the grid's 512-pixel tiles, that takes about 30 ms of one core instead of about 150 ms spread over several, and the files are about a third smaller than JPEG at quality 82, with no difference you can see at that size. Without ffmpeg, photos are decoded in Go and thumbnails are JPEG or PNG. Responses whose format the browser's `Accept` header picked carry `Vary: Accept`.

The enhanced index asks for only a few sizes: 128, 256, 512 or 1024 pixels, covering square photo tiles or 16:9 video tiles (`fit=outside`, so the thumbnail keeps the file's shape and the tile crops it), chosen once for the screen's pixel density. It uses 1024 for slideshow previews. The browser scales these to fit, so each file is rendered at only a couple of sizes.

## Debugging

Settings only for debugging and diagnosing the server are in one block, all off unless set:

```yaml
debug:
  endpoint: /debug    # pprof and OpenTelemetry tracez under this path (-debug.endpoint)
  shutdown: false     # /diediedie shuts the server down, for tests; cleanup gets 5 seconds (-debug.shutdown)
  diagnostics: ""     # anonymized browsing diagnostics to this file; see below (-debug.diagnostics)
```

They used to be `monitoring.debugEndpoint` (`-monitoring.debugendpoint`) and a top-level `debug: true` (`-debug`). A configuration file that still uses those stops the server at startup with an error saying where each one is now.

## HTTPS certificate

The server makes a self-signed certificate when neither of its files exists, `web.cert` and `web.key` in the working directory unless you name others. To use one issued elsewhere, by a private CA for example, put it where these settings point:

```yaml
https:
  certificate:
    path: /etc/gowebserver/server.pem         # certificate, then any intermediates (-https.certificate.path)
    privateKey: /etc/gowebserver/server.key   # its unencrypted key (-https.certificate.privatekey)
```

The certificate file is in PEM, the server's certificate first and the intermediate CAs after it; the whole chain is sent to clients. The files may be replaced while the server runs: a new connection serves the new pair within 10 seconds, and connections already open are left alone. While the two files don't match or can't be read, half way through a renewal for example, the server logs an error and goes on with the pair it has. TLS 1.2 is the oldest version accepted.

The server never replaces either file once it exists, except with `-https.certificate.forceoverwrite`, which makes a new certificate at every start.

## Authentication

By default the server answers anyone who can reach it. `auth` puts a door in front of it: HTTP Basic Auth, a static API key, or both. Each is off unless set, and with none set nothing is asked for:

```yaml
auth:
  username: ""        # Basic Auth username (-auth.username)
  password: ""        # Basic Auth password (-auth.password)
  apiKey: ""          # key a client sends in the X-API-Key header (-auth.apikey)
```

| Flag             | YAML            | Meaning                                                                                               |
| ---------------- | --------------- | ----------------------------------------------------------------------------------------------------- |
| `-auth.username` | `auth.username` | Username for HTTP Basic Auth. Needs `-auth.password`; one of them without the other stops the server. |
| `-auth.password` | `auth.password` | Password for HTTP Basic Auth. Needs `-auth.username`.                                                 |
| `-auth.apikey`   | `auth.apiKey`   | A static key a client must send in the `X-API-Key` header to be let in.                               |

A request that carries neither credential is answered with 401, and with Basic Auth on the answer also carries the challenge that makes a browser ask for the username and password. The key is checked first, so a client that has one doesn't need Basic Auth too. Every endpoint is behind the door but the metrics path, so Prometheus keeps scraping without a credential.

A credential that is only half set would read as Basic Auth being on while it does nothing, so it stops the server at startup instead. Both are plain text wherever they're set — `ps` shows the flags of a running server, and anything that can read the configuration file has what's in it — and `-verbose` logs the configuration with the password and the key replaced by `[redacted]`. There's one username and password, no path is exempt but the metrics path, and there's no session or expiry: for more than that, put the server behind a proxy.

## Hiding secrets

Everything in a served folder can be read, a private key as much as a photo. With `security.hideSecrets` the files that hold secrets can't be opened by anyone. It's off by default:

```yaml
security:
  hideSecrets: true   # never serve private keys, credential files or the server's own secrets (-security.hidesecrets)
```

A file counts as a secret when:

* it is the server's own private key, root private key or configuration file, whatever it is called;
* its name, or that of a folder it is in, is one that secrets go by: `*.key`, `*.pem`, `*.p12`, `*.pfx`, `*.jks`, `*.kdbx`, `*.ppk`, `id_rsa` and the other SSH keys, `.env`, `.netrc`, `.pgpass`, `.htpasswd`, `.git-credentials`, `credentials.json`, `kubeconfig`, `*.tfstate`, `wp-config.php`, `.ssh`, `.gnupg`, `.aws`, `.kube`, `secrets` and the others in [the list of restrictfs](https://pkg.go.dev/github.com/cloudfra/ufs/drivers/wrappers/restrictfs#pkg-variables), in upper or lower case. This also covers certificates in `*.pem`;
* it is up to 64 KiB and has a private key in text in it: PEM, PuTTY, age, WireGuard, or a `"private_key"` as in a service account's JSON. A file that only mentions a key, such as documentation, is no secret;
* it is up to 64 KiB and is a private key in DER, a PKCS #12 file, a Java key store with a key in it, or a KeePass database.

A secret's **name stays in the file browser**, without its size and date, and opening it answers 403. What is in it isn't served by any other way either: previews, metadata, the text viewer, files inside archives and WebDAV. A file that only its content gives away keeps its size and date. Over WebDAV, secrets are left out of the listing.

A secret can't be renamed, replaced or deleted through the server, and neither can a folder with one in it. A file that only its content gives away can.

A link counts as the file or folder it leads to, and one that leads out of the served folder is refused. So are the short names of Windows (`ID_ED2~1`), which don't say what they stand for. A folder you serve yourself is served whatever its own name is: `-path=/srv/secrets` works, without the secrets in it.

It does not cover:

* an archive downloaded whole: the keys in `backup.zip` can't be opened when browsing it, and are still in the file;
* secrets it can't tell from other files, such as a password in a text file, a key store larger than 64 KiB or an exported GnuPG key under an unusual name, or a copy of the configuration file;
* a site served by proxy (a source that is an `http://` or `https://` URL), which decides for itself what it shows.

So it is a safety net. Keep secrets out of served folders all the same. The rules are those of [restrictfs](https://pkg.go.dev/github.com/cloudfra/ufs/drivers/wrappers/restrictfs) in ufs.

## QR code

`-qrcode` prints a QR code to the terminal when the server starts, so a phone on the same network can scan its way in instead of typing an address and a port:

```yaml
qrcode: false   # print a QR code of the server's address on startup (-qrcode)
```

| Flag      | YAML     | Meaning                                                                                    |
| --------- | -------- | ------------------------------------------------------------------------------------------ |
| `-qrcode` | `qrcode` | Print a QR code of the server's address on startup, with the URL under it. Off by default. |

The code holds the plain HTTP URL, `http://<address>:<http port>/`. HTTPS is served too, but with a self-signed certificate a phone's browser warns about, so scanning lands on the HTTP port instead. The address is the first host of `-https.certificate.hosts` when that is set, because that is the name the server is meant to be reached at; otherwise it's the machine's own address, preferring a private IPv4 (`10.x`, `172.16-31.x`, `192.168.x`) over other IPv4 addresses and those over IPv6, and falling back to `localhost` when the machine has no address of its own. It goes to stderr, alongside the server's log lines, so the server's own output stays clean; a QR code needs a terminal, which a Windows service doesn't have.

With [Authentication](#authentication) on — `-auth.username`/`-auth.password` or `-auth.apikey` — the scanned link still asks for the credential: the QR code carries the address, never the password.

## Writing

Changing the served folders is off by default. Each operation has its own switch, and `write.enabled` is the master switch for all of them:

```yaml
write:
  enabled: false              # master switch (-write.enabled)
  allowedOrigins: []          # other origins that may make write requests, e.g. https://files.example.com (-write.allowedorigins, comma-separated)
  delete:
    enabled: false            # move files and folders to the trash (-write.delete.enabled)
    undo: 15s                 # how long a delete can be undone before it goes to the trash; 0: at once (-write.delete.undo)
  rename:
    enabled: false            # rename files, from what they hold or as typed (-write.rename.enabled)
    zone: ""                  # time zone of the date in a new name, e.g. Europe/Paris (-write.rename.zone)
    rules: []                 # what to rename and the name to give it; empty is the built-in rules, below
  mkdir:
    enabled: false            # put the selection into a new folder (-write.mkdir.enabled)
  upload:
    enabled: false            # drop files on a folder to add them (-write.upload.enabled)
    maxbytes: 0               # largest file a drop may bring, 0 for no limit (-write.upload.maxbytes)
```

| Flag                     | YAML                    | Meaning                                                                                                                          |
| ------------------------ | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `-write.enabled`         | `write.enabled`         | Master switch; nothing below works without it.                                                                                   |
| `-write.allowedorigins`  | `write.allowedOrigins`  | Comma-separated origins (`scheme://host[:port]`) besides the server's own that may make write requests. Empty items are dropped. |
| `-write.delete.enabled`  | `write.delete.enabled`  | Allow moving files and folders to the trash. Needs `-write.enabled`.                                                             |
| `-write.delete.undo`     | `write.delete.undo`     | How long a delete waits, undoable, before it goes to the trash (default `15s`); `0` trashes at once. Can't be negative.          |
| `-write.rename.enabled`  | `write.rename.enabled`  | Allow renaming files to a name taken from what they hold. Needs `-write.enabled`; with no rules, the built-in ones below.        |
| `-write.rename.zone`     | `write.rename.zone`     | Time zone (`Europe/Paris`, `UTC`) a date taken in UTC is read in for the new name; empty is the machine's own zone.              |
| `-write.mkdir.enabled`   | `write.mkdir.enabled`   | Allow gathering selected items into a new folder. Needs `-write.enabled`.                                                        |
| `-write.upload.enabled`  | `write.upload.enabled`  | Allow adding files to a folder by dragging them onto the page. Needs `-write.enabled`.                                           |
| `-write.upload.maxbytes` | `write.upload.maxbytes` | Largest file a drop may bring, in bytes (`1048576`); `0`, the default, takes any size.                                           |

With delete on, the file browser's item menu (right-click a row or a photo, or press the menu key) has "Move to trash". On a touch screen, swipe an item right to show the same actions beside it; swipe a photo or video left to show its details (size, length, camera). There is no confirmation: the item falls out of its place and a tombstone with Undo takes it for `write.delete.undo` (15 seconds by default), while the server holds the delete, and it is then moved. Undo, Ctrl+Z (Cmd+Z on a Mac) or a shake of a phone or tablet takes back the latest delete. Reloading the page keeps the tombstones, and their Undo, until the time is up. Nothing is deleted for good: the item goes to the operating system's trash (the freedesktop trash on Linux), from which it can be put back. An item the trash can't take (on Windows, one too big for the Recycle Bin, or on a drive with the bin turned off) isn't deleted: the file browser says so. A video's subtitles, chapters and other files beside it go with it.

Rename works on a list of rules, each saying which files it covers and the name to give them:

```yaml
write:
  rename:
    enabled: true
    zone: Europe/Paris
    rules:
      - file: images                      # a kind: images, videos, audio
        pattern: YYYY-MM-DD $original     # or an extension: .pdf, .xlsx
      - file:
          - .mp4
          - .mov
        pattern: $original-$res
```

With no `rules`, three cover the media: photos `YYYY-MM-DD`, videos `YYYY-MM-DD $res`, songs `$artist - $title`.

A name is literal text, the date it was taken (`YYYY`, `MM`, `DD`) and `$` names: `$original` (the name it has), `$res` (`1080p`, or `640x360`), `$camera`, `$duration` (`4m03s`), `$artist`, `$album`, `$title`, `$track`. A picture's date and camera come from its EXIF, a video's date, frame and length and a song's tags from its own metadata. A token whose file says nothing is left out along with the text beside it, and a name made only of dates for a file that says nothing about when it was taken falls back to the day its contents last changed, so a rename always gives a name. Rules are tried in order and the first that covers the file wins; the extension never changes, and `\` makes the next character plain text. The server refuses a config it can't use: an unknown `$` name, a pattern with a `/` in it, a rule that covers nothing.

Renaming a photo of 2024-05-01 by `YYYY-MM-DD $original` gives `2024-05-01 IMG_0001.jpg`, and doing it again leaves it alone; five photos of that day get their taken time after the date (`2024-05-01_09-14-03 IMG_0001.jpg`) so they don't land on one another. With rename on, the item menu has "Rename" for the files a rule covers, and the selection's title bar has it when the selection holds one. There is no dialog: the name is what the rule says, the row changes in place, and a rename, unlike a delete, is not undoable from the page. A file no rule covers, and any folder, is refused rather than guessed at; a video's subtitles, chapters and other files beside it move along with it.

A name can also be typed in. Open a photo or a video and its details panel (`i`), and the Name has a pencil at its end: click it, write the new name, press Enter. Escape, or moving away, gives up. A typed name needs no rule, and a typed name without a `.` keeps the file's own extension, so `Shopping list` makes `notes.txt` into `Shopping list.txt`. A name the folder already has is refused rather than moved aside, and a video's files beside it move along as they do with a rule's name. A folder's name is typed the same way, where it stands: its menu's "Rename" turns the name in its row into a field, and a new folder's row opens with that field already there. A folder's name is taken exactly as typed, with no extension to keep.

With mkdir on, the selection's title bar has "New folder": it gathers the selected items into a folder made in this folder. Nothing is asked first: the folder is made under a name suggested from the selection, its row joins the listing where its own order puts it, and the name stands in that row as a field you can type over (Enter keeps it, Escape or moving away leaves the suggestion). The suggestion comes from the selection: the longest stem the items share, cut back to a separator and trailing digits (`Trip to Rome_001.jpg`, `Trip to Rome_002.jpg` → `Trip to Rome`), followed by the day or span of days their `Taken` times fall on (`Trip to Rome 2024-05-01`, or `Trip to Rome 2024-05-01 – 2024-05-03`); with no shared stem the date alone, and with no dates either, `New folder`. A taken date stored in UTC is read in `write.rename.zone`, like a rename. The folder is created, then each item — with a video's sidecars — is moved into it, each reported on its own, and a name already taken gets a counter (`_1`). The items that moved swoop out of their rows into the new row's strip of thumbnails, which fills with the pictures that came with it. As with a rename, nothing is undoable from the page.

With upload on, files dragged from outside the browser land in the folder you are looking at: a drop anywhere on the page counts, and a panel lifts in its corner with a card for each file. The dropped file stands in the listing at once — a skeleton its neighbors spread to make room for — with a meter climbing from the bottom to show how much of it has arrived; you don't wait on anything to see where it will go. When its bytes are there it joins the folder and the skeleton turns into a solid entry, posted up into place. A card's Cancel takes the file back only while it is still sending: once it has joined, it is a file like any other, and only its row can take it out. A name the folder already has gets a counter (`photo_1.jpg`), and the file joins where its own order puts it. While it sends, the file rests in the `.gowebserver` folder beside the files, on the folder's own device, and moves into place with a rename; a server stopped mid-upload leaves only that half-file there, and the next start clears it. A file bigger than `write.upload.maxbytes` is refused, and 0, the default, takes any size. Only files are taken: a folder, or an item dragged from the page itself, gets a message instead.

To act on many items at once, press and hold one (half a second, with a finger or the mouse), or click Select in the toolbar. Each item then shows a checkbox and a line of details: a photo's size in pixels, a video's resolution, bitrate and length, a song's length, and every file's size. Click, tap or press Enter or Space on items to select them; Shift+click selects a run. Nothing opens while selecting. The title bar shows how many are selected, with Select all (everything the filter shows), Clear, Trash, Rename (greyed out when nothing of the selection has a rule), New folder (when mkdir is on) and Done (or Escape). Trash moves the selection to the trash in one go, each item with its own tombstone, and the message at the bottom offers Undo all, which brings them all back; Ctrl+Z does the same.

Some folders can't be written, and the file browser says why when you try: folders inside an archive (`x.zip.d/`), git repositories, proxied sites, and served folders whose path has a `#` or `?`.

Writes are behind [Authentication](#authentication) when it's set: with `-auth.username`/`-auth.password` or `-auth.apikey`, only a client that carries the credential gets as far as making one. With none of them there is no login and anyone who can reach the server can make writes, so turn them on only behind a proxy that controls access.

## WebDAV

`-webdav.enabled` serves the first local served folder over WebDAV, so any OS can mount it as a network drive — Windows Explorer ("Map network drive"), macOS Finder ("Connect to Server"), Linux (`mount -t davfs`) — and manage files by drag and drop without a browser. It's off by default.

```yaml
webdav:
  enabled: false    # serve the first local served folder over WebDAV (-webdav.enabled)
  path: /webdav/    # URL path prefix the endpoint takes (-webdav.path)
  readOnly: false   # PUT, DELETE, MKCOL, PROPPATCH, MOVE and COPY answer 403 (-webdav.readonly)
```

| Flag               | YAML              | Meaning                                                                                                    |
| ------------------ | ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `-webdav.enabled`  | `webdav.enabled`  | Turn the WebDAV endpoint on. Off by default.                                                               |
| `-webdav.path`     | `webdav.path`     | URL path prefix served, `/webdav/` by default.                                                             |
| `-webdav.readonly` | `webdav.readOnly` | Serve read-only: the methods that change files answer 403; GET, PROPFIND and the rest are served as usual. |

WebDAV needs a real filesystem to mount, so it takes the first served path that is a local directory: archives, git repositories and proxied sites are passed over, and with none of them the server starts without the endpoint and says so. WebDAV is for mounting and for clients that work with files programmatically; dropping files into a folder from the browser is part of [Writing](#writing).

With [Authentication](#authentication) on, WebDAV goes through the same door as every other endpoint: a client without the credential gets 401, and drives that ask for a username and password when mounting use it. Locks are kept in memory and last as long as the server runs.

## Diagnostics

To find out where browsing is slow or goes wrong, `-debug.diagnostics=FILE` (`diagnostics: FILE` under `debug:` in the configuration file) has the server and the file browser write what happened to `FILE`, one event a line, as plain text you can read before passing it on. It's off by default.

```text
2026-11-08T21:32:36.042Z server thumbnail file=6e02f171a3.mp4 dir=50408608b6/bb950beaf7 kind=video result=made ms=400 spec=512x288-outside
2026-11-08T21:32:36.064Z server ffmpeg-frame file=6e02f171a3.mp4 at_s=10 luma=141 ms=240 piped=false
2026-11-08T21:32:37.425Z client thumb url="6e02f171a3.mp4?fit=outside&height=288&width=512" kind=strip ok=true ms=380 cache=net
```

What's recorded: each thumbnail request (result, time, error kind), each run of ffmpeg for a video (where in the video, how long, how bright the frame was), and from the browser, the page (how many photos and videos, screen size, protocol), each thumbnail it loaded or gave up on, video tiles, the slideshow's filmstrip, how many tiles on screen are still waiting (every few seconds), and script errors (kind, line and function names).

What isn't: no file or folder name. Each is replaced by a token, the first 10 hex digits of an HMAC-SHA256 under a random key that is made when the server starts and never written, so a file can be followed through one run's log but its name can't be recovered, and tokens don't match between runs. Files keep their extension (`.mp4`); folders keep nothing. Errors are written as a category such as `timeout` or `ffmpeg-invalid-data`, never their message, which can contain paths or a video's title. The server checks what the browser sends: only known fields are kept, URLs are anonymized, and text is kept only where a field has a fixed set of values. The browser's user agent is reduced to a device and browser name (`ipad,safari-18`). The file stops growing at 256 MB, since anyone who can reach the server can send the browser's events while diagnostics are on.

## Downloads

| OS      | Arch  | Link                                                                                                                                                                                                       |
| ------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux   | amd64 | `curl -O -L https://github.com/cloudfra/gowebserver/releases/download/v3.8.1/gowebserver-linux_amd64`                                                                                                      |
| Linux   | arm64 | `curl -O -L https://github.com/cloudfra/gowebserver/releases/download/v3.8.1/gowebserver-linux_arm64`                                                                                                      |
| Windows | amd64 | `$ProgressPreference = 'SilentlyContinue'; Invoke-WebRequest -Uri "https://github.com/cloudfra/gowebserver/releases/download/v3.8.1/gowebserver-windows_amd64.exe" -OutFile "server.exe" -UseBasicParsing` |
| macOS   | arm64 | `curl -O -L https://github.com/cloudfra/gowebserver/releases/download/v3.8.1/gowebserver-darwin_arm64`                                                                                                     |

## Docker Images

* [gowebserver](https://hub.docker.com/r/cloudfra/gowebserver/tags)

```bash
docker pull docker.io/cloudfra/gowebserver
```

## Build

![example workflow](https://github.com/cloudfra/gowebserver/actions/workflows/deploy.yaml/badge.svg) [![Go Reference](https://pkg.go.dev/badge/github.com/cloudfra/gowebserver.svg)](https://pkg.go.dev/github.com/cloudfra/gowebserver) [![codecov](https://codecov.io/gh/cloudfra/gowebserver/branch/main/graph/badge.svg)](https://codecov.io/gh/cloudfra/gowebserver) [![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/cloudfra/gowebserver/badge)](https://scorecard.dev/viewer/?uri=github.com/cloudfra/gowebserver)

Install [Go 1.24 or newer](https://golang.org/dl/).

```bash
echo '# Non-free Repositories' | sudo tee /etc/apt/sources.list.d/debian-nonfree.list > /dev/null
for target in $(lsb_release -c -s)
do
  echo "deb http://deb.debian.org/debian $target contrib non-free non-free-firmware" | sudo tee -a /etc/apt/sources.list.d/debian-nonfree.list > /dev/null
  echo "deb-src http://deb.debian.org/debian $target contrib non-free non-free-firmware" | sudo tee -a /etc/apt/sources.list.d/debian-nonfree.list > /dev/null
done

# Install Dependencies for Building and Testing
sudo apt-add-repository non-free
sudo apt-get update
sudo apt-get -y -q install lz4 p7zip-full rar unrar
```

```bash
# Clone the Codebase
git clone git@github.com:cloudfra/gowebserver.git
# Build the Code
make -j$(nproc)
```

## Test

```bash
make test
make bench
```

## Common make targets

| Target               | Description                                                                              |
| -------------------- | ---------------------------------------------------------------------------------------- |
| `make all`           | Build binaries for all supported platforms.                                              |
| `make run`           | Build and run the server locally on port 8181.                                           |
| `make test`          | Run the unit test suite (Go and Terraform).                                              |
| `make test-deflake`  | Run the Go tests under the race detector to catch flaky tests.                           |
| `make bench`         | Run benchmarks.                                                                          |
| `make lint`          | Run the full lint suite (Go, Terraform, Docker, YAML, shell, markdown, vulnerabilities). |
| `make coverage`      | Generate a test coverage report.                                                         |
| `make deps`          | Download and tidy Go module dependencies.                                                |
| `make tools`         | Download the pinned toolchain used by `make lint` and friends.                           |
| `make clean`         | Remove build artifacts.                                                                  |
| `make presubmit`     | Run the same checks CI runs on every push and pull request.                              |
| `make docker-images` | Build the Docker images.                                                                 |

## Project layout

```text
cmd/                      # CLI entry points
└── gowebserver/          # Main web server binary

pkg/                      # Public libraries
└── gowebserver/          # Core server implementation

internal/gowebserver/testing/  # Test utilities and embedded test archives
```

The core server implementation lives in `pkg/gowebserver/`:

* `config.go` — CLI flags and YAML config loading.
* `datadir.go` — finding `gowebserver.config.yaml`, and the folder for what the server writes itself.
* `httpserver.go` — `WebServer` interface, HTTP/HTTPS listener setup, handler registration.
* `certificate_reload.go` — the HTTPS certificate, read again when its files change.
* `qrcode.go` — the QR code of the server's address printed on startup with `-qrcode`.
* `auth.go` — the Basic Auth and API key door in front of every endpoint but the metrics path.
* `secrets.go` and `secrets_webdav.go` — `security.hideSecrets`: the served file systems wrapped in ufs's `restrictfs`, and WebDAV asking it.
* `webdav.go` — the WebDAV endpoint that mounts the first local served folder as a network drive.
* `filesystem.go` and `filesystem_*.go` — `FileSystem` interface and its implementations for local directories, archives, git repositories, and nested archives.
* `index.go` / `customindex.go` — the file browser's directory listing.
* `monitoring.go` — Prometheus metrics, OpenTelemetry tracing, and pprof endpoints.

## Example

Sample code for embedding a HTTP/HTTPS server in your application.

```go
// Package main provides a web server to serve the file system of the host system. This is very insecure!
package main

import (
  "github.com/cloudfra/gowebserver/pkg/gowebserver"
  "go.uber.org/zap"
)

func main() {
  logger, err := zap.NewProduction()
  if err != nil {
    zap.S().Fatal(err)
  }
  if err == nil {
    zap.ReplaceGlobals(logger)
  }
  defer logger.Sync()
  httpServer, err := gowebserver.New(&gowebserver.Config{
    Serve: []gowebserver.Serve{{Source: ".", Endpoint: "/"}},
  })
  if err != nil {
    zap.S().Fatal(err)
  }

  termCh := make(chan error)
  httpServer.Serve(termCh)
}
```
