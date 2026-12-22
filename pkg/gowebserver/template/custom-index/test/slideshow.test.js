// Copyright 2026 Cloudfra
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { page, load, markup } = require('../../harness.js');

const FILES = ['custom-index/util.js', 'custom-index/diag.js', 'custom-index/thumbs.js', 'custom-index/data.js', 'custom-index/scenes.js', 'custom-index/player.js', 'custom-index/metaview.js', 'custom-index/info.js', 'custom-index/slideshow.js'];

// util.js's question about the input device, spelled as it asks it.
const FINE_POINTER = '(hover: hover) and (pointer: fine), (any-hover: hover) and (any-pointer: fine)';
const FULLSCREEN_KEY = 'gows-slideshow-fullscreen';

// The stand-in has no full screen, so a test that wants one asks for it
// before the page's scripts run: requestFullscreen and exitFullscreen
// set what the document reports and fire the change event the page
// listens for.
function fullScreen(pg, $) {
  const doc = pg.document;
  doc.fullscreenEnabled = true;
  doc.fullscreenElement = null;
  const show = (el) => {
    doc.fullscreenElement = el;
    doc.fire('fullscreenchange');
  };
  $('ss-frame').requestFullscreen = function () {
    show(this);
    return Promise.resolve();
  };
  doc.exitFullscreen = function () { show(null); };
}

// The slideshow over a folder of n photos (every tenth item a video
// when videos is set), on the template's own dialog markup. With write
// (the folder's GOWS.write) the page has write.js too and every request
// it makes is answered by answer(url, init), so a test can trash a slide.
function setup(n, opts) {
  opts = opts || {};
  const media = [];
  for (let i = 0; i < n; i++) {
    const v = opts.videos && i % 10 === 9;
    media.push([v ? 1 : 0, 'm' + i, 'm' + i + (v ? '.mp4' : '.jpg'), 2000, 1704110400]);
  }
  const ambient = { show() { }, reset() { }, clear() { } };
  // A folder that can be written to, as the server sends it.
  const write = opts.write === undefined ? undefined : Object.assign({ ops: { delete: true }, undo: 15000, pending: [], readOnly: false }, opts.write);
  const sent = [];
  const pg = page('<p id="summary"></p><p id="no-match"></p>' + markup('custom-index/custom-index.html', '<dialog class="ss"', '</dialog>'), {
    innerWidth: opts.width || 1600,
    stored: opts.stored,
    // Only a desktop test says a mouse is in use.
    media: opts.mouse ? { [FINE_POINTER]: true } : undefined,
    globals: {
      GOWS: { sort: 'name', thumbs: opts.thumbs !== false, videoThumbs: true, media, write },
      grid: null,
      Ambient: () => ambient,
      accent: { set() { }, clear() { } },
      vividColor: () => null,
      fetch: (url, init) => {
        sent.push({ url, init });
        const a = opts.answer ? opts.answer(url, init) : { status: 200, body: {} };
        return Promise.resolve({ ok: a.status === 200, status: a.status, json: () => Promise.resolve(a.body) });
      },
    },
  });
  const $ = (id) => pg.document.getElementById(id);
  // The stage is the room the slideshow draws in; a phone test gives it
  // a phone's, portrait or landscape.
  const stage = opts.stage || [1280, 800];
  $('ss-stage').clientWidth = stage[0];
  $('ss-stage').clientHeight = stage[1];
  if (opts.fullscreen) fullScreen(pg, $);
  // The filmstrip as the stylesheet lays it out: 63px tall, over
  // .ss-bottom's bottom padding (more on a screen with a safe area).
  $('ss-strip').offsetHeight = 63;
  $('ss-strip').parentNode.computed = { paddingBottom: opts.safeBottom || '14px' };
  const s = load(pg, write ? FILES.concat(['custom-index/write.js']) : FILES,
    write ? ['slideshow', 'all', 'tombstones'] : ['slideshow', 'all']);
  return {
    pg, $, all: s.all, slideshow: s.slideshow, tombstones: s.tombstones, sent,
    dlg: $('ss'),
    slides: () => $('ss-stage').children,
    strip: () => $('ss-strip').children,
    // The slide of the item named, while it's mounted.
    slide: (name) => $('ss-stage').children.find((d) => d.firstChild && d.firstChild.alt === name) || null,
    // What the page posted, as the objects it sent.
    posts: () => sent.filter((r) => r.init && r.init.method === 'POST').map((r) => JSON.parse(r.init.body)),
    key: (k, extra) => $('ss').fire('keydown', Object.assign({ key: k }, extra)),
    full: () => pg.document.fullscreenElement || null,
  };
}

