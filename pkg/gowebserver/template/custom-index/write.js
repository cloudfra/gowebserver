// ===== Writing: moving to the trash, and undoing it =====
// What the page may change in this folder (CFG.write, see write.go) is
// asked of the server as POST ./?write, the folder's own URL. There's
// no confirmation: the server holds a delete for its undo window
// (CFG.write.undo ms) before it trashes the item. Meanwhile the item
// falls out of its place, and a tombstone with Undo takes its slot;
// Ctrl/Cmd+Z, or a shake of a phone or tablet, undoes the latest. What
// the server refused shakes.

// The red ring of an item the server refused stays this long.
var SHAKE_RING_MS = 2000;
var TOAST_MS = 4000;
// The page ends an undo window this long before the server does, so an
// Undo it shows never arrives late.
var UNDO_MARGIN_MS = 1000;
// The page asks what became of a delete this long after the server's
// time, and again every POLL_MS while it's still on its way.
var STATUS_LAG_MS = 250, POLL_MS = 1000;
// A status or a look that fails is asked again later each time, from
// POLL_MS doubling up to POLL_BACKOFF_MAX_MS, until one is answered.
var POLL_BACKOFF_MAX_MS = 30000;
// A Trash of many: the first BATCH_ANIMATED items in the page fall (and
// fly back) BATCH_STAGGER_MS apart; the rest just change. A request
// names at most WRITE_MAX_NAMES (the server's maxWritePaths); more go as
// several.
var BATCH_ANIMATED = 12, BATCH_STAGGER_MS = 30, WRITE_MAX_NAMES = 1000;
// Looks whether items are still there (HEAD) go out so many at a time,
// and one not answered in LOOK_MS can't tell (asked again later).
var PROBES_AT_ONCE = 4, LOOK_MS = 10000;
// How often the page has walked its tombstones to plan the next status
// request (for the tests: once a batch, not once an item).
var writeStats = { checkWalks: 0 };
// The fall, the flight back up, the tombstone sinking away and
// crumbling, and the fades that stand for them with reduced motion.
var FALL_MS = 900, FLY_BACK_MS = 640, SINK_MS = 260, CRUMBLE_MS = 520, FADE_MS = 180;
// A landing with a bounce.
var LAND_EASE = 'cubic-bezier(.34,1.56,.64,1)';
// A shake: two jolts of the device over SHAKE_G m/s² (gravity left out)
// within SHAKE_WINDOW_MS; then it's let be for SHAKE_QUIET_MS.
var SHAKE_G = 2.5 * 9.81, SHAKE_WINDOW_MS = 800, SHAKE_QUIET_MS = 1000;

// Whether any write operation is on, as the server's Write.AnyOn: only
// then does it answer ?details, and is there anything to select for.
function writeAnyOn() {
  var ops = CFG.write && CFG.write.ops;
  return !!ops && Object.keys(ops).some(function (k) { return ops[k] === true; });
}

// Posts {op, paths} to the folder. Resolves to the server's answer
// ({results: [...]}) or rejects with {status, error, reason}: status 0
// and error "network" when the server couldn't be reached.
function writeRequest(op, paths) {
  return writePost({ op: op, paths: paths });
}

// Posts body to the folder's ./?write; answers as writeRequest.
function writePost(body) {
  return writeAnswer(fetch('./?write', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  }));
}

// The server's answer to a write request, or why there's none.
function writeAnswer(req) {
  return req.then(function (res) {
    return res.json().catch(function () { return {}; }).then(function (body) {
      body = body || {};
      if (res.ok) return body;
      throw { status: res.status, error: body.error || 'http', reason: body.reason };
    });
  }, function () {
    throw { status: 0, error: 'network' };
  });
}

// Takes the entries named (their names, not their URLs) out of the list
// and the grid, as when they've been moved to the trash, and shows the
// rest by the filter as it is.
// A dropped entry no longer shows (pos -1), so list.js doesn't keep its
// row for the keyboard focus; the focus goes to the row that takes its
// place, else the one before, else the filter.
function dropEntries(names) {
  var gone = new Set(names);
  var focused = focusedEntry(), at = focused && gone.has(focused.name) ? focused.pos : -1;
  [listEntries, all].forEach(function (list) {
    var n = 0;
    for (var i = 0; i < list.length; i++) {
      if (gone.has(list[i].name)) list[i].pos = -1; else list[n++] = list[i];
    }
    list.length = n;
  });
  if (entriesByName) names.forEach(function (n) { entriesByName.delete(n); });
  var input = $('filter');
  lastQuery = null;
  applyFilter(input ? input.value : '');
  if (at >= 0) refocus(Math.min(at, vis.files.length - 1), input);
}

// The list entry whose row has the keyboard focus, if one has.
function focusedEntry() {
  if (!fileList) return null;
  var active = doc.activeElement, rows = fileList.rows(), parked = fileList.parked && fileList.parked();
  if (parked) rows.push(parked);
  for (var i = 0; i < rows.length; i++) if (rows[i].contains(active)) return rows[i]._file;
  return null;
}

// Focuses the row of the entry at place pos among what shows, or the
// filter when there's none.
function refocus(pos, input) {
  var f = pos >= 0 ? vis.files[pos] : null;
  var row = f && fileList.rows().filter(function (r) { return r._file === f; })[0];
  var link = row && row.querySelector('.row-main');
  if (link) link.focus({ preventScroll: true });
  else if (input) input.focus({ preventScroll: true });
}

// ===== Toast =====
// One message at a time at the bottom of the window; a new one takes
// the old one's place with a bounce. What it says is read out from
// toastLive, a live region there from the start and never inert (the
// toast is, while put away, which would take a region on it out of
// what a screen reader hears), so that every message is announced.
var toastEl = doc.createElement('div');
toastEl.className = 'toast';
doc.body.appendChild(toastEl);
var toastLive = doc.createElement('div');
toastLive.className = 'sr-only toast-live';
toastLive.setAttribute('role', 'status');
toastLive.setAttribute('aria-live', 'polite');
doc.body.appendChild(toastLive);
var toastTimer = 0;
// The batch whose Undo all the toast offers, while it does.
var toastBatch = null;
toastEl.inert = true;
// A click on the toast puts it away; one on its Undo all is the button's.
toastEl.addEventListener('click', function (e) {
  if (!(e.target && e.target.closest && e.target.closest('.toast-act'))) hideToast();
});

function hideToast() {
  clearTimeout(toastTimer);
  toastBatch = null;
  toastEl.classList.remove('show');
  // Put away, nothing in it takes the focus (Tab reaches it while shown).
  toastEl.inert = true;
}

// kind is 'ok', 'error' or 'info'. batch, when given, is a Trash's (see
// tombstone): the toast offers Undo all for it, and stays while any of
// it can still be undone. text is text, never markup.
function toast(text, kind, batch) {
  clearTimeout(toastTimer);
  var again = toastEl.classList.contains('show');
  toastEl.inert = false;
  toastEl.textContent = '';
  var words = doc.createElement('span');
  words.className = 'toast-text';
  // Read out from toastLive, not twice.
  words.setAttribute('aria-hidden', 'true');
  words.textContent = text;
  toastEl.appendChild(words);
  // The same words again are a change too (a space told apart).
  toastLive.textContent = toastLive.textContent === text ? text + '\u00a0' : text;
  toastBatch = batch && batch.live > 0 ? batch : null;
  if (toastBatch) {
    var sep = doc.createElement('span');
    sep.className = 'toast-sep';
    sep.setAttribute('aria-hidden', 'true');
    sep.textContent = '·';
    var b = doc.createElement('button');
    b.type = 'button';
    b.className = 'toast-act';
    b.textContent = 'Undo all';
    b.title = 'Undo all (Ctrl+Z)';
    b.addEventListener('click', function () { undoAll(batch.ids, batch); });
    toastEl.appendChild(sep);
    toastEl.appendChild(b);
  }
  toastEl.dataset.kind = kind || 'info';
  restartClass(toastEl, 'bump', again);
  toastEl.classList.add('show');
  if (!toastBatch) toastTimer = setTimeout(hideToast, TOAST_MS);
}

// Takes cls off el and, when on, puts it back so its animation plays
// from the start (reading offsetWidth makes the browser see it gone).
function restartClass(el, cls, on) {
  el.classList.remove(cls);
  if (!on) return;
  void el.offsetWidth;
  el.classList.add(cls);
}

