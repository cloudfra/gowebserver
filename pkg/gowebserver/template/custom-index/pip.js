// ===== Pictures in picture =====
// A picture or a video taken off the page floats over it on its own, a
// picture in picture: not the browser's, a window of the page's, as many
// as wanted. They come from two places: a folder strip's bubble pulled
// off the list (stripBubble, folders.js), and a grid tile torn off by its
// top frame, lifted with a pinch, its P key or the item menu (grid.js).
// One instance (pip, below) holds them all, so they stack together.
//
// A picture in picture is dragged anywhere (a mouse, a pen or a finger:
// pointer capture), always kept in the window; resized from any edge or
// corner at its own ratio — eight invisible handles for a pointer that
// hovers, the visible corner grip where it doesn't — from MIN on its
// long side up to a quarter of the
// window (half its width and half its height); the one touched comes to
// the front. Two fingers pinch it between the same size bounds, and
// pinching past the maximum grows it toward the whole screen: let go
// past half that far over, or flick it outward, and it goes full
// screen; a pinch the browser takes away mid-gesture does not, it
// springs back. A video plays on, muted, with play/pause, a sound button
// (with the option on, the front video alone is audible), close and
// full screen, and Escape in it closes it. Full screen hands
// the item to the slideshow (its bar button, a double click on the PIP,
// or F in it); the PIP is gone and the rest fall away, and closing the
// slideshow shrinks back into the item's tile, not into the PIP. Its
// controls show while the pointer
// or focus is on it, and always where there's no hover. It's raised: a
// soft two-layer shadow and a lift of a couple of pixels ease in as it
// comes free, a little deeper while it's held (.raised, .dragging in
// custom-index.css). Once out, nothing of the page's touches it:
// another bubble, a scroll, the list or the grid dropping the row it
// came from.
//
// It owns what it shows. A grid tile is never taken: the grid is
// virtualized and builds its tiles again as it scrolls, so a picture in
// picture of one is a copy (its loaded thumbnail at once, then the
// picture sized to it, ahead of the thumbnail queue; a video from where
// its hover preview was).

// How far a tile's picture is pulled before it snaps free, and how long
// it takes to spring back to its own shape (or into the tile).
var PIP_TEAR_PX = 24, PIP_SNAP_MS = 140;
var PIP_SPRING = 'cubic-bezier(.34,1.56,.64,1)';
// How long the others take to fall away when one goes full screen.
var PIP_FALL_MS = 180;
// The edges and corners a picture in picture resizes from: the grip in
// that corner, or the invisible handle along it.
var PIP_EDGES = ['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw'];
// A pinch past the largest size: FULL_PINCH times the maximum's width
// beyond it is all it takes to reach full screen, and a pinch opening
// faster than PIP_FLICK maximum widths a second commits on its own.
var FULL_PINCH = 0.35, PIP_FLICK = 1.5;
// Whether a PIP's videos play with sound (the toolbar's PIP sound
// button, a video PIP's sound button); off until said otherwise. With
// it on only the front video is audible, so several never talk over
// each other.
var PIP_SOUND_KEY = 'gows-pip-sound';
var pipSound = store(PIP_SOUND_KEY) === '1';
var PIP_SIZES = [256, 512, 1024], PIP_DPR = Math.min(window.devicePixelRatio || 1, 2);

// The file at url's picture, at least w by h CSS pixels, at its own
// ratio.
function pipPictureURL(url, w, h) {
  var want = Math.max(w, h) * PIP_DPR, s = PIP_SIZES[PIP_SIZES.length - 1];
  for (var i = 0; i < PIP_SIZES.length; i++) {
    if (PIP_SIZES[i] >= want) { s = PIP_SIZES[i]; break; }
  }
  return url + '?width=' + s + '&height=' + s + '&fit=inside';
}

