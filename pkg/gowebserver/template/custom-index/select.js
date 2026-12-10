// ===== One item's menu: right-click, a sideways swipe, the menu key =====
// A right-click on a row or a tile, a finger swiping one sideways, or
// the menu key (or Shift+F10) on a focused one opens a small menu for
// that item; its "Move to trash" asks in a sheet at the bottom of the
// window, then trashes (trashItems, write.js). The listeners are on the
// list's body and the grid, never on each row, so tens of thousands of
// entries cost nothing more. In a read-only folder the same gestures
// shake the item and say why, and the browser's own menu shows.

// A swipe is a finger moving more than SWIPE_X px sideways and less
// than SWIPE_Y px up or down (more is a scroll); the row or
// tile slides SWIPE_NUDGE px along and springs back. The menu keeps MENU_EDGE px
// from the window's edges.
var SWIPE_X = 40, SWIPE_Y = 20, SWIPE_NUDGE = 24, MENU_EDGE = 8;
// The menu pops (MENU_POP_MS) out of the pointer and goes quickly; the
// sheet bounces up (SHEET_IN_MS) and drops away (SHEET_OUT_MS).
var MENU_POP_MS = 180, MENU_OUT_MS = 110, SHEET_IN_MS = 440, SHEET_OUT_MS = 200;
// The menu key's own contextmenu event, which some browsers send after
// it, comes within this many ms.
var KEY_MENU_MS = 1000;

// The open menu: {el, from, name}, from the row or tile it's for.
var itemMenu = null;
// The open sheet's way to close: finish(ok).
var trashSheet = null;
// The names of the items being trashed: the focus is back on one's row
// until it's gone, and an Enter pressed again (as on the sheet's
// button) must not open it.
var trashing = new Set();

// The row or tile event target is in, if it's an item's.
function itemElement(target) {
  var el = target && target.closest ? target.closest('.row, .tile') : null;
  return el && (el._file || el._item) ? el : null;
}

function itemName(el) {
  return (el._file || el._item).name;
}