// ===== Finding an item on the page =====
// The row and the tile of the entry named name, those of them the page
// has now: the list and the grid build only what's near the screen.
function elementsFor(name) {
  var out = [];
  if (fileList) {
    var rows = fileList.rows(), parked = fileList.parked && fileList.parked();
    if (parked) rows.push(parked);
    for (var i = 0; i < rows.length; i++) if (rows[i]._file.name === name) { out.push(rows[i]); break; }
  }
  var tiles = tilesNow();
  for (var j = 0; j < tiles.length; j++) if (tiles[j]._item.name === name) { out.push(tiles[j]); break; }
  return out;
}

// The grid's tiles in the page now (only the rows near the screen).
function tilesNow() {
  var media = $('media');
  return media ? Array.prototype.slice.call(media.querySelectorAll('.tile')) : [];
}

// Shakes el (the server refused it) and rings it red for a while.
function shake(el) {
  clearTimeout(el._shakeTimer);
  restartClass(el, 'shake', true);
  el._shakeTimer = setTimeout(function () { el.classList.remove('shake'); }, SHAKE_RING_MS);
}

// ===== Falling out, flying back =====

// The grid builds its tiles again when entries go, and a new tile's
// picture fades in: a whole screen of them would flicker. Their
// pictures are in the browser's cache, so for a moment they show at
// once (.settling).
var settleTimer = 0;
function settle() {
  var media = $('media');
  if (!media) return;
  media.classList.add('settling');
  clearTimeout(settleTimer);
  settleTimer = setTimeout(function () { media.classList.remove('settling'); }, 600);
}

// Where each row and tile now on the page is, by its entry.
function places() {
  var at = new Map();
  if (fileList) fileList.rows().forEach(function (row) { at.set(row._file, row.getBoundingClientRect()); });
  tilesNow().forEach(function (a) { at.set(a._item, a.getBoundingClientRect()); });
  return at;
}

// A row or a tile moving up, or along its row, springs into place; a
// tile moving to the end of the row above glides there, as an overshoot
// across the whole page would be too much.
var GAP_SPRING = 'cubic-bezier(.34,1.56,.64,1)', GAP_GLIDE = 'cubic-bezier(.2,.8,.2,1)';

// Slides each row and tile from where it was (before, from places) to
// where it is, with a little overshoot.
function closeGap(before) {
  (fileList ? fileList.rows() : []).concat(tilesNow()).forEach(function (el) {
    var was = before.get(el._file || el._item);
    if (!was || !el.animate) return;
    var now = el.getBoundingClientRect();
    var dx = was.left - now.left, dy = was.top - now.top;
    if (!dx && !dy) return;
    // Only what's near the screen: the rest moves out of sight anyway.
    if (now.bottom < -innerHeight || now.top > innerHeight * 2) return;
    el.animate([
      { transform: 'translate(' + dx + 'px, ' + dy + 'px)' },
      { transform: 'none' }
    ], { duration: 380, easing: dx && dy ? GAP_GLIDE : GAP_SPRING });
  });
}

// Takes the entries named out of the list and the grid, the others
// closing up behind them (at once with reduced motion).
function closeUp(names) {
  var before = reducedMotion.matches ? null : places();
  settle();
  dropEntries(names);
  if (before) closeGap(before);
  // The slideshow's own list of the same items closes up too
  // (slideshow.js, when the page has it).
  if (typeof slideshow === 'object') slideshow.dropped(names);
}

// A copy of el (a row or a tile) over the page, where el is, as it
// shows without its tombstone: el's own place shows something else
// while the copy moves. Nothing in it plays, takes a click or the
// focus. Returns the copy and el's box.
function ghostOf(el, cls) {
  var r = el.getBoundingClientRect();
  var g = el.cloneNode(true);
  var tomb = g.querySelector('.tomb');
  if (tomb) tomb.remove();
  g.querySelectorAll('video').forEach(function (v) { v.remove(); });
  g.classList.remove('tombed', 'landing', 'shake', 'parked');
  g.classList.add('ghost', cls);
  g.setAttribute('aria-hidden', 'true');
  g.inert = true;
  g.style.left = r.left + 'px';
  g.style.top = r.top + 'px';
  g.style.width = r.width + 'px';
  g.style.height = r.height + 'px';
  doc.body.appendChild(g);
  return { el: g, rect: r };
}

// How far, in degrees, an item at box r tips as it falls: 8 to 14, the
// more the further it is from the middle of the window, and toward its
// own side (negative to the left).
function tilt(r) {
  var mid = innerWidth / 2, c = r.left + r.width / 2;
  var far = mid ? Math.min(1, Math.abs(c - mid) / mid) : 0;
  return (c < mid ? -1 : 1) * Math.round((8 + 6 * far) * 10) / 10;
}

// How far down an item at box r goes to be past the bottom of the window.
function dropTo(r) {
  return Math.round(Math.max(innerHeight - r.top, 0) + r.height + 40);
}

// Plays keyframes on el and removes it when they're over.
function playThenRemove(el, keyframes, opts) {
  var a = el.animate ? el.animate(keyframes, opts) : null;
  if (a) a.onfinish = a.oncancel = function () { el.remove(); }; else el.remove();
  return a;
}

// The item named falls out of its place: a copy of it lifts, tips and
// drops off the bottom of the window, gathering speed, and fades at the
// end. The item itself stays, for its tombstone. With reduced motion
// the copy only fades. lag: it waits that long (ms) first, where it is.
function fall(name, lag) {
  elementsFor(name).forEach(function (el) {
    var g = ghostOf(el, 'fall-ghost'), r = g.rect;
    if (reducedMotion.matches) {
      playThenRemove(g.el, [{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, fill: 'forwards' });
      return;
    }
    var deg = tilt(r), drift = Math.round(deg * 3);
    if (g.el.animate) {
      g.el.animate([{ opacity: 1 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }], { duration: FALL_MS, delay: lag || 0, fill: 'forwards' });
    }
    playThenRemove(g.el, [
      { transform: 'translate(0px, 0px) rotate(0deg) scale(1)', easing: 'cubic-bezier(.2,.7,.3,1)' },
      { transform: 'translate(' + Math.round(drift / 4) + 'px, -14px) rotate(' + Math.round(deg * 3) / 10 + 'deg) scale(1.03)', offset: 0.2, easing: 'cubic-bezier(.55,0,1,.45)' },
      { transform: 'translate(' + drift + 'px, ' + dropTo(r) + 'px) rotate(' + deg + 'deg) scale(1.03)' }
    ], { duration: FALL_MS, delay: lag || 0, fill: 'forwards' });
  });
}

// The item el comes back into its place: a copy of it flies up from
// below the window and lands there with a bounce, el showing as it
// lands. With reduced motion the copy fades in where it is. lag: it
// sets off that long (ms) later.
function flyBack(el, lag) {
  var g = ghostOf(el, 'fly-back'), r = g.rect;
  el.classList.add('landing');
  var a = !g.el.animate ? null : reducedMotion.matches ?
    g.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS }) :
    g.el.animate([
      { transform: 'translate(0px, ' + dropTo(r) + 'px) rotate(' + (-tilt(r) / 2) + 'deg)' },
      { transform: 'translate(0px, 0px) rotate(0deg)' }
    ], { duration: FLY_BACK_MS, delay: lag || 0, easing: LAND_EASE, fill: 'backwards' });
  function landed() {
    g.el.remove();
    el.classList.remove('landing');
  }
  if (a) a.onfinish = a.oncancel = landed; else landed();
}