// The server that keeps an item waiting to be trashed: a delete is queued
// for remaining ms (id "id:NAME"), an undo cancels it, and a status says
// what states says for an id — 'pending' unless it says otherwise.
function queue(opts) {
  opts = opts || {};
  return (url, init) => {
    if (init && init.method === 'POST') {
      const b = JSON.parse(init.body);
      if (b.op === 'delete') {
        return { status: 200, body: { results: b.paths.map((p) => ({ path: p, ok: true, id: 'id:' + p, remaining: opts.remaining === undefined ? 15000 : opts.remaining })) } };
      }
      return { status: 200, body: { results: b.ids.map((id) => ({ id, state: 'canceled' })) } };
    }
    const ids = decodeURIComponent(url.split('ids=')[1]).split(',');
    return { status: 200, body: { results: ids.map((id) => Object.assign({ id, state: 'pending' }, (opts.states || {})[id])) } };
  };
}

test('only the current slide and its neighbors exist', () => {
  const t = setup(10000);
  t.slideshow.open(t.all, 500, null, false);
  assert.equal(t.dlg.open, true);
  assert.equal(t.slides().length, 3);
  assert.equal(t.$('ss-name').textContent, 'm500.jpg');
  assert.equal(t.$('ss-sub').firstChild.textContent, '501 of ' + new Intl.NumberFormat().format(10000));

  for (let i = 0; i < 40; i++) t.key('ArrowRight');
  assert.equal(t.slides().length, 3, 'however far it goes');
  assert.equal(t.$('ss-name').textContent, 'm540.jpg');
  assert.ok(t.pg.document.querySelectorAll('*').length < 200, 'the page stays small');
});

test('the filmstrip holds only the thumbnails around the current slide', () => {
  const t = setup(10000);
  t.slideshow.open(t.all, 500, null, false);
  assert.equal(t.strip().length, 25);
  const cur = t.strip().filter((b) => b.hasAttribute('aria-current'));
  assert.deepEqual(cur.map((b) => b.getAttribute('aria-label')), ['m500.jpg']);
  t.key('End');
  assert.equal(t.strip().length, 13);
  assert.equal(t.$('ss-name').textContent, 'm9999.jpg');
});

test('the filmstrip holds as many thumbnails as fit across the window', () => {
  // 60px each; the current one stays in the middle.
  for (const [width, want] of [[1600, 25], [1280, 19], [390, 5], [200, 3]]) {
    const t = setup(1000, { width });
    t.slideshow.open(t.all, 500, null, false);
    assert.equal(t.strip().length, want, width + 'px');
    assert.equal(t.strip()[(want - 1) / 2].hasAttribute('aria-current'), true);
  }
});

test('the ends of the folder stop the arrows', () => {
  const t = setup(3);
  t.slideshow.open(t.all, 0, null, false);
  assert.equal(t.slides().length, 2);
  assert.equal(t.$('ss-prev').disabled, true);
  assert.equal(t.$('ss-next').disabled, false);
  t.key('ArrowLeft');
  assert.equal(t.$('ss-name').textContent, 'm0.jpg');
  t.key('End');
  assert.equal(t.$('ss-next').disabled, true);
  t.key('Home');
  assert.equal(t.$('ss-name').textContent, 'm0.jpg');
});

test('a slide shows the server\'s preview, and the links are to the original', () => {
  const t = setup(5);
  t.slideshow.open(t.all, 2, null, false);
  const srcs = t.pg.requests.filter((r) => r.el.parentNode && r.el.parentNode.parentNode === t.$('ss-stage')).map((r) => r.url);
  assert.ok(srcs.includes('m2?width=1024&height=1024&fit=inside'), srcs.join());
  assert.equal(t.$('ss-open').href, 'm2');
  assert.equal(t.$('ss-dl').getAttribute('download'), 'm2.jpg');
});

test('a filmstrip thumbnail that fails becomes the placeholder', async () => {
  const t = setup(5);
  t.slideshow.open(t.all, 2, null, false);
  await t.pg.settle();
  const reqs = t.pg.requests.filter((r) => r.el.parentNode && r.el.parentNode.parentNode === t.$('ss-strip'));
  assert.equal(reqs.length, 4, 'one batch');
  reqs.forEach((r, i) => r.el.fire(i === 0 ? 'error' : 'load'));
  t.pg.frame();
  const failed = t.strip().filter((b) => b.classList.contains('err'));
  assert.equal(failed.length, 1);
  assert.ok(failed[0].querySelector('img') === null);
  assert.equal(t.strip().filter((b) => b.querySelector('img')).length, 4);
});