// What a gesture on el does: opens its menu at (x, y), or, in a
// read-only folder, shakes it and says why. Whether the menu opened.
function itemGesture(el, x, y) {
  var reason = CFG.write.readOnly;
  if (reason) {
    shake(el);
    toast(refusalWords({ error: 'read-only', reason: reason }), 'info');
    return false;
  }
  openItemMenu(el, itemName(el), x, y);
  return true;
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
  if (trashSheet) return;
  if (window.gowsHoverPanel) window.gowsHoverPanel.close();
  var menu = doc.createElement('div');
  menu.className = 'item-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', name);
  menu.innerHTML = '<button type="button" class="item-menu-item" role="menuitem" tabindex="-1">' +
    svgUse('ui-trash') + '<span>Move to trash</span></button>';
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
  items[0].addEventListener('click', function () {
    closeItemMenu(true);
    confirmTrash(name).then(function (ok) {
      if (!ok) return;
      trashing.add(name);
      // Done or not, it's no longer on its way.
      var done = function () { trashing.delete(name); };
      trashItems([name]).then(done, done);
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

// The item's icon, or its thumbnail when its tile has one, for the sheet.
function sheetIcon(name) {
  var el = elementsFor(name)[0], icon = 'unknown';
  if (el && el._item) {
    var img = el.querySelector('img'), src = img && (img.currentSrc || img.getAttribute('src'));
    if (src) return '<img class="sheet-thumb" alt="" src="' + escapeHTML(src) + '">';
    icon = el._item.video ? 'video' : 'image';
  } else if (el) {
    icon = el._file.icon;
  }
  return '<span class="chip icon-' + escapeHTML(icon) + '">' + svgUse('icon-' + escapeHTML(icon)) + '</span>';
}

// Asks "Move NAME to the trash?"; resolves true on Trash, false on
// Cancel/Escape/click outside.
function confirmTrash(name) {
  if (trashSheet) trashSheet(false);
  return new Promise(function (resolve) {
    var back = doc.activeElement;
    var scrim = doc.createElement('div');
    scrim.className = 'sheet-scrim';
    var sheet = doc.createElement('div');
    sheet.className = 'trash-sheet';
    sheet.setAttribute('role', 'alertdialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-labelledby', 'trash-sheet-text');
    sheet.innerHTML = '<div class="sheet-icon">' + sheetIcon(name) + '</div>' +
      '<p class="sheet-text" id="trash-sheet-text">Move <strong>' + escapeHTML(name) + '</strong> to the trash?</p>' +
      '<div class="sheet-buttons"><button type="button" class="sheet-cancel">Cancel</button>' +
      '<button type="button" class="sheet-trash">' + svgUse('ui-trash') + '<span>Move to trash</span></button></div>';
    doc.body.appendChild(scrim);
    doc.body.appendChild(sheet);
    var cancel = sheet.querySelector('.sheet-cancel'), trash = sheet.querySelector('.sheet-trash');
    var done = false;

    function finish(ok) {
      if (done) return;
      done = true;
      trashSheet = null;
      trash.disabled = true;
      cancel.disabled = true;
      sheet.classList.add('closing');
      sheet.querySelector('.sheet-text').removeAttribute('id');
      if (back && back.isConnected && back.focus) back.focus({ preventScroll: true });
      playAway(scrim, [{ opacity: 1 }, { opacity: 0 }], SHEET_OUT_MS, [scrim]);
      playAway(sheet, [
        { transform: 'translateY(0)', opacity: 1 },
        { transform: 'translateY(calc(100% + 32px))', opacity: 0.4 }
      ], SHEET_OUT_MS, [sheet]);
      resolve(ok);
    }
    trashSheet = finish;

    cancel.addEventListener('click', function () { finish(false); });
    trash.addEventListener('click', function () { finish(true); });
    scrim.addEventListener('click', function () { finish(false); });
    sheet.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        finish(false);
      } else if (e.key === 'Enter') {
        // The focused button, once: a second Enter finds it disabled.
        var b = e.target && e.target.closest ? e.target.closest('button') : null;
        if (b && !b.disabled && !done) b.click();
      } else if (e.key === 'Tab') {
        // The focus stays on the sheet's two buttons.
        (doc.activeElement === cancel ? trash : cancel).focus();
      } else {
        // The page's own keys ('/' for the filter) wait.
        e.stopPropagation();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    });
    cancel.focus({ preventScroll: true });

    playMotion(scrim, [{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'linear' });
    playMotion(sheet, [
      { transform: 'translateY(calc(100% + 32px))' },
      { transform: 'translateY(-10px)', offset: 0.55 },
      { transform: 'translateY(3px)', offset: 0.78 },
      { transform: 'translateY(0)' }
    ], { duration: SHEET_IN_MS, easing: 'cubic-bezier(.2,.7,.35,1)' });
    playMotion(sheet.querySelector('.sheet-icon'), [
      { transform: 'rotate(0)' },
      { transform: 'rotate(-14deg) scale(1.08)', offset: 0.2 },
      { transform: 'rotate(11deg) scale(1.08)', offset: 0.42 },
      { transform: 'rotate(-6deg)', offset: 0.64 },
      { transform: 'rotate(3deg)', offset: 0.82 },
      { transform: 'rotate(0)' }
    ], { duration: 560, delay: SHEET_IN_MS - 120, easing: 'ease-in-out' });
  });
}

// Slides el (a row or a tile) dir (-1 left, 1 right) SWIPE_NUDGE px
// along and springs it back, as the swipe that opens its menu.
function nudge(el, dir) {
  var px = dir * SWIPE_NUDGE;
  playMotion(el, [
    { transform: 'translateX(0)' },
    { transform: 'translateX(' + px + 'px)', offset: 0.35 },
    { transform: 'translateX(' + (-px / 6) + 'px)', offset: 0.7 },
    { transform: 'translateX(0)' }
  ], { duration: 420, easing: 'ease-out' });
}

(function () {
  var w = CFG.write;
  if (!w || !w.ops || !w.ops.delete) return;
  // The element the menu key opened a menu on last, and when: its own
  // contextmenu event, which some browsers send after the key, is let be.
  var keyed = null;
  var swipe = null;

  function onContextMenu(e) {
    var el = itemElement(e.target);
    if (!el) return;
    if (keyed && keyed.el === el && performance.now() - keyed.at < KEY_MENU_MS) {
      keyed = null;
      if (itemMenu) e.preventDefault();
      return;
    }
    if (itemGesture(el, e.clientX, e.clientY)) e.preventDefault();
  }

  function onKey(e) {
    if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return;
    var el = itemElement(e.target);
    if (!el) return;
    keyed = { el: el, at: performance.now() };
    var r = el.getBoundingClientRect();
    if (itemGesture(el, r.left, r.bottom)) e.preventDefault();
  }

  function onDown(e) {
    var el = e.pointerType === 'touch' && e.isPrimary !== false ? itemElement(e.target) : null;
    swipe = el ? { el: el, x: e.clientX, y: e.clientY } : null;
  }

  function onUp(e) {
    var s = swipe;
    swipe = null;
    if (!s || e.pointerType !== 'touch') return;
    var dx = e.clientX - s.x, dy = e.clientY - s.y;
    if (Math.abs(dx) <= SWIPE_X || Math.abs(dy) >= SWIPE_Y) return;
    if (!CFG.write.readOnly) nudge(s.el, dx < 0 ? -1 : 1);
    var r = s.el.getBoundingClientRect();
    itemGesture(s.el, r.right, r.top + r.height / 2);
  }

  [$('files-body'), $('media')].forEach(function (box) {
    if (!box) return;
    box.addEventListener('contextmenu', onContextMenu);
    box.addEventListener('keydown', onKey);
    box.addEventListener('pointerdown', onDown);
    box.addEventListener('pointerup', onUp);
    box.addEventListener('pointercancel', function () { swipe = null; });
  });

  // Enter or Space on an item on its way to the trash does nothing.
  doc.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var el = trashing.size ? itemElement(e.target) : null;
    if (el && trashing.has(itemName(el))) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  // A press anywhere else, or the page scrolling away under it, closes
  // the menu.
  doc.addEventListener('pointerdown', function (e) {
    if (itemMenu && !itemMenu.el.contains(e.target)) closeItemMenu(false);
  }, true);
  addEventListener('scroll', function () { closeItemMenu(false); }, { passive: true });
  addEventListener('resize', function () { closeItemMenu(false); });
})();