// A tombstone sinks away (fades, with reduced motion), and goes; lag ms
// later, with motion.
function sinkAway(tomb, lag) {
  tomb.classList.add('sinking');
  playThenRemove(tomb, reducedMotion.matches ? [{ opacity: 1 }, { opacity: 0 }] : [
    { transform: 'translateY(0px)', opacity: 1 },
    { transform: 'translateY(14px)', opacity: 0 }
  ], { duration: reducedMotion.matches ? FADE_MS : SINK_MS, delay: reducedMotion.matches ? 0 : lag || 0, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' });
}

// The tombstone in el crumbles: it shrinks and fades, and a few pieces
// of it fall (it fades, with reduced motion).
function crumble(el) {
  var tomb = el._tomb;
  if (!tomb || !tomb.animate) return;
  if (reducedMotion.matches) {
    tomb.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, fill: 'forwards' });
    return;
  }
  tomb.animate([
    { transform: 'scale(1)', opacity: 1 },
    { transform: 'scale(1.04)', opacity: 1, offset: 0.25 },
    { transform: 'scale(0.86) translateY(6px)', opacity: 0 }
  ], { duration: CRUMBLE_MS, easing: 'cubic-bezier(.5,0,.75,0)', fill: 'forwards' });
  var icon = tomb.querySelector('.tomb-icon');
  var r = icon && icon.getBoundingClientRect().width ? icon.getBoundingClientRect() : el.getBoundingClientRect();
  for (var i = 0; i < 6; i++) {
    var bit = doc.createElement('span');
    bit.className = 'tomb-bit';
    bit.setAttribute('aria-hidden', 'true');
    bit.style.left = Math.round(r.left + r.width * (0.15 + i * 0.14)) + 'px';
    bit.style.top = Math.round(r.top + r.height * (0.3 + (i % 3) * 0.2)) + 'px';
    doc.body.appendChild(bit);
    var dx = (i - 2.5) * 9, dy = 28 + (i % 3) * 16, rot = (i % 2 ? 1 : -1) * (70 + i * 20);
    playThenRemove(bit, [
      { transform: 'translate(0px, 0px) rotate(0deg)', opacity: 1 },
      { transform: 'translate(' + dx + 'px, ' + dy + 'px) rotate(' + rot + 'deg)', opacity: 0 }
    ], { duration: CRUMBLE_MS, delay: i * 20, easing: 'cubic-bezier(.4,0,1,1)', fill: 'both' });
  }
}

// ===== Trashing =====
var READ_ONLY_WORDS = {
  archive: 'Read-only: this folder is inside an archive',
  git: 'Read-only: this folder is inside a git repository',
  proxy: 'Read-only: this folder is a proxied site',
  unsupported: "Read-only: deleting isn't available for this folder"
};

// The words for a request the server refused as a whole (err, from
// writeRequest).
function refusalWords(err) {
  if (err.error === 'network') return "Couldn't reach the server";
  if (err.error === 'read-only') return READ_ONLY_WORDS[err.reason] || 'Read-only: nothing here can be deleted';
  if (err.error === 'disabled') return 'Deleting is turned off on this server';
  if (err.error === 'stopping') return 'The server is stopping; try again in a moment';
  return "Couldn't delete: the server refused (" + (err.error || err.status) + ')';
}

// The words for a delete that failed when its time came (r, a status).
function failedWords(name, r) {
  return r.message ? "Couldn't move " + name + ' to the trash: ' + r.message : refusalWords(r);
}

// The words for an item the server refused (r, a result of a delete).
function itemWords(r) {
  return r.message || refusalWords(r);
}

// Splits list into runs of at most WRITE_MAX_NAMES, as the server takes
// them.
function chunked(list) {
  var out = [];
  for (var i = 0; i < list.length; i += WRITE_MAX_NAMES) out.push(list.slice(i, i + WRITE_MAX_NAMES));
  return out;
}

// Of many items changing at once, only the first BATCH_ANIMATED that
// the page shows move, BATCH_STAGGER_MS apart (at once with reduced
// motion). Returns a function of a name: the item's lag in ms, or -1
// when it just changes.
function stagger() {
  var k = 0;
  return function (name) {
    if (k >= BATCH_ANIMATED || !elementsFor(name).length) return -1;
    return reducedMotion.matches ? (k++, 0) : BATCH_STAGGER_MS * k++;
  };
}

// Runs fn with what follows each change of many told once, at the end:
// the select mode's (mode.js, when the page has it), and the plan of the
// next status request (scheduleCheck walks every tombstone).
function quietly(fn) {
  return holdChecks(function () {
    return typeof modeQuietly === 'function' ? modeQuietly(fn) : fn();
  });
}

// Runs fn with the next status request planned once, at the end.
var checkHold = 0, checkWanted = false;
function holdChecks(fn) {
  checkHold++;
  try {
    return fn();
  } finally {
    releaseChecks();
  }
}

function releaseChecks() {
  if (--checkHold === 0 && checkWanted) {
    checkWanted = false;
    scheduleCheck();
  }
}

// Moves the entries named to the trash, in one request (one for each
// WRITE_MAX_NAMES). Those the server queued fall out of their places
// and leave a tombstone to undo them; together they're a batch, which
// Ctrl/Cmd+Z, or the toast's Undo all for more than one, undoes whole.
// Those it trashed at once (no undo window) fall and the rest closes
// up; those it refused shake, and a toast says why. Of many, only the
// first BATCH_ANIMATED on the page fall. A name already on its way (a
// delete asked and not answered, or a tombstone) is left out, so that a
// second tap doesn't play its fall again.
var deleting = new Set();
function trashItems(names) {
  // iOS asks for motion (shake to undo) only from within a tap.
  askMotion();
  names = names.filter(function (n) { return !deleting.has(n) && !tombstones.has(n); });
  if (!names.length) return Promise.resolve();
  names.forEach(function (n) { deleting.add(n); });
  // The server's remaining is counted from when it got the request, which
  // is after this: counted from here, the page's window ends no later
  // than the server's, however slow the answer.
  var sent = performance.now();
  return Promise.all(chunked(names).map(function (chunk) {
    return writeRequest('delete', chunk).then(function (body) {
      return { results: Array.isArray(body.results) ? body.results : [] };
    }, function (err) {
      return { names: chunk, err: err || {} };
    });
  })).then(function (answers) {
    names.forEach(function (n) { deleting.delete(n); });
    quietly(function () { trashed(names, answers, sent); });
  });
}

// What the server said to a Trash of names (answers, one for each
// request: {results} or {names, err}), sent at sent.
function trashed(names, answers, sent) {
  var queued = [], gone = [], failed = [], refused = [];
  answers.forEach(function (a) {
    if (a.err) { refused.push(a); return; }
    a.results.forEach(function (r) { (!r.ok ? failed : r.id ? queued : gone).push(r); });
  });
  failed.forEach(function (r) { elementsFor(r.path).forEach(shake); });
  refused.forEach(function (a) { a.names.forEach(function (n) { elementsFor(n).forEach(shake); }); });
  var nFailed = failed.length + refused.reduce(function (n, a) { return n + a.names.length; }, 0);
  var first = failed.length ? itemWords(failed[0]) : refused.length ? refusalWords(refused[0].err) : '';
  var words = [];
  if (gone.length === 1) words.push('Moved ' + gone[0].path + ' to the trash');
  else if (gone.length) words.push('Moved ' + numFmt.format(gone.length) + ' items to the trash');
  if (queued.length > 1) words.push(numFmt.format(queued.length) + ' items moved to the trash');
  if (nFailed && names.length === 1 && failed.length) words.push("Couldn't move " + failed[0].path + ': ' + (failed[0].message || failed[0].error));
  else if (nFailed && (names.length === 1 || (nFailed === names.length && !failed.length))) words.push(first);
  else if (nFailed) words.push(numFmt.format(nFailed) + " couldn't be moved: " + first);
  var batch = { ids: [], live: 0 };
  var lagOf = stagger();
  queued.forEach(function (r) {
    var lag = lagOf(r.path);
    if (lag >= 0) fall(r.path, lag);
    tombstone(r.path, r.id, r.remaining, lag >= 0, sent, batch, lag);
  });
  if (words.length) toast(words.join(' · '), nFailed ? 'error' : 'ok', queued.length > 1 ? batch : null);
  if (queued.length) focusUndo(queued[0].path);
  if (gone.length) {
    var paths = gone.map(function (r) { return r.path; });
    // Gone at once: they can't stay selected (mode.js, when the page has it).
    if (typeof modeForget === 'function') paths.forEach(function (p) { modeForget(p); });
    var goneLag = stagger();
    paths.forEach(function (p) {
      var lag = goneLag(p);
      if (lag >= 0) fall(p, lag);
    });
    closeUp(paths);
  }
}

// ===== Tombstones =====
// A queued delete's item keeps its place in the list and the grid (so
// their layout doesn't change), covered by a tombstone: a headstone,
// the name struck through, a ring running down the undo window, and
// Undo. The list and the grid build and drop their rows as they
// scroll, so the tombstones are kept here by name and put back on any
// row or tile built for one (watchBuilt).

// name -> {id, deadline, due, locked, undoing, probing, backoff, els,
// batch, live, lockTimer, secTimer}: deadline is when the server commits it
// (performance.now() time; never later than the server's), due when the
// page asks what became of it, probing while the page looks whether an
// item the server forgot is still there, backoff how long it waits after
// a look that couldn't tell, els the rows and tiles it's drawn on, batch
// the Trash it came from ({ids, live}: its ids, and how many of them can
// still be undone), live whether it's counted there.
var tombstones = new Map();
// id -> name, of each tombstone.
var tombIds = new Map();

