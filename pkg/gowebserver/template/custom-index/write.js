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
// The fall, the flight back up, the tombstone sinking away and
// crumbling, and the fades that stand for them with reduced motion.
var FALL_MS = 900, FLY_BACK_MS = 640, SINK_MS = 260, CRUMBLE_MS = 520, FADE_MS = 180;
// A landing with a bounce.
var LAND_EASE = 'cubic-bezier(.34,1.56,.64,1)';
// A shake: two jolts of the device over SHAKE_G m/s² (gravity left out)
// within SHAKE_WINDOW_MS; then it's let be for SHAKE_QUIET_MS.
var SHAKE_G = 2.5 * 9.81, SHAKE_WINDOW_MS = 800, SHAKE_QUIET_MS = 1000;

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
// the old one's place with a bounce. It's a live region from the start,
// so that a screen reader reads the first one too.
var toastEl = doc.createElement('div');
toastEl.className = 'toast';
toastEl.setAttribute('role', 'status');
toastEl.setAttribute('aria-live', 'polite');
doc.body.appendChild(toastEl);
var toastTimer = 0;
toastEl.addEventListener('click', hideToast);

function hideToast() {
  clearTimeout(toastTimer);
  toastEl.classList.remove('show');
}

// kind is 'ok', 'error' or 'info'.
function toast(text, kind) {
  clearTimeout(toastTimer);
  var again = toastEl.classList.contains('show');
  toastEl.textContent = text;
  toastEl.dataset.kind = kind || 'info';
  restartClass(toastEl, 'bump', again);
  toastEl.classList.add('show');
  toastTimer = setTimeout(hideToast, TOAST_MS);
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
// the copy only fades.
function fall(name) {
  elementsFor(name).forEach(function (el) {
    var g = ghostOf(el, 'fall-ghost'), r = g.rect;
    if (reducedMotion.matches) {
      playThenRemove(g.el, [{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, fill: 'forwards' });
      return;
    }
    var deg = tilt(r), drift = Math.round(deg * 3);
    if (g.el.animate) {
      g.el.animate([{ opacity: 1 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }], { duration: FALL_MS, fill: 'forwards' });
    }
    playThenRemove(g.el, [
      { transform: 'translate(0px, 0px) rotate(0deg) scale(1)', easing: 'cubic-bezier(.2,.7,.3,1)' },
      { transform: 'translate(' + Math.round(drift / 4) + 'px, -14px) rotate(' + Math.round(deg * 3) / 10 + 'deg) scale(1.03)', offset: 0.2, easing: 'cubic-bezier(.55,0,1,.45)' },
      { transform: 'translate(' + drift + 'px, ' + dropTo(r) + 'px) rotate(' + deg + 'deg) scale(1.03)' }
    ], { duration: FALL_MS, fill: 'forwards' });
  });
}

// The item el comes back into its place: a copy of it flies up from
// below the window and lands there with a bounce, el showing as it
// lands. With reduced motion the copy fades in where it is.
function flyBack(el) {
  var g = ghostOf(el, 'fly-back'), r = g.rect;
  el.classList.add('landing');
  var a = !g.el.animate ? null : reducedMotion.matches ?
    g.el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: FADE_MS }) :
    g.el.animate([
      { transform: 'translate(0px, ' + dropTo(r) + 'px) rotate(' + (-tilt(r) / 2) + 'deg)' },
      { transform: 'translate(0px, 0px) rotate(0deg)' }
    ], { duration: FLY_BACK_MS, easing: LAND_EASE });
  function landed() {
    g.el.remove();
    el.classList.remove('landing');
  }
  if (a) a.onfinish = a.oncancel = landed; else landed();
}

