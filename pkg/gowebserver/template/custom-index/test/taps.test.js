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

// Taps in the slideshow (slideshow.js's tap, util.js's tapMissed): one
// that misses a control never leaves full screen or closes the
// slideshow, and a double tap at a video's side skips.

const test = require('node:test');
const assert = require('node:assert/strict');
const { page, load, markup } = require('../../harness.js');

const FILES = ['custom-index/util.js', 'custom-index/diag.js', 'custom-index/thumbs.js', 'custom-index/data.js', 'custom-index/scenes.js', 'custom-index/player.js', 'custom-index/metaview.js', 'custom-index/info.js', 'custom-index/slideshow.js'];
const FINE_POINTER = '(hover: hover) and (pointer: fine), (any-hover: hover) and (any-pointer: fine)';
const W = 1280, H = 800;

// A slideshow over three videos and a photo, with full screen (the
// stand-in has none: requestFullscreen and exitFullscreen set what the
// document reports and say it changed), laid out as a browser would: the
// video covering the stage, the dock's band of controls along its bottom
// and the top bar's buttons at the top right.
function setup(opts) {
  opts = opts || {};
  const media = [];
  for (let i = 0; i < 3; i++) media.push([1, 'clip-' + i + '.mp4', 'clip-' + i + '.mp4', 2000, 1704110400]);
  media.push([0, 'photo.jpg', 'photo.jpg', 2000, 1704110400]);
  const pg = page('<p id="summary"></p><p id="no-match"></p>' + markup('custom-index/custom-index.html', '<dialog class="ss"', '</dialog>'), {
    innerWidth: W, innerHeight: H,
    media: opts.mouse ? { [FINE_POINTER]: true } : undefined,
    globals: {
      GOWS: { sort: 'name', thumbs: true, videoThumbs: true, media },
      grid: null,
      Ambient: () => ({ show() { }, reset() { }, clear() { } }),
      accent: { set() { }, clear() { } },
      vividColor: () => null,
      Image: class { decode() { return new Promise(() => { }); } },
      fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ chapters: [], markers: [], groups: {}, subtitles: [] }) }),
    },
  });
  const $ = (id) => pg.document.getElementById(id);
  const doc = pg.document;
  doc.fullscreenEnabled = true;
  doc.fullscreenElement = null;
  const show = (el) => { doc.fullscreenElement = el; doc.fire('fullscreenchange'); };
  $('ss-frame').requestFullscreen = function () { show(this); return Promise.resolve(); };
  doc.exitFullscreen = function () { show(null); };
  $('ss-stage').clientWidth = W;
  $('ss-stage').clientHeight = H;
  const s = load(pg, FILES, ['slideshow', 'all']);
  const t = {
    pg, $, s, dlg: $('ss'),
    // Whether the slideshow's frame is full screen.
    full: () => doc.fullscreenElement === $('ss-frame'),
    // Closing: the dialog goes once the picture has flown back.
    closing: () => !t.dlg.classList.contains('open'),
    video: () => s.slideshow.dock.current(),
    stage: () => $('ss-stage'),
    slide: () => s.slideshow.dock.current().parentNode,
    dock: () => $('ss-stage').querySelector('.vdock'),
    badge: () => $('ss-stage').querySelector('.vd-skip'),
    open(k, fullscreen) {
      s.slideshow.open(s.all, k || 0, null, false);
      pg.frame();
      if (fullscreen) $('ss-full').click();
      this.layout();
    },
    // The rects a browser would give, for what the taps ask about.
    layout() {
      $('ss-frame').rect = { top: 0, left: 0, width: W, height: H };
      $('ss-stage').rect = { top: 0, left: 0, width: W, height: H };
      const v = this.video();
      if (v) {
        v.rect = { top: 0, left: 0, width: W, height: H };
        this.dock().rect = { top: 0, left: 0, width: W, height: H };
        this.dock().querySelector('.vd-panel').rect = { top: H - 96, left: 0, width: W, height: 96 };
        this.dock().querySelector('.vd-full').rect = { top: H - 52, left: W - 56, width: 44, height: 44 };
      }
      this.dlg.querySelector('.ss-top').rect = { top: 0, left: 0, width: W, height: 84 };
      $('ss-close').rect = { top: 12, left: W - 58, width: 44, height: 44 };
      $('ss-full').rect = { top: 12, left: 880, width: 44, height: 44 };
    },
    ready(dur) {
      const v = this.video();
      v.duration = dur;
      v.readyState = 4;
      v.currentTime = v.currentTime || 0;
      v.paused = true;
      v.play = () => { v.paused = false; v.fire('play'); return Promise.resolve(); };
      v.pause = () => { v.paused = true; v.fire('pause'); };
      v.fire('loadedmetadata');
      this.layout();
      return v;
    },
    // A tap (a press and a release, without moving) on el at (x, y).
    tap(el, x, y, type) {
      const ev = { pointerId: 1, pointerType: type || 'touch', clientX: x, clientY: y, isPrimary: true };
      el.fire('pointerdown', ev);
      el.fire('pointerup', ev);
    },
    // A finger's tap at (x, y) that the browser moved onto button:
    // Chrome sends the pointer events to the button too, but at the
    // point where the finger came down.
    movedTap(button, x, y) {
      button.fire('pointerdown', { pointerId: 2, pointerType: 'touch', clientX: x, clientY: y });
      button.fire('pointerup', { pointerId: 2, pointerType: 'touch', clientX: x, clientY: y });
      button.fire('click', { detail: 1, clientX: x, clientY: y });
    },
  };
  return t;
}