// Puts a tombstone on the item named, for the queued delete id that the
// server commits remaining ms after since (a performance.now() time from
// before the server counted: when the request was sent, or 0, the start
// of the page's load, for a page the server drew). rise: it rises into
// place (else it's just there, as on a page reloaded), lag ms late. One
// already past its window is drawn locked. batch: the Trash's batch it
// joins ({ids: [], live: 0} to start one); else it's a batch of one.
function tombstone(name, id, remaining, rise, since, batch, lag) {
  var had = tombstones.get(name);
  if (had) {
    clearTimeout(had.lockTimer);
    clearTimeout(had.secTimer);
    unlive(had);
    if (tombIds.get(had.id) === name) tombIds.delete(had.id);
  }
  var now = performance.now(), deadline = (+since || 0) + Math.max(0, +remaining || 0), left = deadline - now;
  var t = { id: id, deadline: deadline, due: Math.max(now, deadline + STATUS_LAG_MS), locked: left <= UNDO_MARGIN_MS, undoing: false, probing: false, els: had ? had.els : [], batch: batch || { ids: [], live: 0 }, live: false, lag: lag > 0 ? lag : 0 };
  t.batch.ids.push(id);
  if (!t.locked) { t.live = true; t.batch.live++; }
  tombstones.set(name, t);
  tombIds.set(id, name);
  // A tombstone's item can't be selected (mode.js, when the page has it).
  if (typeof modeForget === 'function') modeForget(name);
  syncWatch();
  elementsFor(name).forEach(function (el) { drawTomb(el, name, t, rise); });
  // The lag is the first rise's, its row's and its tile's; one built
  // again later has none.
  t.lag = 0;
  // A slide shows the same item and is neither a row nor a tile, so
  // write.js can't draw on it: the slideshow draws its own tombstone and
  // marks its filmstrip thumbnail (slideshow.js, when the page has it).
  if (typeof slideshow === 'object') slideshow.tombChanged(name);
  if (!t.locked) t.lockTimer = setTimeout(function () { lock(t); }, left - UNDO_MARGIN_MS);
  if (!t.locked && reducedMotion.matches) tickSecs(t);
  scheduleCheck();
  syncShake();
  return t;
}

// The rows and tiles in the page that show t's tombstone now.
function marks(t) {
  t.els = t.els.filter(function (el) { return el._tombFor === t && el.isConnected; });
  return t.els;
}

// Draws t's tombstone (for the item named) inside el, a row or a tile,
// in place of one it had.
function drawTomb(el, name, t, rise) {
  var old = el._tomb, focused = old && old.contains(doc.activeElement);
  if (old) old.remove();
  var tomb = doc.createElement('div');
  tomb.className = 'tomb';
  tomb.setAttribute('role', 'group');
  tomb.setAttribute('aria-label', name + ', moving to the trash');
  tomb.innerHTML = svgUse('ui-tomb', 'tomb-icon') + '<s class="tomb-name"></s>' +
    '<span class="tomb-ring" aria-hidden="true"><svg class="tomb-dial" viewBox="0 0 24 24">' +
    '<circle class="tomb-track" cx="12" cy="12" r="9"/><circle class="tomb-arc" cx="12" cy="12" r="9" pathLength="1"/></svg>' +
    '<span class="tomb-secs"></span></span>' +
    '<button type="button" class="tomb-undo">Undo</button>';
  tomb.querySelector('.tomb-name').textContent = name;
  el.appendChild(tomb);
  el.classList.add('tombed');
  el._tomb = tomb;
  el._tombFor = t;
  if (t.els.indexOf(el) < 0) t.els.push(el);
  paintTime(tomb, t);
  if (focused) focusUndo(el);
  if (rise && tomb.animate) {
    tomb.animate(reducedMotion.matches ? [{ opacity: 0 }, { opacity: 1 }] : [
      { transform: 'translateY(10px)', opacity: 0 },
      { transform: 'translateY(0px)', opacity: 1 }
    ], { duration: reducedMotion.matches ? FADE_MS : 420, delay: reducedMotion.matches ? 0 : 140 + t.lag, easing: LAND_EASE, fill: 'backwards' });
  }
}

// Shows how long tomb's delete can still be undone: its ring runs down
// to the end of the window (the seconds, as text, with reduced motion);
// past it, Undo is off and the delete is on its way.
function paintTime(tomb, t) {
  var left = t.deadline - UNDO_MARGIN_MS - performance.now();
  var undo = tomb.querySelector('.tomb-undo');
  if (t.locked || left <= 0) {
    tomb.classList.add('locked');
    undo.disabled = true;
    undo.textContent = 'Moving to the trash…';
    return;
  }
  if (reducedMotion.matches) {
    tomb.classList.add('counting');
    tomb.querySelector('.tomb-secs').textContent = String(Math.max(1, Math.ceil(left / 1000)));
    return;
  }
  var arc = tomb.querySelector('.tomb-arc');
  var span = Math.max(((CFG.write && CFG.write.undo) || 0) - UNDO_MARGIN_MS, left);
  if (arc.animate) {
    arc.animate([{ strokeDashoffset: 1 - left / span }, { strokeDashoffset: 1 }], { duration: left, easing: 'linear', fill: 'forwards' });
  }
}

// With reduced motion, each second the seconds left.
function tickSecs(t) {
  clearTimeout(t.secTimer);
  if (t.locked) return;
  var left = t.deadline - UNDO_MARGIN_MS - performance.now();
  if (left <= 0) return;
  marks(t).forEach(function (el) {
    var secs = el._tomb.querySelector('.tomb-secs');
    if (secs) secs.textContent = String(Math.max(1, Math.ceil(left / 1000)));
  });
  t.secTimer = setTimeout(function () { tickSecs(t); }, (left % 1000) || 1000);
}

// t's window is over: Undo goes off.
function lock(t) {
  t.locked = true;
  clearTimeout(t.lockTimer);
  clearTimeout(t.secTimer);
  unlive(t);
  marks(t).forEach(function (el) { paintTime(el._tomb, t); });
}

// t can't be undone any more (locked, or settled): its batch counts one
// less, and once none of it can, the toast's Undo all for it goes.
function unlive(t) {
  if (!t.live) return;
  t.live = false;
  if (--t.batch.live <= 0 && toastBatch === t.batch) hideToast();
}

// Forgets the tombstone of the item named (what it's drawn on is the
// caller's).
function forget(name) {
  var t = tombstones.get(name);
  if (!t) return null;
  clearTimeout(t.lockTimer);
  clearTimeout(t.secTimer);
  unlive(t);
  tombstones.delete(name);
  if (tombIds.get(t.id) === name) tombIds.delete(t.id);
  scheduleCheck();
  syncShake();
  syncWatch();
  // The slides and filmstrip thumbnails follow, as the rows and tiles do
  // (slideshow.js, when the page has it). Its own tombstone is the
  // slideshow's to take away.
  if (typeof slideshow === 'object') slideshow.tombChanged(name);
  return t;
}

// The name of the item whose delete is id.
function nameOf(id) {
  var name = tombIds.get(id);
  return name === undefined ? null : name;
}

// How long to wait after the failure that follows one waited for wait ms
// (0: none yet).
function backoffAfter(wait) {
  return wait ? Math.min(wait * 2, POLL_BACKOFF_MAX_MS) : POLL_MS;
}

// Undo in el (a row or tile), or el's first, or the first of the item
// named, gets the focus.
function focusUndo(what) {
  var el = typeof what === 'string' ? elementsFor(what)[0] : what;
  var undo = el && el._tomb && el._tomb.querySelector('.tomb-undo');
  if (undo) undo.focus({ preventScroll: true });
}

// What takes the focus for the item named: its row's link, or its tile.
function itemFocus(name) {
  var el = elementsFor(name)[0];
  return el ? el.querySelector('.row-main') || el : null;
}

// The delete is done: the tombstone crumbles and the list and the grid
// close up where it was.
function bury(name) {
  var t = forget(name);
  if (!t) return;
  var els = marks(t);
  els.forEach(crumble);
  closeUpLater(name, els.length ? (reducedMotion.matches ? FADE_MS : CRUMBLE_MS) : 0);
}

// The items buried together close up together, once: closing up walks
// every entry, so not once for each of a thousand.
var closing = [], closeTimer = 0;
function closeUpLater(name, ms) {
  closing.push(name);
  clearTimeout(closeTimer);
  closeTimer = setTimeout(function () {
    var names = closing;
    closing = [];
    closeTimer = 0;
    closeUp(names);
  }, ms);
}