// A tombstone sinks away (fades, with reduced motion), and goes.
function sinkAway(tomb) {
  tomb.classList.add('sinking');
  playThenRemove(tomb, reducedMotion.matches ? [{ opacity: 1 }, { opacity: 0 }] : [
    { transform: 'translateY(0px)', opacity: 1 },
    { transform: 'translateY(14px)', opacity: 0 }
  ], { duration: reducedMotion.matches ? FADE_MS : SINK_MS, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' });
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

// Moves the entries named to the trash. Those the server queued fall
// out of their places and leave a tombstone to undo them; those it
// trashed at once (no undo window) fall and the rest closes up; those
// it refused shake, and a toast says why. A name already on its way (a
// delete asked and not answered, or a tombstone) is left out, so that a
// second tap doesn't play its fall again.
var deleting = new Set();
function trashItems(names) {
  // iOS asks for motion (shake to undo) only from within a tap.
  askMotion();
  names = names.filter(function (n) { return !deleting.has(n) && !tombstones.has(n); });
  if (!names.length) return Promise.resolve();
  names.forEach(function (n) { deleting.add(n); });
  function answered() { names.forEach(function (n) { deleting.delete(n); }); }
  // The server's remaining is counted from when it got the request, which
  // is after this: counted from here, the page's window ends no later
  // than the server's, however slow the answer.
  var sent = performance.now();
  return writeRequest('delete', names).then(function (body) {
    answered();
    var queued = [], gone = [], failed = [];
    (Array.isArray(body.results) ? body.results : []).forEach(function (r) {
      (!r.ok ? failed : r.id ? queued : gone).push(r);
    });
    failed.forEach(function (r) { elementsFor(r.path).forEach(shake); });
    var words = [];
    if (gone.length === 1) words.push('Moved ' + gone[0].path + ' to the trash');
    else if (gone.length) words.push('Moved ' + numFmt.format(gone.length) + ' items to the trash');
    if (failed.length === 1) words.push("Couldn't move " + failed[0].path + ': ' + (failed[0].message || failed[0].error));
    else if (failed.length) words.push(numFmt.format(failed.length) + " items couldn't be moved");
    if (words.length) toast(words.join('. '), failed.length ? 'error' : 'ok');
    queued.forEach(function (r) {
      fall(r.path);
      tombstone(r.path, r.id, r.remaining, true, sent);
    });
    if (queued.length) focusUndo(queued[0].path);
    if (gone.length) {
      var paths = gone.map(function (r) { return r.path; });
      paths.forEach(fall);
      closeUp(paths);
    }
  }, function (err) {
    answered();
    names.forEach(function (n) { elementsFor(n).forEach(shake); });
    toast(refusalWords(err || {}), 'error');
  });
}

// ===== Tombstones =====
// A queued delete's item keeps its place in the list and the grid (so
// their layout doesn't change), covered by a tombstone: a headstone,
// the name struck through, a ring running down the undo window, and
// Undo. The list and the grid build and drop their rows as they
// scroll, so the tombstones are kept here by name and put back on any
// row or tile built for one (watchBuilt).

// name -> {id, deadline, due, locked, undoing, probing, backoff, els,
// lockTimer, secTimer}: deadline is when the server commits it
// (performance.now() time; never later than the server's), due when the
// page asks what became of it, probing while the page looks whether an
// item the server forgot is still there, backoff how long it waits after
// a look that couldn't tell, els the rows and tiles it's drawn on.
var tombstones = new Map();
// id -> name, of each tombstone.
var tombIds = new Map();

// Puts a tombstone on the item named, for the queued delete id that the
// server commits remaining ms after since (a performance.now() time from
// before the server counted: when the request was sent, or 0, the start
// of the page's load, for a page the server drew). rise: it rises into
// place (else it's just there, as on a page reloaded). One already past
// its window is drawn locked.
function tombstone(name, id, remaining, rise, since) {
  var had = tombstones.get(name);
  if (had) {
    clearTimeout(had.lockTimer);
    clearTimeout(had.secTimer);
    if (tombIds.get(had.id) === name) tombIds.delete(had.id);
  }
  var now = performance.now(), deadline = (+since || 0) + Math.max(0, +remaining || 0), left = deadline - now;
  var t = { id: id, deadline: deadline, due: Math.max(now, deadline + STATUS_LAG_MS), locked: left <= UNDO_MARGIN_MS, undoing: false, probing: false, els: had ? had.els : [] };
  tombstones.set(name, t);
  tombIds.set(id, name);
  // A tombstone's item can't be selected (mode.js, when the page has it).
  if (typeof modeForget === 'function') modeForget(name);
  syncWatch();
  elementsFor(name).forEach(function (el) { drawTomb(el, name, t, rise); });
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
    ], { duration: reducedMotion.matches ? FADE_MS : 420, delay: reducedMotion.matches ? 0 : 140, easing: LAND_EASE, fill: 'backwards' });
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
  marks(t).forEach(function (el) { paintTime(el._tomb, t); });
}

// Forgets the tombstone of the item named (what it's drawn on is the
// caller's).
function forget(name) {
  var t = tombstones.get(name);
  if (!t) return null;
  clearTimeout(t.lockTimer);
  clearTimeout(t.secTimer);
  tombstones.delete(name);
  if (tombIds.get(t.id) === name) tombIds.delete(t.id);
  scheduleCheck();
  syncShake();
  syncWatch();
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
  setTimeout(function () { closeUp([name]); }, els.length ? (reducedMotion.matches ? FADE_MS : CRUMBLE_MS) : 0);
}

// The delete didn't happen: the item flies back into its place and the
// tombstone sinks away. opts: focus, the item gets the focus; shake, it
// shakes as it lands (it failed).
function bringBack(name, opts) {
  var t = forget(name);
  if (!t) return;
  marks(t).forEach(function (el) {
    flyBack(el);
    var tomb = el._tomb;
    el._tomb = el._tombFor = null;
    el.classList.remove('tombed');
    sinkAway(tomb);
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
function stillThere(name) {
  return fetch(entryURL(name), { method: 'HEAD', credentials: 'same-origin', cache: 'no-store' }).then(function (res) {
    if (res.status === 404 || res.status === 410) return false;
    return res.ok ? true : null;
  }, function () { return null; });
}

// The server doesn't know the delete of the item named (it restarted, or
// forgot it after a while): it may have been committed (a graceful stop
// commits what's queued) or dropped (a crash). Whether the item is still
// there says which. Until that's known, Undo is off; when it can't be
// told, the next poll asks again. undo: the person asked for it back.
// Resolves to whether it came back.
function settleUnknown(name, undo) {
  var t = tombstones.get(name);
  if (!t || t.probing) return Promise.resolve(false);
  t.probing = true;
  lock(t);
  return stillThere(name).then(function (there) {
    if (tombstones.get(name) !== t) return false;
    t.probing = false;
    if (there === true) {
      bringBack(name, { focus: undo });
      if (!undo) toast('The delete was canceled', 'info');
      return true;
    }
    if (there === false) {
      bury(name);
      toast(undo ? 'Already in the trash' : 'Moved to the trash', undo ? 'info' : 'ok');
      return false;
    }
    // Asked again later each time it can't be told; locked meanwhile.
    t.backoff = backoffAfter(t.backoff);
    t.due = Math.max(t.due, performance.now() + t.backoff);
    scheduleCheck();
    return false;
  });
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
  var name = nameOf(id), t = name === null ? null : tombstones.get(name);
  if (!t || lockedNow(t) || t.undoing) return Promise.resolve(false);
  t.undoing = true;
  return writePost({ op: 'undo', ids: [id] }).then(function (body) {
    var r = (Array.isArray(body.results) && body.results[0]) || {};
    if (tombstones.get(name) !== t) return false;
    t.undoing = false;
    if (r.state === 'canceled') {
      bringBack(name, { focus: true });
      return true;
    }
    if (r.state === 'unknown') return settleUnknown(name, true);
    if (r.state === 'committed') {
      bury(name);
      toast('Already in the trash', 'info');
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
  }, function (err) {
    if (tombstones.get(name) === t) {
      t.undoing = false;
      // Its status may have come due while the undo was out.
      scheduleCheck();
    }
    toast(refusalWords(err || {}), 'error');
    return false;
  });
}

// Undoes the delete with the latest deadline that can still be undone
// (Ctrl/Cmd+Z, a shake). Returns its promise, or null when there's none.
function undoLatest() {
  var best = null;
  tombstones.forEach(function (t) {
    if (!lockedNow(t) && !t.undoing && (!best || t.deadline >= best.deadline)) best = t;
  });
  return best ? undoDelete(best.id) : null;
}

// ===== What became of a delete =====
// STATUS_LAG_MS after a delete's time the page asks GET ./?write&ids=,
// one request for every tombstone due by then, and again each POLL_MS
// while any is still pending (its commit running). A request that fails
// is asked again later each time (checkBackoff ms), the tombstones
// locked meanwhile, until one is answered.
var checkTimer = 0, checking = false, checkBackoff = 0;

function scheduleCheck() {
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
    if (t.undoing || t.probing || t.due > now) return;
    ids.push(t.id);
    // Asked again in a while unless the answer settles it.
    t.due = now + POLL_MS;
  });
  if (!ids.length) { scheduleCheck(); return; }
  checking = true;
  writeAnswer(fetch('./?write&ids=' + ids.map(encodeURIComponent).join(','), { credentials: 'same-origin' })).then(function (body) {
    checking = false;
    checkBackoff = 0;
    (Array.isArray(body.results) ? body.results : []).forEach(function (r) {
      var name = r && r.state !== 'pending' ? nameOf(r.id) : null;
      var t = name === null ? null : tombstones.get(name);
      if (t && !t.undoing && !t.probing) ended(name, r);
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

// ===== Keys and clicks =====
(function () {
  // The row or tile target is in, when it's a tombstone's.
  function tombedAt(target) {
    var el = target && target.closest ? target.closest('.row, .tile') : null;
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
  ((CFG.write && CFG.write.pending) || []).forEach(function (p) {
    if (!p.state || p.state === 'pending') tombstone(p.name, p.id, p.remaining, false, 0);
  });
})();
