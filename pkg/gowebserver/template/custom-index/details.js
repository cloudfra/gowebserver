// ===== A photo's or video's details, compactly =====
// What a swipe left shows in line with a photo or a video (select.js),
// and later the details line under each item in the selection mode:
// frame size, length, bitrate, size, date taken, camera, each as short
// as it can be, from the file's NAME?info document (info.js shows the
// same document in full). Pure: nothing here touches the page.

// Sizes are binary, one letter, one decimal under 10: 850K, 4.2M, 12M.
var SIZE_UNITS = ['B', 'K', 'M', 'G', 'T', 'P'];
// Frames are named by their shorter side when it's within FRAME_SLACK
// of one of these heights.
var FRAME_NAMES = [[480, '480p'], [720, '720p'], [1080, '1080p'], [1440, '1440p'], [2160, '4K'], [4320, '8K']];
var FRAME_SLACK = 0.02;

// v with one decimal under 10 (none when it's .0), else whole.
function shortNum(v) {
  if (v < 10) {
    var r = Math.round(v * 10) / 10;
    if (r < 10) return String(r);
  }
  return String(Math.round(v));
}

function fmtSize(bytes) {
  var v = Math.max(0, +bytes || 0), u = 0;
  while (u < SIZE_UNITS.length - 1 && v >= 1024) {
    v /= 1024;
    u++;
  }
  // 1023.9K would round to 1024K: that's 1M.
  if (u && u < SIZE_UNITS.length - 1 && Math.round(v) >= 1024) {
    v /= 1024;
    u++;
  }
  return (u ? shortNum(v) : String(Math.round(v))) + SIZE_UNITS[u];
}

function fmtFrame(w, h) {
  var side = Math.min(w, h);
  for (var i = 0; i < FRAME_NAMES.length; i++) {
    if (Math.abs(side - FRAME_NAMES[i][0]) <= FRAME_NAMES[i][0] * FRAME_SLACK) return FRAME_NAMES[i][1];
  }
  return w + '×' + h;
}

// m:ss, or h:mm:ss; past a day the hours keep counting.
function fmtLength(seconds) {
  var s = Math.round(seconds), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
  s %= 60;
  var two = function (n) { return (n < 10 ? '0' : '') + n; };
  return h ? h + ':' + two(m) + ':' + two(s) : m + ':' + two(s);
}

// Decimal units, as bitrates are: 24.5Mb/s, 850Kb/s.
function fmtBitrate(bitsPerSecond) {
  var v = +bitsPerSecond || 0;
  if (v >= 1e9) return shortTenth(v / 1e9) + 'Gb/s';
  if (v >= 1e6) return shortTenth(v / 1e6) + 'Mb/s';
  if (v >= 1e3) return Math.round(v / 1e3) + 'Kb/s';
  return Math.round(v) + 'b/s';
}

// v with one decimal under 100 (none when it's .0), else whole.
function shortTenth(v) {
  var r = Math.round(v * 10) / 10;
  return r < 100 ? String(r) : String(Math.round(v));
}

// The value of the field labeled label in the group titled title, or ''.
function infoField(info, title, label) {
  var groups = (info && info.groups) || [];
  for (var i = 0; i < groups.length; i++) {
    if (groups[i].title !== title) continue;
    var fields = groups[i].fields || [];
    for (var j = 0; j < fields.length; j++) if (fields[j].label === label) return fields[j].value || '';
  }
  return '';
}

// A bit rate as the server writes it ("24500 kb/s", "Variable, about
// 320 kb/s") in bits per second, or 0.
function parseBitrate(s) {
  var m = /([\d.]+)\s*([kmg]?)b\/s/i.exec(s || '');
  if (!m) return 0;
  return parseFloat(m[1]) * ({ '': 1, k: 1e3, m: 1e6, g: 1e9 })[m[2].toLowerCase()];
}

// The date a photo was taken as its camera's clock said it, short; a
// time in UTC ("Z") in the viewer's own time; a date alone as a date.
var takenDay = null, takenWall = null, takenHere = null;
function fmtTakenShort(s) {
  var m = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d))?(?:\.\d+)?)?(Z|[+-]\d\d:?\d\d)?$/.exec(s);
  if (!m || typeof Intl === 'undefined') return s;
  if (m[4] === undefined) {
    takenDay = takenDay || new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
    return takenDay.format(new Date(Date.UTC(+m[1], m[2] - 1, +m[3])));
  }
  if (m[7] === 'Z') {
    takenHere = takenHere || new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    return takenHere.format(new Date(s));
  }
  takenWall = takenWall || new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
  return takenWall.format(new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0))));
}

