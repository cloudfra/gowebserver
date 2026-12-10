// ===== The select mode =====
// A long press on a row or a tile (select.js), the toolbar's Select or
// the item menu's Select enters it; Done (the same toolbar button) or
// Escape leaves it. In it nothing opens: a tap or a click toggles the
// item, Ctrl/Cmd+click too, Shift+click selects the run from the item
// toggled last (in the page's order: the list, then the grid's videos,
// then its photos), and Space toggles the focused item.
//
// Each item shows a checkbox and its details line (details.js). The
// list's rows grow to make room for the line under the name
// (html.selecting in write.css), and list.js measures them again, as for
// the density, keeping its place. The grid's tiles can't move (grid.js
// lays them out), so they shrink a little where they are and the line is
// a band inside each tile's bottom.
//
// The selection is a Set of names: the virtualized list and grid drop
// and build rows as they scroll, and a row built again gets its checkbox
// and its line back (markBuilt, write.js, one lookup for each row
// added), from the Set and the facts details.js keeps, with no request.
// Facts are asked only for the items within MODE_NEAR_PX of the screen,
// once scrolling settles.

// Checkboxes on screen pop in MODE_STAGGER_MS apart (the first
// MODE_STAGGER_MAX; the rest with the last), and go out at half that.
var MODE_STAGGER_MS = 20, MODE_STAGGER_MAX = 30;
var MODE_POP_MS = 280, MODE_FADE_MS = 240, MODE_OUT_MS = 160, MODE_BOUNCE_MS = 260;
var MODE_SPRING = 'cubic-bezier(.34,1.56,.64,1)';
// How far past the screen the details line is asked for, and how long
// scrolling rests before it is.
var MODE_NEAR_PX = 300, MODE_SETTLE_MS = 150;

// The names selected.
var selected = new Set();
var modeOn = false;
// The name toggled last: where a Shift+click's run starts.
var modeLast = null;
// While the checkboxes go out, after leaving.
var modeOutTimer = 0;
var modeAskTimer = 0;
// The toolbar's Select (Done in the mode), when the folder is writable.
var modeButton = null;

function inMode() {
  return modeOn;
}

// The row or tile el's entry: a list entry or a grid item.
function modeEntry(el) {
  return el._file || el._item;
}

// The entry as detailsLine reads it: the grid's items say whether
// they're videos; a list row of a picture or a video is told so by its
// icon, as the list shows it (anything else is a file, or a song).
function modeLineEntry(e) {
  if (e.icon === 'image' || e.icon === 'video') return { name: e.name, size: e.size, video: e.icon === 'video' };
  return e;
}

function modeLineText(e) {
  return e.kind === 2 ? '' : detailsLine(modeLineEntry(e), detailsCached(e.name));
}

// The rows and tiles in the page now: only those near the screen.
function modeItems() {
  var out = [];
  if (fileList) {
    out = fileList.rows();
    var parked = fileList.parked();
    if (parked) out.push(parked);
  }
  return out.concat(tilesNow());
}

// Whether el is on the screen, or within margin px of it.
function modeNear(el, margin) {
  var r = el.getBoundingClientRect();
  return r.height > 0 && r.bottom > -margin && r.top < innerHeight + margin;
}

// Gives el (a row or a tile) its checkbox and details line, once, and
// shows its state.
function modeMark(el) {
  var e = modeEntry(el);
  if (!e) return;
  if (!el._selCheck || el._selCheck.parentNode !== el) {
    var check = doc.createElement('span');
    check.className = 'sel-check';
    check.setAttribute('role', 'checkbox');
    check.setAttribute('aria-label', e.name);
    check.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 12.5l3.8 3.8 7.2-8" pathLength="1" /></svg>';
    var line = doc.createElement('span');
    line.className = 'sel-line';
    el.insertBefore(check, el.firstChild);
    el.appendChild(line);
    el._selCheck = check;
    el._selLine = line;
  }
  modePaint(el, e);
}

function modePaint(el, e) {
  var on = selected.has(e.name);
  el.classList.toggle('selected', on);
  el._selCheck.setAttribute('aria-checked', on ? 'true' : 'false');
  var text = modeLineText(e);
  if (el._selLine.textContent !== text) el._selLine.textContent = text;
}

function modeUnmark(el) {
  if (el._selCheck) el._selCheck.remove();
  if (el._selLine) el._selLine.remove();
  el._selCheck = el._selLine = null;
  el.classList.remove('selected');
}

// A row or tile the list or the grid just built (write.js): marked as
// the rest are, and its facts asked for once scrolling settles.
function modeBuilt(el) {
  modeMark(el);
  if (modeOn) modeAskSoon();
}

// Asks for the facts of the items near the screen that aren't kept.
function modeAskNear() {
  modeAskTimer = 0;
  if (!modeOn) return;
  var names = [];
  modeItems().forEach(function (el) {
    var e = modeEntry(el);
    if (e.kind === 2 || detailsCached(e.name) || !modeNear(el, MODE_NEAR_PX)) return;
    names.push(e.name);
  });
  if (names.length) detailsWanted(names);
}

