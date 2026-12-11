// ===== Hover panels =====
// A panel that opens when the pointer rests on something: the
// breadcrumb's folders (crumb-panel.js) and a folder row's slideshow
// over its strip and a strip's thumbnail bubbling out over the list
// (custom-index/folders.js). They share one dwell, one pointer gate and
// one reveal, so they behave alike, and only one is ever open (dwelling
// on a row closes a breadcrumb's panel), but for a nested one, which
// opens over the one its anchor is on.
//
//   var ctl = hoverPanel.attach(container, selector, owner)
//
// watches the elements in container that match selector, its anchors.
// They're looked up as events come, so container's content can be
// rebuilt at will. owner says what to do with them:
//
//   open(anchor, how, from)
//                      Show the panel for anchor. how is 'pointer'
//                      when the pointer rested on it for DWELL,
//                      'focus' when keyboard focus did (with focus
//                      set), or 'key' for ArrowDown on it, when the
//                      panel should take the focus. from is the
//                      owner's anchor the panel is moving from, if
//                      it's moving: it's no longer open.
//   close(anchor)      Hide it.
//   panel()            Optional: the panel, when it isn't inside the
//                      anchor. The pointer or focus in it counts as on
//                      the anchor.
//   when(anchor)       Optional: false leaves anchor alone (a row
//                      without a strip, reduced motion).
//   focus              True: keyboard focus (:focus-visible) and
//                      ArrowDown open it too.
//   move               True: while the panel is open, another of the
//                      owner's anchors takes it at once, without a
//                      dwell (a menu bar's way, for the crumbs). Left
//                      out where anchors touch and each panel costs
//                      something (a row's slideshow): a sweep across
//                      them would open every one.
//   grace              How long, in ms, the pointer may be off the
//                      anchor and its panel before it closes, so a
//                      diagonal move into a panel doesn't close it.
//                      GRACE by default.
//   dwell              How long, in ms, the pointer rests on an anchor
//                      before its panel opens. DWELL by default.
//   nest               True: its anchors lie on another owner's anchor
//                      (a thumbnail in a row's strip). One opens over
//                      that owner's open panel, which stays open
//                      beneath it, and the pointer going back onto that
//                      anchor closes the nested panel only. Nothing
//                      nests in a nested panel.
//   aim                True: the panel (panel()) is something to reach
//                      with the pointer across what lies between it and
//                      the anchor (a strip picture's bubble, over other
//                      rows and their pictures). While the pointer
//                      heads for it from where it left the anchor,
//                      nothing it crosses opens or closes a panel, for
//                      up to AIM ms after each move toward it. See
//                      heading.
//
// ctl.isOpen(anchor) says whether owner's panel is open (for anchor,
// when given), over another or beneath one; ctl.close() closes it, and
// what's over it. hoverPanel.close() closes
// whatever's open, and hoverPanel.show(panel, on) reveals or hides a
// panel the shared way (.hover-panel in page-theme.css).
//
// The pointer gate is a mouse or trackpad only, never a finger, even on
// a tablet that has both: finePointer, and no touch event; and, for an
// owner with aim, the way from the anchor to its panel. The panel
// closes when the pointer leaves the anchor and its panel (one opened
// from the keyboard only once the pointer has been on it), when focus
// leaves them, on Escape, on a press anywhere else, when the anchor
// scrolls out of the window and when another panel opens.
var hoverPanel = (function () {
  // How long the pointer rests on an anchor before its panel opens:
  // longer than a video tile's preview (HOVER_INTENT, grid.js), as a
  // panel that opens by mistake covers more.
  var DWELL = 600, GRACE = 300;
  // How long the pointer heading for an aim owner's panel may take over
  // each move, and how far off the straight way it may stray, in px.
  var AIM = 300, SLACK = 12;
  // Asked the way custom-index/util.js and the CSS hover rules ask.
  var finePointer = matchMedia('(hover: hover) and (pointer: fine), (any-hover: hover) and (any-pointer: fine)');
  var reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  var owners = [];
  // The dwell before an anchor opens (pending is that anchor), and the
  // grace before the open panel closes. Apart, so the pointer resting on
  // a new anchor doesn't keep the panel it left open.
  var openTimer = 0, pending = null, closeTimer = 0;
  // What's open: {owner, anchor, how, pointed, under}, pointed once the
  // pointer has been on it, under the panel a nested one opened over.
  var active = null;
  // Whether the grace closes what's beneath too: the pointer left both.
  var closeDeep = false;
  // The way to an aim owner's panel: where the pointer last was on the
  // anchor (aimFrom), where it was last seen (lastPt, from every
  // pointerover, and every move while following), and, while it's on its
  // way, what it's over now (aimAt) and the timer that settles there if
  // it stops heading for the panel. The pointer is followed only while
  // such a panel is open (following).
  var aimFrom = null, lastPt = null, aimAt = null, aimTimer = 0, following = false;
  var seen = window.IntersectionObserver ? new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (!e.isIntersecting && active && (e.target === active.anchor || (active.under && e.target === active.under.anchor))) closeAll();
    });
  }) : null;

  function canHover(e) {
    return !!finePointer.matches && !(e && e.pointerType === 'touch');
  }
  function stopOpening() {
    clearTimeout(openTimer);
    openTimer = 0;
    pending = null;
  }
  function stopClosing() {
    clearTimeout(closeTimer);
    closeTimer = 0;
  }
  function armOpen(hit, how) {
    stopOpening();
    pending = hit.anchor;
    var d = hit.owner.dwell;
    openTimer = setTimeout(function () {
      openTimer = 0;
      pending = null;
      open(hit.owner, hit.anchor, how);
    }, d === undefined ? DWELL : d);
  }
  // deep: close what's beneath the open panel too.
  function armClose(deep) {
    closeDeep = closeDeep || !!deep;
    if (closeTimer) return;
    var g = active.owner.grace;
    closeTimer = setTimeout(function () {
      closeTimer = 0;
      var all = closeDeep;
      close();
      if (all) close();
    }, g === undefined ? GRACE : g);
  }

  // The innermost anchor el is in, and its owner, or null.
  function anchorOf(el) {
    if (!el || !el.closest) return null;
    var hit = null;
    for (var i = 0; i < owners.length; i++) {
      var o = owners[i], a = el.closest(o.selector);
      if (a && o.container.contains(a) && (!hit || hit.anchor.contains(a))) hit = { owner: o, anchor: a };
    }
    return hit;
  }
  function panelOf(o) {
    return o.panel ? o.panel() : null;
  }
  // Whether el is on what's open (rec) or in its panel.
  function on(rec, el) {
    if (!rec || !el) return false;
    if (rec.anchor.contains(el)) return true;
    var p = panelOf(rec.owner);
    return !!(p && p.contains(el));
  }
  // Whether el is on the open anchor or in its panel.
  function within(el) {
    return on(active, el);
  }
  // Whether hit is a nested anchor on what's open, not open itself.
  function nestsIn(hit) {
    return !!(hit && hit.owner.nest && active && hit.anchor !== active.anchor && (on(active, hit.anchor) || on(active.under, hit.anchor)));
  }
  // Whether anchor of owner o may open now.
  function allowed(o, anchor) {
    return !o.when || o.when(anchor);
  }

  function open(o, anchor, how) {
    stopOpening();
    stopClosing();
    // A nested anchor opens over the panel it's on, which stays open.
    var under = null;
    if (o.nest && active) {
      if (active.owner !== o && !active.under && on(active, anchor)) under = active;
      else if (active.under && on(active.under, anchor)) under = active.under;
    }
    var from = null;
    if (active && active !== under && active.owner !== o) {
      close();
      if (active !== under) close();
    }
    if (active && active !== under) {
      from = active.anchor;
      if (active.under !== under) closeAll();
      else {
        if (seen) seen.unobserve(from);
        from.classList.remove('hp-anchor');
      }
    }
    active = { owner: o, anchor: anchor, how: how, pointed: how === 'pointer', under: under };
    anchor.classList.add('hp-anchor');
    if (seen) seen.observe(anchor);
    endAim();
    aimFrom = how === 'pointer' ? lastPt : null;
    follow();
    o.open(anchor, how, from === anchor ? null : from);
  }
  // Closes the open panel, leaving the one beneath it (if any) open.
  function close() {
    stopClosing();
    closeDeep = false;
    if (!active) return;
    var a = active;
    active = a.under;
    if (seen) seen.unobserve(a.anchor);
    a.anchor.classList.remove('hp-anchor');
    endAim();
    follow();
    a.owner.close(a.anchor);
  }
  // Closes what's open, and what was about to.
  function closeAll() {
    stopOpening();
    while (active) close();
  }

  // ---- The way to a panel (aim) ----
  // Leaving the anchor for its panel, the pointer crosses whatever lies
  // between them. It's on its way while it stays in the triangle from
  // where it left the anchor to the panel's near edge (SLACK px wider
  // all round) and gets no farther from the panel: a menu's way of
  // telling a move toward its submenu from a move away.
  function follow() {
    var want = !!(active && active.owner.aim);
    if (want === following) return;
    following = want;
    if (want) document.addEventListener('pointermove', track, { passive: true });
    else {
      document.removeEventListener('pointermove', track);
      aimFrom = null;
    }
  }
  function track(e) {
    var pt = { x: e.clientX, y: e.clientY };
    if (aimTimer) {
      if (heading(pt)) {
        aimAt = e.target;
        holdAim();
      } else {
        endAim();
        arrive(e.target, 'pointer', canHover(e));
      }
    } else if (active && active.anchor.contains(e.target)) {
      aimFrom = pt;
    }
    lastPt = pt;
  }
  // The distance from pt to rectangle r.
  function away(pt, r) {
    var dx = Math.max(r.left - pt.x, 0, pt.x - r.right), dy = Math.max(r.top - pt.y, 0, pt.y - r.bottom);
    return Math.sqrt(dx * dx + dy * dy);
  }
  // Which side of the line from a to b point p is on.
  function side(p, a, b) {
    return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  }
  // Whether the pointer, at pt, is on its way to the open panel.
  function heading(pt) {
    var p = active && active.owner.aim && aimFrom && panelOf(active.owner);
    if (!p || !p.getBoundingClientRect) return false;
    var r = p.getBoundingClientRect(), f = aimFrom;
    var d = away(pt, r);
    if (d > away(lastPt || f, r) + 1) return false;
    if (d <= SLACK || (Math.abs(pt.x - f.x) <= SLACK && Math.abs(pt.y - f.y) <= SLACK)) return true;
    // The near edge's ends, SLACK past them, and the apex SLACK behind.
    var a, b;
    if (f.y >= r.bottom) { a = { x: r.left - SLACK, y: r.bottom + SLACK }; b = { x: r.right + SLACK, y: r.bottom + SLACK }; }
    else if (f.y <= r.top) { a = { x: r.left - SLACK, y: r.top - SLACK }; b = { x: r.right + SLACK, y: r.top - SLACK }; }
    else if (f.x <= r.left) { a = { x: r.left - SLACK, y: r.top - SLACK }; b = { x: r.left - SLACK, y: r.bottom + SLACK }; }
    else if (f.x >= r.right) { a = { x: r.right + SLACK, y: r.top - SLACK }; b = { x: r.right + SLACK, y: r.bottom + SLACK }; }
    else return true;
    var mx = (a.x + b.x) / 2 - f.x, my = (a.y + b.y) / 2 - f.y, len = Math.sqrt(mx * mx + my * my) || 1;
    var o = { x: f.x - mx / len * SLACK, y: f.y - my / len * SLACK };
    var s1 = side(pt, o, a), s2 = side(pt, a, b), s3 = side(pt, b, o);
    return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
  }
  // On its way: what it crosses waits, until it stops heading there.
  function holdAim() {
    clearTimeout(aimTimer);
    aimTimer = setTimeout(function () {
      aimTimer = 0;
      var at = aimAt;
      aimAt = null;
      arrive(at, 'pointer', canHover());
    }, AIM);
  }
  function endAim() {
    clearTimeout(aimTimer);
    aimTimer = 0;
    aimAt = null;
  }

  // The pointer (how 'pointer') or focus ('focus') came to el. may says
  // whether it can open a panel; from is where focus came from; pt is
  // where the pointer is, when it's the pointer that moved.
  function arrive(el, how, may, from, pt) {
    if (pt) {
      if (following && active.anchor.contains(el)) aimFrom = pt;
      else if (following && !within(el) && heading(pt)) {
        aimAt = el;
        lastPt = pt;
        holdAim();
        return;
      }
      lastPt = pt;
    }
    if (how === 'pointer') endAim();
    var hit = may ? anchorOf(el) : null;
    if (hit && (how === 'focus' && !hit.owner.focus || !allowed(hit.owner, hit.anchor))) hit = null;
    var nested = nestsIn(hit);
    if (within(el) && !nested) {
      if (how === 'pointer') active.pointed = true;
      stopOpening();
      stopClosing();
      return;
    }
    // Back on the anchor a nested panel opened over, off any nested
    // anchor: the nested one closes, the one beneath stays.
    var beneath = active && active.under && on(active.under, el);
    if (beneath && !nested) hit = null;
    if (hit) {
      if (active && active.owner === hit.owner && hit.owner.move) {
        open(hit.owner, hit.anchor, how);
        return;
      }
      if (pending !== hit.anchor) armOpen(hit, how);
    } else {
      stopOpening();
    }
    // Away from what's open.
    if (!active || (nested && !active.under)) return;
    if (how === 'focus') {
      if (active.how !== 'pointer' || within(from)) closeAll();
    } else if (active.pointed) {
      armClose(!beneath && !nested);
    }
  }

  function focusVisible(el) {
    try { return el.matches(':focus-visible'); } catch (e) { return true; }
  }

  document.addEventListener('pointerover', function (e) {
    arrive(e.target, 'pointer', canHover(e), null, e.clientX === undefined ? null : { x: e.clientX, y: e.clientY });
  });
  // Off the window altogether.
  document.addEventListener('pointerout', function (e) {
    if (!e.relatedTarget) arrive(null, 'pointer', false);
  });
  document.addEventListener('focusin', function (e) {
    arrive(e.target, 'focus', focusVisible(e.target), e.relatedTarget);
  });
  document.addEventListener('pointerdown', function (e) {
    if (active && !within(e.target) && !on(active.under, e.target)) closeAll();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && active) {
      var back = within(document.activeElement) && active.anchor;
      closeAll();
      if (back && back.focus) back.focus();
      e.preventDefault();
      e.stopPropagation();
    } else if (e.key === 'ArrowDown') {
      var hit = anchorOf(e.target);
      if (hit && hit.owner.focus && allowed(hit.owner, hit.anchor)) {
        open(hit.owner, hit.anchor, 'key');
        e.preventDefault();
      }
    }
  });

  return {
    DWELL: DWELL,
    GRACE: GRACE,
    AIM: AIM,
    finePointer: finePointer,
    reducedMotion: reducedMotion,
    canHover: canHover,
    close: closeAll,
    show: function (panel, on) {
      panel.classList.toggle('hp-open', !!on);
    },
    attach: function (container, selector, owner) {
      var o = Object.assign({}, owner, { container: container, selector: selector });
      owners.push(o);
      return {
        isOpen: function (anchor) {
          return [active, active && active.under].some(function (a) {
            return !!a && a.owner === o && (!anchor || a.anchor === anchor);
          });
        },
        close: function () {
          if (active && active.owner === o) close();
          else if (active && active.under && active.under.owner === o) closeAll();
        },
      };
    },
  };
})();
// The file browser's own scripts (folders.js) run in a scope of their own.
window.gowsHoverPanel = hoverPanel;