// The delete didn't happen: the item flies back into its place and the
// tombstone sinks away. opts: focus, the item gets the focus; shake, it
// shakes as it lands (it failed); lag, it sets off that long (ms) late;
// still, it's just back, with nothing moving (one of many).
function bringBack(name, opts) {
  var t = forget(name);
  if (!t) return;
  marks(t).forEach(function (el) {
    var tomb = el._tomb;
    el._tomb = el._tombFor = null;
    el.classList.remove('tombed');
    if (opts.still) {
      tomb.remove();
    } else {
      // A slide is inside the slideshow's dialog: the copy flying back
      // is a child of the page, under the dialog, where nothing of it
      // shows, and the landing that hides the picture while the copy
      // moves is not wanted there (custom-index.css). Its tombstone
      // sinks and the picture is simply back.
      if (!el.classList.contains('slide')) flyBack(el, opts.lag);
      sinkAway(tomb, opts.lag);
    }
    if (opts.shake) shake(el);
  });
  var to = opts.focus && itemFocus(name);
  if (to) to.focus({ preventScroll: true });
}

// What became of the delete of the item named, as the server says (r,
// a status other than pending).
function ended(name, r) {
  if (r.state === 'committed') {
    bury(name);
  } else if (r.state === 'failed' && r.error === 'not-found') {
    bury(name);
    toast(name + ' was already gone', 'info');
  } else if (r.state === 'failed') {
    bringBack(name, { shake: true });
    toast(failedWords(name, r), 'error');
  } else if (r.state === 'unknown') {
    settleUnknown(name, false);
  } else {
    // canceled (undone on another page).
    bringBack(name, {});
    toast('The delete was canceled', 'info');
  }
}

// The URL of the entry named, as the page links it (a folder's with its
// slash).
function entryURL(name) {
  for (var i = 0; i < listEntries.length; i++) {
    var f = listEntries[i];
    if (f.name === name) return f.url + (f.kind === 2 ? '/' : '');
  }
  return encodeURIComponent(name);
}

// Whether the item named is still served: true (2xx), false when it's
// gone (404, 410), null when that can't be told now (no answer, or any
// other).
var probing = 0, probeQueue = [];
function stillThere(name) {
  return new Promise(function (resolve) {
    probeQueue.push(function () { look(name).then(resolve); });
    nextProbe();
  });
}

// Starts the next look waiting, while fewer than PROBES_AT_ONCE are out.
function nextProbe() {
  while (probing < PROBES_AT_ONCE && probeQueue.length) {
    probing++;
    probeQueue.shift()();
  }
}

function look(name) {
  var ctl = typeof AbortController === 'function' ? new AbortController() : null, timer = 0;
  var late = new Promise(function (resolve) {
    timer = setTimeout(function () {
      if (ctl) ctl.abort();
      resolve(null);
    }, LOOK_MS);
  });
  var asked = fetch(entryURL(name), { method: 'HEAD', credentials: 'same-origin', cache: 'no-store', signal: ctl ? ctl.signal : undefined }).then(function (res) {
    if (res.status === 404 || res.status === 410) return false;
    return res.ok ? true : null;
  }, function () { return null; });
  return Promise.race([asked, late]).then(function (there) {
    clearTimeout(timer);
    probing--;
    nextProbe();
    return there;
  });
}

// The server doesn't know the delete of the item named (it restarted, or
// forgot it after a while): it may have been committed (a graceful stop
// commits what's queued) or dropped (a crash). Whether the item is still
// there says which. Until that's known, Undo is off; when it can't be
// told, the next poll asks again. undo: the person asked for it back
// (the caller then says what came of it). Resolves to true when it came
// back, 'gone' when it was already in the trash, else false.

function settleUnknown(name, undo) {
  var t = tombstones.get(name);
  if (!t || t.probing) return Promise.resolve(false);
  t.probing = true;
  lock(t);
  // What comes back is handled with the next status request planned
  // once (not once for each change it makes). Nothing is held while the
  // look is out: the other tombstones' polls go on.
  return stillThere(name).then(function (there) {
    return quietly(function () { return settled(name, t, there, undo); });
  });
}

// What the look at the item named (t its tombstone) found: there, true
// when it's still there, false when it's gone, null when it can't be told.
function settled(name, t, there, undo) {
  if (tombstones.get(name) !== t) return false;
  t.probing = false;
  if (there === true) {
    bringBack(name, { focus: undo });
    if (!undo) toast('The delete was canceled', 'info');
    return true;
  }
  if (there === false) {
    bury(name);
    if (!undo) toast('Moved to the trash', 'ok');
    return 'gone';
  }
  // Asked again later each time it can't be told; locked meanwhile.
  t.backoff = backoffAfter(t.backoff);
  t.due = Math.max(t.due, performance.now() + t.backoff);
  scheduleCheck();
  return false;
}

// Whether t's window is over, by the clock: its lock timer can come
// late (a throttled tab, a sleeping computer), and an undo mustn't.
function lockedNow(t) {
  if (!t.locked && performance.now() >= t.deadline - UNDO_MARGIN_MS) lock(t);
  return t.locked;
}

// Undoes the queued delete id: the item comes back, unless the server
// has trashed it already. Resolves to whether it came back.
function undoDelete(id) {
  return undoAll([id]).then(function (n) { return n > 0; });
}

// Undoes the queued deletes ids, those that can still be, in one
// request (one for each WRITE_MAX_NAMES): the items fly back, the first
// BATCH_ANIMATED on the page BATCH_STAGGER_MS apart, the rest just back;
// the first gets the focus. batch, when given, is the Trash they came
// from: a toast that says what didn't come back offers Undo all again
// while some of it still can. Resolves to how many came back.
function undoAll(ids, batch) {
  var items = [], late = 0;
  ids.forEach(function (id) {
    var name = nameOf(id), t = name === null ? null : tombstones.get(name);
    if (!t || t.undoing) return;
    if (lockedNow(t)) { late++; return; }
    t.undoing = true;
    items.push({ id: id, name: name, t: t });
  });
  var many = ids.length > 1;
  if (!items.length) {
    if (many && late) undoSaid({ late: late, already: 0, err: null }, batch);
    return Promise.resolve(0);
  }
  var lagOf = stagger(), focused = false;
  function back(it) {
    var lag = lagOf(it.name);
    bringBack(it.name, { focus: !focused, lag: lag, still: lag < 0 });
    focused = true;
  }
  var said = { late: many ? late : 0, already: 0, err: null };
  return Promise.all(chunked(items).map(function (chunk) {
    return writePost({ op: 'undo', ids: chunk.map(function (it) { return it.id; }) }).then(function (body) {
      var results = Array.isArray(body.results) ? body.results : [], byId = new Map();
      results.forEach(function (r) { if (r && r.id !== undefined) byId.set(r.id, r); });
      return Promise.all(quietly(function () {
        return chunk.map(function (it, i) { return undone(it, byId.get(it.id) || results[i] || {}, back); });
      }));
    }, function (err) {
      quietly(function () {
        chunk.forEach(function (it) { if (tombstones.get(it.name) === it.t) it.t.undoing = false; });
        // Their status may have come due while the undo was out.
        scheduleCheck();
      });
      if (!said.err) said.err = err || {};
      return [];
    });
  })).then(function (lists) {
    var n = 0;
    lists.forEach(function (l) {
      l.forEach(function (got) {
        if (got === true) n++;
        else if (got === 'gone') said.already++;
      });
    });
    undoSaid(said, batch, !many);
    return n;
  });
}

// One toast for what an undo of many didn't bring back (said: late, how
// many were past their window; already, how many were in the trash;
// err, why the request failed). With a batch, it offers Undo all again
// while some of it can still be undone. one: it was a single item's.
function undoSaid(said, batch, one) {
  var words = [];
  if (said.err) words.push(refusalWords(said.err));
  if (said.already) words.push(one ? 'Already in the trash' : numFmt.format(said.already) + ' already in the trash');
  if (said.late) words.push(numFmt.format(said.late) + (said.late === 1 ? ' was already on its way' : ' were already on their way') + ' to the trash');
  if (!words.length) return;
  toast(words.join(' · '), said.err ? 'error' : 'info', batch && batch.ids.length > 1 ? batch : null);
}

