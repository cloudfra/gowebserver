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

// The grid tile's picture growing into the slideshow, and the current
// slide's shrinking back into its tile (slideshow.js, flyIn and flyOut).

const test = require('node:test');
const assert = require('node:assert/strict');
const { page, load, markup, plain } = require('../../harness.js');

const FILES = ['custom-index/util.js', 'custom-index/diag.js', 'custom-index/thumbs.js', 'custom-index/data.js', 'custom-index/scenes.js', 'custom-index/player.js', 'custom-index/metaview.js', 'custom-index/info.js', 'custom-index/slideshow.js'];
const FINE_POINTER = '(hover: hover) and (pointer: fine), (any-hover: hover) and (any-pointer: fine)';
const REDUCED = '(prefers-reduced-motion: reduce)';
const EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)', EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

// Where the slide shows a 3:2 picture on a 1280 by 800 stage: the room
// between the controls (76px 96px 104px 96px), filled across its height.
const SLIDE = { left: 175, top: 76, width: 930, height: 620 };

// The slideshow over n items (every tenth a video when videos is set),
// with a stand-in grid: a tile for each item, 200px square in a row, each
// showing a 3:2 thumbnail. reveal(it) is the grid scrolling the tile onto
// the screen: a tile set off screen (offscreen) comes to the top row then.
function setup(n, opts) {
  opts = opts || {};
  const media = [];
  for (let i = 0; i < n; i++) {
    const v = opts.videos && i % 10 === 9;
    media.push([v ? 1 : 0, 'm' + i, 'm' + i + (v ? '.mp4' : '.jpg'), 2000, 1704110400]);
  }
  const revealed = [], tiles = {};
  const grid = {
    reveal(it) {
      revealed.push(it.name);
      const a = tiles[it.name];
      if (a && a.offscreen) { a.rect = Object.assign({}, a.rect, { top: 300 }); a.offscreen = false; }
      return opts.noTiles ? null : a || null;
    },
    dropPreviews() { },
  };
  const ambient = { show() { }, reset() { }, clear() { } };
  const mq = Object.assign({}, opts.mouse !== false ? { [FINE_POINTER]: true } : {}, opts.reduced ? { [REDUCED]: true } : {});
  const pg = page('<div id="media"></div>' + markup('custom-index/custom-index.html', '<dialog class="ss"', '</dialog>'), {
    media: mq,
    globals: {
      GOWS: { sort: 'name', thumbs: true, videoThumbs: true, media },
      grid,
      Ambient: () => ambient,
      accent: { set() { }, clear() { } },
      vividColor: () => null,
    },
  });
  const $ = (id) => pg.document.getElementById(id);
  const stage = opts.stage || [1280, 800];
  $('ss-stage').clientWidth = stage[0];
  $('ss-stage').clientHeight = stage[1];
  $('ss-stage').rect = { left: 0, top: 0, width: stage[0], height: stage[1] };
  $('ss-strip').offsetHeight = 63;
  $('ss-strip').parentNode.computed = { paddingBottom: '14px' };
  // The page's easing tokens, as page-theme.css sets them.
  pg.document.documentElement.style.setProperty('--ease', EASE);
  pg.document.documentElement.style.setProperty('--ease-out', EASE_OUT);
  if (opts.fullscreen) {
    const doc = pg.document;
    doc.fullscreenEnabled = true;
    doc.fullscreenElement = null;
    const show = (el) => { doc.fullscreenElement = el; doc.fire('fullscreenchange'); };
    $('ss-frame').requestFullscreen = function () { show(this); return Promise.resolve(); };
    doc.exitFullscreen = function () { show(null); };
  }
  const s = load(pg, FILES, ['slideshow', 'all']);
  s.all.forEach((it, i) => {
    const a = pg.document.createElement('a');
    a.className = 'tile ready';
    a.innerHTML = '<img alt="">';
    a.firstChild.src = 'thumb-' + it.url;
    a.firstChild.naturalWidth = 300;
    a.firstChild.naturalHeight = 200;
    a.rect = { left: 100 + (i % 5) * 204, top: 300, width: 200, height: 200 };
    a._item = it;
    tiles[it.name] = a;
    $('media').appendChild(a);
  });
  const fly = () => $('ss-frame').querySelector('.ss-fly');
  const current = () => $('ss-stage').children.find((d) => d.style.transform === 'translate3d(0px,0,0)');
  return {
    pg, $, all: s.all, slideshow: s.slideshow, tiles, revealed, fly, current,
    dlg: $('ss'),
    key: (k) => $('ss').fire('keydown', { key: k }),
    tile: (i) => tiles['m' + i + (opts.videos && i % 10 === 9 ? '.mp4' : '.jpg')],
    // The current slide's photo arrives, 3:2, laid out where it shows.
    arrive(rect) {
      const img = current().firstChild;
      img.naturalWidth = 1024;
      img.naturalHeight = 683;
      img.rect = Object.assign({}, rect || SLIDE);
      img.onload();
      img.fire('load');
    },
  };
}

