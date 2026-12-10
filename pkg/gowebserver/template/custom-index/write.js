// ===== Writing: moving to the trash =====
// What the page may change in this folder (CFG.write, see write.go) is
// asked of the server as POST ./?write, the folder's own URL. A trashed
// item flies into a small trash can in the corner of the window, and
// the list closes up behind it; what the server refused shakes.

// How long the trash animation of an item takes (.trash-out in the
// stylesheet), and the can's whole life (.trash-can), in ms. An item
// whose animationend never comes (its row left the page) is let go at
// TRASH_OUT_MS plus a little.
var TRASH_OUT_MS = 420, TRASH_CAN_MS = 1000;
// The red ring of an item the server refused stays this long.
var SHAKE_RING_MS = 2000;
var TOAST_MS = 4000;

// Posts {op, paths} to the folder. Resolves to the server's answer
// ({results: [...]}) or rejects with {status, error, reason}: status 0
// and error "network" when the server couldn't be reached.
function writeRequest(op, paths) {
  return fetch('./?write', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ op: op, paths: paths })
  }).then(function (res) {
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

// ===== The trash animation =====
// Each item squashes, hops and is tossed, shrinking, into a can that
// pops up in the window's corner; the can's lid flips open as they arrive and
// shuts, and the can sinks away. Then the entries go and the list and
// the grid close up with a spring. With reduced motion the items only
// fade, quickly, and nothing moves.
function animateTrash(names) {
  var els = [];
  names.forEach(function (n) { els = els.concat(elementsFor(n)); });
  if (!els.length) { dropEntries(names); return Promise.resolve(); }
  var still = reducedMotion.matches;
  var can = still ? null : trashCan();
  var target = can && can.getBoundingClientRect();
  return Promise.all(els.map(function (el) {
    if (target) aim(el, target);
    return playOut(el, still ? 'trash-fade' : 'trash-out');
  })).then(function () {
    var before = still ? null : places();
    settle();
    dropEntries(names);
    if (before) closeGap(before);
  });
}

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

// Points el's flight (--tx, --ty) at the middle of box.
function aim(el, box) {
  var r = el.getBoundingClientRect();
  el.style.setProperty('--tx', Math.round(box.left + box.width / 2 - (r.left + r.width / 2)) + 'px');
  el.style.setProperty('--ty', Math.round(box.top + box.height / 2 - (r.top + r.height / 2)) + 'px');
}

// Gives el the class whose animation takes it away; resolves when that
// animation ends, or a little after it should have.
function playOut(el, cls) {
  return new Promise(function (resolve) {
    var timer = 0;
    function done(e) {
      if (e && e.target !== el) return; // an icon's own animation inside
      clearTimeout(timer);
      el.removeEventListener('animationend', done);
      resolve();
    }
    el.addEventListener('animationend', done);
    timer = setTimeout(done, TRASH_OUT_MS + 200);
    el.classList.add(cls);
  });
}

// The can in the corner, for one trashing: it goes once its animation
// is over.
function trashCan() {
  var can = doc.createElement('div');
  can.className = 'trash-can';
  can.setAttribute('aria-hidden', 'true');
  can.innerHTML = svgUse('ui-trash');
  doc.body.appendChild(can);
  setTimeout(function () { can.remove(); }, TRASH_CAN_MS + 50);
  return can;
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

// ===== Trashing =====
var READ_ONLY_WORDS = {
  archive: 'Read-only: this folder is inside an archive',
  git: 'Read-only: this folder is inside a git repository',
  proxy: 'Read-only: this folder is a proxied site',
  unsupported: "Read-only: this folder's path can't be used for deleting"
};

// The words for a request the server refused as a whole (err, from
// writeRequest).
function refusalWords(err) {
  if (err.error === 'network') return "Couldn't reach the server";
  if (err.error === 'read-only') return READ_ONLY_WORDS[err.reason] || 'Read-only: nothing here can be deleted';
  if (err.error === 'disabled') return 'Deleting is turned off on this server';
  return "Couldn't delete: the server refused (" + (err.error || err.status) + ')';
}

// Moves the entries named to the trash: the ones that went fly into
// the can, the ones that didn't shake, and a toast says what happened.
function trashItems(names) {
  return writeRequest('delete', names).then(function (body) {
    var ok = [], failed = [];
    (body.results || []).forEach(function (r) { (r.ok ? ok : failed).push(r); });
    failed.forEach(function (r) { elementsFor(r.path).forEach(shake); });
    var words = [];
    if (ok.length === 1) words.push('Moved ' + ok[0].path + ' to the trash');
    else if (ok.length) words.push('Moved ' + numFmt.format(ok.length) + ' items to the trash');
    if (failed.length === 1) words.push("Couldn't move " + failed[0].path + ': ' + (failed[0].message || failed[0].error));
    else if (failed.length) words.push(numFmt.format(failed.length) + " items couldn't be moved");
    if (words.length) toast(words.join('. '), failed.length ? 'error' : 'ok');
    if (ok.length) return animateTrash(ok.map(function (r) { return r.path; }));
  }, function (err) {
    names.forEach(function (n) { elementsFor(n).forEach(shake); });
    toast(refusalWords(err || {}), 'error');
  });
}
