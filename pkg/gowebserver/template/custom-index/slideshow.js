// ===== Slideshow =====
var slideshow = (function () {
  var dlg = $('ss'), stage = $('ss-stage');
  var frame = $('ss-frame'), btnAuto = $('ss-auto'), btnFull = $('ss-full'), btnOpen = $('ss-open'), btnDl = $('ss-dl');
  var btnPrev = $('ss-prev'), btnNext = $('ss-next'), strip = $('ss-strip');
  // The info panel's Move to trash is in the page only for a folder the
  // server lets this page write to (custom-index.html).
  var btnDel = $('ss-del');
  var ambient = Ambient($('ss-ambient'), function (src) { accent.from('ss', [{ el: src, w: 1 }]); });
  var RADIUS = 1, GAP = 24, AUTO_MS = 5000, STRIP_RADIUS = 12;

  var list = [], idx = 0, slides = new Map(), isOpen = false, closing = false;
  var W = 0, H = 0;
  var dx = 0;               // horizontal drag offset
  var zoom = { z: 1, x: 0, y: 0 };
  var auto = false, autoTimer = 0, chromeTimer = 0;

  var fullscreenEnabled = doc.fullscreenEnabled || doc.webkitFullscreenEnabled;
  btnFull.hidden = !fullscreenEnabled;
  if (btnDel) btnDel.hidden = !canTrash();

  // Whether the folder's items can be moved to the trash, as the item's
  // menu and the select mode ask it (select.js, mode.js): the delete
  // operation is on and the folder isn't read-only. (Write being on at
  // all is the template's gate, which also covers read-only folders.)
  function canTrash() {
    var w = CFG.write;
    return !!(w && w.ops && w.ops.delete && !w.readOnly);
  }

  // Whether a name can be typed for an item (info.js): the rename
  // operation is on and the folder isn't read-only. The rules say what
  // the Rename button covers; a typed name is the person's own, so they
  // say nothing here.
  function canRename() {
    var w = CFG.write;
    return !!(w && w.ops && w.ops.rename && !w.readOnly) && typeof renameTo === 'function';
  }

  function isFullscreen() {
    return !!(doc.fullscreenElement || doc.webkitFullscreenElement);
  }

  // ---- A video's dock (player.js) ----
  // The current slide's video plays with the dock over it. Where each
  // video was left is kept for the session (POS_KEY), and the page's
  // address says which video is on and where (vpHash), so it can be
  // shared and reopened there (openFromHash).
  var dock = VideoDock({
    // While the timeline is stretched into its strip of scenes, the
    // filmstrip stays as it is: neither coming up under it nor going,
    // which would move the dock (--ss-band) mid-gesture.
    scenes: function (on) { dlg.classList.toggle('scenes-up', on); },
    fullscreen: function () {
      if (!fullscreenEnabled) return;
      if (isFullscreen()) { exitFullscreen(); autoFs = false; } else toggleFullscreen();
    },
    isFullscreen: isFullscreen,
    slide: function (d) { step(d); },
    time: function (it, t, final) {
      savePos(it, t);
      if (!final) setHash(it, t);
    },
    activity: function () { showChrome(); }
  });
  var pendingAt = null, POS_KEY = 'gows-pos:';

  // ---- The info panel (info.js) ----
  // Docked, it takes room at the right (insets), so opening or closing
  // it lays the slides out again, the current one moving into place.
  var info = InfoPanel({
    layout: function () {
      if (!isOpen) return;
      var m = currentMedia(), a = m && m.getBoundingClientRect();
      relayoutSlides();
      renderStrip();
      if (!a || !a.width || reducedMotion.matches || !m.animate) return;
      var b = m.getBoundingClientRect();
      if (!b.width) return;
      var s = a.width / b.width;
      m.animate([
        { transform: 'translate(' + (a.left + a.width / 2 - b.left - b.width / 2) + 'px,' + (a.top + a.height / 2 - b.top - b.height / 2) + 'px) scale(' + s + ')' },
        { transform: m.style.transform || 'none' }
      ], { duration: 380, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' });
    },
    // The panel's Name is editable while rename is on (info.js): the
    // name typed goes to the server as the item's new one (write.js).
    rename: canRename() ? renameTo : null
  });

  function posKey(it) {
    return POS_KEY + location.pathname + '\n' + it.url;
  }
  function savePos(it, t) {
    try {
      var v = dock.current(), dur = v && isFinite(v.duration) ? v.duration : 0;
      // A video watched to its end starts over next time.
      if (t > 5 && !(dur && t > dur - 5)) sessionStorage.setItem(posKey(it), String(Math.round(t * 10) / 10));
      else sessionStorage.removeItem(posKey(it));
    } catch (e) { }
  }
  function resumeAt(it) {
    try {
      var t = parseFloat(sessionStorage.getItem(posKey(it)));
      return t > 0 ? t : null;
    } catch (e) {
      return null;
    }
  }
  // Only the fragment changes: the path and query are the page's own.
  function setHash(it, t) {
    if (!isOpen || closing) return;
    try { if (history.replaceState) history.replaceState(history.state, '', vpHash(it.name, t)); } catch (e) { }
  }
  function clearHash() {
    if (!/^#v=/.test(location.hash || '')) return;
    try { if (history.replaceState) history.replaceState(history.state, '', String(location.href).split('#')[0]); } catch (e) { }
  }

  // The current slide's video gets the dock; any other slide leaves it.
  function attachDock() {
    var it = list[idx], div = slides.get(idx), m = div && div.firstChild;
    dlg.classList.toggle('on-video', !!(it && it.video));
    if (!it || !it.video || !m || m.tagName !== 'VIDEO') {
      dock.detach();
      clearHash();
      return;
    }
    if (dock.current() !== m) {
      var at = pendingAt != null ? pendingAt : resumeAt(it);
      dock.attach(m, it, div, at);
      setHash(it, at || 0);
    }
    pendingAt = null;
    placeDock();
  }

  // The dock covers the current video: its box in the slide, as the
  // slide's padding centers it, cut to the slide's room when the video
  // is larger (filling the screen).
  function placeDock() {
    var div = slides.get(idx), m = div && div.firstChild;
    if (!m || dock.current() !== m) return;
    var p = insets(true);
    var w = parseFloat(m.style.width) || 0, h = parseFloat(m.style.height) || 0;
    var x = p.l + (W - p.l - p.r - w) / 2, y = p.t + (H - p.t - p.b - h) / 2;
    var x0 = Math.max(x, p.l), y0 = Math.max(y, p.t);
    var x1 = Math.min(x + w, W - p.r), y1 = Math.min(y + h, H - p.b);
    dockAt = { x: x0, y: y0 };
    dock.place({ x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) });
    stripInline();
  }

  // Opens the slideshow on the video the address names (vpHash), at its
  // time, as a shared link asks. False when it names none in the folder.
  function openFromHash() {
    var h = vpParseHash(location.hash);
    if (!h) return false;
    var it = null;
    vis.videos.forEach(function (x) { if (!it && x.name === h.v) it = x; });
    if (!it) return false;
    open(vis.videos, it.pos, null, false, h.t);
    return true;
  }

  // Must run inside a click or key press; browsers only grant
  // fullscreen during a user gesture. A refusal leaves the slideshow
  // open in the window. The frame goes fullscreen, not the dialog:
  // requestFullscreen always rejects on a <dialog>.
  function enterFullscreen() {
    if (!fullscreenEnabled || isFullscreen()) return;
    try {
      var p = (frame.requestFullscreen || frame.webkitRequestFullscreen).call(frame);
      if (p && p.catch) p.catch(function () { });
    } catch (e) { }
  }

  function exitFullscreen() {
    if (isFullscreen()) (doc.exitFullscreen || doc.webkitExitFullscreen).call(doc);
  }

  // Autoplay goes fullscreen, and on a phone opening the gallery does
  // too, unless the viewer turned that off. Only the fullscreen button
  // (or F) changes the preference: leaving with Esc doesn't, since
  // people press Esc on the way to closing the slideshow. autoFs says
  // whether the full screen now on screen was entered by the page
  // itself, which is the one refusing it switches off for next time.
  var FULLSCREEN_KEY = 'gows-slideshow-fullscreen';
  var autoFs = false;
  function wantsFullscreen() {
    return store(FULLSCREEN_KEY) !== 'off';
  }

  // The button enters full screen fitted (inner), then each press
  // moves on: outer (fill the screen), and out of full screen. Its
  // icon shows the mode, and its label what the next press does.
  var FIT_MODES = ['inner', 'outer'], fitMode = 'inner';
  var FULL_ICONS = {
    window: '<svg viewBox="0 0 24 24"><path class="i-tl" d="M4 9V4h5"/><path class="i-tr" d="M20 9V4h-5"/><path class="i-bl" d="M4 15v5h5"/><path class="i-br" d="M20 15v5h-5"/></svg>',
    inner: '<svg viewBox="0 0 24 24"><g class="i-in"><path d="M9 4v5H4"/><path d="M15 4v5h5"/><path d="M9 20v-5H4"/><path d="M15 20v-5h5"/></g></svg>',
    outer: '<svg viewBox="0 0 24 24"><g class="i-fill"><path class="i-l" d="M3 9v6"/><path class="i-r" d="M21 9v6"/>' +
      '<path class="i-t" d="M6 6h12"/><path class="i-b" d="M6 18h12"/></g></svg>'
  };
  var FULL_LABELS = {
    window: 'Full screen',
    inner: 'Fill the screen',
    outer: 'Exit full screen'
  };

  function toggleFullscreen() {
    if (!isFullscreen()) {
      fitMode = FIT_MODES[0];
      enterFullscreen();
      store(FULLSCREEN_KEY, null);
      autoFs = false;
      return;
    }
    var next = FIT_MODES.indexOf(fitMode) + 1;
    if (next < FIT_MODES.length) {
      fitMode = FIT_MODES[next];
      syncFullscreenButton();
      relayoutSlides();
      return;
    }
    exitFullscreen();
    if (autoFs) store(FULLSCREEN_KEY, 'off');
    autoFs = false;
  }

  var shownFull = null;
  function syncFullscreenButton() {
    var on = isFullscreen();
    if (!on) fitMode = FIT_MODES[0];
    var state = on ? fitMode : 'window';
    btnFull.setAttribute('aria-label', FULL_LABELS[state]);
    if (shownFull !== state) {
      btnFull.innerHTML = FULL_ICONS[state];
      shownFull = state;
    }
    dlg.classList.toggle('is-fs', on);
    // The page's scrollbar gutter would leave a stripe down the screen.
    root.classList.toggle('ss-fs', on);
    if (!on) hideStrip();
  }
  // Entering or leaving full screen changes the room the media has,
  // measured once the page has dropped its scrollbar's gutter.
  doc.addEventListener('fullscreenchange', syncFullscreenButton);
  doc.addEventListener('webkitfullscreenchange', syncFullscreenButton);
  doc.addEventListener('fullscreenchange', function () { if (isOpen) relayoutSlides(); });
  doc.addEventListener('webkitfullscreenchange', function () { if (isOpen) relayoutSlides(); });

  function measure() {
    W = stage.clientWidth;
    H = stage.clientHeight;
    info.fit(W, H);
  }

  // A stage too small to show a picture beside its controls: phones in
  // either orientation, and any window that short. The first two numbers
  // are the widest a phone gets, the last the shortest.
  function tinyStage() {
    return W < 700 || H < 500;
  }

  // A phone: a touch screen, and a stage too small for the windowed
  // view. Its gallery opens full screen, where a windowed one is barely
  // bigger than the thumbnail it opened from.
  function isPhone() {
    return !finePointer.matches && tinyStage();
  }

  // Space reserved around a slide for the controls; phones go edge to
  // edge. video says the slide is a video, which keeps its own controls.
  // A docked info panel takes its room at the right (the next button
  // moves left of it, in the stylesheet).
  function insets(video) {
    // An info sheet over the bottom of a small stage takes the room
    // below instead, so the photo shows above it.
    var room = info.room(), below = info.roomBelow();
    // In full screen the controls float over the media instead, a
    // video's too: it covers the screen, and the filmstrip comes up
    // over it (stripZone).
    if (tinyStage() || isFullscreen()) return { t: 0, r: room, b: below, l: 0 };
    return { t: 76, r: 96 + room, b: Math.max(CFG.thumbs ? 104 : 64, below), l: 96 };
  }

  // ---- The filmstrip and a video's own controls ----
  // Edge to edge, a video's controls (its scrubber along the bottom)
  // are right where the filmstrip comes up. In full screen with a
  // mouse, only the screen's very bottom edge (STRIP_EDGE), under the
  // dock's buttons, brings the strip up over a video, and the dock
  // moves up above it while it's there (--ss-band). Without a mouse
  // there's no edge to push against: a full-screen video shows no strip
  // (no-strip), nor does one on a stage too small to show both
  // (tinyStage: a phone, or a window that small, where even the
  // windowed strip sits on the video's bottom edge). Swiping and the
  // keys still move on.
  function hasStrip() {
    return CFG.thumbs && list.length > 1;
  }
  // In full screen with a mouse, over a video, the strip doesn't come up
  // from the bottom edge, which moved the dock and its bar up out of its
  // way: it sits in the dock's own row, shrunk, between the play button
  // and time at the left and the controls at the right (the row's gap,
  // .vd-gap; strip-inline, at --ss-in-*), and comes and goes with the
  // dock. Too narrow a gap, and it isn't shown.
  // Where the gap is is measured within the dock, and placed from where
  // the dock rests in its slide (dockAt, from placeDock), not from where
  // it is on screen: a slide just moved to is still sliding in, and its
  // dock with it, so the screen would put the strip off to the side, out
  // of reach of the pointer.
  var STRIP_INLINE_MIN = 120, STRIP_INLINE_STEP = 41, inlineW = 0, dockAt = { x: 0, y: 0 };
  function stripInline() {
    var gap = dock.el.querySelector('.vd-gap'), row = dock.el.querySelector('.vd-row');
    var on = !!(isOpen && isFullscreen() && finePointer.matches && hasStrip() && list[idx] && list[idx].video && dock.current() && gap && row);
    var w = 0;
    if (on) {
      var g = gap.getBoundingClientRect(), r = row.getBoundingClientRect(), d = dock.el.getBoundingClientRect();
      var fh = frame.getBoundingClientRect().height;
      w = Math.round(g.width - 12);
      on = g.width >= STRIP_INLINE_MIN;
      if (on) {
        dlg.style.setProperty('--ss-in-l', Math.round(dockAt.x + g.left - d.left + 6) + 'px');
        dlg.style.setProperty('--ss-in-w', w + 'px');
        dlg.style.setProperty('--ss-in-b', Math.round(fh - (dockAt.y + r.top - d.top + r.height / 2) - 22) + 'px');
      }
    }
    var was = dlg.classList.contains('strip-inline');
    if (on && !was) hideStrip();
    dlg.classList.toggle('strip-inline', on);
    // As many thumbnails as fit in it.
    if (on !== was || (on && Math.abs(w - inlineW) >= STRIP_INLINE_STEP)) {
      inlineW = on ? w : 0;
      renderStrip();
    }
  }

  // The row's gap changes as the controls beside it do (the chapter's
  // title, a group coming or going).
  if (window.ResizeObserver) new ResizeObserver(function () { if (isOpen) stripInline(); }).observe(dock.el.querySelector('.vd-gap'));

  // The strip's height and the padding under it, as laid out: the
  // padding grows with the screen's safe area (an iPad's home bar).
  function stripBand() {
    var pad = parseFloat(getComputedStyle(strip.parentNode).paddingBottom) || 0;
    return strip.offsetHeight + pad;
  }
  function stripRoom() {
    var none = !!(hasStrip() && list[idx] && list[idx].video &&
      (tinyStage() || (isFullscreen() && !finePointer.matches)));
    // Hiding the strip under the focus would drop it on the body, out
    // of reach of the dialog's keys.
    if (none && strip.contains(doc.activeElement)) dlg.focus();
    dlg.classList.toggle('no-strip', none);
  }

  function fitRect(nw, nh, maxUp, video) {
    var p = insets(video);
    var bw = W - p.l - p.r, bh = H - p.t - p.b;
    // A video filling the screen takes the whole box and covers it
    // with its picture (sizeMedia), so its controls stay on screen.
    if (video && isFullscreen() && fitMode !== 'inner') return { w: bw, h: bh, x: p.l, y: p.t };
    // Outer covers the screen, whatever the size.
    var f = isFullscreen() && fitMode !== 'inner' ?
      Math.max(bw / nw, bh / nh) : Math.min(bw / nw, bh / nh, maxUp);
    var w = nw * f, h = nh * f;
    return { w: w, h: h, x: p.l + (bw - w) / 2, y: p.t + (bh - h) / 2 };
  }

  function sizeMedia(el) {
    var nw = el.naturalWidth || el.videoWidth, nh = el.naturalHeight || el.videoHeight;
    var video = el.tagName === 'VIDEO';
    if (video) el.style.objectFit = isFullscreen() && fitMode !== 'inner' ? 'cover' : '';
    if (!nw || !nh) {
      if (video) {
        var p = insets(true);
        el.style.width = Math.min(W - p.l - p.r, 960) + 'px';
        el.style.height = Math.min(H - p.t - p.b, 540) + 'px';
      }
      return;
    }
    // A photo is enlarged at most twice, so a small one isn't blown up
    // into a blur; a video in full screen fits the screen, as players do.
    var r = fitRect(nw, nh, el._thumb || (video && isFullscreen()) ? Infinity : 2, video);
    el.style.width = r.w + 'px';
    el.style.height = r.h + 'px';
  }

  function makeSlide(k) {
    var it = list[k];
    var div = doc.createElement('div');
    div.className = 'slide';
    var p = insets(it.video);
    div.style.padding = p.t + 'px ' + p.r + 'px ' + p.b + 'px ' + p.l + 'px';
    if (it.video) {
      var v = doc.createElement('video');
      // The dock is its controls (attachDock).
      v.controls = false;
      v.playsInline = true;
      v.preload = 'metadata';
      v.addEventListener('loadedmetadata', function () {
        sizeMedia(v);
        placeDock();
        if (auto && list[idx] === it) v.play().catch(function () { });
      });
      v.addEventListener('loadeddata', function () { if (list[idx] === it) ambient.show(v); });
      // The backdrop and the accent follow the picture as it plays, as
      // the page's follow what's scrolled onto the screen.
      v.addEventListener('timeupdate', function () { if (list[idx] === it) videoAmbient(v, false); });
      v.addEventListener('seeked', function () { if (list[idx] === it) videoAmbient(v, true); });
      v.addEventListener('ended', function () { if (auto && list[idx] === it) step(1, true); });
      if (CFG.videoThumbs) v.poster = previewURL(it);
      // A neighbor's video waits for the current slide (loadNeighbors).
      if (k === idx) v.src = it.url; else v._pendingSrc = it.url;
      sizeMedia(v);
      div.appendChild(v);
    } else {
      var img = doc.createElement('img');
      img.alt = it.name;
      img.decoding = 'async';
      img.draggable = false;
      // The slide being opened loads first; its neighbors wait.
      img.fetchPriority = k === idx ? 'high' : 'low';
      var preview = previewURL(it);
      img._thumb = preview !== it.url;
      img._box = PREVIEW_PX;
      img.onload = function () {
        img.onload = null;
        settleSize(img);
        sizeMedia(img);
        img._amb = ambientSource(img);
        img.classList.add('ready');
        if (list[idx] === it) {
          ambient.show(img._amb);
          upgrade(div, it);
        }
      };
      img.src = preview;
      div.appendChild(img);
    }
    // What the slide shows, for write.js, which knows a row by its
    // _file and a tile by its _item (tombedAt).
    div._item = it;
    // On its way to the trash (write.js): the slide says so, as the
    // item's row and its tile do.
    var tomb = tombFor(it.name);
    if (tomb) drawTomb(div, it.name, tomb, false);
    div._k = k;
    return div;
  }

  // ---- Sharper versions of the current photo ----
  // A slide first shows the preview (PREVIEW_PX, shared by every
  // screen). The current slide then upgrades to the smallest version
  // that fills it on this screen: nothing more if the preview does, a
  // SHARP_PX server thumbnail if that does, else the original. The
  // original (often many megabytes and tens of megapixels) otherwise
  // loads only on zooming in. Each version is decoded off the main
  // thread before it replaces the one on screen, so the swap is
  // instant, and a download is dropped when its slide stops being
  // current.
  var SHARP_PX = 2048;

  // A thumbnail smaller than its box in both directions wasn't
  // shrunk (inside never enlarges): it's the original's full size, so
  // it's sized like the original, never blown up past twice.
  function settleSize(img) {
    if (img._thumb && img.naturalWidth < img._box && img.naturalHeight < img._box) img._thumb = false;
  }

  function upgrade(div, it, original) {
    var img = div && div.firstChild;
    if (!img || img.tagName !== 'IMG' || !img._thumb) return;
    if (div._pending) {
      // The original takes over from a smaller version on its way.
      if (!original || div._pending._original) return;
      cancelUpgrade(div);
    }
    var target;
    if (original) {
      target = { url: it.url, box: Infinity };
    } else {
      var shown = fitRect(img.naturalWidth, img.naturalHeight, Infinity);
      var need = Math.max(shown.w, shown.h) * Math.min(window.devicePixelRatio || 1, 3);
      if (need <= img._box) return;
      target = need <= SHARP_PX && img._box < SHARP_PX ?
        { url: it.url + '?width=' + SHARP_PX + '&height=' + SHARP_PX + '&fit=inside', box: SHARP_PX } :
        { url: it.url, box: Infinity };
    }
    var hi = new Image();
    hi.alt = img.alt;
    hi.draggable = false;
    hi.fetchPriority = 'high';
    hi._original = target.box === Infinity;
    div._pending = hi;
    hi.src = target.url;
    var swap = function () {
      if (div._pending !== hi) return;
      div._pending = null;
      var cur = div.firstChild;
      if (!cur || !cur.isConnected) return;
      hi._thumb = target.box !== Infinity;
      hi._box = target.box;
      settleSize(hi);
      hi._amb = cur._amb;
      hi.className = cur.className;
      hi.style.cssText = cur.style.cssText;
      div.replaceChild(hi, cur);
      cur.removeAttribute('src');
      sizeMedia(hi);
      // Don't shrink a zoomed photo out from under the viewer.
      if (slides.get(idx) === div) applyZoom(false);
    };
    // decode() can reject for a loaded image (some browsers do for
    // very large ones); it still swaps in, decoded when painted.
    hi.decode().then(swap, function () {
      if (hi.complete && hi.naturalWidth) swap();
      else if (div._pending === hi) div._pending = null;
    });
  }

  // A playing video's colors, taken again every AMBIENT_EVERY ms of
  // playing, or at once after a seek.
  var AMBIENT_EVERY = 3000;
  function videoAmbient(v, now) {
    var t = Date.now();
    if (v.readyState < 2 || (!now && t - (v._ambAt || 0) < AMBIENT_EVERY)) return;
    v._ambAt = t;
    ambient.reset();
    ambient.show(v);
  }

  function cancelUpgrade(div) {
    if (!div || !div._pending) return;
    div._pending.removeAttribute('src');
    div._pending = null;
  }

  // A tiny copy of a photo for the backdrop and accent color, drawn
  // once from the preview. Drawing the on-screen image each time
  // would redraw (and possibly first decode) the full original on the
  // main thread, mid-transition.
  function ambientSource(img) {
    var c = doc.createElement('canvas');
    c.width = 32;
    c.height = 24;
    try {
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    } catch (e) {
      return img;
    }
    return c;
  }

  function unmountSlide(div) {
    cancelUpgrade(div);
    var m = div.firstChild;
    if (m && m.tagName === 'VIDEO') { m.pause(); m.removeAttribute('src'); m.load(); }
    else if (m) m.removeAttribute('src');
    div.remove();
  }

  // Only the current slide and its neighbors exist, so memory stays
  // flat no matter how many items the folder has.
  function mountWindow() {
    slides.forEach(function (div, k) {
      if (Math.abs(k - idx) > RADIUS) { unmountSlide(div); slides.delete(k); }
    });
    for (var k = Math.max(0, idx - RADIUS); k <= Math.min(list.length - 1, idx + RADIUS); k++) {
      if (!slides.has(k)) {
        var div = makeSlide(k);
        div.style.transform = 'translate3d(' + ((k - idx) * (W + GAP)) + 'px,0,0)';
        slides.set(k, div);
        stage.appendChild(div);
      }
    }
    var cur = slides.get(idx);
    var m = cur && cur.firstChild;
    if (m && m._pendingSrc) loadVideo(m);
    loadNeighborsAfter(m);
    if (m && m.tagName === 'IMG' && m.classList.contains('ready')) { ambient.show(m._amb || m); upgrade(cur, list[idx]); }
    // The new current slide's preview, if still loading, jumps the
    // queue ahead of its neighbors'.
    if (m && m.tagName === 'IMG') m.fetchPriority = 'high';
    if (m && m.tagName === 'VIDEO' && m.readyState >= 2) ambient.show(m);
    attachDock();
  }

  function loadVideo(v) {
    v.src = v._pendingSrc;
    v._pendingSrc = null;
  }

  // The neighbors' videos load once the current slide's video shows a
  // frame (or soon after, if it doesn't): a video starting up is held
  // back by every other one loading beside it, and on an iPad by a lot.
  // A photo's neighbors load at once.
  var NEIGHBORS_AFTER = 3000, neighborsTimer = 0, neighborsWait = null;
  function loadNeighborsAfter(m) {
    clearTimeout(neighborsTimer);
    if (neighborsWait) neighborsWait.removeEventListener('loadeddata', loadNeighbors);
    neighborsWait = null;
    if (!m || m.tagName !== 'VIDEO' || m.readyState >= 2) { loadNeighbors(); return; }
    neighborsWait = m;
    m.addEventListener('loadeddata', loadNeighbors, { once: true });
    neighborsTimer = setTimeout(loadNeighbors, NEIGHBORS_AFTER);
  }

  function loadNeighbors() {
    clearTimeout(neighborsTimer);
    if (neighborsWait) neighborsWait.removeEventListener('loadeddata', loadNeighbors);
    neighborsWait = null;
    slides.forEach(function (div) {
      var v = div.firstChild;
      if (v && v._pendingSrc) loadVideo(v);
    });
  }

  function position(ms) {
    slides.forEach(function (div, k) {
      div.style.transition = ms ? 'transform ' + ms + 'ms var(--ease)' : 'none';
      div.style.transform = 'translate3d(' + ((k - idx) * (W + GAP) + dx) + 'px,0,0)';
    });
  }

  function currentMedia() {
    var div = slides.get(idx);
    return div && div.firstChild;
  }

  function updateInfo() {
    var it = list[idx];
    $('ss-name').textContent = it.name;
    $('ss-sub').innerHTML = '<span>' + numFmt.format(idx + 1) + ' of ' + numFmt.format(list.length) + '</span>' +
      '<span>' + fmtBytes(it.size) + '</span><span>' + dateFmt.format(new Date(it.t * 1000)) + '</span>';
    btnOpen.href = it.url;
    btnDl.href = it.url;
    btnDl.setAttribute('download', it.name);
    btnPrev.disabled = idx === 0;
    btnNext.disabled = idx === list.length - 1;
    renderStrip();
    info.show(it);
  }

  // Swaps a filmstrip thumbnail that didn't load for the placeholder.
  function stripThumbDone(b) {
    return function (ok) {
      if (ok) { b.classList.add('ready'); return; }
      b.textContent = '';
      b._img = null;
      b.classList.remove('vid');
      b.classList.add('err');
    };
  }

  // A filmstrip thumbnail with the gap to the next (.ss-strip in the
  // stylesheet), and the padding either side of the strip.
  var STRIP_STEP = 60, STRIP_MARGIN = 28;
  function renderStrip() {
    if (!CFG.thumbs) return;
    strip.hidden = list.length < 2;
    stripRoom();
    // As many either side of the current one as fit across the
    // window, up to STRIP_RADIUS.
    var inline = dlg.classList.contains('strip-inline');
    var room = inline ? inlineW : innerWidth - info.room() - STRIP_MARGIN, perStep = inline ? STRIP_INLINE_STEP : STRIP_STEP;
    var radius = Math.max(1, Math.min(STRIP_RADIUS, Math.floor((room / perStep - 1) / 2)));
    var lo = Math.max(0, idx - radius), hi = Math.min(list.length - 1, idx + radius);
    var keep = {};
    Array.prototype.slice.call(strip.children).forEach(function (b) {
      if (b._k < lo || b._k > hi) { if (b._img) thumbLoader.cancel(b._img); b.remove(); }
      else keep[b._k] = b;
    });
    var before = strip.firstChild;
    for (var k = lo; k <= hi; k++) {
      var b = keep[k];
      if (!b) {
        b = doc.createElement('button');
        b.type = 'button';
        b._k = k;
        b.setAttribute('aria-label', list[k].name);
        // A video's play icon is its placeholder until the thumbnail
        // fades in over it (a photo's is the picture icon, in CSS).
        if (list[k].video) b.classList.add('vid');
        if (list[k].video && !CFG.videoThumbs) {
          b.innerHTML = svgUse('ui-play');
        } else {
          b.innerHTML = (list[k].video ? svgUse('ui-play') : '') + '<img alt="" decoding="async" fetchpriority="low">';
          b._img = b.lastChild;
          b._img._diagKind = 'strip';
          // Ahead of the grid's, which the slideshow covers.
          thumbLoader.load(b._img, tileThumbURL(list[k], 0), stripThumbDone(b), true, list[k].video);
        }
      }
      if (b !== before) strip.insertBefore(b, before); else before = before.nextSibling;
      if (k === idx) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
      // On its way to the trash: the thumbnail says so too, dimmed, its
      // slide carrying the tombstone itself.
      b.classList.toggle('trashing', !!tombFor(list[k].name));
    }
    diagStrip('strip');
  }

  // For diagnostics: what the filmstrip looks like now.
  function diagStrip(ev) {
    if (!CFG.diag) return;
    var r = strip.getBoundingClientRect(), bottom = strip.parentNode;
    var cs = getComputedStyle(strip), bcs = getComputedStyle(bottom);
    var loading = 0;
    strip.querySelectorAll('img').forEach(function (im) { if (im._thumb) loading++; });
    diag(ev, {
      idx: idx, count: list.length, radius: STRIP_RADIUS, children: strip.children.length,
      ready: strip.querySelectorAll('.ready').length, err: strip.querySelectorAll('.err').length, loading: loading,
      hidden: strip.hidden, fs: isFullscreen(), stripOn: dlg.classList.contains('strip-on'),
      rect: [Math.round(r.top), Math.round(r.height), Math.round(r.width), innerHeight],
      display: cs.display + ',' + bcs.display + ',' + cs.visibility + ',' + bcs.visibility,
      opacity: cs.opacity + ',' + bcs.opacity, vw: innerWidth, vh: innerHeight
    });
  }
  if (CFG.diag) setInterval(function () { if (isOpen) diagStrip('strip-state'); }, 5000);

  strip.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (b) go(b._k, 420);
  });

  // ---- Strip in full screen ----
  // Hidden until the pointer or a finger comes within STRIP_ZONE px
  // of the bottom edge, and over a video, until the mouse reaches the
  // edge itself (STRIP_EDGE), below the dock's buttons. It goes again
  // shortly after the pointer leaves that area (over a video, the
  // strip), or a while after a touch.
  var STRIP_ZONE = 120, STRIP_EDGE = 6, stripTimer = 0;
  function revealStrip(hideAfter) {
    // How far the dock moves up out of the strip's way.
    dlg.style.setProperty('--ss-band', stripBand() + 'px');
    dlg.classList.add('strip-on');
    clearTimeout(stripTimer);
    stripTimer = hideAfter ? setTimeout(hideStrip, hideAfter) : 0;
  }
  function hideStrip() {
    clearTimeout(stripTimer);
    stripTimer = 0;
    dlg.classList.remove('strip-on');
  }
  function stripZone(e) {
    if (!isFullscreen() || strip.hidden || dlg.classList.contains('no-strip') || dlg.classList.contains('scenes-up') ||
      dlg.classList.contains('strip-inline')) return;
    var bottom = frame.getBoundingClientRect().bottom, top = bottom - STRIP_ZONE;
    var m = currentMedia();
    if (m && m.tagName === 'VIDEO') top = bottom - (dlg.classList.contains('strip-on') ? stripBand() : STRIP_EDGE);
    var near = e.clientY > top;
    if (e.pointerType !== 'mouse') {
      if (near) revealStrip(3000);
    } else if (near) {
      revealStrip(0);
    } else if (dlg.classList.contains('strip-on') && !stripTimer) {
      stripTimer = setTimeout(hideStrip, 400);
    }
  }
  dlg.addEventListener('pointermove', stripZone);
  dlg.addEventListener('pointerdown', stripZone);

  function durationFor(v) {
    return Math.round(420 - Math.min(Math.abs(v || 0), 2) * 110);
  }

  function go(k, ms) {
    if (k < 0 || k >= list.length) { dx = 0; position(320); return; }
    var prev = currentMedia();
    if (prev && prev.tagName === 'VIDEO') prev.pause();
    resetZoom(false);
    // Stepping on drops the sharper download of the slide being left,
    // so quick steps don't pile up big downloads ahead of the next.
    cancelUpgrade(slides.get(idx));
    idx = k;
    dx = 0;
    mountWindow();
    position(ms === undefined ? 420 : ms);
    updateInfo();
    playCurrentVideo();
    if (auto) scheduleAuto();
  }

  function playCurrentVideo() {
    var m = currentMedia();
    if (m && m.tagName === 'VIDEO') m.play().catch(function () { });
  }

  function step(d, wrap) {
    var k = idx + d;
    if (wrap && k >= list.length) k = 0;
    go(k);
  }

  // ---- Zoom ----
  function applyZoom(animate) {
    var m = currentMedia();
    if (!m || m.tagName !== 'IMG') return;
    m.style.transition = animate ? 'transform 0.32s var(--ease)' : 'none';
    m.style.transform = zoom.z === 1 && !zoom.x && !zoom.y ? '' : 'translate3d(' + zoom.x + 'px,' + zoom.y + 'px,0) scale(' + zoom.z + ')';
    var s = slides.get(idx);
    if (s) s.classList.toggle('zoomed', zoom.z > 1);
  }

  function resetZoom(animate) {
    zoom = { z: 1, x: 0, y: 0 };
    applyZoom(animate);
  }

  function clampPan() {
    var m = currentMedia();
    if (!m) return;
    var w = parseFloat(m.style.width) * zoom.z, h = parseFloat(m.style.height) * zoom.z;
    var mx = Math.max(0, (w - W) / 2), my = Math.max(0, (h - H) / 2);
    // Offsets are relative to the slide's own center, which sits
    // off the stage center when the insets are uneven.
    zoom.x = Math.max(-mx, Math.min(mx, zoom.x));
    zoom.y = Math.max(-my, Math.min(my, zoom.y));
  }

  // Zoom to z keeping the screen point (px, py) fixed.
  function zoomAt(z, px, py, base, animate) {
    var m = currentMedia();
    if (!m || m.tagName !== 'IMG' || !m.classList.contains('ready')) return;
    base = base || zoom;
    z = Math.max(1, Math.min(8, z));
    var r = m.getBoundingClientRect();
    var cx = r.left + r.width / 2 - zoom.x, cy = r.top + r.height / 2 - zoom.y;
    zoom = {
      z: z,
      x: px - cx - (px - cx - base.x) * z / base.z,
      y: py - cy - (py - cy - base.y) * z / base.z
    };
    if (z === 1) { zoom.x = 0; zoom.y = 0; }
    clampPan();
    applyZoom(animate);
    // Zoomed in, the detail is worth the original's download.
    if (zoom.z > 1.2) upgrade(slides.get(idx), list[idx], true);
  }

  // ---- Gestures (one Pointer Events path for touch, pen and mouse) ----
  var pointers = new Map(), g = null, pinch = null, lastTap = null, tapTimer = 0;

  stage.addEventListener('pointerdown', function (e) {
    if (e.target.closest && e.target.closest('.vdock')) return;
    if (e.button > 0) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      var p = Array.from(pointers.values());
      pinch = {
        d: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y),
        mx: (p[0].x + p[1].x) / 2, my: (p[0].y + p[1].y) / 2,
        base: { z: zoom.z, x: zoom.x, y: zoom.y }
      };
      if (g && g.mode === 'swipe') { dx = 0; position(250); }
      g = null;
      return;
    }
    if (pointers.size > 2) return;
    g = { mode: 'pending', x0: e.clientX, y0: e.clientY, t0: performance.now(), lx: e.clientX, ly: e.clientY, lt: performance.now(), vx: 0, vy: 0, zx: zoom.x, zy: zoom.y, type: e.pointerType };
    // A mouse on a video only clicks it: dragging it pages or dismisses
    // nothing.
    if (e.target.tagName === 'VIDEO' && e.pointerType === 'mouse') g.still = true;
  });

  stage.addEventListener('pointermove', function (e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size === 2) {
      var p = Array.from(pointers.values());
      var d = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
      var mx = (p[0].x + p[1].x) / 2, my = (p[0].y + p[1].y) / 2;
      zoomAt(pinch.base.z * d / pinch.d, pinch.mx, pinch.my, pinch.base, false);
      zoom.x += mx - pinch.mx; zoom.y += my - pinch.my;
      clampPan();
      applyZoom(false);
      return;
    }
    if (!g) return;
    var now = performance.now(), dt = Math.max(1, now - g.lt);
    g.vx = g.vx * 0.3 + ((e.clientX - g.lx) / dt) * 0.7;
    g.vy = g.vy * 0.3 + ((e.clientY - g.ly) / dt) * 0.7;
    g.lx = e.clientX; g.ly = e.clientY; g.lt = now;
    var mx2 = e.clientX - g.x0, my2 = e.clientY - g.y0;
    if (g.mode === 'pending' && Math.hypot(mx2, my2) > 8) {
      if (g.still) g.mode = 'none';
      else if (zoom.z > 1) g.mode = 'pan';
      else if (Math.abs(mx2) >= Math.abs(my2)) g.mode = 'swipe';
      else if (my2 > 0) g.mode = 'dismiss';
      else g.mode = 'none';
      try { stage.setPointerCapture(e.pointerId); } catch (err) { }
      showChrome();
    }
    if (g.mode === 'swipe') {
      var atEdge = (mx2 > 0 && idx === 0) || (mx2 < 0 && idx === list.length - 1);
      dx = atEdge ? mx2 / (1 + Math.abs(mx2) / (W * 0.25)) : mx2;
      position(0);
    } else if (g.mode === 'pan') {
      zoom.x = g.zx + mx2; zoom.y = g.zy + my2;
      clampPan();
      applyZoom(false);
    } else if (g.mode === 'dismiss') {
      var f = Math.min(1, Math.max(0, my2) / H);
      var cur = slides.get(idx);
      if (cur) {
        cur.style.transition = 'none';
        cur.style.transform = 'translate3d(' + mx2 * 0.5 + 'px,' + my2 + 'px,0) scale(' + (1 - f * 0.35) + ')';
      }
      dlg.querySelector('.ss-bg').style.opacity = String(1 - f * 1.5);
    }
  });

  var DISMISS_FLICK = 48;
  function pointerEnd(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pinch) {
      if (pointers.size < 2) {
        pinch = null;
        if (zoom.z < 1.05) resetZoom(true);
      }
      return;
    }
    if (!g) return;
    var gs = g;
    g = null;
    var mx = e.clientX - gs.x0, my = e.clientY - gs.y0;
    if (gs.mode === 'swipe') {
      if ((mx < -W * 0.18 || gs.vx < -0.45) && idx < list.length - 1) go(idx + 1, durationFor(gs.vx));
      else if ((mx > W * 0.18 || gs.vx > 0.45) && idx > 0) go(idx - 1, durationFor(gs.vx));
      else { dx = 0; position(320); }
    } else if (gs.mode === 'dismiss') {
      // A flick counts only once it has gone somewhere: a finger
      // that slides a little as it taps is still a tap's.
      if (my > H * 0.18 || (gs.vy > 0.6 && my > DISMISS_FLICK)) requestClose();
      else {
        dlg.querySelector('.ss-bg').style.opacity = '';
        position(320);
      }
    } else if (gs.mode === 'pan') {
      clampPan();
      applyZoom(true);
    } else if (gs.mode === 'pending' && e.type === 'pointerup') {
      tap(e.clientX, e.clientY, gs.type, e.target);
    }
  }
  stage.addEventListener('pointerup', pointerEnd);
  stage.addEventListener('pointercancel', pointerEnd);

  // ---- Taps ----
  // A tap waits out TAP_MS for a second one, which makes it a double
  // tap: on a photo that zooms; on a video, on its left or right third,
  // it skips back or on by SKIP_S seconds, and each tap more on that
  // side within TAP_MS of the last skips as much again (three taps are
  // twenty seconds). Its middle third, the dock's band and the room
  // around the video skip nothing: a double tap there is one tap.
  //
  // A single tap is what's left once no second one came: on a touch
  // screen it shows or hides the controls; a mouse plays or pauses a
  // video, and closes the slideshow from the room around the slide,
  // but only out of full screen and away from the controls (nearControl),
  // so a click that misses a button never leaves. Full screen ends only
  // when asked: its button, F, Escape, the browser's own way out, or a
  // swipe down.
  var TAP_MS = 300, SKIP_S = 10, NEAR_PX = 32;
  var skipRun = null;

  // Where a tap at (x, y) is on the current video: -1 or 1 on its left
  // or right third, 0 anywhere else on a video's slide, null on a photo.
  function tapZone(x, y) {
    var m = currentMedia();
    if (!m || m.tagName !== 'VIDEO' || dock.current() !== m) return null;
    if (dock.covers(x, y)) return 0;
    // Filling the screen, the video runs past its edges: its thirds
    // are of the part that's seen.
    var r = m.getBoundingClientRect(), f = frame.getBoundingClientRect();
    var left = Math.max(r.left, f.left), right = Math.min(r.right, f.width ? f.right : r.right);
    if (x < left || x > right || y < r.top || y > r.bottom || right <= left) return 0;
    var at = (x - left) / (right - left);
    return at < 1 / 3 ? -1 : at > 2 / 3 ? 1 : 0;
  }

  function skip(run, x, y) {
    run.n++;
    dock.skip(run.dir * SKIP_S, run.dir * SKIP_S * run.n, x, y);
  }

  // Whether (x, y) is on or near one of the slideshow's controls.
  function nearControl(x, y) {
    var els = dlg.querySelectorAll('.ss-top, .ss-nav, .ss-strip, .vd-panel');
    for (var i = 0; i < els.length; i++) {
      var r = els[i].getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (x >= r.left - NEAR_PX && x <= r.right + NEAR_PX && y >= r.top - NEAR_PX && y <= r.bottom + NEAR_PX) return true;
    }
    return false;
  }

  function singleTap(p) {
    if (p.type !== 'mouse') { toggleChrome(); return; }
    var m = currentMedia();
    if (m && m.tagName === 'VIDEO' && p.target === m && dock.current() === m) { dock.act('toggle'); return; }
    if (isFullscreen() || nearControl(p.x, p.y)) { showChrome(); return; }
    if (p.target === stage || p.target.classList.contains('slide')) requestClose();
  }

  function tap(x, y, type, target) {
    var now = performance.now(), zone = tapZone(x, y);
    if (skipRun && now - skipRun.t < TAP_MS && zone === skipRun.dir) {
      skipRun.t = now;
      skip(skipRun, x, y);
      return;
    }
    skipRun = null;
    var prev = lastTap;
    var pair = prev && now - prev.t < TAP_MS && (zone === null
      ? prev.zone === null && Math.hypot(x - prev.x, y - prev.y) < 30
      : zone === prev.zone);
    if (pair) {
      clearTimeout(tapTimer);
      lastTap = null;
      if (zone) {
        skipRun = { dir: zone, n: 0, t: now };
        skip(skipRun, x, y);
      } else if (zone === 0) {
        singleTap(prev);
      } else if (zoom.z > 1) resetZoom(true);
      else zoomAt(2.5, x, y, null, true);
      return;
    }
    var p = lastTap = { t: now, x: x, y: y, zone: zone, type: type, target: target };
    clearTimeout(tapTimer);
    tapTimer = setTimeout(function () {
      if (lastTap === p) lastTap = null;
      singleTap(p);
    }, TAP_MS);
  }

  // Wheel: pinch-zoom on trackpads (ctrlKey) and scroll-zoom on mice;
  // horizontal trackpad swipes page between items, one item per
  // swipe. A swipe's wheel events keep coming as momentum for a
  // second or more after the fingers lift, so once a swipe has paged,
  // the rest of its events are ignored until they stop for a moment.
  var WHEEL_GESTURE_GAP = 200;
  var wheelAcc = 0, wheelSpent = false, wheelIdle = 0;
  stage.addEventListener('wheel', function (e) {
    if (e.target.closest && e.target.closest('.vdock')) return;
    e.preventDefault();
    showChrome();
    if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY) && zoom.z === 1) {
      clearTimeout(wheelIdle);
      wheelIdle = setTimeout(function () { wheelSpent = false; wheelAcc = 0; }, WHEEL_GESTURE_GAP);
      if (wheelSpent) return;
      wheelAcc += e.deltaX;
      if (Math.abs(wheelAcc) > 60) {
        step(wheelAcc > 0 ? 1 : -1);
        wheelAcc = 0;
        wheelSpent = true;
      }
      return;
    }
    var factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0022));
    zoomAt(zoom.z * factor, e.clientX, e.clientY, null, false);
  }, { passive: false });

  // ---- Chrome (controls) visibility ----
  function showChrome() {
    dlg.classList.remove('chrome-off');
    clearTimeout(chromeTimer);
    chromeTimer = setTimeout(function () {
      // A paused video, an open menu or a held timeline keeps them.
      if (dock.holdsChrome()) return;
      if (!dlg.querySelector('.ss-top:hover, .ss-bottom:hover, .ss-nav:hover, .vd-panel:hover, .ssi:hover')) dlg.classList.add('chrome-off');
    }, 2800);
  }

  function toggleChrome() {
    clearTimeout(chromeTimer);
    dlg.classList.toggle('chrome-off');
  }

  dlg.addEventListener('pointermove', function (e) { if (e.pointerType === 'mouse') showChrome(); });

  // ---- Autoplay ----
  function scheduleAuto() {
    clearTimeout(autoTimer);
    var m = currentMedia();
    if (m && m.tagName === 'VIDEO') {
      m.play().catch(function () { });
      return;
    }
    autoTimer = setTimeout(function () { step(1, true); }, AUTO_MS);
  }

  function setAuto(on) {
    var starting = on && !auto;
    auto = on;
    if (starting && wantsFullscreen()) {
      autoFs = true;
      enterFullscreen();
    }
    btnAuto.setAttribute('aria-pressed', String(on));
    btnAuto.setAttribute('aria-label', on ? 'Pause slideshow' : 'Play slideshow');
    btnAuto.innerHTML = on
      ? '<svg viewBox="0 0 24 24"><line class="i-bar" x1="9" y1="5" x2="9" y2="19"/><line class="i-bar i-bar2" x1="15" y1="5" x2="15" y2="19"/></svg>'
      : '<svg viewBox="0 0 24 24"><polygon class="i-play" points="7 4 19 12 7 20 7 4"/></svg>';
    dlg.classList.toggle('auto', on);
    if (on) scheduleAuto(); else clearTimeout(autoTimer);
  }

  // ---- The grid tile growing into the slide, and back ----
  // Opening from a tile, the tile's picture grows from its place in the
  // grid into the slide's, while the backdrop and the controls fade in
  // (.open); closing shrinks the current slide's picture back into its
  // own tile, which may not be the one it opened from, scrolled onto
  // the screen first. The moving picture (.ss-fly) is the whole
  // picture at the slide's size, scaled to cover the tile and clipped
  // to its shape (flyRects), so the tile's square crop opens out into
  // the whole picture with nothing jumping at either end. Opening, it's
  // the tile's own thumbnail, already decoded, so nothing waits on the
  // network; the slide's picture takes over once it's in. It's drawn
  // in the frame, so a gallery going full screen as it opens (a
  // phone's) shows it too. Without a tile showing a picture, or with
  // reduced motion, the slideshow only fades.
  var FLY_IN_MS = 380, FLY_OUT_MS = 340;
  // How long the moving picture takes to fade into the slide's own,
  // and how long the slide's takes to fade in (.slide img), when it
  // wasn't in yet.
  var FLY_SWAP_MS = 160, SLIDE_FADE_MS = 300;
  // How long it takes to move onto a slide that came out another size.
  var FLY_MOVE_MS = 220;
  // How long the flight waits for full screen to come or go.
  var FS_WAIT_MS = 700;
  var flight = null;
  // How long the backdrop takes to fade in (.ss-bg), and its timer.
  var FADE_MS = 400, fadeTimer = 0;

  // The page's easing token name (page-theme.css), for an animation
  // made in script, which can't name a custom property.
  function easing(name, fallback) {
    var v = getComputedStyle(root).getPropertyValue(name);
    return (v && v.trim()) || fallback;
  }

  // Keyframes that shrink box (the media's on-screen rect) onto t (the
  // tile's): scaled to cover it, then clipped to its shape.
  function flyRects(t, box) {
    var f = { w: box.width, h: box.height }, fx = box.left, fy = box.top;
    var scale = Math.max(t.width / f.w, t.height / f.h);
    var ix = (f.w - t.width / scale) / 2, iy = (f.h - t.height / scale) / 2;
    var r = 6 / scale;
    return {
      box: box,
      from: {
        transform: 'translate(' + (t.left + t.width / 2 - (fx + f.w / 2)) + 'px,' + (t.top + t.height / 2 - (fy + f.h / 2)) + 'px) scale(' + scale + ')',
        clipPath: 'inset(' + iy + 'px ' + ix + 'px round ' + r + 'px)'
      },
      to: { transform: 'translate(0,0) scale(1)', clipPath: 'inset(0px 0px round 3px)' }
    };
  }

  // The moving picture over box: an image's address, or a canvas.
  function flyEl(src, box) {
    var fly = src;
    if (typeof src === 'string') {
      fly = doc.createElement('img');
      fly.alt = '';
      fly.src = src;
    }
    fly.className = 'ss-fly';
    fly.setAttribute('aria-hidden', 'true');
    fly.style.left = box.left + 'px';
    fly.style.top = box.top + 'px';
    fly.style.width = box.width + 'px';
    fly.style.height = box.height + 'px';
    frame.appendChild(fly);
    return fly;
  }

  // The tile's picture, when it can fly: it's showing, and motion is
  // on. It's the tile's thumbnail, or the video that is the tile when
  // there's none (a frame of it is what flies, flyPicture).
  function canFly(tile) {
    if (reducedMotion.matches || !tile || !tile.classList.contains('ready') || !tile.animate) return null;
    var img = tile.querySelector('img');
    if (img && img.naturalWidth) return img;
    var v = tile.querySelector('video');
    return v && v.readyState >= 2 && v.videoWidth ? v : null;
  }

  // What flies for el, an image or a video: the image's address, or a
  // canvas with the video's frame as it stands. Null when the frame
  // can't be had.
  function flyPicture(el) {
    if (el.tagName !== 'VIDEO') return el.currentSrc || el.src;
    try {
      var k = Math.min(1, 960 / el.videoWidth), c = doc.createElement('canvas');
      c.width = Math.round(el.videoWidth * k);
      c.height = Math.round(el.videoHeight * k);
      c.getContext('2d').drawImage(el, 0, 0, c.width, c.height);
      return c;
    } catch (e) {
      return null;
    }
  }

  // Runs fn once full screen has come or gone (the slides are laid out
  // again by then: those listeners came first), or been refused, or
  // after FS_WAIT_MS, whichever is first.
  var FS_EVENTS = ['fullscreenchange', 'webkitfullscreenchange', 'fullscreenerror', 'webkitfullscreenerror'];
  function afterFullscreen(fn) {
    var done = false, timer = 0;
    var go = function () {
      if (done) return;
      done = true;
      clearTimeout(timer);
      FS_EVENTS.forEach(function (t) { doc.removeEventListener(t, go); });
      fn();
    };
    FS_EVENTS.forEach(function (t) { doc.addEventListener(t, go); });
    timer = setTimeout(go, FS_WAIT_MS);
  }

  // Grows tile's picture into the current slide. fs says full screen
  // was just asked for: the slide's place is known only once it's in.
  // A video plays as it would have, its picture hidden under the flight
  // until it lands.
  function flyIn(tile, fs) {
    var img = canFly(tile), pic = img && flyPicture(img);
    if (!pic) return;
    // Where the tile is now, before full screen covers the page.
    var from = tile.getBoundingClientRect();
    var it = list[idx];
    var f = { tile: tile, div: slides.get(idx), fly: null, anim: null };
    flight = f;
    tile.classList.add('flying');
    if (f.div) f.div.classList.add('landing');
    var start = function () {
      if (flight !== f) return;
      // Sized as sizeMedia will size the slide. A thumbnail's size
      // isn't the original's: a photo's preview fills its box, and a
      // video is taken to (settle moves onto it if it doesn't).
      var plain = img.tagName === 'VIDEO' ? !isFullscreen() : !it.video && !CFG.thumbs;
      var r = fitRect(img.naturalWidth || img.videoWidth, img.naturalHeight || img.videoHeight, plain ? 2 : Infinity, it.video);
      var s = stage.getBoundingClientRect();
      var rects = flyRects(from, { left: s.left + r.x, top: s.top + r.y, width: r.w, height: r.h });
      f.box = rects.box;
      f.fly = flyEl(pic, rects.box);
      f.anim = f.fly.animate([rects.from, rects.to], { duration: FLY_IN_MS, easing: easing('--ease-out', 'cubic-bezier(0.16, 1, 0.3, 1)') });
      f.anim.onfinish = function () { land(f); };
    };
    if (fs && !isFullscreen()) afterFullscreen(start); else start();
  }

  // The flight is over. The moving picture stays until the slide's own
  // is in (a video's once it knows its size), so there's never an
  // empty frame, then gives way to it (settle).
  function land(f) {
    if (flight !== f) return;
    f.tile.classList.remove('flying');
    var m = f.div && f.div.isConnected && f.div.firstChild, ev = null;
    if (m && m.tagName === 'IMG' && !m.classList.contains('ready')) ev = 'load';
    else if (m && m.tagName === 'VIDEO' && m.readyState < 1) ev = 'loadedmetadata';
    if (!ev) { settle(f); return; }
    // A photo fades in (SLIDE_FADE_MS), still hidden under the flight.
    m.addEventListener(ev, function () { f.timer = setTimeout(function () { settle(f); }, ev === 'load' ? SLIDE_FADE_MS : 0); }, { once: true });
    f.timer = setTimeout(function () { settle(f); }, 4000);
  }

  // The moving picture gives way to the slide's: it fades into it, or,
  // when the slide came out another size or place (a video's thumbnail
  // doesn't say how big the video is), first moves onto it.
  function settle(f) {
    if (flight !== f) return;
    clearTimeout(f.timer);
    var fly = f.fly, box = f.box, m = slides.get(idx) === f.div && f.div.firstChild;
    var b = m && m.getBoundingClientRect();
    var done = function () {
      if (flight !== f) return;
      flight = null;
      fly.remove();
    };
    if (b && b.width && Math.max(Math.abs(b.left - box.left), Math.abs(b.top - box.top), Math.abs(b.width - box.width), Math.abs(b.height - box.height)) > 2) {
      f.anim = fly.animate([{ transform: 'none' }, {
        transform: 'translate(' + (b.left + b.width / 2 - box.left - box.width / 2) + 'px,' + (b.top + b.height / 2 - box.top - box.height / 2) + 'px) ' +
          'scale(' + b.width / box.width + ',' + b.height / box.height + ')'
      }], { duration: FLY_MOVE_MS, easing: easing('--ease', 'cubic-bezier(0.32, 0.72, 0, 1)'), fill: 'forwards' });
      f.anim.onfinish = function () {
        if (f.div) f.div.classList.remove('landing');
        done();
      };
      return;
    }
    if (f.div) f.div.classList.remove('landing');
    f.anim = fly.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FLY_SWAP_MS, easing: 'linear', fill: 'forwards' });
    f.anim.onfinish = done;
  }

  // Stops a flight still on its way, for closing.
  function dropFlight() {
    var f = flight;
    if (!f) return;
    flight = null;
    clearTimeout(f.timer);
    if (f.anim) { f.anim.onfinish = null; f.anim.cancel(); }
    if (f.fly) f.fly.remove();
    f.tile.classList.remove('flying');
    if (f.div) f.div.classList.remove('landing');
  }

  // What shrinks back from m into the tile showing pic: m's own
  // picture when it's in (a video's frame where it was left), else the
  // tile's. The tile needn't show one yet (the grid may have just laid
  // it out again, leaving full screen); null when neither has one.
  function flySource(m, pic) {
    var ready = m.tagName === 'IMG' ? m.classList.contains('ready') : m.readyState >= 2 && m.videoWidth;
    return (ready && flyPicture(m)) || (pic && flyPicture(pic)) || null;
  }

  // Shrinks m, which was at box, into the current item's tile, after
  // scrolling the grid to it; done gets the tile (null without one).
  function flyOut(m, box, done) {
    var it = list[idx];
    var tile = grid && it ? grid.reveal(it) : null;
    var src = !reducedMotion.matches && tile && tile.animate && m && box && box.width && flySource(m, canFly(tile));
    if (!src) { done(tile); return; }
    var rects = flyRects(tile.getBoundingClientRect(), box);
    var fly = flyEl(src, rects.box);
    tile.classList.add('flying');
    m.style.visibility = 'hidden';
    var anim = fly.animate([rects.to, rects.from], { duration: FLY_OUT_MS, easing: easing('--ease', 'cubic-bezier(0.32, 0.72, 0, 1)'), fill: 'forwards' });
    anim.onfinish = anim.oncancel = function () {
      tile.classList.remove('flying');
      fly.remove();
      done(tile);
    };
  }

  // ---- On the way to the trash (write.js) ----
  // The same item shows in the list, the grid and here. write.js draws a
  // tombstone on the rows and tiles it knows (elementsFor) and takes the
  // entries out of the page when a delete is committed; a slide is
  // neither a row nor a tile and the slideshow's own list of items is
  // not the grid's, so it is told when a tombstone comes or goes
  // (tombChanged) and when an item has gone for good (dropped).

  // The item's tombstone, when this folder has write.js and it has one.
  function tombFor(name) {
    return typeof tombstones === 'object' ? tombstones.get(name) || null : null;
  }

  function tombChanged(name) {
    if (!isOpen) return;
    var t = tombFor(name);
    if (t) slides.forEach(function (div, k) {
      if (!div._tomb && list[k] && list[k].name === name) drawTomb(div, name, t, true);
    });
    // The Undo goes with the tombstone, and the focus goes back to the
    // dialog, which is what takes the keys (as when the strip is hidden,
    // under hideStrip).
    var a = doc.activeElement;
    if (!t && a !== dlg && a && a.closest && a.closest('.slide .tomb')) dlg.focus();
    renderStrip();
  }

  // Their slides and filmstrip thumbnails go, and the slideshow steps on
  // to the item that was behind, as the grid closes up.
  function dropped(names) {
    if (!isOpen) return;
    for (var k = list.length - 1; k >= 0; k--) if (names.indexOf(list[k].name) >= 0) cutItem(k);
  }

  // One of this folder's items was just renamed (write.js), from to
  // now: its entry in the list is patched already, so the new name is
  // the one to find. The words, links, hash and filmstrip around the
  // slide follow it, and the info panel shows it.
  function renamed(from, to) {
    if (!isOpen) return;
    var k = -1;
    for (var i = 0; i < list.length; i++) if (list[i].name === to) { k = i; break; }
    if (k < 0) return;
    if (k !== idx) { renderStrip(); return; }
    var m = currentMedia();
    if (m && m.tagName === 'VIDEO') setHash(list[k], m.currentTime || 0);
    updateInfo();
  }

  // What is after place k moves up a place: the slides and the
  // thumbnails are keyed by place, and so are re-keyed whole.
  function cutItem(k) {
    var keep = [];
    slides.forEach(function (div, j) { if (j === k) unmountSlide(div); else keep.push(div); });
    slides.clear();
    keep.forEach(function (div) {
      if (div._k > k) div._k--;
      slides.set(div._k, div);
    });
    Array.prototype.slice.call(strip.children).forEach(function (b) {
      if (b._k === k) { if (b._img) thumbLoader.cancel(b._img); b.remove(); }
      else if (b._k > k) b._k--;
    });
    list.splice(k, 1);
    // Nothing left to show.
    if (!list.length) { close(); return; }
    if (idx > k) idx--;
    go(Math.min(idx, list.length - 1));
  }

  // ---- Open / close ----
  // at, for a video, is the time to start it at (a link to it), in
  // seconds; otherwise it starts where it was left this session.
  function open(items, start, tile, autoplay, at) {
    if (!items.length || isOpen) return;
    pendingAt = at > 0 ? at : null;
    list = items;
    idx = Math.max(0, Math.min(start, list.length - 1));
    isOpen = true;
    closing = false;
    dx = 0;
    zoom = { z: 1, x: 0, y: 0 };
    ambient.reset();
    hideStrip();
    strip.innerHTML = '';
    dlg.querySelector('.ss-bg').style.opacity = '';
    root.classList.add('ss-lock');
    // The page keeps its own color under the backdrop while that fades
    // in (ss-fading), so the grid around the growing picture dims rather
    // than going black at once.
    root.classList.add('ss-fading');
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(function () { if (!closing) root.classList.remove('ss-fading'); }, FADE_MS);
    if (grid) grid.dropPreviews();
    dlg.showModal();
    measure();
    // Before the slides are laid out: a video's room depends on it.
    if (CFG.thumbs) strip.hidden = list.length < 2;
    // A phone's windowed slide is barely bigger than the tile it opened
    // from, so its gallery opens full screen unless the viewer turned
    // that off.
    autoFs = fullscreenEnabled && !autoplay && isPhone() && wantsFullscreen();
    if (autoFs) enterFullscreen();
    mountWindow();
    position(0);
    updateInfo();
    // Back closes it, onto the tile of the slide it closes on (flyOut
    // scrolls the grid there): the browser mustn't then scroll the page
    // back to where it was. Closed, the page's entry is restored as
    // usual again (a reload).
    try { history.scrollRestoration = 'manual'; } catch (e) { }
    try { history.pushState({ gowsSlideshow: true }, ''); } catch (e) { }
    requestAnimationFrame(function () { dlg.classList.add('open'); });
    // The tile's picture grows into the slide, into full screen too
    // when it's going there.
    flyIn(tile, autoFs);
    showChrome();
    setAuto(!!autoplay);
    playCurrentVideo();
    dlg.focus();
  }

  function requestClose() {
    if (!isOpen || closing) return;
    if (history.state && history.state.gowsSlideshow) history.back(); else close();
  }

  function close() {
    if (!isOpen || closing) return;
    closing = true;
    dropFlight();
    setAuto(false);
    info.close(true);
    accent.clear('ss');
    var m = currentMedia();
    // Captured before any reset so a swipe-down or zoomed image flies
    // back from where it is on screen.
    var box = m && m.getBoundingClientRect();
    if (m && m.tagName === 'VIDEO') m.pause();
    dock.detach();
    clearHash();
    var fs = isFullscreen();
    exitFullscreen();
    dlg.querySelector('.ss-bg').style.opacity = '0';
    dlg.classList.remove('open');
    clearTimeout(fadeTimer);
    root.classList.add('ss-fading');
    // Out of full screen, the picture flies from where the window shows
    // it, once the slides are laid out there, and the grid too: it lays
    // itself out for the window's width (its ResizeObserver) in the
    // next frame.
    var fly = function () {
      if (fs) {
        m = currentMedia();
        box = m && m.getBoundingClientRect();
      }
      flyOut(m, box, landed);
    };
    var later = function () { requestAnimationFrame(function () { requestAnimationFrame(fly); }); };
    if (fs && isFullscreen()) afterFullscreen(later); else if (fs) later(); else fly();
    // Focus goes back to the grid, on the tile of the slide closed on.
    function landed(tile) {
      resetZoom(false);
      dx = 0;
      setTimeout(function () {
        slides.forEach(unmountSlide);
        slides.clear();
        Array.prototype.slice.call(strip.querySelectorAll('img')).forEach(thumbLoader.cancel);
        strip.innerHTML = '';
        dlg.close();
        root.classList.remove('ss-lock', 'ss-fading');
        isOpen = false;
        closing = false;
        try { history.scrollRestoration = 'auto'; } catch (e) { }
        if (tile && tile.isConnected) tile.focus({ preventScroll: true });
      }, reducedMotion.matches ? 0 : 200);
    }
  }

  addEventListener('popstate', function () { if (isOpen) close(); });
  // Escape closes the info panel first (keydown below), and the slideshow
  // only after: a cancel that comes with the Escape that just closed the
  // panel is that Escape's.
  var escClosedPanel = -1e9;
  dlg.addEventListener('cancel', function (e) {
    e.preventDefault();
    if (info.isOpen()) { info.close(); return; }
    if (performance.now() - escClosedPanel < 50) return;
    requestClose();
  });

  // A tap the browser moved onto these from beside them isn't theirs
  // (tapMissed): leaving takes a tap on the button itself.
  $('ss-close').addEventListener('click', function (e) {
    if (!tapMissed(this, e)) requestClose();
  });
  btnPrev.addEventListener('click', function () { step(-1); });
  btnNext.addEventListener('click', function () { step(1); });
  btnAuto.addEventListener('click', function () { setAuto(!auto); });
  btnFull.addEventListener('click', function (e) {
    if (!tapMissed(btnFull, e)) toggleFullscreen();
  });
  // The slide's item goes where the list's Trash takes it: the server's
  // undo window, the toast's Undo all and Ctrl/Cmd+Z all apply to it.
  if (btnDel) btnDel.addEventListener('click', function (e) {
    if (tapMissed(btnDel, e)) return;
    var it = list[idx];
    if (it) trashItems([it.name]);
  });

  dlg.addEventListener('keydown', function (e) {
    if (!isOpen) return;
    // Scrolling the info panel, or pressing one of its buttons.
    if (info.ownsKey(e)) return;
    if (e.key === 'Escape' && info.isOpen()) {
      info.close();
      escClosedPanel = performance.now();
      e.preventDefault();
      return;
    }
    if ((e.key === 'i' || e.key === 'I') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      info.toggle();
      showChrome();
      e.preventDefault();
      return;
    }
    // A video's keys are the dock's (vpKey); the rest are the
    // slideshow's.
    var m = currentMedia();
    if (m && m.tagName === 'VIDEO' && dock.current() === m && dock.key(e)) {
      showChrome();
      e.preventDefault();
      return;
    }
    if (e.target.tagName === 'VIDEO' && (e.key === ' ' || e.key.indexOf('Arrow') === 0)) return;
    if (e.key === ' ' && e.target !== dlg) return;
    showChrome();
    switch (e.key) {
      case 'ArrowRight': step(1); break;
      case 'ArrowLeft': step(-1); break;
      case 'Home': go(0); break;
      case 'End': go(list.length - 1); break;
      case ' ': setAuto(!auto); break;
      case 'f': if (fullscreenEnabled) btnFull.click(); break;
      // Delete is nobody's here: the video dock takes neither it nor
      // Backspace (vpKey, vpSliderKey), so it needs no modifier.
      case 'Delete': if (btnDel && !btnDel.hidden) btnDel.click(); break;
      default: return;
    }
    e.preventDefault();
  });

  function relayoutSlides() {
    measure();
    stripRoom();
    slides.forEach(function (div) {
      var p = insets(list[div._k].video);
      div.style.padding = p.t + 'px ' + p.r + 'px ' + p.b + 'px ' + p.l + 'px';
      if (div.firstChild) sizeMedia(div.firstChild);
    });
    resetZoom(false);
    position(0);
    placeDock();
    dock.syncFull();
  }
  addEventListener('resize', function () { if (isOpen) { relayoutSlides(); renderStrip(); } });

  return { open: open, openFromHash: openFromHash, isOpen: function () { return isOpen; }, dock: dock, info: info, tombChanged: tombChanged, dropped: dropped, renamed: renamed };
})();
