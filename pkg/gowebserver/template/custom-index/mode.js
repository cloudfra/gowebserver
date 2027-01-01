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
//
// The title bar holds the selection's actions: in the mode the page's
// title gives way to the count ("3 selected"), Select all, Clear, Trash
// and Done. There are two bars, the same: one over the page title in the
// header, and one in the toolbar title's place, which shows once the
// title has traveled into the toolbar (page-theme.js's title-docked;
// write.css shows the one the title would be in). Every change to the
// selection is told as gows-selection on the document, {count}; the
// bars' counts follow it.

// Checkboxes on screen pop in MODE_STAGGER_MS apart (the first
// MODE_STAGGER_MAX; the rest with the last), and go out at half that.
var MODE_STAGGER_MS = 20, MODE_STAGGER_MAX = 30;
var MODE_POP_MS = 280, MODE_FADE_MS = 240, MODE_OUT_MS = 160, MODE_BOUNCE_MS = 260;
var MODE_SPRING = 'cubic-bezier(.34,1.56,.64,1)';
// How far past the screen the details line is asked for, and how long
// scrolling rests before it is.
var MODE_NEAR_PX = 300, MODE_SETTLE_MS = 150;
// The bar's actions spring in MODE_BAR_STAGGER_MS apart, after the
// count; the count rolls MODE_ROLL_MS when it changes.
var MODE_BAR_STAGGER_MS = 40, MODE_BAR_POP_MS = 360, MODE_ROLL_MS = 220;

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
// The action bars: [{el, count, acts: {all, clear, trash, done}}], the
// header's first.
var modeBars = [];
// The count the bars show (-1: none yet, as the mode begins), and the
// bars' way out, after leaving.
var modeShown = -1, modeBarTimer = 0;
// The bar button focused last (its data-act), while the focus is in a
// bar, and the frame that checks it follows the bar shown.
var modeBarAct = null, modeFollowFrame = 0;
// What the bars' buttons do, by data-act. Trash moves the selection to
// the trash (write.js's trashItems): what the server queues leaves the
// selection as its tombstone comes; what it refuses stays, and shakes.
// The mode stays. Rename gives the selection the names its items'
// metadata makes (write.js's renameItems): what it renames stays
// selected, under its new name. New folder puts the selection in a
// folder the server names (write.js's mkdirItems): its row springs in
// with the name field open, and what moved leaves the selection with
// its old rows.
var modeActions = {
  all: function () { selectAll(); },
  clear: function () { clearSelection(); },
  trash: function () { if (selected.size) trashItems(Array.from(selected)); },
  rename: function () { if (selected.size) renameItems(Array.from(selected)); },
  mkdir: function () { if (selected.size) mkdirItems(Array.from(selected)); },
  done: function () { leaveMode(); }
};
// While above 0, a change to the selection is told once, at the end
// (modeQuietly).
var modeHush = 0, modeHushed = false;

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
  // A file still going up (upload.js) isn't in the folder: nothing to
  // select, and no facts to show.
  if (!e || e.up) return;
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
  if (!CFG.write || CFG.write.readOnly || !writeAnyOn()) return;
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
    // Read before anything changes: what's at the top of the window, and
    // what stays where it is.
    var at = fileList ? fileList.anchor() : null, keep = modeKeeper(firstName, at);
    root.classList.add('selecting');
    if (fileList) fileList.restyle(at);
    modeKeep(keep);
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
  modeShown = -1;
  modeBarIn();
  modeChanged();
  // Select's hidden in the mode (the bar has Done): its focus goes there.
  var shown = modeBarShown();
  if (modeButton && doc.activeElement === modeButton && shown && shown.acts.done) shown.acts.done.focus();
  modeAskNear();
}

// Leaves the mode: the selection is let go, the checkboxes and lines go
// out (at once with reduced motion), then the rows shrink back.
function leaveMode() {
  if (!modeOn) return;
  modeOn = false;
  selected.clear();
  modeLast = null;
  modeBarAct = null;
  clearTimeout(modeAskTimer);
  modeAskTimer = 0;
  var focused = modeBars.some(function (bar) { return bar.el.contains(doc.activeElement); });
  modeBarOut();
  if (focused && modeButton) modeButton.focus();
  modeChanged();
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
  var at = fileList ? fileList.anchor() : null, keep = modeKeeper(null, at);
  modeItems().forEach(function (el) {
    el._selOut = null;
    modeUnmark(el);
  });
  root.classList.remove('selecting');
  if (fileList) fileList.restyle(at);
  modeKeep(keep);
}