test('in full screen, a click just outside a dock button neither leaves nor closes', () => {
  const t = setup({ mouse: true });
  t.open(0, true);
  t.ready(600).play();
  assert.equal(t.full(), true);
  // Beside the full-screen button, in the band's gap: the click falls
  // through the dock to its slide.
  t.tap(t.slide(), W - 70, H - 30, 'mouse');
  t.pg.tick(1000);
  assert.equal(t.full(), true, 'still full screen');
  assert.equal(t.closing(), false, 'still open');
  // On the stage itself, well away from anything.
  t.tap(t.stage(), 40, 300, 'mouse');
  t.pg.tick(1000);
  assert.equal(t.full(), true);
  assert.equal(t.closing(), false);
});

test('a tap the browser moves onto a leaving button from beside it doesn\'t leave', () => {
  const t = setup();
  t.open(0, true);
  t.ready(600);
  // Just below the top bar's close button, on the bar.
  t.movedTap(t.$('ss-close'), W - 36, 62);
  t.pg.tick(1000);
  assert.equal(t.closing(), false, 'close missed');
  assert.equal(t.full(), true);
  // Beside the dock's full-screen button, on the video.
  t.movedTap(t.dock().querySelector('.vd-full'), W - 62, H - 30);
  t.pg.tick(1000);
  assert.equal(t.full(), true, 'full screen missed');
  // And the top bar's, in the mode where it leaves.
  t.$('ss-full').click();
  assert.equal(t.$('ss-full').getAttribute('aria-label'), 'Exit full screen');
  t.movedTap(t.$('ss-full'), 900, 62);
  assert.equal(t.full(), true);
  // A tap on the button itself still leaves.
  t.movedTap(t.$('ss-full'), 900, 30);
  assert.equal(t.full(), false, 'a tap on it leaves');
  t.$('ss-full').click();
  t.movedTap(t.$('ss-close'), W - 36, 30);
  assert.equal(t.closing(), true, 'a tap on close closes');
});

test('the keys and the mouse still work the leaving buttons', () => {
  const t = setup({ mouse: true });
  t.open(0, true);
  t.ready(600);
  t.tap(t.dlg.querySelector('.ss-top'), 900, 62);
  t.$('ss-full').click();
  t.$('ss-full').click();
  assert.equal(t.full(), false, 'a click with no pointer (a key) is the button\'s');
  t.$('ss-full').click();
  t.$('ss-full').fire('pointerdown', { pointerType: 'mouse' });
  t.dock().querySelector('.vd-full').fire('click', { detail: 1 });
  assert.equal(t.full(), false, 'a mouse click is its button\'s');
});

test('out of full screen a click on the room around the slide closes, but not one beside a control', () => {
  const t = setup({ mouse: true });
  t.open(3);
  t.layout();
  const slide = t.stage().children.find((d) => d.firstChild && d.firstChild.tagName === 'IMG' && d.style.transform.indexOf('translate3d(0px') === 0) || t.stage().children[1];
  t.tap(slide, W - 40, 100, 'mouse');
  t.pg.tick(1000);
  assert.equal(t.closing(), false, 'just under the top bar');
  t.tap(slide, 640, 400, 'mouse');
  t.pg.tick(299);
  assert.equal(t.closing(), false, 'not before a second click could come');
  t.pg.tick(1);
  assert.equal(t.closing(), true, 'then closes');
});