// The lines for the item entry (its size is the page's own) from its
// ?info document info (null when there's none), as the spec's details
// line has them: with a frame (a video) frame, bitrate, length;
// without (a song) length, bitrate; then size, date taken, camera.
// What isn't known is left out.
function detailsFromInfo(info, entry) {
  var out = [];
  var d = info || {};
  var rate = parseBitrate(infoField(d, d.kind === 'audio' ? 'Audio' : 'Video', 'Bit rate'));
  var length = d.duration ? fmtLength(d.duration) : '';
  if (d.width && d.height) {
    out.push(fmtFrame(d.width, d.height));
    if (rate) out.push(fmtBitrate(rate));
    if (length) out.push(length);
  } else {
    if (length) out.push(length);
    if (rate) out.push(fmtBitrate(rate));
  }
  var size = entry && entry.size != null ? entry.size : d.size;
  if (size != null) out.push(fmtSize(size));
  if (d.taken) out.push(fmtTakenShort(d.taken));
  var camera = infoField(d, 'Camera', 'Camera');
  if (camera) out.push(camera);
  return out;
}

// ===== The details line, under each item in the selection mode =====
// The line for entry from its facts (detailsCached; undefined before
// they came, when only its size shows): a photo "4032×3024 · 3.8M", a
// video "4K · 24.5Mb/s · 0:42 · 412M", a song "3:12 · 320Kb/s · 7.4M",
// anything else its size. A name the server couldn't read has none.
// The kind is the entry's: the grid's items say video or not, the
// list's files are songs when they have a length and no frame.
function detailsLine(entry, facts) {
  facts = facts || {};
  if (facts.error) return '';
  var out = [];
  var frame = facts.w && facts.h;
  var length = facts.duration ? fmtLength(facts.duration) : '';
  var rate = facts.bitrate ? fmtBitrate(facts.bitrate) : '';
  if (entry && entry.video) {
    if (frame) out.push(fmtFrame(facts.w, facts.h));
    if (rate) out.push(rate);
    if (length) out.push(length);
  } else if (entry && entry.video === false) {
    if (frame) out.push(facts.w + '×' + facts.h);
  } else if (!frame) {
    if (length) out.push(length);
    if (rate) out.push(rate);
  }
  var size = facts.size != null ? facts.size : entry && entry.size;
  if (size != null) out.push(fmtSize(size));
  return out.join(' · ');
}

// How many names a request carries, and how many are out at once.
var DETAILS_BATCH = 200, DETAILS_INFLIGHT = 2;
// name -> facts, the names waiting to be asked (in order), those out.
var detailsKept = new Map(), detailsQueue = [], detailsQueued = new Set(), detailsOut = new Set();
var detailsFlying = 0;

function detailsCached(name) {
  return detailsKept.get(name);
}

// Asks for the facts of names not cached, queued or out, in batches.
function detailsWanted(names) {
  for (var i = 0; i < names.length; i++) {
    var n = names[i];
    if (detailsKept.has(n) || detailsQueued.has(n) || detailsOut.has(n)) continue;
    detailsQueued.add(n);
    detailsQueue.push(n);
  }
  detailsPump();
}

function detailsPump() {
  while (detailsFlying < DETAILS_INFLIGHT && detailsQueue.length && typeof fetch === 'function') {
    var batch = detailsQueue.splice(0, DETAILS_BATCH);
    batch.forEach(function (n) { detailsQueued.delete(n); detailsOut.add(n); });
    detailsSend(batch);
  }
}

function detailsSend(batch) {
  detailsFlying++;
  // Once only: a throw after it (a listener of the event) mustn't count
  // the batch done twice.
  var settled = false;
  var done = function () {
    if (settled) return;
    settled = true;
    detailsFlying--;
    batch.forEach(function (n) { detailsOut.delete(n); });
  };
  fetch('./?details', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ names: batch })
  }).then(function (res) {
    if (!res.ok) throw new Error('status ' + res.status);
    // Not JSON (a server without ?details answers with the listing):
    // asking again wouldn't change that.
    return res.json().catch(function () { return { results: batch.map(function (n) { return { name: n, error: 'unavailable' }; }) }; });
  }).then(function (body) {
    var got = [];
    ((body && body.results) || []).forEach(function (r) {
      if (!r || batch.indexOf(r.name) < 0 || detailsKept.has(r.name)) return;
      detailsKept.set(r.name, r.error ? { error: r.error } : r);
      got.push(r.name);
    });
    done();
    if (got.length) document.dispatchEvent(new CustomEvent('gows-details', { detail: { names: got } }));
  }).catch(function () {
    // Not kept: asked again when wanted again.
    done();
  }).then(detailsPump);
}