// The rows growing (or shrinking back) move what's below them. What
// stays where it is on the screen: the item named (the one pressed),
// when it's there, else, when the top of the window isn't in the list
// (at, fileList.anchor()'s, keeps that), the first tile on it. Returns
// {name, tile, top}, or null.
function modeKeeper(name, at) {
  var on = function (el) { return modeNear(el, 0); };
  var el = name != null ? elementsFor(name).filter(on)[0] : null;
  if (!el && (at === null || at === undefined)) el = tilesNow().filter(on)[0];
  return el ? { name: modeEntry(el).name, tile: !el._file, top: el.getBoundingClientRect().top } : null;
}

// Scrolls the window so that what modeKeeper read is where it was.
function modeKeep(k) {
  if (!k) return;
  var el = elementsFor(k.name).filter(function (e) { return !e._file === k.tile; })[0];
  if (!el) return;
  var dy = el.getBoundingClientRect().top - k.top;
  if (Math.abs(dy) >= 1) scrollTo(scrollX, scrollY + dy);
}

// Toggles the item named; returns whether it's selected now. A tombstone's
// item can't be, nor a file still going up (upload.js), which the folder
// doesn't have yet.
function toggle(name) {
  var e = typeof entryNamed === 'function' ? entryNamed(name) : null;
  if (!modeOn || tombstones.has(name) || (e && e.up)) return false;
  var on = !selected.has(name);
  if (on) selected.add(name); else selected.delete(name);
  modeLast = name;
  elementsFor(name).forEach(function (el) {
    modeMark(el);
    modeBounce(el);
  });
  modeChanged();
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
    if (!tombstones.has(order[i].name) && !order[i].up) selected.add(order[i].name);
  }
  modeRepaint();
  var last = elementsFor(to);
  if (last.length) modeBounce(last[0]);
  modeChanged();
}

// The items in the page show the selection.
function modeRepaint() {
  modeItems().forEach(function (el) {
    if (el._selCheck) modePaint(el, modeEntry(el));
  });
}

// Tells the page the selection changed.
function modeChanged() {
  if (modeHush) { modeHushed = true; return; }
  doc.dispatchEvent(new CustomEvent('gows-selection', { detail: { count: selected.size } }));
}

// Selects every item the page shows now, as filtered: the list's and
// the grid's, the rows and tiles not built included (the filter's lists,
// not the DOM). Not those with a tombstone.
function selectAll() {
  if (!modeOn) return;
  [vis.files, vis.videos, vis.photos].forEach(function (list) {
    for (var i = 0; i < list.length; i++) {
      if (!tombstones.has(list[i].name) && !list[i].up) selected.add(list[i].name);
    }
  });
  modeRepaint();
  modeChanged();
}

// Empties the selection; the mode stays.
function clearSelection() {
  if (!modeOn) return;
  selected.clear();
  modeLast = null;
  modeRepaint();
  modeChanged();
}

// Runs fn, telling the selection's changes in it once, at the end (a
// Trash of thousands drops them one by one). Returns what fn does.
function modeQuietly(fn) {
  modeHush++;
  try {
    return fn();
  } finally {
    if (--modeHush === 0 && modeHushed) {
      modeHushed = false;
      modeChanged();
    }
  }
}

// The item named has a tombstone now (write.js): it can't stay selected.
function modeForget(name) {
  if (!modeOn || !selected.delete(name)) return;
  if (modeLast === name) modeLast = null;
  elementsFor(name).forEach(function (el) {
    if (el._selCheck) modePaint(el, modeEntry(el));
  });
  modeChanged();
}

// A renamed item keeps its place in the selection, under its new name,
// so the count and a Trash or a second Rename after it are about the
// same items. The row and tile are the ones write.js patched, so their
// check and its facts are made up again where they are.
function modeRenamed(from, to) {
  if (!modeOn || !selected.has(from)) return;
  selected.delete(from);
  selected.add(to);
  if (modeLast === from) modeLast = to;
  modeRepaint();
  modeChanged();
}

// ===== The action bar =====

var MODE_BAR_ACTS = [
  { act: 'all', label: 'Select all', svg: '<rect x="7.5" y="7.5" width="13" height="13" rx="3.5" /><path d="M4 15.5V7a3.5 3.5 0 013.5-3.5H16" /><path d="M10.6 14.1l2.2 2.2 4.2-4.6" />' },
  { act: 'clear', label: 'Clear', svg: '<circle cx="12" cy="12" r="8.5" /><path d="M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6" />' },
  { act: 'trash', label: 'Trash', svg: '<use href="#ui-trash" />', op: 'delete' },
  { act: 'rename', label: 'Rename', svg: '<use href="#ui-rename" />', op: 'rename' },
  { act: 'mkdir', label: 'New folder', svg: '<use href="#ui-mkdir" />', op: 'mkdir' },
  { act: 'done', label: 'Done', svg: '<path d="M5.5 12.5l4.2 4.2 8.8-9.4" />' }
];