// The transform that stretches a w by h box pulled (dx, dy): it gives
// way less the farther it goes (PIP_TEAR_PX at most), longer along the
// pull and a little narrower across it. Its near edge stays put; with
// both (a pinch, pulled from both sides) it stretches from its middle.
function pipStretch(w, h, dx, dy, both) {
  var d = Math.sqrt(dx * dx + dy * dy);
  if (!d || !w || !h) return 'none';
  var st = PIP_TEAR_PX * (1 - Math.exp(-d / PIP_TEAR_PX));
  var ux = dx / d, uy = dy / d, th = Math.atan2(dy, dx);
  var s = st / (Math.abs(w * ux) + Math.abs(h * uy));
  var shift = both ? 0 : st / 2;
  return 'translate(' + (ux * shift).toFixed(2) + 'px, ' + (uy * shift).toFixed(2) + 'px) rotate(' + th.toFixed(4) + 'rad) scale(' +
    (1 + s).toFixed(4) + ', ' + (1 - s / 2).toFixed(4) + ') rotate(' + (-th).toFixed(4) + 'rad)';
}

function pips() {
  // The smallest long side, the room kept from the window's edges, and
  // the stacking: over the toolbar (20) and the scrubber (25), under a
  // bubble (45), so a new one is never hidden behind one.
  var MIN = 160, EDGE = 8, Z = 31, ZMAX = 44;
  var list = [];

  // The window's size, less the page's scrollbar (its gutter is kept,
  // and a fixed element under it is hidden).
  function view() {
    var el = doc.documentElement, body = doc.body;
    return {
      w: Math.min(window.innerWidth, el.clientWidth || Infinity, body.clientWidth || Infinity),
      h: Math.min(window.innerHeight, el.clientHeight || Infinity),
    };
  }

  // Keeps p's size in bounds and p in the window, and puts it there.
  function fit(p) {
    var v = view(), vw = v.w, vh = v.h;
    var maxW = Math.max(1, Math.min(vw / 2, (vh / 2) * p.ratio));
    var minW = Math.min(maxW, p.ratio >= 1 ? MIN : MIN * p.ratio);
    p.w = Math.max(minW, Math.min(maxW, p.w));
    p.h = p.w / p.ratio;
    p.x = Math.max(EDGE, Math.min(p.x, vw - p.w - EDGE));
    p.y = Math.max(EDGE, Math.min(p.y, vh - p.h - EDGE));
    var st = p.el.style;
    st.left = Math.round(p.x) + 'px';
    st.top = Math.round(p.y) + 'px';
    st.width = Math.round(p.w) + 'px';
    st.height = Math.round(p.h) + 'px';
    // Every move or size is also a new covering: what hides behind
    // rests, what shows again does not.
    list.forEach(rest);
  }

  // p goes over the others.
  function front(p) {
    var i = list.indexOf(p);
    if (i < 0) return;
    list.splice(i, 1);
    list.push(p);
    // With more PIPs than ZMAX - Z, the newest share the top slot; they
    // were the ones touched last, so that is the one worth sharing.
    list.forEach(function (q, k) { q.el.style.zIndex = String(Math.min(ZMAX, Z + k)); });
    applySound();
    list.forEach(rest);
  }

  // Whether the page is hidden (visibilitychange): whatever covers
  // what, every video rests then.
  var hidden = !!doc.hidden;

  // Whether the PIPs in front of p cover all of it: p's rect, cut up by
  // each of theirs, leaves nothing. The slideshow's dialog sits in the
  // top layer, so while it is open there is nothing to cut up.
  function covered(p) {
    if (slideshow.isOpen()) return true;
    var left = [{ x: p.x, y: p.y, w: p.w, h: p.h }];
    for (var i = list.indexOf(p) + 1; i < list.length && left.length; i++) {
      var q = list[i], keep = [];
      left.forEach(function (r) {
        var x2 = r.x + r.w, y2 = r.y + r.h, qx2 = q.x + q.w, qy2 = q.y + q.h;
        if (qx2 <= r.x || q.x >= x2 || qy2 <= r.y || q.y >= y2) { keep.push(r); return; }
        if (q.x > r.x) keep.push({ x: r.x, y: r.y, w: q.x - r.x, h: r.h });
        if (qx2 < x2) keep.push({ x: qx2, y: r.y, w: x2 - qx2, h: r.h });
        var lx = Math.max(r.x, q.x), rx = Math.min(x2, qx2);
        if (q.y > r.y) keep.push({ x: lx, y: r.y, w: rx - lx, h: q.y - r.y });
        if (qy2 < y2) keep.push({ x: lx, y: qy2, w: rx - lx, h: y2 - qy2 });
      });
      left = keep;
    }
    return !left.length;
  }

  // Rests p's video while nothing of it shows, and starts it again when
  // it does: several videos decode in parallel otherwise. One the person
  // paused themselves stays paused.
  function rest(p) {
    if (!p.video) return;
    if (hidden || covered(p)) {
      if (!p.video.paused) p.resting = true;
      p.video.pause();
    } else if (p.resting) {
      p.resting = false;
      var pr = p.video.play();
      if (pr && pr.catch) pr.catch(function () { });
    }
  }

  // One PIP's going, for the server's diagnostics: its state, where it
  // came from, and how many are open now. Never its name.
  function say(state, p) {
    diag('pip', { state: state, kind: p.kind === 'strip' ? 'strip' : 'grid', count: list.length });
  }

  doc.addEventListener('visibilitychange', function () {
    hidden = !!doc.hidden;
    list.forEach(rest);
  }, { passive: true });

  // The same rest for the slideshow, which covers the page from the top
  // layer without a thing moving: the dialog's toggle event, fired when
  // it opens and when it closes, is the only word that it happened.
  var dlg = doc.getElementById('ss');
  if (dlg) dlg.addEventListener('toggle', function () {
    list.forEach(rest);
  }, { passive: true });

  // The front video is the audible one: with the option on it plays
  // with sound and the others are muted, with it off all are. The
  // toolbar's button and every video's sound button say what the
  // option is (the page's data-pip-sound is what the CSS reads).
  function applySound() {
    var heard = false;
    for (var i = list.length - 1; i >= 0; i--) {
      var q = list[i];
      if (!q.video) continue;
      q.video.muted = !pipSound || heard;
      heard = heard || !q.video.muted;
      if (q.snd) q.snd.setAttribute('aria-pressed', pipSound ? 'true' : 'false');
    }
    if (tbSound) tbSound.setAttribute('aria-pressed', pipSound ? 'true' : 'false');
    doc.documentElement.dataset.pipSound = pipSound ? '1' : '';
  }

  function toggleSound() {
    pipSound = !pipSound;
    store(PIP_SOUND_KEY, pipSound ? '1' : null);
    applySound();
  }

  // Lets go of what a copy loads or plays.
  function release(c) {
    if (c.img) thumbLoader.cancel(c.img);
    if (c.video) {
      c.video.pause();
      c.video.removeAttribute('src');
      c.video.load();
    }
  }

  function close(p) {
    var i = list.indexOf(p);
    if (i < 0) return;
    list.splice(i, 1);
    release(p);
    p.el.remove();
    applySound();
    list.forEach(rest);
    say('close', p);
  }

  // Takes the one that goes full screen into the slideshow, and the rest
  // fall away: they dim and tip over, and go. Closing the slideshow
  // shrinks back into the item's grid tile, not into the PIP, which
  // doesn't come back.
  function full(p) {
    var item = p.item || (p.url ? { list: [{ url: p.url, name: p.name, video: !!p.video }], pos: 0 } : null);
    if (!item || p.gone || list.indexOf(p) < 0 || slideshow.isOpen()) return;
    p.gone = true;
    list.splice(list.indexOf(p), 1);
    fallAway();
    say('full', p);
    var at = p.video && p.video.currentTime > 0 ? p.video.currentTime : undefined;
    var wasPaused = p.video && p.video.paused;
    p.el.classList.add('ready');
    slideshow.open(item.list, item.pos, p.el, false, at);
    if (wasPaused) {
      // playCurrentVideo started it; pausing now calls that off, so the
      // slide stands where the PIP left it.
      var m = slideshow.dock && slideshow.dock.current();
      if (m && m.tagName === 'VIDEO') m.pause();
    }
    release(p);
    p.el.remove();
  }

  // The PIPs still out, none of them: away they go, tipping a little as
  // they dim.
  function fallAway() {
    list.slice().forEach(function (q, k) {
      list.splice(list.indexOf(q), 1);
      q.gone = true;
      var gone = function () {
        release(q);
        q.el.remove();
      };
      if (reducedMotion.matches || !q.el.animate) {
        gone();
        return;
      }
      q.el.classList.add('falling');
      var a = q.el.animate(
        [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'rotate(' + (k % 2 ? 8 : -8) + 'deg) translateY(24px) scale(.88)' }],
        { duration: PIP_FALL_MS, easing: 'cubic-bezier(.4,0,.6,1)' });
      a.onfinish = a.oncancel = gone;
      setTimeout(gone, PIP_FALL_MS + 60);
    });
  }

  // The play/pause button says what it will do.
  function playing(p) {
    var paused = !!p.video.paused;
    p.el.classList.toggle('paused', paused);
    p.play.setAttribute('aria-label', paused ? 'Play' : 'Pause');
  }

  function button(cls, label, svg) {
    var btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'pip-btn ' + cls;
    btn.setAttribute('aria-label', label);
    btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + svg + '</svg>';
    return btn;
  }

  // The eight handles a mouse resizes a PIP from: invisible strips
  // along its edges, squares at its corners (custom-index.css). Where
  // nothing hovers, the .pip-resize grip is what's grabbed instead.
  function handles(el) {
    PIP_EDGES.forEach(function (edge) {
      var h = doc.createElement('span');
      h.className = 'pip-h';
      h.dataset.edge = edge;
      h.setAttribute('aria-hidden', 'true');
      el.appendChild(h);
    });
  }

  // Starts dragging p (mode 'move') or resizing it ('size:'+edge, one
  // of PIP_EDGES) with the pointer of ev.
  function start(p, ev, mode) {
    p.drag = { id: ev.pointerId, mode: mode, x: ev.clientX, y: ev.clientY, px: p.x, py: p.y, pw: p.w, ph: p.h };
    p.el.classList.add('dragging');
    try { p.el.setPointerCapture(ev.pointerId); } catch (err) { }
  }

  // The largest and least width p's ratio allows in the window, the
  // same bounds fit() keeps it inside.
  function bounds(p) {
    var v = view();
    var maxW = Math.max(1, Math.min(v.w / 2, (v.h / 2) * p.ratio));
    return { v: v, maxW: maxW, minW: Math.min(maxW, p.ratio >= 1 ? MIN : MIN * p.ratio) };
  }

  // The two fingers on p start pinching it: p.pinch keeps their ids,
  // their distance and p's width when they began, and the last
  // sample, for a release's flick.
  function startPinch(p) {
    var ids = [], a = null;
    p.pts.forEach(function (pt, id) { ids.push(id); });
    a = p.pts.get(ids[0]);
    var b = p.pts.get(ids[1]);
    p.pinch = {
      ids: ids, d0: Math.sqrt((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y)) || 1,
      w0: p.w, w: p.w, t: performance.now(),
    };
    p.pinProg = 0; p.pinOver = false; p.pinVel = 0;
    p.drag = null;
    p.el.classList.add('dragging');
    ids.forEach(function (id) { try { p.el.setPointerCapture(id); } catch (err) { } });
  }

  // The pinch: its scale is the fingers' distance over what it was,
  // the middle of them where the picture goes. Up to the maximum that
  // is all of it; past it the overshoot is the full screen's
  // progress: p grows toward the window's own rect, the others dim
  // and start to tip, and a release commits past half or on a flick.
  function pinchMove(p, ev) {
    var pt = p.pts.get(ev.pointerId);
    if (pt) { pt.x = ev.clientX; pt.y = ev.clientY; }
    var a = p.pts.get(p.pinch.ids[0]), b = p.pts.get(p.pinch.ids[1]);
    if (!a || !b) return;
    var d = Math.sqrt((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y));
    var bd = bounds(p);
    var wanted = p.pinch.w0 * d / p.pinch.d0;
    var now = performance.now(), dt = now - p.pinch.t;
    if (dt >= 16) {
      p.pinVel = (wanted - p.pinch.w) / dt * 1000 / bd.maxW;
      p.pinch.w = wanted; p.pinch.t = now;
    }
    var mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (wanted <= bd.maxW) {
      p.w = Math.max(bd.minW, wanted);
      p.x = mid.x - p.w / 2;
      p.y = mid.y - p.w / p.ratio / 2;
      p.pinProg = 0; p.pinOver = false;
      others(p, 0);
      fit(p);
      return;
    }
    var prog = Math.min(1, (wanted / bd.maxW - 1) / FULL_PINCH);
    p.pinProg = prog; p.pinOver = true;
    p.w = bd.maxW;
    p.x = mid.x - p.w / 2;
    p.y = mid.y - p.w / p.ratio / 2;
    fit(p);
    // Grown toward the window's rect, in the style only: p's own
    // numbers stop at the maximum, so a spring back is one fit.
    var st = p.el.style, w = p.w + (bd.v.w - p.w) * prog, h = p.w / p.ratio + (bd.v.h - p.w / p.ratio) * prog;
    st.left = Math.round(p.x + (mid.x - w / 2 - p.x) * prog) + 'px';
    st.top = Math.round(p.y + (mid.y - h / 2 - p.y) * prog) + 'px';
    st.width = Math.round(w) + 'px';
    st.height = Math.round(h) + 'px';
    others(p, prog);
  }

  // The PIPs around p as a pinch overshoots: at prog 0 back to plain,
  // dimming and tipping as it grows.
  function others(p, prog) {
    list.forEach(function (q, k) {
      if (q === p) return;
      q.el.style.opacity = prog ? String(1 - prog) : '';
      q.el.style.transform = prog ? 'rotate(' + ((k % 2 ? 8 : -8) * prog).toFixed(2) + 'deg)' : '';
    });
  }

  // The fingers let go (cancel is the browser taking the gesture
  // away, which is nobody's decision to go full screen): past half, or
  // flicked outward past the maximum, p goes full screen from where it
  // stands; otherwise it springs back to the pinch's own size and
  // what's left of the fingers goes on dragging it.
  function finishPinch(p, cancel) {
    p.pinch = null;
    p.el.classList.remove('dragging');
    if (!cancel && (p.pinProg >= 0.5 || (p.pinOver && p.pinVel > PIP_FLICK)) && !p.gone && !slideshow.isOpen()) {
      others(p, 0);
      full(p);
      return;
    }
    var over = p.pinOver;
    p.pinProg = 0; p.pinOver = false; p.pinVel = 0;
    others(p, 0);
    if (over && !reducedMotion.matches) {
      p.el.classList.add('pinch-back');
      setTimeout(function () { p.el.classList.remove('pinch-back'); }, PIP_SNAP_MS);
    }
    fit(p);
    if (!cancel && p.pts.size === 1) {
      var id = Array.from(p.pts.keys())[0], pt = p.pts.get(id);
      start(p, { pointerId: id, clientX: pt.x, clientY: pt.y }, 'move');
    }
  }

  // A copy of an item for a picture in picture of its own (source as
  // add takes it): its thumbnail (low) at once, and for a video the
  // video, muted and looping, from source.at seconds.
  function copy(source) {
    var el = doc.createElement('div');
    el.className = 'pip item-pip' + (source.video ? ' video' : '');
    var c = { el: el, img: null, video: null };
    if (source.low) {
      var low = doc.createElement('img');
      low.alt = '';
      low.className = 'low';
      low.draggable = false;
      low.src = source.low;
      el.appendChild(low);
    }
    if (source.video) {
      // As a video tile's hover preview (tileVideo, grid.js): muted, so
      // the browser lets it play on its own.
      var v = c.video = doc.createElement('video');
      v.muted = true;
      v.defaultMuted = true;
      v.autoplay = true;
      v.loop = true;
      v.playsInline = true;
      v.disablePictureInPicture = true;
      v.setAttribute('muted', '');
      v.setAttribute('playsinline', '');
      v.preload = 'auto';
      v.addEventListener('playing', function () { v.classList.add('ready'); });
      v.src = source.url + (source.at > 0 ? '#t=' + source.at.toFixed(2) : '');
      el.appendChild(v);
      var pr = v.play();
      if (pr && pr.catch) pr.catch(function () { });
    } else {
      var img = c.img = doc.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      img.draggable = false;
      el.appendChild(img);
    }
    return c;
  }

  // Puts element el over the box r (a client rect).
  function place(el, r) {
    el.style.left = r.left + 'px';
    el.style.top = r.top + 'px';
    el.style.width = r.width + 'px';
    el.style.height = r.height + 'px';
  }

  // Makes a picture in picture of source, and returns it; the pointer
  // that pulled it, pressed at press and now at e, drags it on — or,
  // when more names a second finger still down (the pair that pinched
  // a tile out), the two go on pinching it. A source
  // is {el, img, video} already made (a strip's bubble, a tile's pulled
  // copy) or what to make a copy from, and:
  //   name   what it is, for its label
  //   kind   'strip' or 'item' (a grid tile)
  //   item   an item's place in the grid: {list, pos}
  //   url, video, low, at   what an item's copy shows (copy)
  //   ratio  its width to its height
  //   rect   the box it comes out of (a tile's), when it has no el
  //          placed already; its size is the start of the PIP's
  //   center where its middle goes, if not the rect's
  //   from   the transform it was drawn with over rect (a stretch),
  //          which it springs back from
  function add(source, press, e, more) {
    var made = source.el ? source : copy(source);
    var el = made.el, was = el.isConnected;
    var p = { el: el, img: made.img, video: made.video, drag: null, pts: new Map(), pinch: null, pinProg: 0, pinOver: false, pinVel: 0, kind: source.kind || 'strip', item: source.item || null, url: source.url || '', name: source.name || '' };
    var r = source.rect;
    if (!r) {
      var b = el.getBoundingClientRect();
      var w = parseFloat(el.style.width) || b.width || MIN, h = parseFloat(el.style.height) || b.height || w;
      p.x = parseFloat(el.style.left) || b.left;
      p.y = parseFloat(el.style.top) || b.top;
      p.w = w;
      p.h = h;
      p.ratio = w / h;
    } else {
      // The tile's long side, at the item's own ratio, over the middle.
      p.ratio = source.ratio > 0 ? source.ratio : r.width / r.height;
      var long = Math.max(r.width, r.height);
      p.w = p.ratio >= 1 ? long : long * p.ratio;
      p.h = p.w / p.ratio;
      var c = source.center || { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      p.x = c.x - p.w / 2;
      p.y = c.y - p.h / 2;
    }
    el.className = (p.kind === 'strip' ? 'strip-bubble strip-pip pip' : 'pip item-pip') + (p.video ? ' video' : '');
    el.style.transform = '';
    el.removeAttribute('aria-hidden');
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'Picture in picture: ' + source.name);
    el.tabIndex = 0;
    var bar = doc.createElement('div');
    bar.className = 'pip-bar';
    if (p.video) {
      p.play = button('pip-play', 'Pause', '<path class="i-pause" d="M8 5v14M16 5v14" /><polygon class="i-play" points="7 4 19 12 7 20 7 4" />');
      p.play.addEventListener('click', function () {
        if (p.video.paused) {
          var pr = p.video.play();
          if (pr && pr.catch) pr.catch(function () { });
        } else p.video.pause();
        playing(p);
      });
      p.video.addEventListener('play', function () { playing(p); });
      p.video.addEventListener('pause', function () { playing(p); });
      bar.appendChild(p.play);
      p.snd = button('pip-snd', 'PIP sound',
        '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4z" /><path class="i-wave" d="M15.5 9.5a4.5 4.5 0 010 5" /><path class="i-mute" d="M17 9.5l5 5M22 9.5l-5 5" />');
      p.snd.addEventListener('click', toggleSound);
      bar.appendChild(p.snd);
    }
    var grow = button('pip-full', 'Full screen', '<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" />');
    grow.addEventListener('click', function () { full(p); });
    bar.appendChild(grow);
    var x = button('pip-close close-x', 'Close', '<path class="i-x1" d="M6 6l12 12" /><path class="i-x2" d="M18 6L6 18" />');
    x.addEventListener('click', function () { close(p); });
    bar.appendChild(x);
    el.appendChild(bar);
    var grip = doc.createElement('span');
    grip.className = 'pip-resize';
    grip.setAttribute('aria-hidden', 'true');
    el.appendChild(grip);
    handles(el);
    if (p.video) playing(p);

    el.addEventListener('pointerdown', function (ev) {
      front(p);
      var t = ev.target;
      if (ev.button || (t.closest && t.closest('.pip-btn'))) return;
      var seen = p.pts.has(ev.pointerId);
      p.pts.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      ev.preventDefault();
      if (p.pinch || (!seen && p.pts.size > 1)) {
        // a second finger: no matter where the first one was holding,
        // this is a pinch now. A third one just rides along.
        if (!p.pinch) startPinch(p);
        return;
      }
      var h = t.closest && t.closest('.pip-h');
      start(p, ev, h ? 'size:' + h.dataset.edge : t.closest && t.closest('.pip-resize') ? 'size:se' : 'move');
    });
    el.addEventListener('pointermove', function (ev) {
      if (p.pinch && p.pinch.ids.indexOf(ev.pointerId) >= 0) {
        pinchMove(p, ev);
        return;
      }
      var d = p.drag;
      if (!d || ev.pointerId !== d.id) return;
      var dx = ev.clientX - d.x, dy = ev.clientY - d.y;
      if (d.mode === 'move') {
        p.x = d.px + dx;
        p.y = d.py + dy;
      } else if (d.mode.slice(0, 5) === 'size:') {
        // The dominant axis of the drag sets the width, at the ratio;
        // a top or left edge moves x/y with it, so the opposite edge
        // stays put. fit() keeps MIN, the quarter and the window.
        var e = d.mode.slice(5), dxs = Math.abs(dx), dys = Math.abs(dy);
        var dw = (dxs >= dys ? dx * (e.indexOf('w') >= 0 ? -1 : 1) :
          dy * (e.indexOf('n') >= 0 ? -1 : 1) * p.ratio);
        var w = Math.max(d.pw + dw, MIN * (p.ratio >= 1 ? 1 : p.ratio));
        if (e.indexOf('n') >= 0) p.y = d.py + (d.ph - w / p.ratio);
        if (e.indexOf('w') >= 0) p.x = d.px + (d.pw - w);
        p.w = w;
      }
      fit(p);
    });
    function end(ev, cancel) {
      var pinching = p.pinch && p.pinch.ids.indexOf(ev.pointerId) >= 0;
      p.pts.delete(ev.pointerId);
      try { el.releasePointerCapture(ev.pointerId); } catch (err) { }
      if (pinching) {
        finishPinch(p, cancel);
        return;
      }
      if (!p.drag || ev.pointerId !== p.drag.id) return;
      p.drag = null;
      el.classList.remove('dragging');
    }
    el.addEventListener('pointerup', function (ev) { end(ev, false); });
    // The browser took the gesture (a system edge, a scroll it kept):
    // that says nothing about how big the PIP should be.
    el.addEventListener('pointercancel', function (ev) { end(ev, true); });
    el.addEventListener('dblclick', function (ev) {
      if (ev.target && ev.target.closest && (ev.target.closest('.pip-btn') || ev.target.closest('.pip-resize') || ev.target.closest('.pip-h'))) return;
      full(p);
    });
    el.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        close(p);
      } else if (ev.key === 'f' || ev.key === 'F') {
        ev.preventDefault();
        ev.stopPropagation();
        full(p);
      }
    });

    list.push(p);
    front(p);
    say('open', p);
    if (press) {
      // The drag that pulled it out goes on; with a second finger
      // still down — the pair that pinched a tile out — they go on
      // pinching this one instead, in its own pointer map.
      p.pts.set(press.id, { x: e.clientX, y: e.clientY });
      if (more) {
        p.pts.set(more.id, { x: more.x, y: more.y });
        startPinch(p);
      } else {
        start(p, { pointerId: press.id, clientX: press.x, clientY: press.y }, 'move');
        p.x += e.clientX - press.x;
        p.y += e.clientY - press.y;
      }
    }
    fit(p);
    if (!was) doc.body.appendChild(el);
    // Raised a frame later, from where it is now, so the shadow and the
    // lift ease in; at once when motion is to be reduced.
    if (reducedMotion.matches) el.classList.add('raised');
    else requestAnimationFrame(function () { el.classList.add('raised'); });
    if (p.img && source.url) {
      thumbLoader.load(p.img, pipPictureURL(source.url, p.w, p.h), function (ok) {
        if (ok) p.img.classList.add('ready');
      }, true);
    }
    if (r && source.from && source.from !== 'none' && !reducedMotion.matches && el.animate) {
      // Springs from the stretched shape it had over the tile into its
      // own, where it is now.
      var dx = r.left + r.width / 2 - (p.x + p.w / 2), dy = r.top + r.height / 2 - (p.y + p.h / 2);
      el.animate([
        { transform: 'translate(' + dx.toFixed(1) + 'px, ' + dy.toFixed(1) + 'px) ' + source.from + ' scale(' + (r.width / p.w).toFixed(4) + ', ' + (r.height / p.h).toFixed(4) + ')' },
        { transform: 'none' }
      ], { duration: PIP_SNAP_MS, easing: PIP_SPRING });
    }
    return p;
  }

  // Starts pulling source (as add takes it, with its rect) off the page:
  // a copy of it drawn over its rect, stretched as it's pulled
  // (move(dx, dy, both), see pipStretch), which either snaps free into
  // a picture in picture (free(press, e, center), which returns it) or
  // springs back into its place and goes (back()). Under reduced motion
  // it doesn't stretch: nothing shows until it's free.
  function pull(source) {
    var still = reducedMotion.matches, made = null, from = 'none';
    return {
      move: function (dx, dy, both) {
        if (still) return;
        if (!made) {
          made = copy(source);
          made.el.classList.add('pip-pull');
          made.el.setAttribute('aria-hidden', 'true');
          place(made.el, source.rect);
          doc.body.appendChild(made.el);
        }
        from = pipStretch(source.rect.width, source.rect.height, dx, dy, both);
        made.el.style.transform = from;
      },
      free: function (press, e, center, more) {
        var s = Object.assign({}, source, { center: center || source.center, from: from });
        if (made) { s.el = made.el; s.img = made.img; s.video = made.video; }
        made = null;
        return add(s, press, e, more);
      },
      back: function () {
        var m = made;
        made = null;
        if (!m) return;
        release(m);
        var gone = function () { m.el.remove(); };
        if (!m.el.animate || from === 'none') { gone(); return; }
        var a = m.el.animate([{ transform: from }, { transform: 'none' }], { duration: PIP_SNAP_MS, easing: PIP_SPRING });
        m.el.style.transform = '';
        a.onfinish = a.oncancel = gone;
      },
    };
  }

  addEventListener('resize', function () { list.forEach(fit); }, { passive: true });

  // The toolbar's sound button, beside density and theme; the option
  // is pip's own when a page has no toolbar to show it.
  var tbSound = doc.getElementById('pip-sound');
  if (tbSound) tbSound.addEventListener('click', toggleSound);
  applySound();

  return {
    add: add,
    pull: pull,
    // The pictures in picture, the front one last.
    all: function () { return list.map(function (p) { return p.el; }); },
  };
}

// The page's pictures in picture, the folder strips' and the grid's.
var pip = pips();