test('a sliding tap is no swipe down: the slideshow stays', () => {
  const t = setup();
  t.open(0, true);
  t.ready(600);
  const v = t.video();
  v.fire('pointerdown', { pointerId: 3, pointerType: 'touch', clientX: 600, clientY: 300 });
  t.pg.tick(5);
  v.fire('pointermove', { pointerId: 3, pointerType: 'touch', clientX: 600, clientY: 312 });
  t.pg.tick(5);
  v.fire('pointerup', { pointerId: 3, pointerType: 'touch', clientX: 600, clientY: 314 });
  t.pg.tick(1000);
  assert.equal(t.closing(), false);
  assert.equal(t.full(), true);
  // A real swipe down still closes.
  v.fire('pointerdown', { pointerId: 4, pointerType: 'touch', clientX: 600, clientY: 300 });
  t.pg.tick(16);
  v.fire('pointermove', { pointerId: 4, pointerType: 'touch', clientX: 600, clientY: 400 });
  t.pg.tick(16);
  v.fire('pointermove', { pointerId: 4, pointerType: 'touch', clientX: 600, clientY: 520 });
  v.fire('pointerup', { pointerId: 4, pointerType: 'touch', clientX: 600, clientY: 520 });
  assert.equal(t.closing(), true);
});

for (const type of ['touch', 'mouse']) {
  test('a double ' + (type === 'touch' ? 'tap' : 'click') + ' on a video\'s left or right third skips 10 s, and clamps', () => {
    const t = setup({ mouse: type === 'mouse' });
    t.open(0, true);
    const v = t.ready(600);
    v.currentTime = 100;
    t.tap(v, 100, 300, type);
    t.pg.tick(120);
    t.tap(v, 110, 310, type);
    assert.equal(v.currentTime, 90, 'left: back');
    assert.equal(v.paused, true, 'and no single tap\'s play or pause');
    t.pg.tick(1000);
    assert.equal(v.paused, true, 'not later either');
    t.tap(v, 1200, 300, type);
    t.pg.tick(120);
    t.tap(v, 1190, 300, type);
    assert.equal(v.currentTime, 100, 'right: on');
    t.pg.tick(1000);
    v.currentTime = 4;
    t.tap(v, 100, 300, type);
    t.pg.tick(100);
    t.tap(v, 100, 300, type);
    assert.equal(v.currentTime, 0, 'not before the start');
    t.pg.tick(1000);
    v.currentTime = 595;
    t.tap(v, 1200, 300, type);
    t.pg.tick(100);
    t.tap(v, 1200, 300, type);
    assert.ok(v.currentTime <= 600 && v.currentTime > 599, 'nor past the end: ' + v.currentTime);
    assert.equal(t.full(), true);
  });
}

test('each tap more on the same side skips again: three taps are 20 s', () => {
  const t = setup();
  t.open(0, true);
  const v = t.ready(600);
  v.currentTime = 100;
  for (let i = 0; i < 3; i++) {
    t.tap(v, 80 + i * 5, 400, 'touch');
    t.pg.tick(150);
  }
  assert.equal(v.currentTime, 80);
  assert.equal(t.badge().textContent, '« 20 s');
  t.tap(v, 90, 400, 'touch');
  assert.equal(v.currentTime, 70);
  assert.equal(t.badge().textContent, '« 30 s');
  // Once they stop, the next pair starts over.
  t.pg.tick(1000);
  t.tap(v, 1200, 400, 'touch');
  t.pg.tick(100);
  t.tap(v, 1200, 400, 'touch');
  t.pg.tick(100);
  t.tap(v, 1200, 400, 'touch');
  assert.equal(v.currentTime, 90);
  assert.equal(t.badge().textContent, '20 s »');
});