test('without server thumbnails there is no filmstrip', () => {
  const t = setup(50, { thumbs: false });
  t.slideshow.open(t.all, 5, null, false);
  assert.equal(t.strip().length, 0);
  assert.equal(t.slides().length, 3);
});

test('a video slide loads before its neighbors\' videos', () => {
  const t = setup(100, { videos: true });
  // Only the videos (m9, m19, ...), from the fourth: m39, between m29
  // and m49.
  t.slideshow.open(t.all.filter((it) => it.video), 3, null, false);
  const vs = t.slides().map((d) => d.firstChild);
  assert.equal(vs.length, 3);
  const loaded = () => vs.filter((v) => v.src).map((v) => v.src).sort();
  assert.deepEqual(loaded(), ['m39'], 'only the current video loads');
  vs.find((v) => v.src === 'm39').fire('loadeddata');
  assert.deepEqual(loaded(), ['m29', 'm39', 'm49'], 'then its neighbors');
});

test('the neighbors load anyway if the current video is slow to show', () => {
  const t = setup(100, { videos: true });
  t.slideshow.open(t.all.filter((it) => it.video), 3, null, false);
  const vs = t.slides().map((d) => d.firstChild);
  assert.equal(vs.filter((v) => v.src).length, 1);
  t.pg.tick(3000);
  assert.equal(vs.filter((v) => v.src).length, 3);
});

test('stepping to a neighbor loads it now', () => {
  const t = setup(100, { videos: true });
  t.slideshow.open(t.all.filter((it) => it.video), 3, null, false);
  t.key('PageDown'); // on a video the arrows seek
  const cur = t.slides().map((d) => d.firstChild).find((v) => v.src === 'm49');
  assert.ok(cur, 'm49 is loading as soon as it is current');
});

test('closing takes everything back out of the page', async () => {
  const t = setup(100, { videos: true });
  t.slideshow.open(t.all, 9, null, false);
  await t.pg.settle();
  assert.equal(t.slides().some((d) => d.firstChild.tagName === 'VIDEO'), true);
  t.$('ss-close').click();
  t.pg.frame();
  t.pg.tick(2000);
  t.pg.frame();
  t.pg.tick(2000);
  assert.equal(t.dlg.open, false);
  assert.equal(t.slides().length, 0);
  assert.equal(t.strip().length, 0);
  assert.equal(t.pg.document.documentElement.classList.contains('ss-lock'), false);
  // And it opens again.
  t.slideshow.open(t.all, 50, null, false);
  assert.equal(t.slides().length, 3);
});

test('a phone opens the gallery full screen', () => {
  const t = setup(30, { stage: [390, 844], fullscreen: true });
  t.slideshow.open(t.all, 5, null, false);
  assert.equal(t.full(), t.$('ss-frame'), 'the frame, never the dialog');
  assert.equal(t.dlg.classList.contains('is-fs'), true);
  assert.equal(t.slides()[0].style.padding, '0px 0px 0px 0px', 'the slide has the whole stage');
});

test('a landscape phone opens full screen too', () => {
  const t = setup(30, { stage: [844, 390], fullscreen: true });
  t.slideshow.open(t.all, 5, null, false);
  assert.equal(t.full(), t.$('ss-frame'));
});

test('a phone with no full screen still gets the whole stage', () => {
  // iOS Safari: there is no full screen to ask for, so the windowed
  // slide has to fill the phone by itself.
  const t = setup(30, { stage: [844, 390] });
  t.slideshow.open(t.all, 5, null, false);
  assert.ok(t.full() === null);
  assert.equal(t.slides()[0].style.padding, '0px 0px 0px 0px');
});

test('a desktop or a tablet opens the gallery in a window', () => {
  const desktop = setup(30, { stage: [1280, 800], fullscreen: true, mouse: true });
  desktop.slideshow.open(desktop.all, 5, null, false);
  assert.ok(desktop.full() === null);
  assert.equal(desktop.slides()[0].style.padding, '76px 96px 104px 96px', 'room for the controls');

  const tablet = setup(30, { stage: [1024, 768], fullscreen: true });
  tablet.slideshow.open(tablet.all, 5, null, false);
  assert.ok(tablet.full() === null);
});

test('autoplay on a desktop still goes full screen', () => {
  const t = setup(30, { stage: [1280, 800], fullscreen: true, mouse: true });
  t.slideshow.open(t.all, 5, null, true);
  assert.equal(t.full(), t.$('ss-frame'));
});