// The transform that puts a box's center on a rect's center at scale s.
function fromTile(tile, box, s) {
  return 'translate(' + (tile.left + tile.width / 2 - (box.left + box.width / 2)) + 'px,' +
    (tile.top + tile.height / 2 - (box.top + box.height / 2)) + 'px) scale(' + s + ')';
}

test('opening from a tile grows its picture from the tile into the slide', () => {
  const t = setup(20);
  const tile = t.tile(3);
  t.slideshow.open(t.all, 3, tile, false);
  const fly = t.fly();
  assert.ok(fly, 'a picture flies');
  assert.equal(fly.src, 'thumb-m3', 'the tile\'s own thumbnail: nothing new to load');
  assert.equal(fly.parentNode, t.$('ss-frame'), 'in the frame, which is what goes full screen');
  assert.deepEqual([fly.style.left, fly.style.top, fly.style.width, fly.style.height], ['175px', '76px', '930px', '620px'], 'laid out where the slide shows it');
  const a = fly.animations[0];
  const s = 200 / 620;
  assert.equal(a.keyframes[0].transform, fromTile(tile.rect, SLIDE, s), 'it starts on the tile');
  // The tile is square: the picture's sides are clipped off at first.
  assert.equal(a.keyframes[0].clipPath, 'inset(0px ' + (930 - 200 / s) / 2 + 'px round ' + 6 / s + 'px)');
  assert.equal(a.keyframes[1].transform, 'translate(0,0) scale(1)', 'and ends on the slide');
  assert.equal(a.keyframes[1].clipPath, 'inset(0px 0px round 3px)');
  assert.equal(a.options.duration, 380);
  assert.equal(a.options.easing, EASE_OUT, 'the page\'s easing');
  assert.equal(tile.classList.contains('flying'), true, 'the tile is empty while its picture is away');
  assert.equal(t.current().classList.contains('landing'), true, 'the slide\'s own picture waits under it');

  // Landed before the slide's photo is in: the flight stays over it.
  t.pg.tick(380);
  assert.equal(tile.classList.contains('flying'), false);
  assert.ok(t.fly(), 'never an empty frame');
  t.arrive();
  t.pg.tick(300);
  assert.equal(t.current().classList.contains('landing'), false);
  assert.deepEqual(plain(t.fly().animations[1].keyframes), [{ opacity: 1 }, { opacity: 0 }], 'it fades into the slide\'s own photo');
  t.pg.tick(160);
  assert.equal(t.fly(), null);
});

