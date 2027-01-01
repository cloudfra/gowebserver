// ===== One item's actions: right-click, the menu key, swipes =====
// A right-click on a row or a tile, or the menu key (or Shift+F10) on a
// focused one, opens a small menu for that item; its "Move to trash"
// trashes at once (trashItems, write.js: the item leaves a tombstone to
// undo it). On touch, a finger swiping an item right slides it aside
// to show the same actions in line with it; swiping a photo or a video
// left shows its details (details.js) the same way; anything else
// rubber-bands back. The listeners are on the list's body and the grid,
// never on each row, so tens of thousands of entries cost nothing
// more. A long press (mouse or finger) on an item enters the select
// mode (mode.js) with it selected, as the menu's Select does. In a
// read-only folder the same gestures (but swipe left) shake the item
// and say why, and the browser's own menu shows.

// A swipe is a finger moving sideways: past SWIPE_SLOP px (and more
// than up or down) the item follows it; let go past SWIPE_X px it
// springs open, short of it back. SWIPE_Y px up or down is a scroll.
// What has nothing to show moves SWIPE_BAND px at most. The menu keeps
// MENU_EDGE px from the window's edges.
var SWIPE_X = 40, SWIPE_Y = 20, SWIPE_SLOP = 8, SWIPE_BAND = 12, MENU_EDGE = 8;
// How far the item opens when its panel isn't laid out to say: the
// actions SWIPE_ACTIONS_W px, the details SWIPE_DETAILS_SHARE of it.
var SWIPE_ACTIONS_W = 96, SWIPE_DETAILS_SHARE = 0.8;
// As long as the spring back (and the panel's fade) take in write.css.
var SWIPE_SPRING_MS = 320;
// A click this soon after a swipe is the swipe's own: it doesn't open
// the item.
var SWIPE_CLICK_MS = 600;
// The details kept, by name.
var SWIPE_DETAILS_KEEP = 200;
// The menu pops (MENU_POP_MS) out of the pointer and goes quickly.
var MENU_POP_MS = 180, MENU_OUT_MS = 110;
// The menu key's own contextmenu event, which some browsers send after
// it, comes within this many ms.
var KEY_MENU_MS = 1000;
// A long press: held LONG_PRESS_MS, moving less than LONG_PRESS_SLOP px
// (more is a scroll, or a swipe).
var LONG_PRESS_MS = 500, LONG_PRESS_SLOP = 10;
// The row or tile a long press went off on: the click its release ends
// in is the press's, not the item's. Until that click, the next press or
// key, or PRESS_CLICK_MS after the pointer lifts (a finger's press the
// browser took over ends in no click at all).
var pressed = null;
var PRESS_CLICK_MS = 400;

// Whether click e on el is the one a long press ends in; it's swallowed.
// It may land on another item than the press's: entering the select mode
// grows the rows, so another can be under the finger by the time it
// lifts.
function pressSwallowed(el, e) {
  if (!pressed) return false;
  pressed = null;
  e.preventDefault();
  e.stopPropagation();
  return true;
}

// The open menu: {el, from, name}, from the row or tile it's for.
var itemMenu = null;

// The row or tile event target is in, if it's an item's.
function itemElement(target) {
  var el = target && target.closest ? target.closest('.row, .tile') : null;
  return el && (el._file || el._item) ? el : null;
}

function itemName(el) {
  return (el._file || el._item).name;
}

// Whether el stands in for a file still going up (upload.js): the folder
// doesn't have it, so nothing can be done with it yet.
function itemWaiting(el) {
  return !!(el._file || el._item).up;
}

// What a gesture on el does: opens its menu at (x, y), or, in a
// read-only folder, shakes it and says why. A tombstone has no menu, and
// neither has a file still going up (upload.js), which the folder doesn't
// have yet. Whether the browser's own menu is to be kept away.
function itemGesture(el, x, y) {
  if (tombstones.has(itemName(el)) || itemWaiting(el)) return true;
  if (CFG.write.readOnly) {
    refuseWrite(el);
    return false;
  }
  openItemMenu(el, itemName(el), x, y);
  return true;
}