test('a phone shown full screen once stays windowed after it declines', () => {
  const t = setup(30, { stage: [390, 844], fullscreen: true });
  t.slideshow.open(t.all, 5, null, false);
  assert.equal(t.full(), t.$('ss-frame'));
  // One press fills the screen, the next leaves full screen: the way to
  // say no, which is remembered.
  t.$('ss-full').click();
  assert.equal(t.full(), t.$('ss-frame'), 'still full screen, filling it');
  t.$('ss-full').click();
  assert.ok(t.full() === null);
  assert.equal(t.pg.stored[FULLSCREEN_KEY], 'off');

  const next = setup(30, { stage: [390, 844], fullscreen: true, stored: { [FULLSCREEN_KEY]: 'off' } });
  next.slideshow.open(next.all, 5, null, false);
  assert.ok(next.full() === null, 'the next gallery opens the way it was left');
});

test('asking for full screen forgets a phone declining it', () => {
  const t = setup(30, { stage: [1280, 800], fullscreen: true, mouse: true, stored: { [FULLSCREEN_KEY]: 'off' } });
  t.slideshow.open(t.all, 5, null, false);
  assert.ok(t.full() === null);
  t.$('ss-full').click();
  assert.equal(t.full(), t.$('ss-frame'));
  assert.equal(FULLSCREEN_KEY in t.pg.stored, false);
});

// A pointer at y on the full-screen slideshow, as the page sees it.
// The stand-in has no layout, so the frame fills the stage and each
// video is where its size and the slide's padding put it.
function pointerAt(t, y, type) {
  const s = t.$('ss-stage'), W = s.clientWidth, H = s.clientHeight;
  t.$('ss-frame').rect = { top: 0, left: 0, width: W, height: H };
  t.slides().forEach((d) => {
    const v = d.firstChild;
    if (v.tagName !== 'VIDEO') return;
    const pb = parseFloat(d.style.padding.split(' ')[2]) || 0;
    const w = parseFloat(v.style.width), h = parseFloat(v.style.height);
    v.rect = { top: (H - pb - h) / 2, left: (W - w) / 2, width: w, height: h };
  });
  t.dlg.fire(type === 'touch' ? 'pointerdown' : 'pointermove', { clientX: 10, clientY: y, pointerType: type || 'mouse' });
  return t.dlg.classList.contains('strip-on');
}

// The current slide's video, once its metadata says it is w by h.
function videoMeta(t, w, h) {
  const v = t.slides().map((d) => d.firstChild).find((m) => m.src);
  v.videoWidth = w;
  v.videoHeight = h;
  v.fire('loadedmetadata');
  return v;
}

test('in full screen a video covers the screen, and the strip comes up from its bottom edge', () => {
  const t = setup(100, { stage: [1280, 800], fullscreen: true, mouse: true, videos: true });
  t.slideshow.open(t.all.filter((it) => it.video), 3, null, false);
  t.$('ss-full').click();
  assert.equal(t.full(), t.$('ss-frame'));
  t.slides().forEach((d) => assert.equal(d.style.padding, '0px 0px 0px 0px', 'no room kept for the strip'));
  const v = videoMeta(t, 1280, 800);
  assert.equal(v.style.height, '800px', 'the whole screen');
  // The dock's buttons end a few pixels above the screen's bottom edge.
  assert.equal(pointerAt(t, 800 - 20), false, 'the pointer on the dock leaves the strip down');
  assert.equal(pointerAt(t, 800 - 100), false, 'so does the zone that brings it up over a photo');
  assert.equal(pointerAt(t, 799), true, 'the bottom edge brings it up');
  assert.equal(t.dlg.style.getPropertyValue('--ss-band'), '77px', 'and the dock moves up out of its way');
  assert.equal(pointerAt(t, 800 - 60), true, 'it stays while the pointer is on it');
  // Out of full screen the window keeps its usual room.
  t.$('ss-full').click();
  t.$('ss-full').click();
  assert.ok(t.full() === null);
  assert.equal(t.slides()[0].style.padding, '76px 96px 104px 96px');
});

test('a video filling the screen covers all of it', () => {
  const t = setup(100, { stage: [1280, 800], fullscreen: true, mouse: true, videos: true });
  t.slideshow.open(t.all.filter((it) => it.video), 3, null, false);
  t.$('ss-full').click();
  const v = videoMeta(t, 1280, 720);
  t.$('ss-full').click();
  assert.equal(t.full(), t.$('ss-frame'), 'still full screen, filling it');
  assert.equal(v.style.width, '1280px');
  assert.equal(v.style.height, '800px');
  assert.equal(v.style.objectFit, 'cover', 'the picture is cropped inside it, not the element');
  assert.equal(pointerAt(t, 800 - 20), false, 'its dock leaves the strip down');
  assert.equal(pointerAt(t, 799), true);
  t.$('ss-full').click();
  assert.equal(v.style.objectFit, '', 'out of full screen it fits again');
});