// What the server said (r) to the undo of it ({id, name, t}); back
// brings it back. Returns, or promises, true when it came back, 'gone'
// when it was already in the trash, else false.
function undone(it, r, back) {
  var name = it.name, t = it.t;
  if (tombstones.get(name) !== t) return false;
  t.undoing = false;
  if (r.state === 'canceled') {
    back(it);
    return true;
  }
  if (r.state === 'unknown') return settleUnknown(name, true);
  if (r.state === 'committed') {
    bury(name);
    return 'gone';
  } else if (r.state === 'failed') {
    ended(name, r);
  } else {
    // Still pending: its commit is running now. What it comes to is
    // asked at once.
    lock(t);
    t.due = performance.now();
    scheduleCheck();
  }
  return false;
}

// Undoes the latest batch whole, what of it can still be undone: the
// batch of the delete with the latest deadline that can (Ctrl/Cmd+Z, a
// shake). A single delete is a batch of one. Returns its promise, or
// null when there's none.
function undoLatest() {
  var best = null;
  tombstones.forEach(function (t) {
    if (!lockedNow(t) && !t.undoing && (!best || t.deadline >= best.deadline)) best = t;
  });
  return best ? undoAll(best.batch.ids, best.batch) : null;
}

// ===== What became of a delete =====
// STATUS_LAG_MS after a delete's time the page asks GET ./?write&ids=,
// one request for every tombstone due by then, and again each POLL_MS
// while any is still pending (its commit running). A request that fails
// is asked again later each time (checkBackoff ms), the tombstones
// locked meanwhile, until one is answered.
var checkTimer = 0, checking = false, checkBackoff = 0;

function scheduleCheck() {
  if (checkHold) { checkWanted = true; return; }
  writeStats.checkWalks++;
  clearTimeout(checkTimer);
  checkTimer = 0;
  if (checking) return; // again when the answer's in
  var next = Infinity;
  tombstones.forEach(function (t) { if (!t.undoing && !t.probing && t.due < next) next = t.due; });
  if (next === Infinity) return;
  checkTimer = setTimeout(checkNow, Math.max(0, next - performance.now()));
}

function checkNow() {
  checkTimer = 0;
  var now = performance.now(), ids = [];
  tombstones.forEach(function (t) {
    // The server takes so many at a time; the rest, still due, next.
    if (t.undoing || t.probing || t.due > now || ids.length >= WRITE_MAX_NAMES) return;
    ids.push(t.id);
    // Asked again in a while unless the answer settles it.
    t.due = now + POLL_MS;
  });
  if (!ids.length) { scheduleCheck(); return; }
  checking = true;
  writeAnswer(fetch('./?write&ids=' + ids.map(encodeURIComponent).join(','), { credentials: 'same-origin' })).then(function (body) {
    checking = false;
    checkBackoff = 0;
    quietly(function () {
      (Array.isArray(body.results) ? body.results : []).forEach(function (r) {
        var name = r && r.state !== 'pending' ? nameOf(r.id) : null;
        var t = name === null ? null : tombstones.get(name);
        if (t && !t.undoing && !t.probing) ended(name, r);
      });
    });
    scheduleCheck();
  }, function () {
    checking = false;
    checkBackoff = backoffAfter(checkBackoff);
    var later = performance.now() + checkBackoff;
    ids.forEach(function (id) {
      var name = nameOf(id), t = name === null ? null : tombstones.get(name);
      if (!t) return;
      lock(t);
      t.due = Math.max(t.due, later);
    });
    scheduleCheck();
  });
}

// ===== The rows built =====
// A row or a tile built for an item with a tombstone gets it back: one
// lookup for each row added (each tile of a grid row), never a walk of
// the entries. The page watches the list and the grid only while a
// tombstone is up, or the select mode (mode.js, modeWatch) is on: a row
// built then gets its checkbox and details line back too.
var tombWatch = null, tombWatching = false, modeWatch = false;

function markBuilt(el, name) {
  var t = tombstones.get(name);
  if (t) drawTomb(el, name, t, false);
  if (modeWatch) modeBuilt(el);
}

function tombsBuilt(records) {
  if (!tombstones.size && !modeWatch) return;
  records.forEach(function (rec) {
    for (var i = 0; i < rec.addedNodes.length; i++) {
      var n = rec.addedNodes[i];
      if (n._file) { markBuilt(n, n._file.name); continue; }
      if (!n.classList || !n.classList.contains('m-row')) continue;
      for (var c = n.firstChild; c; c = c.nextSibling) if (c._item) markBuilt(c, c._item.name);
    }
  });
}

// Watches the rows built while there's a tombstone or the mode is on.
function syncWatch() {
  var on = tombstones.size > 0 || modeWatch;
  if (on === tombWatching || !window.MutationObserver) return;
  tombWatching = on;
  if (!on) { tombWatch.disconnect(); return; }
  tombWatch = tombWatch || new MutationObserver(tombsBuilt);
  [$('files-body'), $('media')].forEach(function (box) { if (box) tombWatch.observe(box, { childList: true }); });
}

// ===== Shake to undo =====
// Phones and tablets: a shake undoes the latest delete, as Ctrl/Cmd+Z
// does. Where the browser asks leave to read motion (iOS), the page
// asks once, on the first Trash tap; refused, a shake does nothing.
// The page listens only while a tombstone is up.
var motionAsked = false, shakeOn = false;
var motionOK = !!window.DeviceMotionEvent && typeof window.DeviceMotionEvent.requestPermission !== 'function';
var jolting = false, lastJolt = -Infinity, shakeQuiet = -Infinity;

function askMotion() {
  var DME = window.DeviceMotionEvent;
  if (motionAsked || !DME || typeof DME.requestPermission !== 'function') return;
  motionAsked = true;
  var asked;
  try {
    asked = DME.requestPermission();
  } catch (e) {
    return;
  }
  Promise.resolve(asked).then(function (state) {
    motionOK = state === 'granted';
    syncShake();
  }, function () { });
}

// Listens to the device's motion while there's a delete to undo.
function syncShake() {
  var on = motionOK && tombstones.size > 0;
  if (on === shakeOn) return;
  shakeOn = on;
  if (on) addEventListener('devicemotion', onMotion);
  else removeEventListener('devicemotion', onMotion);
}

// A jolt is a run of samples over SHAKE_G; a second one within
// SHAKE_WINDOW_MS of the first is a shake.
function onMotion(e) {
  var a = e.acceleration, g = 0;
  if (a && a.x != null) g = Math.hypot(a.x, a.y || 0, a.z || 0);
  else if ((a = e.accelerationIncludingGravity) && a.x != null) g = Math.abs(Math.hypot(a.x, a.y || 0, a.z || 0) - 9.81);
  if (g <= SHAKE_G) { jolting = false; return; }
  if (jolting) return;
  jolting = true;
  var now = performance.now();
  if (now < shakeQuiet) return;
  if (now - lastJolt > SHAKE_WINDOW_MS) { lastJolt = now; return; }
  lastJolt = -Infinity;
  shakeQuiet = now + SHAKE_QUIET_MS;
  undoLatest();
}

// ===== Renaming =====
// Rename gives each file the name its own metadata makes (rename.go):
// nothing to type and nothing to choose. ops.rename says what the
// rules cover, so the menu and the bar offer it only where it would
// do something: an extension (".xlsx"), or a kind as the list's icon
// names it, with the plural a rule uses (images for image, videos for
// video, audio for audio). The info panel's Name is editable (info.js):
// there renameTo takes the typed name instead, for any file. A folder,
// which no rule names, is named in its row (renameInline).
function renameCovers(e) {
  var ops = (CFG.write && CFG.write.ops) || {};
  var toks = ops.rename || [];
  if (e.dir || !toks.length) return false;
  var kind = e.icon || (typeof e.video === 'boolean' ? (e.video ? 'video' : 'image') : '');
  var dot = e.name.lastIndexOf('.'), ext = dot < 0 ? '' : e.name.slice(dot).toLowerCase();
  return toks.some(function (t) {
    return t.charAt(0) === '.' ? t === ext : t === kind || t === kind + 's';
  });
}

// The page's entries by name, for the rename's lookup: the list's and
// the grid's, made once, kept as names change.
var entriesByName = null;
function entryNamed(name) {
  if (!entriesByName) {
    entriesByName = new Map();
    listEntries.concat(all).forEach(function (e) { entriesByName.set(e.name, e); });
  }
  return entriesByName.get(name) || null;
}

// Of names, those the rules cover, which is all renameItems asks about.
function renameable(names) {
  return names.filter(function (n) {
    var e = entryNamed(n);
    return !!e && renameCovers(e);
  });
}