// Shakes el and says why its folder can't be written to.
function refuseWrite(el) {
  shake(el);
  toast(refusalWords({ error: 'read-only', reason: CFG.write.readOnly }), 'info');
}

// What can be done to the item named name, as the menu and a swipe
// right show it: [{icon, label (the menu's), short (in line), run}].
// run is called from within the tap, which iOS needs to ask leave for
// shake to undo (trashItems).
function itemActions(name) {
  var ops = (CFG.write && CFG.write.ops) || {}, out = [];
  if (ops.delete) out.push({ icon: 'ui-trash', label: 'Move to trash', short: 'Trash', run: function () { trashItems([name]); } });
  // Rename only where a rule covers the file (write.js), so the menu
  // never offers a rename the server would refuse. It isn't a deletion:
  // it wears the accent, not the danger (write.css).
  if (renameable([name]).length) out.push({ icon: 'ui-rename', label: 'Rename', short: 'Rename', ren: true, run: function () { renameItems([name]); } });
  else if (nameable(name)) out.push({
    // A folder's name is no rule's, but it can be typed: the field
    // opens in its row, where it stands (write.js's renameInline).
    icon: 'ui-rename', label: 'Rename', short: 'Rename', ren: true, run: function () { renameInline(name); }
  });
  return out;
}

// The element that takes the focus for el: a row's link, or the tile.
function focusTarget(el, name) {
  if (!el || !el.isConnected) el = elementsFor(name)[0];
  return el ? el.querySelector('.row-main') || el : null;
}

// Plays keyframes on el, unless motion is to be reduced. Returns the
// animation, or null.
function playMotion(el, keyframes, opts) {
  if (reducedMotion.matches || !el.animate) return null;
  return el.animate(keyframes, opts);
}