test('a small video is fitted to the full screen, not just doubled', () => {
  const t = setup(100, { stage: [1280, 800], fullscreen: true, mouse: true, videos: true });
  t.slideshow.open(t.all.filter((it) => it.video), 3, null, false);
  t.$('ss-full').click();
  const v = videoMeta(t, 320, 180);
  assert.equal(v.style.width, '1280px');
  assert.equal(v.style.height, '720px');
  // In the window it's still enlarged at most twice.
  t.$('ss-full').click();
  t.$('ss-full').click();
  assert.equal(v.style.width, '640px');
});

test('the dock moves up as far as the strip reaches, safe area and all', () => {
  // An iPad's home bar: .ss-bottom pads the strip by the safe area.
  const t = setup(100, { stage: [1180, 820], fullscreen: true, mouse: true, videos: true, safeBottom: '20px' });
  t.slideshow.open(t.all.filter((it) => it.video), 3, null, false);
  t.$('ss-full').click();
  t.slides().forEach((d) => assert.equal(d.style.padding, '0px 0px 0px 0px'));
  assert.equal(pointerAt(t, 819), true);
  assert.equal(t.dlg.style.getPropertyValue('--ss-band'), '83px');
});

test('a video waiting for its size gets a placeholder as big as the screen allows', () => {
  const t = setup(100, { stage: [1280, 560], fullscreen: true, mouse: true, videos: true });
  t.slideshow.open(t.all.filter((it) => it.video), 3, null, false);
  t.$('ss-full').click();
  const v = t.slides().map((d) => d.firstChild).find((m) => m.src);
  assert.equal(v.style.width, '960px');
  assert.equal(v.style.height, '540px');
});

test('a tablet in full screen shows no filmstrip over a video', () => {
  // No mouse: no bottom edge to push against.
  const t = setup(100, { stage: [1180, 820], fullscreen: true, videos: true });
  t.slideshow.open(t.all, 8, null, false);
  t.$('ss-full').click();
  assert.equal(t.full(), t.$('ss-frame'));
  assert.equal(t.dlg.classList.contains('no-strip'), false, 'm8 is a photo');
  t.key('ArrowRight');
  assert.equal(t.$('ss-name').textContent, 'm9.mp4');
  assert.equal(t.dlg.classList.contains('no-strip'), true, 'm9 is a video');
  assert.equal(pointerAt(t, 819, 'touch'), false, 'not even at the bottom edge');
  // Out of full screen, the windowed strip sits under the video again.
  t.$('ss-full').click();
  t.$('ss-full').click();
  assert.ok(t.full() === null);
  assert.equal(t.dlg.classList.contains('no-strip'), false);
});

test('a video slide marks the dialog on-video, a photo leaves it off', () => {
  const t = setup(100, { videos: true });
  t.slideshow.open(t.all, 8, null, false);
  assert.equal(t.dlg.classList.contains('on-video'), false, 'm8 is a photo');
  t.key('ArrowRight');
  assert.equal(t.$('ss-name').textContent, 'm9.mp4');
  assert.equal(t.dlg.classList.contains('on-video'), true, 'm9 is a video');
  t.key('PageUp'); // over a video the arrows seek, PageUp takes the slide
  assert.equal(t.dlg.classList.contains('on-video'), false, 'back to the photo');
});

test('a photo in full screen still goes edge to edge, the strip over it', () => {
  const t = setup(30, { stage: [1280, 800], fullscreen: true, mouse: true });
  t.slideshow.open(t.all, 5, null, false);
  t.$('ss-full').click();
  t.slides().forEach((d) => assert.equal(d.style.padding, '0px 0px 0px 0px'));
  assert.equal(pointerAt(t, 800 - 100), true);
});

test('a lone video keeps the whole screen: there is no strip to make room for', () => {
  const t = setup(10, { stage: [1280, 800], fullscreen: true, mouse: true, videos: true });
  t.slideshow.open(t.all.filter((it) => it.video), 0, null, false);
  t.$('ss-full').click();
  assert.equal(t.slides()[0].style.padding, '0px 0px 0px 0px');
});