function modeAskSoon() {
  clearTimeout(modeAskTimer);
  modeAskTimer = setTimeout(modeAskNear, MODE_SETTLE_MS);
}

// The checkbox pops in and the line fades up, the i-th on the screen.
function modeIn(el, i) {
  var delay = Math.min(i, MODE_STAGGER_MAX) * MODE_STAGGER_MS;
  playMotion(el._selCheck, [
    { transform: 'scale(0)', opacity: 0 },
    { transform: 'scale(1.18)', opacity: 1, offset: 0.6 },
    { transform: 'scale(1)', opacity: 1 }
  ], { duration: MODE_POP_MS, delay: delay, easing: MODE_SPRING, fill: 'backwards' });
  playMotion(el._selLine, [
    { transform: 'translateY(6px)', opacity: 0 },
    { transform: 'none', opacity: 1 }
  ], { duration: MODE_FADE_MS, delay: delay + 60, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
}

// The way in, backwards. Returns the animations.
function modeOut(el, i) {
  var delay = Math.min(i, MODE_STAGGER_MAX) * MODE_STAGGER_MS / 2, out = [];
  var a = playMotion(el._selCheck, [
    { transform: 'scale(1)', opacity: 1 },
    { transform: 'scale(0)', opacity: 0 }
  ], { duration: MODE_OUT_MS, delay: delay, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' });
  var b = playMotion(el._selLine, [
    { transform: 'none', opacity: 1 },
    { transform: 'translateY(6px)', opacity: 0 }
  ], { duration: MODE_OUT_MS, delay: delay, easing: 'ease-in', fill: 'forwards' });
  if (a) out.push(a);
  if (b) out.push(b);
  return out;
}

// A toggle: the checkbox bounces (its mark draws itself, write.css).
function modeBounce(el) {
  if (!el._selCheck) return;
  playMotion(el._selCheck, [
    { transform: 'scale(1)' },
    { transform: 'scale(0.8)', offset: 0.3 },
    { transform: 'scale(1.14)', offset: 0.65 },
    { transform: 'scale(1)' }
  ], { duration: MODE_BOUNCE_MS, easing: 'ease-out' });
}

// Lets the grid stop a video tile's preview: the pointer has left it, as
// far as the grid knows (it hears nothing more in the mode).
function modeStopPreviews() {
  var media = $('media'), E = window.PointerEvent || window.Event;
  if (!media || !E) return;
  media.querySelectorAll('.tile.vid').forEach(function (a) {
    if (a._hovering || a._intent) a.dispatchEvent(new E('pointerout', { bubbles: true }));
  });
}

// Enters the mode, with the item named firstName selected when given.
function enterMode(firstName) {
  if (!CFG.write || CFG.write.readOnly) return;
  if (firstName != null && tombstones.has(firstName)) firstName = null;
  if (modeOn) {
    if (firstName != null && !selected.has(firstName)) toggle(firstName);
    return;
  }
  var leaving = !!modeOutTimer;
  clearTimeout(modeOutTimer);
  modeOutTimer = 0;
  closeItemMenu(false);
  closeSwipe(true);
  if (window.gowsHoverPanel) window.gowsHoverPanel.close();
  modeStopPreviews();
  modeOn = true;
  if (firstName != null) {
    selected.add(firstName);
    modeLast = firstName;
  }
  modeWatch = true;
  syncWatch();
  if (!leaving) {
    // Read before anything changes: what's at the top of the window.
    var at = fileList ? fileList.anchor() : null;
    root.classList.add('selecting');
    if (fileList) fileList.restyle(at);
  }
  var i = 0;
  modeItems().forEach(function (el) {
    if (el._selOut) {
      el._selOut.forEach(function (a) { a.cancel(); });
      el._selOut = null;
    }
    var had = !!el._selCheck;
    modeMark(el);
    if (!had && modeNear(el, 0)) modeIn(el, i++);
  });
  modeSyncButton();
  modeAskNear();
}

// Leaves the mode: the selection is let go, the checkboxes and lines go
// out (at once with reduced motion), then the rows shrink back.
function leaveMode() {
  if (!modeOn) return;
  modeOn = false;
  selected.clear();
  modeLast = null;
  clearTimeout(modeAskTimer);
  modeAskTimer = 0;
  modeSyncButton();
  var i = 0;
  modeItems().forEach(function (el) {
    if (!el._selCheck) return;
    modePaint(el, modeEntry(el));
    if (!modeNear(el, 0)) return;
    var out = modeOut(el, i);
    if (out.length) { el._selOut = out; i++; }
  });
  if (!i) { modeDone(); return; }
  modeOutTimer = setTimeout(modeDone, MODE_OUT_MS + Math.min(i, MODE_STAGGER_MAX) * MODE_STAGGER_MS / 2);
}

function modeDone() {
  modeOutTimer = 0;
  if (modeOn) return;
  modeWatch = false;
  syncWatch();
  var at = fileList ? fileList.anchor() : null;
  modeItems().forEach(function (el) {
    el._selOut = null;
    modeUnmark(el);
  });
  root.classList.remove('selecting');
  if (fileList) fileList.restyle(at);
}

// Toggles the item named; returns whether it's selected now. A
// tombstone's item can't be.
function toggle(name) {
  if (!modeOn || tombstones.has(name)) return false;
  var on = !selected.has(name);
  if (on) selected.add(name); else selected.delete(name);
  modeLast = name;
  elementsFor(name).forEach(function (el) {
    modeMark(el);
    modeBounce(el);
  });
  return on;
}

// Selects the items from the one named from to the one named to, as the
// page shows them now (the filter's), in its order: the list's, then
// the grid's videos, then its photos. Not those with a tombstone.
function selectRange(from, to) {
  if (!modeOn) return;
  var order = vis.files.concat(vis.videos, vis.photos), a = -1, b = -1, i;
  for (i = 0; i < order.length && (a < 0 || b < 0); i++) {
    if (order[i].name === from) a = i;
    if (order[i].name === to) b = i;
  }
  if (b < 0) return;
  if (a < 0) a = b;
  for (i = Math.min(a, b); i <= Math.max(a, b); i++) {
    if (!tombstones.has(order[i].name)) selected.add(order[i].name);
  }
  modeItems().forEach(function (el) {
    if (el._selCheck) modePaint(el, modeEntry(el));
  });
  var last = elementsFor(to);
  if (last.length) modeBounce(last[0]);
}

function modeSyncButton() {
  if (!modeButton) return;
  modeButton.querySelector('.sel-btn-label').textContent = modeOn ? 'Done' : 'Select';
  modeButton.title = modeOn ? 'Done selecting (Esc)' : 'Select items';
  modeButton.classList.toggle('on', modeOn);
}

(function () {
  var w = CFG.write;
  if (!w) return;
  var boxes = [$('files-body'), $('media')].filter(Boolean);

  // The toolbar's Select, before the theme switch; Done in the mode.
  var bar = $('toolbar');
  if (bar && !w.readOnly && boxes.length) {
    var b = doc.createElement('button');
    b.type = 'button';
    b.id = 'select';
    b.className = 'icon-btn sel-btn';
    b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4.5" />' +
      '<path d="M8.4 12.3l2.5 2.5 4.8-5.2" /></svg><span class="sel-btn-label"></span>';
    bar.insertBefore(b, $('theme') && $('theme').parentNode === bar ? $('theme') : null);
    b.addEventListener('click', function () {
      if (modeOn) leaveMode(); else enterMode();
    });
    modeButton = b;
    modeSyncButton();
  }

  // In the mode a click toggles, and nothing opens: not a link, not the
  // slideshow (a tile, or a section's Slideshow). Before the list's and
  // the grid's own listeners. A tombstone's clicks are its own.
  function onClick(e) {
    if (!modeOn) return;
    var el = itemElement(e.target);
    if (el && tombstones.has(itemName(el))) return;
    if (!el && !(e.target.closest && e.target.closest('[data-play]'))) return;
    e.preventDefault();
    e.stopPropagation();
    if (!el || pressSwallowed(el, e)) return;
    var name = itemName(el);
    if (e.shiftKey && modeLast !== null) selectRange(modeLast, name);
    else toggle(name);
  }

  function onKey(e) {
    if (!modeOn || (e.key !== ' ' && e.key !== 'Spacebar')) return;
    var el = itemElement(e.target);
    if (!el || tombstones.has(itemName(el))) return;
    e.preventDefault();
    e.stopPropagation();
    toggle(itemName(el));
  }

  // What hover panels and a video tile's preview start from, stopped in
  // the mode before they're heard.
  function hush(e) {
    if (modeOn) e.stopPropagation();
  }

  boxes.forEach(function (box) {
    box.addEventListener('click', onClick, true);
    box.addEventListener('keydown', onKey, true);
    box.addEventListener('pointerover', hush, true);
    box.addEventListener('focusin', hush, true);
  });

  // Escape closes a menu first, else leaves the mode.
  doc.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || !modeOn || e.defaultPrevented) return;
    e.preventDefault();
    if (itemMenu) { closeItemMenu(); return; }
    leaveMode();
  });

  // The facts came: the lines of their items in the page.
  doc.addEventListener('gows-details', function (e) {
    if (!modeWatch) return;
    var got = new Set(e.detail.names);
    modeItems().forEach(function (el) {
      var it = modeEntry(el);
      if (el._selLine && got.has(it.name)) modePaint(el, it);
    });
  });

  addEventListener('scroll', function () { if (modeOn) modeAskSoon(); }, { passive: true });
  addEventListener('resize', function () { if (modeOn) modeAskSoon(); }, { passive: true });
})();