// Plays keyframes on el, then removes the elements in els (at once
// with reduced motion).
function playAway(el, keyframes, ms, els) {
  function gone() { els.forEach(function (e) { e.remove(); }); }
  var a = playMotion(el, keyframes, { duration: ms, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' });
  if (a) a.onfinish = a.oncancel = gone; else gone();
}

// Opens the menu for the item named name at (x, y) (client
// coordinates), from the element el (row or tile).
function openItemMenu(el, name, x, y) {
  closeItemMenu(false);
  if (window.gowsHoverPanel) window.gowsHoverPanel.close();
  var menu = doc.createElement('div');
  menu.className = 'item-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', name);
  var actions = itemActions(name);
  // A grid tile's Picture in picture: lifted where it is (grid.js), as
  // its P key does. Not in the select mode, where nothing opens.
  var it = el && el._item;
  if (it && grid && grid.lift && !inMode()) actions.push({ icon: 'ui-pip', label: 'Picture in picture', plain: true, run: function () { grid.lift(it); } });
  // Select: the select mode (mode.js), with this item in it.
  if (!inMode() && writeAnyOn()) actions.push({ icon: 'ui-select', label: 'Select', plain: true, run: function () { enterMode(name); } });
  menu.innerHTML = actions.map(function (a) {
    return '<button type="button" class="item-menu-item' + (a.plain ? ' plain' : '') + (a.ren ? ' ren' : '') + '" role="menuitem" tabindex="-1">' +
      svgUse(a.icon) + '<span>' + escapeHTML(a.label) + '</span></button>';
  }).join('');
  doc.body.appendChild(menu);
  // Below and right of the pointer, or above or left of it where
  // there's no room, and inside the window anyway.
  var r = menu.getBoundingClientRect(), w = r.width, h = r.height;
  var left = x, top = y;
  if (left + w > innerWidth - MENU_EDGE) left = x - w;
  if (top + h > innerHeight - MENU_EDGE) top = y - h;
  left = Math.max(MENU_EDGE, Math.min(left, innerWidth - w - MENU_EDGE));
  top = Math.max(MENU_EDGE, Math.min(top, innerHeight - h - MENU_EDGE));
  menu.style.left = Math.round(left) + 'px';
  menu.style.top = Math.round(top) + 'px';
  menu.style.transformOrigin = Math.round(x - left) + 'px ' + Math.round(y - top) + 'px';
  itemMenu = { el: menu, from: el, name: name };

  var items = Array.prototype.slice.call(menu.querySelectorAll('[role=menuitem]'));
  items.forEach(function (it, i) {
    it.addEventListener('click', function () {
      closeItemMenu(true);
      actions[i].run();
    });
  });
  menu.addEventListener('keydown', function (e) {
    var i = items.indexOf(doc.activeElement), n = null;
    switch (e.key) {
      case 'ArrowDown': n = items[(i + 1) % items.length]; break;
      case 'ArrowUp': n = items[(i - 1 + items.length) % items.length]; break;
      case 'Home': n = items[0]; break;
      case 'End': n = items[items.length - 1]; break;
      case 'Enter':
      case ' ':
        if (i >= 0) items[i].click();
        break;
      case 'Escape':
      case 'Tab':
        closeItemMenu(true);
        break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (n) n.focus();
  });
  items[0].focus({ preventScroll: true });

  playMotion(menu, [
    { transform: 'scale(0.6)', opacity: 0 },
    { transform: 'scale(1.04)', opacity: 1, offset: 0.6 },
    { transform: 'scale(1)', opacity: 1 }
  ], { duration: MENU_POP_MS, easing: 'cubic-bezier(.2,.7,.3,1)' });
  items.forEach(function (it, i) {
    playMotion(it, [
      { transform: 'translateX(-8px)', opacity: 0 },
      { transform: 'none', opacity: 1 }
    ], { duration: 200, delay: 40 + i * 35, easing: 'cubic-bezier(.34,1.56,.64,1)', fill: 'backwards' });
  });
}

// Closes the menu. back (true when left out): the focus goes back to
// the row or tile it's for.
function closeItemMenu(back) {
  if (!itemMenu) return;
  var m = itemMenu;
  itemMenu = null;
  m.el.classList.add('closing');
  m.el.removeAttribute('role');
  if (back !== false) {
    var to = focusTarget(m.from, m.name);
    if (to) to.focus({ preventScroll: true });
  }
  playAway(m.el, [
    { transform: 'scale(1)', opacity: 1 },
    { transform: 'scale(0.92)', opacity: 0 }
  ], MENU_OUT_MS, [m.el]);
}

// ===== Swipes: an item's actions or details, in line =====
// The open item: {el, name, kind ('actions' or 'details'), panel, w},
// w how far it's slid to show the panel (0 when motion is reduced: the
// panel fades in over the item instead). The panel is a child of the
// row or tile, so the list and the grid lay out nothing new; the item's
// children slide along it with a transform (--swipe-x, write.css). A
// row built again while one is open simply loses it.
var swipeOpen = null;
// name -> {promise, lines}: the details asked for, lines once they came.
var swipeDetails = new Map();

// Slides el's children x px along (right when positive).
function swipeShift(el, x) {
  el.style.setProperty('--swipe-x', Math.round(x) + 'px');
}

// Lets go of el: its panel (when given) leaves, and el, unless it's open
// again meanwhile, is as it was.
function swipeRelease(el, panel) {
  clearTimeout(el._swipeTimer);
  el._swipeTimer = 0;
  if (panel) panel.remove();
  if (swipeOpen && swipeOpen.el === el) return;
  el.classList.remove('swiping', 'swipe-drag', 'swipe-still');
  el.style.removeProperty('--swipe-x');
}

// Springs el back into its place, then lets go of it.
function swipeBack(el, panel) {
  el.classList.remove('swipe-drag');
  if (!el.classList.contains('swipe-still') && !reducedMotion.matches) swipeShift(el, 0);
  clearTimeout(el._swipeTimer);
  el._swipeTimer = setTimeout(function () { swipeRelease(el, panel); }, SWIPE_SPRING_MS);
}

// The details of the photo or video entry (named name), from its ?info:
// asked once, kept; asked again later when they couldn't be had.
function swipeDetailsFor(entry, name) {
  var kept = swipeDetails.get(name);
  if (kept) return kept.promise;
  if (swipeDetails.size >= SWIPE_DETAILS_KEEP) swipeDetails.delete(swipeDetails.keys().next().value);
  kept = { promise: null, lines: null };
  var asked = typeof fetch === 'function' ? fetch(entry.url + '?info').then(function (r) {
    if (!r.ok) throw new Error('status ' + r.status);
    return r.json();
  }) : Promise.reject(new Error('no fetch'));
  kept.promise = asked.then(function (info) {
    kept.lines = detailsFromInfo(info, entry);
    return kept.lines;
  }, function () {
    if (swipeDetails.get(name) === kept) swipeDetails.delete(name);
    return detailsFromInfo(null, entry);
  });
  swipeDetails.set(name, kept);
  return kept.promise;
}

function swipeLines(panel, lines) {
  panel.removeAttribute('aria-busy');
  panel.innerHTML = '<ul class="swipe-lines">' + lines.map(function (l) {
    return '<li>' + escapeHTML(l) + '</li>';
  }).join('') + '</ul>';
}

// Puts the panel of kind on el (named name), not yet open, and makes it
// the open one (closing any other). Returns how far el slides to show it.
function swipeMount(el, name, kind) {
  closeSwipe();
  closeItemMenu(false);
  if (window.gowsHoverPanel) window.gowsHoverPanel.close();
  // A panel still going from this item goes at once.
  if (el._swipeTimer) swipeRelease(el, el.querySelector('.swipe-panel.closing'));
  var panel = doc.createElement('div');
  panel.className = 'swipe-panel swipe-' + kind;
  panel.setAttribute('aria-label', name);
  var entry = el._item || el._file;
  if (kind === 'actions') {
    var actions = itemActions(name);
    panel.setAttribute('role', 'group');
    panel.innerHTML = actions.map(function (a) {
      return '<button type="button" class="swipe-action' + (a.ren ? ' ren' : '') + '">' + svgUse(a.icon) + '<span>' + escapeHTML(a.short) + '</span></button>';
    }).join('');
    panel.querySelectorAll('button').forEach(function (b, i) {
      b.addEventListener('click', function () {
        // A swipe that began on it isn't a tap on it.
        if (el._swipeClickUntil > performance.now()) return;
        // Back in its place at once, so that what falls is the item.
        closeSwipe(true);
        actions[i].run();
      });
    });
  } else {
    var kept = swipeDetails.get(name);
    if (kept && kept.lines) swipeLines(panel, kept.lines);
    else {
      panel.setAttribute('aria-busy', 'true');
      panel.innerHTML = '<span class="swipe-spin" aria-hidden="true"></span>';
      swipeDetailsFor(entry, name).then(function (lines) {
        if (swipeOpen && swipeOpen.panel === panel) swipeLines(panel, lines);
      });
    }
  }
  // What's tapped in the panel is the panel's: it doesn't open the item.
  // With reduced motion the details cover the item: a tap on them is a
  // tap on the open item, and closes it (not the click a swipe ends in).
  panel.addEventListener('click', function (e) {
    e.preventDefault();
    e.stopPropagation();
    if (kind === 'details' && el.classList.contains('swipe-still') && swipeOpen && swipeOpen.panel === panel &&
      !(el._swipeClickUntil > performance.now())) closeSwipe();
  });
  var still = reducedMotion.matches;
  el.classList.add('swiping');
  el.classList.toggle('swipe-still', still);
  el.appendChild(panel);
  var w = still ? 0 : panel.offsetWidth ||
    (kind === 'actions' ? SWIPE_ACTIONS_W : Math.round(el.offsetWidth * SWIPE_DETAILS_SHARE) || SWIPE_ACTIONS_W);
  swipeOpen = { el: el, name: name, kind: kind, panel: panel, w: kind === 'actions' ? w : -w };
  return swipeOpen.w;
}

// Opens the panel of kind ('actions' or 'details') on el, the row or
// tile of the item named name: el slides aside to show it.
function openSwipe(el, name, kind) {
  if (!(swipeOpen && swipeOpen.el === el && swipeOpen.kind === kind)) swipeMount(el, name, kind);
  el.classList.remove('swipe-drag');
  if (swipeOpen.w) swipeShift(el, swipeOpen.w);
}

// Closes the open panel: the item springs back (at once when instant).
function closeSwipe(instant) {
  if (!swipeOpen) return;
  var s = swipeOpen;
  swipeOpen = null;
  s.panel.classList.add('closing');
  if (instant || !s.el.isConnected) swipeRelease(s.el, s.panel);
  else swipeBack(s.el, s.panel);
}

(function () {
  var w = CFG.write;
  if (!w) return;
  // The element the menu key opened a menu on last, and when: its own
  // contextmenu event, which some browsers send after the key, is let be.
  var keyed = null;
  // The finger on an item: {el, name, x, y, id, base, dir, mode, w}:
  // base how far el was slid when it came down (it was open), dir the
  // way it went (0 until it's a swipe), mode what the swipe does
  // ('actions', 'details', 'back' to close it, or 'band'), w how far
  // the open panel slides it.
  var finger = null;
  // The pointer held on an item: {el, x, y, id, type, timer}, until it
  // goes off (a long press), moves or lifts.
  var held = null;

  function onContextMenu(e) {
    var el = itemElement(e.target);
    if (!el) return;
    // A finger held on an item: the browser's own long-press menu. The
    // press is the select mode's, not the item's menu.
    if ((held && held.el === el && held.type !== 'mouse') || pressed) {
      if (held) pressFire();
      if (!CFG.write.readOnly) e.preventDefault();
      return;
    }
    if (!w.ops || !w.ops.delete) return;
    if (keyed && keyed.el === el && performance.now() - keyed.at < KEY_MENU_MS) {
      keyed = null;
      if (itemMenu) e.preventDefault();
      return;
    }
    if (itemGesture(el, e.clientX, e.clientY)) e.preventDefault();
  }

  function onKey(e) {
    if (!w.ops || !w.ops.delete) return;
    if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
    var el = itemElement(e.target);
    if (!el) return;
    keyed = { el: el, at: performance.now() };
    var r = el.getBoundingClientRect();
    if (itemGesture(el, r.left, r.bottom)) e.preventDefault();
  }

  // ===== The long press =====
  function pressStart(e) {
    pressEnd();
    pressed = null;
    if (e.isPrimary === false || (e.pointerType === 'mouse' && e.button !== 0)) return;
    var el = itemElement(e.target);
    if (!el || tombstones.has(itemName(el)) || itemWaiting(el) || (e.target.closest && e.target.closest('.swipe-panel'))) return;
    // No select mode with no operation on: a long press is the browser's.
    if (!writeAnyOn()) return;
    held = { el: el, x: e.clientX, y: e.clientY, id: e.pointerId, type: e.pointerType, timer: setTimeout(pressFire, LONG_PRESS_MS) };
    // The pointer may leave the list or the grid while it's held (a
    // mouse dragged out): the document hears it, only while it's held.
    doc.addEventListener('pointermove', pressMove);
    doc.addEventListener('pointerup', pressLift);
    doc.addEventListener('pointercancel', pressLift);
  }

  function pressMove(e) {
    if (held && e.pointerId === held.id && Math.hypot(e.clientX - held.x, e.clientY - held.y) >= LONG_PRESS_SLOP) pressEnd();
  }

  function pressLift(e) {
    if (held && e.pointerId === held.id) pressEnd();
  }

  function pressEnd() {
    if (!held) return;
    clearTimeout(held.timer);
    held = null;
    pressUnlisten();
  }

  function pressUnlisten() {
    doc.removeEventListener('pointermove', pressMove);
    doc.removeEventListener('pointerup', pressLift);
    doc.removeEventListener('pointercancel', pressLift);
  }

  // The pointer lifted (or the browser took it), wherever it was: a
  // press that went off keeps its click only a moment.
  function pressLetGo() {
    var p = pressed;
    if (p) setTimeout(function () { if (pressed === p) pressed = null; }, PRESS_CLICK_MS);
  }
  doc.addEventListener('pointerup', pressLetGo);
  doc.addEventListener('pointercancel', pressLetGo);

  // The press went off: the select mode, with the item in it (or, in a
  // read-only folder, a shake). Not a swipe, and not a click.
  function pressFire() {
    var p = held;
    held = null;
    if (!p) return;
    clearTimeout(p.timer);
    pressUnlisten();
    if (!p.el.isConnected) return;
    pressed = p.el;
    finger = null;
    if (CFG.write.readOnly) { refuseWrite(p.el); return; }
    if (navigator.vibrate && p.type !== 'mouse') {
      try { navigator.vibrate(10); } catch (err) { }
    }
    var name = itemName(p.el);
    if (!inMode()) enterMode(name);
    else if (!selected.has(name)) toggle(name);
  }

  function onDown(e) {
    pressStart(e);
    finger = null;
    // In the select mode a finger taps to select: nothing slides.
    if (e.pointerType !== 'touch' || e.isPrimary === false || inMode()) return;
    // On the open panel too: it's the item's (with reduced motion it
    // covers it).
    var el = itemElement(e.target);
    if (!el) return;
    // A new touch: the click the last swipe may have ended in is past.
    el._swipeClickUntil = 0;
    if (tombstones.has(itemName(el)) || itemWaiting(el)) return;
    var open = swipeOpen && swipeOpen.el === el;
    finger = {
      el: el, name: itemName(el), x: e.clientX, y: e.clientY, id: e.pointerId,
      base: open ? swipeOpen.w : 0, dir: 0, mode: '', w: 0
    };
  }

  // The finger's swipe has begun, going dir: what it does.
  function begin(f) {
    var el = f.el, still = reducedMotion.matches;
    if (swipeOpen && swipeOpen.el === el) {
      f.mode = (f.dir > 0) === (swipeOpen.kind === 'actions') ? swipeOpen.kind : 'back';
      f.w = swipeOpen.w;
    } else if (f.dir > 0) {
      f.mode = !CFG.write.readOnly && itemActions(f.name).length ? 'actions' : 'band';
    } else {
      // Photos and videos (the grid's tiles) have details to show.
      f.mode = el._item ? 'details' : 'band';
      if (f.mode === 'details') swipeDetailsFor(el._item, f.name);
    }
    if (f.mode === 'band') closeSwipe();
    if (still) return;
    if ((f.mode === 'actions' || f.mode === 'details') && !f.w) f.w = swipeMount(el, f.name, f.mode);
    clearTimeout(el._swipeTimer);
    el._swipeTimer = 0;
    el.classList.add('swiping', 'swipe-drag');
  }

  // Where el is with the finger dx px along: with it, held back past
  // the open panel; between open and closed for the open one; a few px
  // at most for what has nothing to show.
  function place(f, dx) {
    var x = f.base + dx;
    if (f.mode === 'band') return (dx < 0 ? -1 : 1) * SWIPE_BAND * (1 - Math.exp(-Math.abs(dx) / (SWIPE_BAND * 4)));
    var lo = Math.min(0, f.w), hi = Math.max(0, f.w);
    if (x < lo) x = f.w < 0 ? lo + (x - lo) / 3 : lo;
    if (x > hi) x = f.w > 0 ? hi + (x - hi) / 3 : hi;
    return x;
  }

  function onMove(e) {
    var f = finger;
    if (!f || e.pointerId !== f.id) return;
    var dx = e.clientX - f.x, dy = e.clientY - f.y;
    if (!f.dir) {
      if (Math.abs(dy) >= SWIPE_Y && Math.abs(dy) > Math.abs(dx)) { finger = null; return; }
      if (Math.abs(dx) < SWIPE_SLOP || Math.abs(dx) <= Math.abs(dy)) return;
      f.dir = dx > 0 ? 1 : -1;
      begin(f);
    }
    if (!f.el.classList.contains('swipe-still') && !reducedMotion.matches) swipeShift(f.el, place(f, dx));
  }

  function onUp(e) {
    pressEnd();
    var f = finger;
    finger = null;
    if (!f || e.pointerType !== 'touch') return;
    var dx = e.clientX - f.x, dy = e.clientY - f.y;
    if (!f.dir) {
      // A tap: the click it ends in decides (closing an open item).
      if (Math.abs(dx) < SWIPE_SLOP || Math.abs(dx) <= Math.abs(dy) || Math.abs(dy) >= SWIPE_Y) return;
      f.dir = dx > 0 ? 1 : -1;
      begin(f);
    }
    // The click a swipe may end in isn't the item's.
    f.el._swipeClickUntil = performance.now() + SWIPE_CLICK_MS;
    var far = Math.abs(dx) > SWIPE_X && Math.abs(dy) < SWIPE_Y;
    var mine = swipeOpen && swipeOpen.el === f.el;
    if (f.mode === 'band') {
      swipeBack(f.el, null);
      if (far && f.dir > 0 && CFG.write.readOnly) refuseWrite(f.el);
    } else if (f.mode === 'back') {
      if (far) closeSwipe();
      else openSwipe(f.el, f.name, swipeOpen.kind);
    } else if (far || (f.base && mine)) {
      openSwipe(f.el, f.name, f.mode);
    } else if (mine) {
      closeSwipe();
    } else {
      swipeBack(f.el, null);
    }
  }

  // The finger's gone elsewhere (the page scrolls): a swipe begun
  // springs back to where it was.
  function onCancel() {
    pressEnd();
    var f = finger;
    finger = null;
    if (!f || !f.dir) return;
    if (f.base && swipeOpen && swipeOpen.el === f.el) openSwipe(f.el, f.name, swipeOpen.kind);
    else if (swipeOpen && swipeOpen.el === f.el) closeSwipe();
    else swipeBack(f.el, null);
  }

  [$('files-body'), $('media')].forEach(function (box) {
    if (!box) return;
    box.addEventListener('contextmenu', onContextMenu);
    box.addEventListener('keydown', onKey);
    box.addEventListener('pointerdown', onDown);
    box.addEventListener('pointermove', onMove);
    box.addEventListener('pointerup', onUp);
    box.addEventListener('pointercancel', onCancel);
  });

  // A swipe never opens the item, nor presses a button on its panel;
  // a tap on an open item closes it.
  doc.addEventListener('click', function (e) {
    var t = e.target;
    var el = itemElement(t);
    if (!el || pressSwallowed(el, e)) return;
    var swiped = el._swipeClickUntil > performance.now();
    var open = !(t.closest && t.closest('.swipe-panel')) && swipeOpen && swipeOpen.el === el;
    if (!open && !swiped) return;
    el._swipeClickUntil = 0;
    e.preventDefault();
    e.stopPropagation();
    if (open) closeSwipe();
  }, true);

  doc.addEventListener('keydown', function (e) {
    // A key's click (Enter) is never a long press's. A modifier held
    // through the press isn't a key's.
    if (!/^(Shift|Control|Alt|Meta)$/.test(e.key)) pressed = null;
    if (e.key === 'Escape' && swipeOpen) {
      closeSwipe();
      e.preventDefault();
    }
  });

  // A press anywhere else, or the page scrolling away under it, closes
  // the menu and the open item.
  doc.addEventListener('pointerdown', function (e) {
    if (itemMenu && !itemMenu.el.contains(e.target)) closeItemMenu(false);
    if (swipeOpen && !swipeOpen.el.contains(e.target)) closeSwipe();
  }, true);
  function away() {
    pressEnd();
    closeItemMenu(false);
    if (finger && finger.dir) onCancel();
    finger = null;
    closeSwipe();
  }
  addEventListener('scroll', away, { passive: true });
  addEventListener('resize', away);
})();