test('a small stage shows no filmstrip over a video, only over photos', () => {
  const t = setup(100, { stage: [844, 390], fullscreen: true, videos: true });
  t.slideshow.open(t.all, 8, null, false);
  assert.equal(t.full(), t.$('ss-frame'));
  assert.equal(t.dlg.classList.contains('no-strip'), false, 'm8 is a photo');
  t.key('ArrowRight');
  assert.equal(t.$('ss-name').textContent, 'm9.mp4');
  assert.equal(t.dlg.classList.contains('no-strip'), true, 'm9 is a video');
  assert.equal(t.slides().find((d) => d.firstChild.tagName === 'VIDEO').style.padding, '0px 0px 0px 0px', 'which keeps the whole screen');
  assert.equal(pointerAt(t, 380, 'touch'), false, 'a touch on its scrubber leaves the strip down');
  t.key('PageDown'); // the arrows seek a video
  assert.equal(t.dlg.classList.contains('no-strip'), false);
});

test('hiding the strip over a video keeps the keys working', () => {
  const t = setup(100, { stage: [844, 390], fullscreen: true, videos: true });
  t.slideshow.open(t.all, 8, null, false);
  // A keyboard user tabbed into the strip and picks the video next door.
  const b = t.strip().find((x) => x.getAttribute('aria-label') === 'm9.mp4');
  b.focus();
  b.click();
  assert.equal(t.$('ss-name').textContent, 'm9.mp4');
  assert.equal(t.dlg.classList.contains('no-strip'), true);
  assert.ok(t.pg.document.activeElement === t.dlg, 'the focus is back on the dialog, not lost on the body');
});

// ---- Moving a slide to the trash (write.js) ----

test('the delete button is only for a folder whose items can be trashed', () => {
  assert.equal(setup(5).$('ss-del').hidden, true, 'writes are off');
  for (const write of [{ ops: {} }, { ops: { delete: false } }, { ops: { delete: true }, readOnly: true }]) {
    const t = setup(5, { write });
    t.slideshow.open(t.all, 0, null, false);
    assert.equal(t.$('ss-del').hidden, true, JSON.stringify(write));
  }
  const t = setup(5, { write: {}, answer: queue() });
  t.slideshow.open(t.all, 0, null, false);
  assert.equal(t.$('ss-del').hidden, false);
});

test('the delete control is in the info panel\'s bar, which the i button opens', () => {
  const t = setup(5, { write: {}, answer: queue() });
  t.slideshow.open(t.all, 2, null, false);
  assert.equal(t.dlg.querySelector('.ss-top #ss-del'), null, 'nothing to delete in the top bar');
  assert.ok(t.$('ss-panel').contains(t.$('ss-del')), 'it is one of the details');
  assert.ok(t.$('ss-del').closest('.ssi-acts'), 'in an action bar of its own');
  // The i button is how it's reached, and filling the panel with the
  // item's details leaves the bar where it is (info.js writes the body).
  t.key('i');
  assert.equal(t.dlg.classList.contains('info-on'), true);
  assert.ok(t.$('ss-panel-body').children.length, 'the details are filled in');
  assert.ok(t.$('ss-panel').querySelector('.ssi-acts #ss-del'), 'and the bar stays');
});

test('the delete button moves the current slide\'s item to the trash', async () => {
  const t = setup(5, { write: {}, answer: queue() });
  t.slideshow.open(t.all, 2, null, false);
  t.$('ss-del').click();
  await t.pg.settle();
  assert.deepEqual(t.posts(), [{ op: 'delete', paths: ['m2.jpg'] }], 'the same request the list makes');
});

test('the Delete key does the same', async () => {
  const t = setup(5, { write: {}, answer: queue() });
  t.slideshow.open(t.all, 2, null, false);
  t.key('Delete');
  await t.pg.settle();
  assert.deepEqual(t.posts(), [{ op: 'delete', paths: ['m2.jpg'] }]);
});

test('the slide stays, grayed under a tombstone with the countdown and an Undo', async () => {
  const t = setup(5, { write: {}, answer: queue() });
  t.slideshow.open(t.all, 2, null, false);
  t.$('ss-del').click();
  await t.pg.settle();
  const div = t.slide('m2.jpg');
  assert.ok(div, 'the slide is still in the slideshow');
  assert.ok(div.classList.contains('tombed'));
  assert.ok(div.firstChild.src, 'its picture stays under the tombstone');
  const tomb = div.querySelector('.tomb');
  assert.ok(tomb.querySelector('use[href="#ui-tomb"]'), 'the same headstone the list shows');
  assert.equal(tomb.querySelector('.tomb-name').textContent, 'm2.jpg');
  const arc = tomb.querySelector('.tomb-arc');
  assert.equal(arc.animations.length, 1, 'and its ring runs down the undo window');
  assert.ok(!tomb.querySelector('.tomb-undo').disabled, 'and its Undo still works');
});

