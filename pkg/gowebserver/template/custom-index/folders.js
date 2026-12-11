// ===== Folder previews =====
// A folder in the list shows a strip of its photos and videos between its
// name and its size, fading out toward the name, so a library kept in
// many nested folders can be browsed without opening each one. Once the
// strip is in, its most vivid color (vividColor, as the page takes its
// accent from its photos) tints the folder's icon, and only its icon:
// the row itself keeps the list's look, so the color marks the folder
// without reading as a selected line. A folder of gray or muted photos
// keeps the usual icon. The server picks them (the folder's URL with
// ?preview, see folderpreview.go); it's asked only for folders that come
// near the screen, a couple at a time, and the thumbnails go through the
// thumbnail queue as heavy ones, so a strip never holds up a folder's own
// photos. Archives listed as folders are left alone.
// The list builds only the rows near the screen (list.js) and calls
// watch and unwatch as it builds and drops them; what a folder's preview
// is, and its color, are kept with the folder's entry, so a row built
// again shows its strip at once without asking the server again.
var folderPreviews = (function () {
  if (!CFG.thumbs || !window.IntersectionObserver || !window.fetch) return null;
  var LIMIT = 2, waiting = [], asking = 0;
  // The strip's thumbnails are density().thumb CSS pixels square
  // (.row-strip img, --strip-thumb in the stylesheet), GAP apart.
  var GAP = 4;

  // A preview's item it, of the folder at url, as the grid has its items.
  function itemOf(url, it) {
    return { url: url + it.file.split('/').map(encodeURIComponent).join('/'), video: !!it.video };
  }

  function next() {
    while (asking < LIMIT && waiting.length) ask(waiting.shift());
  }

  // f.preview is the server's answer once there is one (false for none);
  // f.row is the row showing f, while there is one.
  function ask(f) {
    asking++;
    f.asked = true;
    fetch(f.url + '/?preview', { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (p) {
        f.preview = p || false;
        if (p && f.row) show(f.row, f);
      })
      .catch(function () { f.preview = false; })
      .then(function () { asking--; next(); });
  }

  // keep: thumbnails already loaded, by URL, from a strip this one
  // replaces (restrip): they go in as they are, so a strip made again
  // never shows empty while the same pictures load again.
  function show(row, f, keep) {
    if (row.querySelector('.row-strip')) return;
    var url = f.url + '/';
    // A video's thumbnail needs the server to grab frames.
    var items = (f.preview.items || []).filter(function (it) { return !it.video || CFG.videoThumbs; });
    var main = row.querySelector('.row-main'), meta = row.querySelector('.meta');
    if (!items.length || !main || !meta) return;
    var strip = doc.createElement('span');
    strip.className = 'row-strip';
    strip.setAttribute('aria-hidden', 'true');
    // The strip takes the row's room between the name and the size; only
    // as many thumbnails as fit there are loaded, one more for the edge
    // it fades out at.
    row.classList.add('has-strip');
    main.insertBefore(strip, meta);
    var room = strip.clientWidth, THUMB = density().thumb;
    if (room < THUMB) {
      // A long name leaves no room.
      strip.remove();
      row.classList.remove('has-strip');
      return;
    }
    // All of them are kept for the strip's slideshow (below).
    strip.all = items.map(function (it) { return itemOf(url, it); });
    items = items.slice(0, Math.floor((room + GAP) / (THUMB + GAP)) + 1);
    // Long enough to read as a filmstrip: it fades out toward the name.
    if (items.length >= 3) strip.classList.add('fade');
    // Its color is known from the last time the row was built.
    if (f.tint) paint(row, f.tint);
    var settled = 0;
    items.forEach(function (it, i) {
      var item = strip.all[i], url = tileThumbURL(item, THUMB);
      var img = keep && keep.get(url);
      function done(ok) {
        if (ok) img.classList.add('ready'); else img.remove();
        if (++settled < items.length) return;
        strip._settled = true;
        if (f.tint === undefined && !f.tinting) tint(strip, f);
      }
      if (img) {
        keep.delete(url);
        img._item = item;
        strip.appendChild(img);
        done(true);
        return;
      }
      img = doc.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      img.draggable = false;
      img._item = item;
      strip.appendChild(img);
      thumbLoader.load(img, url, done, false, true);
    });
  }

  // Takes row's loaded thumbnails out of its strip, by URL, for the strip
  // made in its place (show's keep).
  function loaded(row) {
    var keep = new Map();
    row.querySelectorAll('.row-strip > img.ready').forEach(function (img) {
      if (!img._thumbURL || !img.src || keep.has(img._thumbURL)) return;
      img.remove();
      keep.set(img._thumbURL, img);
    });
    return keep;
  }

  // Tints the folder's icon with the most vivid color of its strip's
  // thumbnails, the nearest ones (by the size) counting most. Lightness
  // is left to the theme (--accent-l), as for the page's accent. The row
  // the color is for may be dropped and built again while it's worked
  // out: it goes to whichever row shows the folder then (f.row).
  function tint(strip, f) {
    var imgs = Array.prototype.slice.call(strip.querySelectorAll('img.ready'));
    if (!imgs.length || typeof vividColor !== 'function') return;
    f.tinting = true;
    Promise.resolve(vividColor(imgs.map(function (el, i) { return { el: el, w: 1 / (1 + i * 0.25) }; }))).then(function (col) {
      f.tinting = false;
      if (!col && !strip.isConnected) {
        // Its row was dropped, and its thumbnails with it, before they
        // could be read: the row built since works it out from its own.
        var now = f.row && f.row.querySelector('.row-strip');
        if (now && now._settled) tint(now, f);
        return;
      }
      f.tint = col || null;
      if (col && f.row && f.row.querySelector('.row-strip')) paint(f.row, col);
    });
  }

  // The color goes on the icon's chip (.chip.tinted), never on the row.
  function paint(row, col) {
    var chip = row.querySelector('.chip');
    if (!chip) return;
    chip.style.setProperty('--tint-h', col.h.toFixed(1));
    chip.style.setProperty('--tint-c', col.c.toFixed(3));
    chip.classList.add('tinted');
  }

  // Takes row's strip away (its thumbnails canceled), for it to be shown
  // again.
  function unshow(row) {
    var strip = row.querySelector('.row-strip');
    if (!strip) return;
    strip.querySelectorAll('img').forEach(thumbLoader.cancel);
    strip.remove();
    row.classList.remove('has-strip');
  }

  // A folder near the screen: its strip, from the answer it already has,
  // or a question to the server.
  var seen = new IntersectionObserver(function (es) {
    es.forEach(function (e) {
      if (!e.isIntersecting) return;
      seen.unobserve(e.target);
      var f = e.target._file;
      if (!f) return;
      if (f.preview) { if (f.row === e.target) show(e.target, f); }
      else if (!f.asked && waiting.indexOf(f) < 0) waiting.push(f);
    });
    next();
  }, { rootMargin: '300px 0px' });
  var slides = stripSlideshow();
  var bubbles = stripBubble(slides);

  return {
    // The list built row for entry f. It gets its strip once it's near
    // the screen, even when the answer is already in: a short list is
    // built whole, and its rows far down shouldn't all be laid out and
    // load their thumbnails at once.
    watch: function (row, f) {
      if (f.kind !== 2) return;
      f.row = row;
      row._file = f;
      if (f.preview || !f.asked) seen.observe(row);
    },
    // The list is dropping row, which showed entry f: a filter or a jump
    // can drop it under the pointer, its slideshow playing.
    unwatch: function (row, f) {
      if (f.kind !== 2) return;
      if (bubbles) bubbles.drop(row);
      if (slides && slides.isOpen(row)) slides.close();
      seen.unobserve(row);
      var i = waiting.indexOf(f);
      if (i >= 0) waiting.splice(i, 1);
      if (f.row === row) f.row = null;
      row.querySelectorAll('.row-strip img').forEach(thumbLoader.cancel);
    },
    // The density changed (density.js): a strip's thumbnails are another
    // size, so as many fit as did no longer. Each strip in the page is
    // made again from the answer it has, at the new size.
    restrip: function (rows) {
      if (slides && slides.isOpen()) slides.close();
      rows.forEach(function (row) {
        var f = row._file;
        if (!f || f.kind !== 2 || !row.querySelector('.row-strip')) return;
        if (bubbles) bubbles.drop(row);
        // Its pictures loaded at a size the new one asks for too go
        // straight into the new strip: the strips change size, they
        // don't go blank.
        var keep = loaded(row);
        unshow(row);
        if (f.preview && f.row === row) show(row, f, keep);
      });
    }
  };
})();

// ===== A strip's slideshow =====
// Resting the pointer on a folder row with a strip plays the folder's
// photos through the strip's own box: a panel fades in over it and the
// thumbnails step along it, one a moment, the folder's next one coming
// in at the size and the strip looping while the pointer stays. Nothing
// in it is a control and nothing in the list moves: it's the strip's
// size, inside the strip. It opens through the hover panels the
// breadcrumb uses too (page-theme/hover-panel.js), so it shares their
// dwell, pointer gate and closing rules, and only one of them is ever
// open. It plays only what the row's preview already sent (up to 20),
// at the strip's own thumbnail size, so nothing new is asked of the
// server beyond the next few thumbnails, which go through the
// thumbnail queue like the strip's. With reduced motion asked for, the
// strip stays as it is. It holds still while the pointer is on one of
// its pictures, or one is bubbling out (stripBubble), so what the
// pointer is on stays under it.
function stripSlideshow() {
  var hp = window.gowsHoverPanel;
  if (!hp) return;
  // How long each step shows, and the strip's thumbnails' gap (as in
  // folderPreviews; their size is density().thumb).
  var STEP = 700, GAP = 4;
  // show is the slideshow playing; held whether it's to hold still.
  var show = null, held = false;

  function stripOf(row) {
    return row.querySelector('.row-strip');
  }

  // Loads frame i of the track, if it isn't loading already. A picture
  // the strip beneath has already loaded at that size is the frame's at
  // once: the slideshow opens over the strip showing what it showed, not
  // empty slots waiting their turn in the thumbnail queue.
  function want(track, i) {
    var img = track.children[i];
    if (!img || img._wanted) return;
    img._wanted = true;
    var url = tileThumbURL(img._item, density().thumb);
    if (track._have.has(url)) {
      img.src = url;
      img.classList.add('ready');
      img._settled = true;
      return;
    }
    thumbLoader.load(img, url, function (ok) {
      img._settled = true;
      if (ok) img.classList.add('ready');
    }, false, true);
  }
  // Whether frame i has loaded (or failed to): the slideshow steps only
  // onto one that has, so an empty slot never comes into view.
  function settled(track, i) {
    var img = track.children[i];
    return !img || !!img._settled;
  }

  function play(row) {
    stop();
    var strip = stripOf(row), all = strip && strip.all;
    // The list (list.js) may have dropped the row, or built it again
    // without its strip yet, while the pointer rested on it.
    if (!row.isConnected || !all) return;
    // The folder's photos, then from the first again, round as often as
    // it takes to fill the strip once more past the last: wherever the
    // loop is, every slot has a photo, and its end looks like its start.
    var THUMB = density().thumb;
    var fit = Math.max(1, Math.floor((strip.clientWidth + GAP) / (THUMB + GAP)));
    var panel = doc.createElement('span');
    panel.className = 'strip-show hover-panel';
    panel.setAttribute('aria-hidden', 'true');
    var track = doc.createElement('span');
    track.className = 'strip-track';
    // What the strip shows already, by URL.
    track._have = new Set();
    strip.querySelectorAll('.row-strip > img.ready').forEach(function (img) {
      if (img._thumbURL && img.src) track._have.add(img._thumbURL);
    });
    var frames = [];
    for (var f = 0; f < all.length + fit + 1; f++) frames.push(all[f % all.length]);
    frames.forEach(function (item) {
      var img = doc.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      img.draggable = false;
      img._item = item;
      track.appendChild(img);
    });
    panel.appendChild(track);
    strip.appendChild(panel);
    for (var i = 0; i <= fit + 1; i++) want(track, i);
    var s = show = { row: row, panel: panel, track: track, k: 0, timer: 0, held: held };
    function step() {
      if (show !== s || s.held) return;
      // The frame this step brings fully into view isn't in yet: wait.
      if (!settled(track, s.k + fit)) {
        want(track, s.k + fit);
        s.timer = setTimeout(step, STEP / 2);
        return;
      }
      s.k++;
      track.classList.remove('jump');
      track.style.transform = 'translateX(' + s.k * (THUMB + GAP) + 'px)';
      want(track, s.k + fit + 1);
      s.timer = setTimeout(s.k >= all.length ? back : step, s.k >= all.length ? STEP / 2 : STEP);
    }
    // On the copy of the start: back to the start, unseen.
    function back() {
      if (show !== s || s.held) return;
      s.k = 0;
      track.classList.add('jump');
      track.style.transform = '';
      s.timer = setTimeout(step, STEP / 2);
    }
    s.resume = function () {
      s.timer = setTimeout(s.k >= all.length ? back : step, STEP);
    };
    if (!s.held) s.timer = setTimeout(step, STEP);
    // A frame after it's in the page, so the reveal transitions.
    requestAnimationFrame(function () { if (show === s) hp.show(panel, true); });
  }

  function stop() {
    if (!show) return;
    var s = show;
    show = null;
    clearTimeout(s.timer);
    hp.show(s.panel, false);
    // Once it has faded out: canceling takes a loaded picture away too.
    setTimeout(function () {
      Array.prototype.forEach.call(s.track.children, function (img) { if (img._wanted) thumbLoader.cancel(img); });
      s.panel.remove();
    }, 300);
  }

  // Holds the slideshow still (on) or lets it step on again.
  function hold(on) {
    held = !!on;
    var s = show;
    if (!s || s.held === held) return;
    s.held = !!on;
    clearTimeout(s.timer);
    if (!on) s.resume();
  }

  // The list builds and drops rows as the page scrolls; anchors are
  // looked up as events come, so a row built again is one too.
  var ctl = hp.attach(doc.body, '.row.has-strip', {
    // Off the row, it closes at once: there's nothing to move into. Each
    // row waits out its own dwell (no move), so a sweep down the list
    // plays nothing.
    grace: 0,
    when: function (row) {
      var strip = stripOf(row);
      return !hp.reducedMotion.matches && !!strip && !!strip.all && strip.all.length > 1;
    },
    open: play,
    close: stop,
  });
  return { isOpen: ctl.isOpen, close: ctl.close, hold: hold };
}

// ===== A strip's picture bubbling out =====
// A strip's thumbnails are small. Resting the pointer on one, in the
// strip or in its slideshow, bubbles it out: a larger copy grows from
// it with a little overshoot, floating over the list beside it, and a
// video plays there, muted. Moving along the strip moves the bubble at
// once from picture to picture; moving off them puts it back. While the
// pointer is on a picture the slideshow holds still. It's a hover panel
// nested in the row's (page-theme/hover-panel.js), so the slideshow
// stays open beneath it. The pointer can go from the picture onto the
// bubble (hover-panel.js's aim: on its way there, the rows and pictures
// it crosses are passed over), where it lights up and wobbles a little,
// to say it can be picked up; leaving both closes it. Dragging it
// detaches it into a picture in picture (stripPips) that stays on the
// page. A click on the thumbnail still opens the folder. Its picture is
// the file's, sized to fit the bubble, ahead of the thumbnail queue;
// until it's in, the strip's own thumbnail, which is already loaded,
// shows in its place. With reduced motion asked for it just appears,
// and doesn't wobble.
function stripBubble(slides) {
  var hp = window.gowsHoverPanel;
  if (!hp) return;
  // The bubble's largest box, how long the pointer rests on a picture
  // before it opens, and how far it keeps from the picture and from the
  // window's edges.
  var BOX_W = 320, BOX_H = 240, DWELL = 300, GAP = 10, EDGE = 8;
  var SIZES = [256, 512, 1024], DPR = Math.min(window.devicePixelRatio || 1, 2);
  var PICS = '.row-strip > img, .strip-track > img';
  // How far the pointer, pressed on the bubble, moves before it's a drag.
  var DRAG = 4;
  var bubble = null, onPic = false;
  var pips = stripPips();

  function sync() {
    if (slides) slides.hold(onPic || !!bubble);
  }

  // The file's picture, at least w by h CSS pixels, at its own ratio.
  function pictureURL(item, w, h) {
    var want = Math.max(w, h) * DPR, s = SIZES[SIZES.length - 1];
    for (var i = 0; i < SIZES.length; i++) {
      if (SIZES[i] >= want) { s = SIZES[i]; break; }
    }
    return item.url + '?width=' + s + '&height=' + s + '&fit=inside';
  }

  // The bubble's box for picture pic: its ratio fit in BOX_W by BOX_H,
  // centered over pic, or under it when there's no room above, and
  // inside the window.
  function place(pic) {
    var r = pic.getBoundingClientRect();
    var ratio = pic.naturalWidth && pic.naturalHeight ? pic.naturalWidth / pic.naturalHeight : 1;
    var w = BOX_W, h = Math.round(BOX_W / ratio);
    if (h > BOX_H) { h = BOX_H; w = Math.round(BOX_H * ratio); }
    var vw = window.innerWidth, vh = window.innerHeight;
    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    var left = Math.max(EDGE, Math.min(cx - w / 2, vw - w - EDGE));
    var top = r.top - GAP - h;
    if (top < EDGE) top = Math.min(r.bottom + GAP, vh - h - EDGE);
    return { left: left, top: top, w: w, h: h, ox: cx - left, oy: cy - top, from: Math.max(r.width, r.height) / Math.max(w, h) };
  }

  function name(item) {
    var parts = item.url.split('/');
    try { return decodeURIComponent(parts[parts.length - 1]); } catch (e) { return parts[parts.length - 1]; }
  }

  function open(pic) {
    shut();
    var item = pic._item, box = place(pic);
    var el = doc.createElement('div');
    el.className = 'strip-bubble hover-panel' + (item.video ? ' video' : '');
    el.setAttribute('aria-hidden', 'true');
    el.style.left = box.left + 'px';
    el.style.top = box.top + 'px';
    el.style.width = box.w + 'px';
    el.style.height = box.h + 'px';
    el.style.transformOrigin = box.ox + 'px ' + box.oy + 'px';
    el.style.setProperty('--bubble-from', box.from.toFixed(3));
    // The strip's thumbnail at once, the sharper picture over it.
    var low = doc.createElement('img');
    low.alt = '';
    low.className = 'low';
    low.src = pic.currentSrc || pic.src;
    var img = doc.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    el.appendChild(low);
    el.appendChild(img);
    var b = bubble = { pic: pic, el: el, img: img, video: null };
    thumbLoader.load(img, pictureURL(item, box.w, box.h), function (ok) {
      if (ok) img.classList.add('ready');
    }, true);
    if (item.video) {
      // As a video tile's hover preview (tileVideo, grid.js): muted, so
      // the browser lets it play on its own, looping, in place.
      var v = b.video = doc.createElement('video');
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
      v.src = item.url;
      el.appendChild(v);
      var p = v.play();
      if (p && p.catch) p.catch(function () { });
    }
    var cap = doc.createElement('span');
    cap.className = 'strip-bubble-name';
    cap.textContent = name(item);
    el.appendChild(cap);
    b.name = cap.textContent;
    // The pointer on it: lit up, a little wobble, a hand to grab it with.
    el.addEventListener('pointerenter', function () { if (bubble === b) el.classList.add('grab'); });
    el.addEventListener('pointerleave', function () { el.classList.remove('grab'); });
    // Pressed and pulled: it comes away as a picture in picture.
    var press = null;
    el.addEventListener('pointerdown', function (e) {
      if (bubble !== b || e.button) return;
      press = { id: e.pointerId, x: e.clientX, y: e.clientY };
      try { el.setPointerCapture(e.pointerId); } catch (err) { }
      e.preventDefault();
    });
    el.addEventListener('pointermove', function (e) {
      if (!press || bubble !== b || e.pointerId !== press.id) return;
      if (Math.abs(e.clientX - press.x) < DRAG && Math.abs(e.clientY - press.y) < DRAG) return;
      detach(b, press, e);
    });
    function unpress() { press = null; }
    el.addEventListener('pointerup', unpress);
    el.addEventListener('pointercancel', unpress);
    doc.body.appendChild(el);
    sync();
    // A frame after it's in the page, so it grows.
    requestAnimationFrame(function () { if (bubble === b) hp.show(el, true); });
  }

  // The bubble b, dragged: no longer the hover panel's, it's a picture in
  // picture, its video playing on and the pointer still holding it.
  function detach(b, press, e) {
    bubble = null;
    hp.close();
    sync();
    pips.add(b, press, e);
  }

  function shut() {
    var b = bubble;
    if (!b) return;
    bubble = null;
    hp.show(b.el, false);
    thumbLoader.cancel(b.img);
    if (b.video) {
      b.video.pause();
      b.video.removeAttribute('src');
      b.video.load();
    }
    setTimeout(function () { b.el.remove(); }, 300);
    sync();
  }

  // The slideshow holds still as soon as the pointer is on a picture,
  // before the bubble's dwell ends.
  doc.body.addEventListener('pointerover', function (e) {
    var t = e.target;
    var now = !!(t && t.closest && t.closest(PICS)) && hp.canHover(e);
    if (now === onPic) return;
    onPic = now;
    sync();
  });
  // The bubble floats over the list: it doesn't scroll with its picture.
  addEventListener('scroll', function () { if (bubble) ctl.close(); }, { passive: true });

  var ctl = hp.attach(doc.body, PICS, {
    nest: true,
    move: true,
    aim: true,
    panel: function () { return bubble && bubble.el; },
    dwell: DWELL,
    grace: 150,
    when: function (pic) {
      return !!pic._item && pic.classList.contains('ready') && !!pic.closest('.row');
    },
    open: open,
    close: shut,
  });

  return {
    // The list is dropping row: a bubble of one of its pictures goes.
    drop: function (row) {
      if (bubble && row.contains(bubble.pic)) ctl.close();
    },
  };
}

// ===== Pictures in picture =====
// A strip's bubble pulled off the list (stripBubble) floats over the page
// on its own, a picture in picture: not the browser's, a window of the
// page's, as many as wanted. Dragged anywhere (a mouse, a pen or a
// finger: pointer capture), always kept in the window; resized from its
// corner at its own ratio, from MIN on its long side up to a quarter of
// the window (half its width and half its height); the one touched comes
// to the front. A video plays on, muted, from where the bubble was, with
// play/pause; every one has close, and Escape in it closes it. Its
// controls show while the pointer or focus is on it, and always where
// there's no hover. Once out, nothing of the list's touches it: another
// bubble, a scroll, the list dropping the row it came from.
function stripPips() {
  // The smallest long side, the room kept from the window's edges, and
  // the stacking: over the toolbar (20) and the scrubber (25), under a
  // bubble (45), so a new one is never hidden behind one.
  var MIN = 160, EDGE = 8, Z = 31, ZMAX = 44;
  var pips = [];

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
  }

  // p goes over the others.
  function front(p) {
    var i = pips.indexOf(p);
    if (i < 0) return;
    pips.splice(i, 1);
    pips.push(p);
    pips.forEach(function (q, k) { q.el.style.zIndex = String(Math.min(ZMAX, Z + k)); });
  }

  function close(p) {
    var i = pips.indexOf(p);
    if (i < 0) return;
    pips.splice(i, 1);
    thumbLoader.cancel(p.img);
    if (p.video) {
      p.video.pause();
      p.video.removeAttribute('src');
      p.video.load();
    }
    p.el.remove();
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

  // Starts dragging p (mode 'move') or resizing it ('size') with the
  // pointer of ev.
  function start(p, ev, mode) {
    p.drag = { id: ev.pointerId, mode: mode, x: ev.clientX, y: ev.clientY, px: p.x, py: p.y, pw: p.w, ph: p.h };
    p.el.classList.add('dragging');
    try { p.el.setPointerCapture(ev.pointerId); } catch (err) { }
  }

  // Bubble b becomes a picture in picture; the pointer that pulled it,
  // pressed at press and now at e, drags it on.
  function add(b, press, e) {
    var el = b.el, r = el.getBoundingClientRect();
    var w = parseFloat(el.style.width) || r.width || MIN, h = parseFloat(el.style.height) || r.height || w;
    var p = {
      el: el, img: b.img, video: b.video, drag: null,
      x: parseFloat(el.style.left) || r.left, y: parseFloat(el.style.top) || r.top, w: w, h: h, ratio: w / h,
    };
    el.className = 'strip-bubble strip-pip' + (p.video ? ' video' : '');
    el.removeAttribute('aria-hidden');
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', 'Picture in picture: ' + b.name);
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
    }
    var x = button('pip-close close-x', 'Close', '<path class="i-x1" d="M6 6l12 12" /><path class="i-x2" d="M18 6L6 18" />');
    x.addEventListener('click', function () { close(p); });
    bar.appendChild(x);
    el.appendChild(bar);
    var grip = doc.createElement('span');
    grip.className = 'pip-resize';
    grip.setAttribute('aria-hidden', 'true');
    el.appendChild(grip);
    if (p.video) playing(p);

    el.addEventListener('pointerdown', function (ev) {
      front(p);
      var t = ev.target;
      if (ev.button || (t.closest && t.closest('.pip-btn'))) return;
      start(p, ev, t.closest && t.closest('.pip-resize') ? 'size' : 'move');
      ev.preventDefault();
    });
    el.addEventListener('pointermove', function (ev) {
      var d = p.drag;
      if (!d || ev.pointerId !== d.id) return;
      var dx = ev.clientX - d.x, dy = ev.clientY - d.y;
      if (d.mode === 'move') {
        p.x = d.px + dx;
        p.y = d.py + dy;
      } else {
        // The corner follows the pointer as far as the ratio lets it.
        p.w = Math.max(d.pw + dx, (d.ph + dy) * p.ratio);
      }
      fit(p);
    });
    function end(ev) {
      if (!p.drag || ev.pointerId !== p.drag.id) return;
      p.drag = null;
      el.classList.remove('dragging');
      try { el.releasePointerCapture(ev.pointerId); } catch (err) { }
    }
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      close(p);
    });

    pips.push(p);
    front(p);
    if (press) {
      // The drag that pulled it out goes on.
      start(p, { pointerId: press.id, clientX: press.x, clientY: press.y }, 'move');
      p.x += e.clientX - press.x;
      p.y += e.clientY - press.y;
    }
    fit(p);
    return p;
  }

  addEventListener('resize', function () { pips.forEach(fit); }, { passive: true });

  return {
    add: add,
    // The pictures in picture, the front one last.
    all: function () { return pips.map(function (p) { return p.el; }); },
  };
}