// A bar (where: 'hero' or 'toolbar'), with the actions ops allows.
function modeBarMake(where, ops) {
  var el = doc.createElement('div');
  el.className = 'sel-bar sel-bar-' + where;
  el.setAttribute('role', 'toolbar');
  el.setAttribute('aria-label', 'Selection');
  // Only fixed markup here: the count is set as text (modeBarSync).
  el.innerHTML = '<span class="sel-count" aria-live="polite"></span>' + MODE_BAR_ACTS.filter(function (a) {
    return !a.op || (ops && ops[a.op]);
  }).map(function (a) {
    return '<button type="button" class="icon-btn sel-btn sel-act' + (a.act === 'done' ? ' on' : '') + (a.act === 'trash' ? ' sel-trash' : '') +
      '" data-act="' + a.act + '"><svg viewBox="0 0 24 24" aria-hidden="true">' + a.svg + '</svg><span class="sel-btn-label">' + a.label + '</span></button>';
  }).join('');
  var bar = { el: el, count: el.querySelector('.sel-count'), acts: {} };
  el.querySelectorAll('[data-act]').forEach(function (b) { bar.acts[b.getAttribute('data-act')] = b; });
  el.addEventListener('focusin', function (e) {
    var b = e.target.closest && e.target.closest('[data-act]');
    modeBarAct = b ? b.getAttribute('data-act') : null;
  });
  el.addEventListener('focusout', function (e) {
    var to = e.relatedTarget;
    if (to && !modeBars.some(function (bar) { return bar.el.contains(to); })) modeBarAct = null;
  });
  el.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-act]');
    if (!b) return;
    if (b.getAttribute('aria-disabled') === 'true') { e.preventDefault(); return; }
    var run = modeActions[b.getAttribute('data-act')];
    if (run) run();
  });
  return bar;
}

function modeAble(b, on, title) {
  if (!b) return;
  b.setAttribute('aria-disabled', on ? 'false' : 'true');
  b.title = title;
}

// The bars show the count n (rolling to it, when it changed in the mode)
// and what can be done with n items.
function modeBarSync(n) {
  var text = n.toLocaleString() + ' selected', roll = modeShown >= 0 && n !== modeShown;
  // Of what's selected, what a rename rule covers (write.js): a folder
  // or a file no rule names would only be refused.
  var renames = renameable(Array.from(selected)).length;
  modeBars.forEach(function (bar) {
    bar.count.textContent = text;
    if (roll) {
      playMotion(bar.count, [
        { transform: 'translateY(' + (n > modeShown ? '' : '-') + '0.45em)', opacity: 0 },
        { transform: 'none', opacity: 1 }
      ], { duration: MODE_ROLL_MS, easing: MODE_SPRING });
    }
    modeAble(bar.acts.all, true, 'Select all shown');
    modeAble(bar.acts.clear, n > 0, n ? 'Clear the selection' : 'Nothing selected');
    modeAble(bar.acts.trash, n > 0, n ? 'Move ' + plural(n, 'item', 'items') + ' to the trash' : 'Select items to move them to the trash');
    modeAble(bar.acts.rename, renames > 0, renames ?
      'Rename ' + plural(renames, 'item', 'items') + ' to what their own details say' :
      'Nothing selected has a name its details give it');
    modeAble(bar.acts.mkdir, n > 0, n ?
      'Move ' + plural(n, 'item', 'items') + ' into a new folder' : 'Select items to put in a new folder');
    modeAble(bar.acts.done, true, 'Done selecting (Esc)');
  });
  modeShown = n;
}

// The bar on screen: the toolbar's once the title has traveled there.
function modeBarShown() {
  var tb = $('toolbar');
  return modeBars[tb && tb.classList.contains('title-docked') && modeBars.length > 1 ? 1 : 0] || null;
}