test('with reduced motion its countdown is the seconds left, not a running ring', async () => {
  const t = setup(5, { write: {}, answer: queue() });
  t.pg.media('(prefers-reduced-motion: reduce)', true);
  t.slideshow.open(t.all, 2, null, false);
  t.$('ss-del').click();
  await t.pg.settle();
  const tomb = t.slide('m2.jpg').querySelector('.tomb');
  assert.ok(tomb.classList.contains('counting'));
  assert.equal(tomb.querySelector('.tomb-secs').textContent, '14');
});

test('Undo in the slideshow brings the slide back and keeps the keys working', async () => {
  const t = setup(5, { write: {}, answer: queue() });
  t.slideshow.open(t.all, 2, null, false);
  t.$('ss-del').click();
  await t.pg.settle();
  t.slide('m2.jpg').querySelector('.tomb-undo').click();
  await t.pg.settle();
  assert.deepEqual(t.posts()[1], { op: 'undo', ids: ['id:m2.jpg'] });
  const div = t.slide('m2.jpg');
  assert.equal(div.classList.contains('tombed'), false, 'the picture is back');
  assert.ok(t.pg.document.activeElement === t.dlg, 'the focus stays in the dialog, not on the Undo that went');
  t.pg.tick(300);
  assert.equal(div.querySelector('.tomb'), null, 'which sinks away');
});

test('Ctrl+Z undoes the slideshow\'s own delete', async () => {
  const t = setup(5, { write: {}, answer: queue() });
  t.slideshow.open(t.all, 2, null, false);
  t.$('ss-del').click();
  await t.pg.settle();
  t.key('z', { ctrlKey: true });
  await t.pg.settle();
  assert.deepEqual(t.posts()[1], { op: 'undo', ids: ['id:m2.jpg'] });
  assert.equal(t.slide('m2.jpg').classList.contains('tombed'), false);
});

test('an item on its way out keeps its tombstone when you step back to it', async () => {
  const t = setup(5, { write: {}, answer: queue() });
  t.slideshow.open(t.all, 2, null, false);
  t.$('ss-del').click();
  await t.pg.settle();
  t.key('End');
  assert.equal(t.slide('m2.jpg'), null, 'its slide is out of the window');
  t.key('ArrowLeft');
  t.key('ArrowLeft');
  assert.ok(t.slide('m2.jpg').querySelector('.tomb'), 'and back as a tombstone, not as a picture');
});

test('the filmstrip marks the thumbnail of an item on its way out', async () => {
  const t = setup(5, { write: {}, answer: queue() });
  t.slideshow.open(t.all, 2, null, false);
  const thumb = () => t.strip().find((b) => b.getAttribute('aria-label') === 'm2.jpg');
  assert.equal(thumb().classList.contains('trashing'), false);
  t.$('ss-del').click();
  await t.pg.settle();
  assert.equal(thumb().classList.contains('trashing'), true);
  assert.equal(thumb().querySelector('.tomb-undo'), null, 'the thumbnail shows no tombstone of its own');
  t.slide('m2.jpg').querySelector('.tomb-undo').click();
  await t.pg.settle();
  assert.equal(thumb().classList.contains('trashing'), false);
});

test('the commit takes the slide, and the slideshow steps on to the next item', async () => {
  const t = setup(5, { write: {}, answer: queue({ remaining: 5000, states: { 'id:m2.jpg': { state: 'committed' } } }) });
  // The slideshow keeps the list it was given (vis.photos, grid.js); the
  // page's own all is another array, the one closeUp compacts.
  t.slideshow.open(t.all.slice(), 2, null, false);
  t.$('ss-del').click();
  await t.pg.settle();
  // The window runs out; the page asks what became of the delete, and
  // the tombstone crumbles before the list and the grid close up.
  t.pg.tick(6000);
  await t.pg.settle();
  t.pg.tick(600);
  await t.pg.settle();
  assert.equal(t.slide('m2.jpg'), null);
  assert.equal(t.$('ss-name').textContent, 'm3.jpg');
  assert.equal(t.$('ss-sub').firstChild.textContent, '3 of 4');
  assert.equal(t.strip().filter((b) => b.classList.contains('trashing')).length, 0, 'and its thumbnail went with it');
});