test('the skip shows where the tap was, and goes', () => {
  const t = setup();
  t.open(0, true);
  const v = t.ready(600);
  v.currentTime = 100;
  t.tap(v, 1100, 250, 'touch');
  t.pg.tick(100);
  t.tap(v, 1104, 254, 'touch');
  const b = t.badge();
  assert.equal(b.classList.contains('on'), true, 'shown');
  assert.equal(b.textContent, '10 s »');
  assert.equal(b.style.left, '1104px');
  assert.equal(b.style.top, '254px');
  assert.ok(b.parentNode === t.dock(), 'over the video');
  t.pg.tick(600);
  assert.equal(b.classList.contains('on'), true, 'for a moment');
  t.pg.tick(100);
  assert.equal(b.classList.contains('on'), false, 'then gone');
});

test('a single tap still does its thing, once no second tap came', () => {
  const t = setup();
  t.open(0, true);
  const v = t.ready(600);
  v.play();
  assert.equal(t.dlg.classList.contains('chrome-off'), false);
  t.tap(v, 100, 300, 'touch');
  t.pg.tick(200);
  assert.equal(t.dlg.classList.contains('chrome-off'), false, 'waits for a second tap');
  t.pg.tick(100);
  assert.equal(t.dlg.classList.contains('chrome-off'), true, 'then hides the controls');
  t.tap(v, 640, 300, 'touch');
  t.pg.tick(300);
  assert.equal(t.dlg.classList.contains('chrome-off'), false, 'and shows them');
  // A double tap in the middle third is one tap: no skip.
  v.currentTime = 100;
  t.tap(v, 640, 300, 'touch');
  t.pg.tick(100);
  t.tap(v, 650, 300, 'touch');
  assert.equal(v.currentTime, 100);
  assert.equal(t.dlg.classList.contains('chrome-off'), true, 'the controls toggled once');
  t.pg.tick(1000);
  assert.equal(t.dlg.classList.contains('chrome-off'), true);
});

test('a single click plays or pauses a video once the double-click window has gone', () => {
  const t = setup({ mouse: true });
  t.open(0, true);
  const v = t.ready(600);
  t.tap(v, 100, 300, 'mouse');
  assert.equal(v.paused, true);
  t.pg.tick(300);
  assert.equal(v.paused, false, 'plays');
  t.pg.tick(1000);
  // A double click in the middle is one click.
  t.tap(v, 640, 300, 'mouse');
  t.pg.tick(100);
  t.tap(v, 640, 300, 'mouse');
  assert.equal(v.paused, true, 'paused once');
  t.pg.tick(1000);
  assert.equal(v.paused, true);
  // A drag on the video is nothing: no swipe, no click.
  v.fire('pointerdown', { pointerId: 1, pointerType: 'mouse', clientX: 300, clientY: 300 });
  v.fire('pointermove', { pointerId: 1, pointerType: 'mouse', clientX: 700, clientY: 300 });
  v.fire('pointerup', { pointerId: 1, pointerType: 'mouse', clientX: 700, clientY: 300 });
  t.pg.tick(1000);
  assert.equal(t.$('ss-name').textContent, 'clip-0.mp4');
  assert.equal(v.paused, true);
});

test('double taps on the dock\'s band, its controls, or with the scenes up skip nothing', () => {
  const t = setup();
  t.open(0, true);
  const v = t.ready(600);
  v.currentTime = 100;
  // In the band, beside the controls: falls through to the video.
  t.tap(v, 100, H - 40, 'touch');
  t.pg.tick(100);
  t.tap(v, 100, H - 40, 'touch');
  t.pg.tick(1000);
  assert.equal(v.currentTime, 100, 'the band');
  // On a control: the dock's, not the stage's.
  const play = t.dock().querySelector('.vd-play');
  t.tap(play, 30, H - 30, 'touch');
  t.pg.tick(100);
  t.tap(play, 30, H - 30, 'touch');
  t.pg.tick(1000);
  assert.equal(v.currentTime, 100, 'a control');
});

test('a double tap on a photo still zooms it', () => {
  const t = setup();
  t.open(3, true);
  const img = t.stage().children.map((d) => d.firstChild).find((m) => m && m.tagName === 'IMG' && m.classList.contains('ready')) ||
    t.stage().children.map((d) => d.firstChild).find((m) => m && m.tagName === 'IMG');
  img.classList.add('ready');
  img.rect = { top: 0, left: 0, width: W, height: H };
  img.style.width = W + 'px';
  img.style.height = H + 'px';
  t.tap(img, 300, 300, 'touch');
  t.pg.tick(100);
  t.tap(img, 300, 300, 'touch');
  assert.match(img.style.transform, /scale\(2\.5\)/);
});