test('a slide that comes out another size than the flight guessed is moved onto', () => {
  const t = setup(20);
  t.slideshow.open(t.all, 3, t.tile(3), false);
  t.pg.tick(380);
  t.arrive({ left: 315, top: 166, width: 650, height: 433 });
  t.pg.tick(300);
  const a = t.fly().animations[1];
  assert.match(a.keyframes[1].transform, /^translate\(-?[\d.]+px,-?[\d.]+px\) scale\(0\.69/);
  assert.equal(t.current().classList.contains('landing'), true, 'until it\'s there');
  t.pg.tick(220);
  assert.equal(t.fly(), null);
  assert.equal(t.current().classList.contains('landing'), false);
});

test('closing after moving on shrinks the current slide into its own tile, scrolled to first', () => {
  const t = setup(20);
  t.slideshow.open(t.all, 3, t.tile(3), false);
  t.pg.tick(380);
  t.arrive();
  t.pg.tick(1000);
  t.key('ArrowRight');
  t.arrive();
  const tile = t.tile(4);
  tile.offscreen = true;
  tile.rect = Object.assign({}, tile.rect, { top: 3000 });
  t.revealed.length = 0;
  t.$('ss-close').click();
  assert.deepEqual(t.revealed, ['m4.jpg'], 'the grid brings the tile it goes to onto the screen');
  assert.equal(tile.rect.top, 300);
  const fly = t.fly();
  assert.ok(fly);
  assert.match(fly.src, /^m4\?/, 'the slide\'s own photo shrinks');
  const a = fly.animations[0];
  assert.equal(a.keyframes[0].transform, 'translate(0,0) scale(1)', 'from the slide');
  assert.equal(a.keyframes[1].transform, fromTile(tile.rect, SLIDE, 200 / 620), 'to the tile, where it was scrolled to');
  assert.equal(a.options.duration, 340);
  assert.equal(a.options.easing, EASE);
  assert.equal(tile.classList.contains('flying'), true);
  assert.equal(t.dlg.classList.contains('open'), false, 'the backdrop and the controls fade meanwhile');
  t.pg.tick(340);
  assert.equal(t.fly(), null);
  assert.equal(tile.classList.contains('flying'), false);
  t.pg.tick(200);
  assert.equal(t.dlg.open, false);
  assert.equal(t.pg.document.activeElement, tile, 'focus goes back to the tile closed on');
});

test('Back closes the same way', () => {
  const t = setup(20);
  t.slideshow.open(t.all, 2, t.tile(2), false);
  t.pg.tick(380);
  t.arrive();
  t.pg.tick(1000);
  t.pg.history.back();
  assert.ok(t.fly(), 'the picture shrinks back');
  assert.equal(t.tile(2).classList.contains('flying'), true);
});

test('with no tile to go back to, closing only fades', () => {
  const t = setup(20, { noTiles: true });
  t.slideshow.open(t.all, 3, null, false);
  assert.equal(t.fly(), null, 'nothing to grow from');
  t.arrive();
  t.$('ss-close').click();
  assert.equal(t.fly(), null);
  assert.equal(t.dlg.classList.contains('open'), false);
  assert.equal(t.dlg.open, true, 'still fading');
  t.pg.tick(200);
  assert.equal(t.dlg.open, false);
});

test('with reduced motion nothing grows or shrinks', () => {
  const t = setup(20, { reduced: true });
  t.slideshow.open(t.all, 3, t.tile(3), false);
  assert.equal(t.fly(), null);
  assert.equal(t.tile(3).classList.contains('flying'), false);
  assert.equal(t.current().classList.contains('landing'), false);
  t.arrive();
  t.$('ss-close').click();
  assert.equal(t.fly(), null);
  t.pg.tick(0);
  assert.equal(t.dlg.open, false, 'closed at once');
  assert.equal(t.pg.document.activeElement, t.tile(3));
});

test('a tile still loading its picture opens without a flight', () => {
  const t = setup(20);
  t.tile(3).classList.remove('ready');
  t.slideshow.open(t.all, 3, t.tile(3), false);
  assert.equal(t.fly(), null);
});

test('a video\'s tile grows into its slide, the video hidden under it until it lands', () => {
  const t = setup(20, { videos: true });
  t.slideshow.open(t.all, 9, t.tile(9), false);
  const v = t.current().firstChild;
  assert.equal(v.tagName, 'VIDEO');
  assert.equal(t.fly().src, 'thumb-m9', 'the tile\'s thumbnail of it');
  assert.equal(t.current().classList.contains('landing'), true);
  assert.equal(v.paused, false, 'it plays as it always did');
  t.pg.tick(380);
  // Its size isn't known yet: the flight waits over it.
  assert.ok(t.fly());
  v.readyState = 1;
  v.fire('loadedmetadata');
  t.pg.tick(0);
  assert.equal(t.current().classList.contains('landing'), false);
});

test('closing while the picture is still growing drops that flight', () => {
  const t = setup(20);
  t.slideshow.open(t.all, 3, t.tile(3), false);
  t.pg.tick(100);
  const first = t.fly();
  t.$('ss-close').click();
  assert.equal(first.parentNode, null);
  assert.equal(first.animations[0].playState, 'idle');
});

test('a phone opening full screen grows the picture there, and shrinks it back once out', () => {
  const t = setup(20, { mouse: false, stage: [390, 700], fullscreen: true });
  t.slideshow.open(t.all, 3, t.tile(3), false);
  assert.equal(t.pg.document.fullscreenElement, t.$('ss-frame'));
  const fly = t.fly();
  assert.ok(fly, 'it grows in full screen');
  assert.equal(fly.parentNode, t.$('ss-frame'));
  assert.equal(fly.animations[0].keyframes[0].transform.indexOf('translate('), 0);
  t.pg.tick(380);
  t.arrive({ left: 0, top: 220, width: 390, height: 260 });
  t.pg.tick(1000);

  t.$('ss-close').click();
  assert.equal(t.pg.document.fullscreenElement, null);
  assert.equal(t.fly(), null, 'not until the window and the grid are laid out again');
  t.pg.frame();
  t.pg.frame();
  assert.ok(t.fly(), 'then it shrinks into the tile');
});