// Entering: the title gives way (write.css), the count fades up and the
// actions spring in beside it, one after another.
function modeBarIn() {
  if (!modeBars.length) return;
  clearTimeout(modeBarTimer);
  modeBarTimer = 0;
  root.classList.remove('sel-bar-out');
  root.classList.add('sel-actions');
  modeBars.forEach(function (bar) {
    modeBarCancel(bar);
    playMotion(bar.count, [
      { transform: 'translateY(0.3em)', opacity: 0 },
      { transform: 'none', opacity: 1 }
    ], { duration: MODE_FADE_MS, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
    bar.el.querySelectorAll('[data-act]').forEach(function (b, i) {
      playMotion(b, [
        { transform: 'scale(0.6)', opacity: 0 },
        { transform: 'scale(1.06)', opacity: 1, offset: 0.6 },
        { transform: 'scale(1)', opacity: 1 }
      ], { duration: MODE_BAR_POP_MS, delay: (i + 1) * MODE_BAR_STAGGER_MS, easing: MODE_SPRING, fill: 'backwards' });
    });
  });
}

// The way out of the bar's elements, called off.
function modeBarCancel(bar) {
  if (bar.out) bar.out.forEach(function (a) { a.cancel(); });
  bar.out = null;
}

// Leaving: the bar fades out (at once with reduced motion), then the
// title is back alone.
function modeBarOut() {
  if (!modeBars.length) return;
  root.classList.remove('sel-actions');
  if (reducedMotion.matches) return;
  root.classList.add('sel-bar-out');
  modeBars.forEach(function (bar) {
    bar.out = [bar.count].concat(Array.prototype.slice.call(bar.el.querySelectorAll('[data-act]'))).map(function (el) {
      return playMotion(el, [{ opacity: 1 }, { opacity: 0, transform: 'scale(0.92)' }], { duration: MODE_OUT_MS, easing: 'ease-in', fill: 'forwards' });
    }).filter(Boolean);
  });
  modeBarTimer = setTimeout(function () {
    modeBarTimer = 0;
    root.classList.remove('sel-bar-out');
    modeBars.forEach(modeBarCancel);
  }, MODE_OUT_MS);
}

// The title docked or undocked (page-theme.js, on a scroll's frame or a
// resize): the focus on a button of the bar that's gone goes to the
// same button of the one shown. Hiding the one it was on may already
// have dropped it, so the button is the one focused last in a bar.
function modeFocusFollow() {
  modeFollowFrame = 0;
  if (!modeOn || !modeBarAct) return;
  var shown = modeBarShown(), a = doc.activeElement;
  if (!shown || (a && shown.el.contains(a))) return;
  var elsewhere = !a || a === doc.body || a === root || modeBars.some(function (bar) { return bar.el.contains(a); });
  var to = shown.acts[modeBarAct];
  if (elsewhere && to) to.focus();
}

function modeFollowSoon() {
  if (modeOn && modeBarAct && !modeFollowFrame) modeFollowFrame = requestAnimationFrame(modeFocusFollow);
}

(function () {
  var w = CFG.write;
  // Nothing to select for with no operation on (nor the server's
  // ?details to ask).
  if (!w || !writeAnyOn()) return;
  var boxes = [$('files-body'), $('media')].filter(Boolean);

  // The toolbar's Select, before the theme switch.
  var bar = $('toolbar');
  if (bar && !w.readOnly && boxes.length) {
    var b = doc.createElement('button');
    b.type = 'button';
    b.id = 'select';
    b.className = 'icon-btn sel-btn';
    b.title = 'Select items';
    b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4.5" />' +
      '<path d="M8.4 12.3l2.5 2.5 4.8-5.2" /></svg><span class="sel-btn-label">Select</span>';
    bar.insertBefore(b, $('theme') && $('theme').parentNode === bar ? $('theme') : null);
    // Hidden in the mode: the bar has Done.
    b.addEventListener('click', function () { enterMode(); });
    modeButton = b;
  
    // The action bars: after the page title, and after the toolbar's.
    [['hero', $('title')], ['toolbar', $('tb-title')]].forEach(function (p) {
      if (!p[1] || !p[1].parentNode) return;
      var made = modeBarMake(p[0], w.ops);
      p[1].parentNode.insertBefore(made.el, p[1].nextSibling);
      modeBars.push(made);
    });
    modeBarSync(0);
  }

  // In the mode a click toggles, and nothing opens: not a link, not the
  // slideshow (a tile, or a section's Slideshow). Before the list's and
  // the grid's own listeners. A tombstone's clicks are its own.
  function onClick(e) {
    if (!modeOn) return;
    if (e.target.tagName === 'INPUT') return; // an inline name field (write.js)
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
    if (e.target.tagName === 'INPUT') return; // typing a name (write.js)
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

  // The bars' counts follow the selection (not on the way out: the bar
  // fades with what it had).
  doc.addEventListener('gows-selection', function (e) {
    if (modeOn) modeBarSync(e.detail.count);
  });

  addEventListener('scroll', function () { if (modeOn) { modeAskSoon(); modeFollowSoon(); } }, { passive: true });
  addEventListener('resize', function () { if (modeOn) { modeAskSoon(); modeFollowSoon(); } }, { passive: true });
})();