// Whether the item named takes a name typed in its own row: a folder,
// which no rule names, where renaming is offered at all (the page's
// renameOn, write.go). Its name is what it is typed (write_rename.go's
// renameManualPlan), so the row asks for it.
function nameable(name) {
  var ops = (CFG.write && CFG.write.ops) || {};
  var e = entryNamed(name);
  return !!ops.renameOn && !CFG.write.readOnly && !!e && !!e.dir;
}

// Renames the items named to what their own metadata says, in one
// request (one for each WRITE_MAX_NAMES), and only those the rules
// cover: the rest would only come back refused. The page patches each
// one where its row and tile already are, so nothing moves; the folder
// is in its listed order again when it's loaded next. What the server
// refused shakes.
function renameItems(names) {
  names = renameable(names);
  if (!names.length) return Promise.resolve();
  return Promise.all(chunked(names).map(function (chunk) {
    return writeRequest('rename', chunk).then(function (body) {
      return { results: Array.isArray(body.results) ? body.results : [] };
    }, function (err) {
      return { names: chunk, err: err || {} };
    });
  })).then(function (answers) {
    quietly(function () { renamed(names, answers); });
  });
}

// Renames the one item named to the name typed in the info panel: the
// name is what the person wrote, not what a rule makes, and a name the
// folder already has comes back refused. The same patching as a
// rule's rename, for one item.
function renameTo(name, to) {
  if (!to || to === name) return Promise.resolve();
  return writePost({ op: 'rename', paths: [name], to: to }).then(function (body) {
    return { results: Array.isArray(body.results) ? body.results : [] };
  }, function (err) {
    return { names: [name], err: err || {} };
  }).then(function (answer) {
    quietly(function () { renamed([name], [answer]); });
  });
}

// What the server said to a Rename (names, those sent, and answers, one
// for each request: {results} or {names, err}).
function renamed(names, answers) {
  var moved = [], same = [], failed = [], refused = [];
  answers.forEach(function (a) {
    if (a.err) { refused.push(a); return; }
    a.results.forEach(function (r) {
      if (!r.ok) failed.push(r);
      else if (!r.to || r.to === r.path) same.push(r);
      else moved.push(r);
    });
  });
  moved.forEach(function (r) { patchEntry(r.path, r.to, r.entry); });
  failed.forEach(function (r) { elementsFor(r.path).forEach(shake); });
  refused.forEach(function (a) { a.names.forEach(function (n) { elementsFor(n).forEach(shake); }); });
  var words = [];
  if (moved.length === 1) words.push('Renamed to ' + moved[0].to);
  else if (moved.length) words.push('Renamed ' + numFmt.format(moved.length) + ' items');
  if (same.length === 1 && !moved.length) words.push(same[0].path + ' already has the name its metadata gives it');
  else if (same.length) words.push(numFmt.format(same.length) + ' already had that name');
  var nFailed = failed.length + refused.reduce(function (n, a) { return n + a.names.length; }, 0);
  var first = failed.length ? itemWords(failed[0]) : refused.length ? refusalWords(refused[0].err) : '';
  if (nFailed && names.length === 1 && failed.length) words.push("Couldn't rename " + failed[0].path + ': ' + (failed[0].message || failed[0].error));
  else if (nFailed && (names.length === 1 || (nFailed === names.length && !failed.length))) words.push(first);
  else if (nFailed) words.push(numFmt.format(nFailed) + " couldn't be renamed: " + first);
  if (words.length) toast(words.join(' · '), nFailed && !moved.length ? 'error' : 'ok');
  if (!moved.length) return;
  // The selection and the slideshow know the items by name too.
  if (typeof modeRenamed === 'function') moved.forEach(function (r) { modeRenamed(r.path, r.to); });
  if (typeof slideshow === 'object') moved.forEach(function (r) { slideshow.renamed(r.path, r.to); });
  // The filter matches names, so what shows is worked out again; the
  // rows and tiles that stay are the patched ones.
  lastQuery = null;
  applyFilter($('filter') ? $('filter').value : '');
}

// The entry named from answers to to now, and its links and the words
// the filter matches change with it. entry is the server's own
// [kind, url, name, icon, size, date] for the file, which is where the
// new link comes from; the size and the date of a renamed file are what
// they were.
function patchEntry(from, to, entry) {
  var url = Array.isArray(entry) && typeof entry[1] === 'string' ? entry[1] : to;
  // The elements first: they're found by name, and the name changes.
  var els = elementsFor(from), patched = [];
  [listEntries, all].forEach(function (list) {
    list.forEach(function (e) {
      if (e.name !== from) return;
      e.name = to;
      e.url = url;
      e.lower = to.toLowerCase();
      patched.push(e);
    });
  });
  els.forEach(function (el) { paintEntry(el, el._file || el._item); });
  if (entriesByName) {
    entriesByName.delete(from);
    patched.forEach(function (e) { entriesByName.set(e.name, e); });
  }
}

// The row or tile el shows its entry's name where the old one was: the
// links and the title change at once, the name's own text swaps over.
function paintEntry(el, e) {
  var main = el.querySelector('.row-main');
  if (!main) {
    el.href = e.url;
    el.setAttribute('aria-label', e.name);
    return;
  }
  // Where the row's two links go, as list.js built them.
  var open = e.url + (e.kind === 2 ? '/' : '');
  var icon = el.querySelector('.row-icon'), name = el.querySelector('.name');
  icon.setAttribute('href', open);
  icon.setAttribute('aria-label', 'Open ' + e.name + ' directly');
  main.setAttribute('href', e.kind === 1 ? e.url + '?view=rich' : e.kind === 3 ? e.url + '.d/' : open);
  main.setAttribute('title', e.name);
  if (name) swapName(name, e.name);
}

// The name span's text becomes name: the old text lifts away and the
// new comes down into its place (it simply changes with reduced motion).
var NAME_SWAP_MS = 260;
function swapName(span, name) {
  if (reducedMotion.matches || !span.animate) {
    span.textContent = name;
    return;
  }
  var away = span.animate([
    { opacity: 1, transform: 'none' },
    { opacity: 0, transform: 'translateY(-0.4em)' }
  ], { duration: NAME_SWAP_MS, easing: 'cubic-bezier(.4,0,1,1)' });
  away.onfinish = away.oncancel = function () {
    span.textContent = name;
    span.animate([
      { opacity: 0, transform: 'translateY(0.4em)' },
      { opacity: 1, transform: 'none' }
    ], { duration: NAME_SWAP_MS, easing: LAND_EASE });
  };
}

// ===== New folder =====

var SWOOP_MS = 620, STRIP_POP_MS = 260;

// mkdir puts the items named into a new folder (mode.js's New folder).
// Nothing is asked first: the server names the folder for the selection
// (write_mkdir.go), its row springs into the list where its order puts
// it, and its name is edited there (renameInline), like any other
// item's. The chosen items swoop out of their rows into the new row's
// filmstrip, which the answer's previews fill as they land.
function mkdirItems(names) {
  if (!names.length) return Promise.resolve();
  return writePost({ op: 'mkdir', paths: names }).then(function (body) {
    quietly(function () { mkdired(names, body); });
  }, function (err) {
    names.forEach(function (n) { elementsFor(n).forEach(shake); });
    toast(refusalWords(err || {}), 'error');
  });
}

// The row of the item named gets its name in a text field where it
// shows, the way the info panel's Name does (info.js): Enter asks for
// the typed name (renameTo), Esc or walking away leaves it. Only
// a folder's row takes the field (nameable): a file's name is the rules'
// business, and the menu and the info panel already offer that. A new
// folder starts here, its row opening with the name the server chose.
function renameInline(name) {
  if (!nameable(name)) return Promise.resolve(null);
  var row = elementsFor(name)[0];
  if (!row) return Promise.resolve(null);
  return new Promise(function (resolve) {
    var nameEl = row.querySelector('.name');
    if (!nameEl || nameEl.querySelector('input')) { resolve(null); return; }
    var input = doc.createElement('input');
    input.type = 'text';
    input.className = 'name-edit';
    input.value = name;
    input.setAttribute('aria-label', 'New name');
    // The field stands where the name showed, and the name's own span
    // stays empty, so what paints the row later finds it there.
    nameEl.textContent = '';
    nameEl.appendChild(input);
    row.classList.add('renaming');
    var settled = false;
    function finish(to) {
      if (settled) return;
      settled = true;
      row.classList.remove('renaming');
      input.remove();
      nameEl.textContent = name;
      // The field is shut before the ask, so the row's own look is what
      // the answer paints over.
      resolve(to && to !== name ? renameTo(name, to) : null);
    }
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); finish(String(input.value).trim()); }
      else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(''); }
    });
    // Walking away asks for nothing, as the info panel's Name does.
    input.addEventListener('blur', function () { finish(''); });
    // The name sits inside the row's link: keep presses in the field
    // from following it.
    input.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); });
    ['pointerdown', 'mousedown'].forEach(function (type) {
      input.addEventListener(type, function (ev) { ev.stopPropagation(); });
    });
    if (input.focus) input.focus();
    // A folder's whole name is the name: nothing after a dot to leave out.
    if (input.setSelectionRange) input.setSelectionRange(0, String(name).length);
  });
}