test('the last item going closes the slideshow, there being nothing left to show', async () => {
  const t = setup(1, { write: {}, answer: queue({ remaining: 5000, states: { 'id:m0.jpg': { state: 'committed' } } }) });
  t.slideshow.open(t.all.slice(), 0, null, false);
  t.$('ss-del').click();
  await t.pg.settle();
  t.pg.tick(6000);
  await t.pg.settle();
  t.pg.tick(600);
  await t.pg.settle();
  t.pg.frame();
  t.pg.tick(400);
  assert.equal(t.dlg.open, false);
});

// ---- Typing a new name (write.js) ----

// Nothing to say of the file itself: the panel's details are what the
// listing already holds.
const NO_INFO = () => ({ status: 404 });

// A rename that takes the one file named to newName.
function renamer(newName) {
  return (url, init) => {
    if (!init || init.method !== 'POST') return NO_INFO();
    const b = JSON.parse(init.body);
    return {
      status: 200,
      body: {
        results: b.paths.map((p) => ({
          path: p, ok: true, to: newName,
          entry: [0, encodeURIComponent(newName), newName, 'image', 2000, 1704110400],
        })),
      },
    };
  };
}

// The panel's Name row, once it's open.
const nameRow = (t) => t.$('ss-panel-body').querySelector('.ssi-name');

test('the Name row is editable only while rename is on', () => {
  const off = setup(3, { write: { ops: { delete: true } }, answer: NO_INFO });
  off.slideshow.open(off.all, 0, null, false);
  off.key('i');
  assert.equal(nameRow(off).querySelector('.ssi-edit'), null, 'the name is only said');
  assert.ok(nameRow(off).textContent.includes('m0.jpg'));
  // No rule covers these files, and a name typed by hand needs none.
  const t = setup(3, { write: { ops: { rename: [] } }, answer: NO_INFO });
  t.slideshow.open(t.all, 0, null, false);
  t.key('i');
  const edit = nameRow(t).querySelector('.ssi-edit');
  assert.equal(edit.textContent, 'm0.jpg');
  assert.equal(edit.querySelector('use').getAttribute('href'), '#ui-rename', 'the menu\'s own pencil');
  // A read-only folder, inside an archive, edits nothing.
  const ro = setup(3, { write: { ops: { rename: ['images'] }, readOnly: true }, answer: NO_INFO });
  ro.slideshow.open(ro.all, 0, null, false);
  ro.key('i');
  assert.equal(nameRow(ro).querySelector('.ssi-edit'), null);
});

test('a name typed in the panel renames the current slide, and the slide follows', async () => {
  const t = setup(3, { write: { ops: { rename: ['images'] } }, answer: renamer('First light.jpg') });
  t.slideshow.open(t.all.slice(), 1, null, false);
  t.key('i');
  nameRow(t).querySelector('.ssi-edit').click();
  const input = t.$('ss-panel-body').querySelector('.ssi-input');
  assert.equal(input.value, 'm1.jpg', 'the name it has, to change');
  assert.deepEqual([input.selectionStart, input.selectionEnd], [0, 2], 'its stem, not its suffix');
  input.value = 'First light.jpg';
  input.fire('keydown', { key: 'Enter' });
  await t.pg.settle();
  assert.deepEqual(t.posts(), [{ op: 'rename', paths: ['m1.jpg'], to: 'First light.jpg' }], 'one file, the name typed');
  assert.equal(t.$('ss-name').textContent, 'First light.jpg', 'the slide\'s own caption');
  assert.equal(t.all[1].name, 'First light.jpg', 'and the item behind them');
  assert.equal(nameRow(t).querySelector('.ssi-edit').textContent, 'First light.jpg', 'the panel says it too');
});

test('Escape, walking away, or the name it already has, asks for nothing', () => {
  const t = setup(3, { write: { ops: { rename: ['images'] } }, answer: NO_INFO });
  t.slideshow.open(t.all, 0, null, false);
  t.key('i');
  const ways = [
    ['Escape', (i) => i.fire('keydown', { key: 'Escape' })],
    ['walking away', (i) => i.fire('blur')],
    ['no name at all', (i) => { i.value = ''; i.fire('keydown', { key: 'Enter' }); }],
    ['the name it has', (i) => i.fire('keydown', { key: 'Enter' })],
  ];
  for (const [how, type] of ways) {
    nameRow(t).querySelector('.ssi-edit').click();
    const input = t.$('ss-panel-body').querySelector('.ssi-input');
    type(input);
    assert.equal(t.posts().length, 0, how);
    assert.equal(t.$('ss-panel-body').querySelector('.ssi-input'), null, how + ': the input is gone');
    assert.equal(nameRow(t).querySelector('.ssi-edit').textContent, 'm0.jpg', how + ': the name is said again');
  }
});