// What the server said to the mkdir (body: {results, folder}). The ok
// items leave the lists and the folder joins them; the ones on screen
// swoop into the new row's filmstrip, which starts filling as they
// land. What failed shakes, with the reason.
function mkdired(names, body) {
  var results = Array.isArray(body.results) ? body.results : [];
  var folder = body.folder || null;
  var where = folder ? folder.name : 'the new folder';
  var moved = [], failed = [];
  results.forEach(function (r) { (r.ok ? moved : failed).push(r); });
  failed.forEach(function (r) { elementsFor(r.path).forEach(shake); });
  var words = [];
  if (moved.length === 1) words.push('Moved ' + moved[0].path + ' into ' + where);
  else if (moved.length) words.push('Moved ' + numFmt.format(moved.length) + ' items into ' + where);
  if (failed.length && names.length === 1) words.push("Couldn't move " + failed[0].path + ': ' + (failed[0].message || failed[0].error));
  else if (failed.length) words.push(numFmt.format(failed.length) + " couldn't be moved: " + itemWords(failed[0]));
  if (words.length) toast(words.join(' · '), failed.length && !moved.length ? 'error' : 'ok');
  if (!moved.length || !folder) return;
  // The copies first: they keep the places the rows and tiles had,
  // which the lists are about to close up.
  var lag = stagger();
  var ghosts = [];
  moved.forEach(function (r) {
    elementsFor(r.path).forEach(function (el) {
      var wait = lag(r.path);
      if (wait < 0) return;
      var g = ghostOf(el, 'swoop-ghost');
      ghosts.push({ el: g.el, rect: g.rect, lag: wait, at: ghosts.length });
    });
  });
  moved.forEach(function (r) {
    if (typeof modeForget === 'function') modeForget(r.path);
  });
  var e = folderEntry(folder);
  // The answer brings the folder's first pictures (its previews, in a
  // ?preview answer's shape): the strip they fill is where the items
  // land, and the entry keeps them until the page asks the folder.
  if (folder.previews && Array.isArray(folder.previews.items) && folder.previews.items.length) e.preview = folder.previews;
  mkdirInsert(e);
  dropEntries(moved.map(function (r) { return r.path; }));
  // The folder row springs in where they land, its strip made at once.
  var row = elementsFor(folder.name)[0];
  if (row && folderPreviews) folderPreviews.previewNow(row, e);
  var strip = row && row.querySelector('.row-strip');
  var chip = row && row.querySelector('.chip');
  ghosts.forEach(function (g) {
    if (reducedMotion.matches || !row) {
      playThenRemove(g.el, [{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, fill: 'forwards' });
      return;
    }
    // The items come together in the filmstrip: each flies to one of
    // its cells, or to the folder's chip while there's no strip yet.
    var cell = strip && strip.children.length ? strip.children[g.at % strip.children.length] : chip || row;
    var to = cell.getBoundingClientRect();
    var x0 = g.rect.left + g.rect.width / 2, y0 = g.rect.top + g.rect.height / 2;
    var tx = to.left + to.width / 2, ty = to.top + to.height / 2;
    playThenRemove(g.el, [
      { transform: 'translate(0px, 0px) scale(1)', opacity: 1, easing: 'cubic-bezier(.3,.4,.4,1)' },
      { transform: 'translate(' + Math.round((tx - x0) * 0.6) + 'px, ' + Math.round(Math.min(y0, ty) - 26 - y0) + 'px) scale(0.55)', opacity: 0.85, offset: 0.5, easing: 'cubic-bezier(.5,0,.7,.6)' },
      { transform: 'translate(' + Math.round(tx - x0) + 'px, ' + Math.round(ty - y0) + 'px) scale(0.2)', opacity: 0.4 }
    ], { duration: SWOOP_MS, delay: g.lag, fill: 'forwards' });
  });
  // The row is there to be named while they fly to it, so it springs in
  // at once and keeps its place.
  if (row && row.animate) {
    row.animate(reducedMotion.matches ? [{ opacity: 0 }, { opacity: 1 }] : [
      { transform: 'scale(0.9)', opacity: 0 },
      { transform: 'scale(1.05)', opacity: 1, offset: 0.6 },
      { transform: 'scale(1)', opacity: 1 }
    ], { duration: reducedMotion.matches ? FADE_MS : 380, easing: LAND_EASE });
  }
  // The strip's cells pop into place as the items land in them.
  if (strip && !reducedMotion.matches) {
    setTimeout(function () {
      Array.prototype.forEach.call(strip.children, function (img, i) {
        if (!img.animate) return;
        img.animate([
          { transform: 'scale(0.6)', opacity: 0.3 },
          { transform: 'none', opacity: 1 }
        ], { duration: STRIP_POP_MS, delay: i * 45, easing: LAND_EASE });
      });
    }, Math.round(SWOOP_MS * 0.75));
  }
  // The name is edited where the row stands.
  renameInline(folder.name);
}

// The server's folder.entry ([kind, url, name, icon, size, date]) as a
// list entry, so the row can be built and the filter finds it.
function folderEntry(folder) {
  var f = Array.isArray(folder.entry) ? folder.entry : [2, folder.name, folder.name, 'folder', 0, ''];
  return { kind: f[0], dir: true, url: f[1], name: f[2], icon: f[3], size: f[4], date: f[5], lower: f[2].toLowerCase(), pos: -1 };
}

// The new folder joins the list where its own order puts it: the list's
// folders come first, sorted by name when that's what the folder sorts
// by, and a new folder is the newest else.
function mkdirInsert(e) {
  var i = 0;
  if (CFG.sort === 'name') {
    while (i < listEntries.length && listEntries[i].dir &&
      listEntries[i].name.localeCompare(e.name, undefined, { numeric: true, sensitivity: 'base' }) <= 0) i++;
  }
  listEntries.splice(i, 0, e);
  if (entriesByName) entriesByName.set(e.name, e);
}

// ===== Keys and clicks =====
(function () {
  // The row, tile or slide target is in, when it's a tombstone's. A
  // slide is the slideshow's drawing of the same thing (slideshow.js),
  // inside its dialog rather than on the page.
  function tombedAt(target) {
    var el = target && target.closest ? target.closest('.row, .tile, .slide') : null;
    var it = el && (el._file || el._item);
    return it && el._tomb && tombstones.has(it.name) ? el : null;
  }

  // A tombstone doesn't open (no link, no slideshow): a click on it
  // takes the focus to its Undo, and Undo undoes.
  doc.addEventListener('click', function (e) {
    var el = tombedAt(e.target);
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    var undo = e.target.closest('.tomb-undo');
    if (undo && !undo.disabled) undoDelete(el._tombFor.id);
    else if (!undo) focusUndo(el);
  }, true);

  doc.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var el = tombedAt(e.target);
    if (!el || e.target.closest('.tomb-undo')) return;
    e.preventDefault();
    e.stopPropagation();
    focusUndo(el);
  }, true);

  // Ctrl/Cmd+Z, not while typing.
  doc.addEventListener('keydown', function (e) {
    if ((e.key !== 'z' && e.key !== 'Z') || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
    var el = e.target;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
    if (undoLatest()) e.preventDefault();
  });

  // A page loaded while deletes are queued shows their tombstones. Their
  // remaining was counted while the server drew the page, which is after
  // the page's load began (performance's time 0): counted from then, the
  // page's window ends no later than the server's, however late this
  // runs.
  // (Not quietly: mode.js hasn't run yet.)
  holdChecks(function () {
    ((CFG.write && CFG.write.pending) || []).forEach(function (p) {
      if (!p.state || p.state === 'pending') tombstone(p.name, p.id, p.remaining, false, 0);
    });
  });
})();
