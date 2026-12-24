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

// A grid tile taken off as a picture in picture (pip.js, grid.js): its
// top frame and the stretched pull with a mouse, a pinch out on touch,
// its P key and the item menu; never in the select mode.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { page, load } = require('../../harness.js');

const FINE = '(hover: hover) and (pointer: fine), (any-hover: hover) and (any-pointer: fine)';
const HOVER = '(hover: hover)';
const REDUCE = '(prefers-reduced-motion: reduce)';

// Twelve photos and two videos, sorted by name.
function folder() {
  const media = [];
  for (let i = 0; i < 2; i++) media.push([1, 'v' + i + '.mp4', 'v' + i + '.mp4', 5000 + i, 1704110400]);
  for (let i = 0; i < 12; i++) media.push([0, 'p' + i + '.jpg', 'p' + i + '.jpg', 1000 + i, 1704110400]);
  return media;
}

// The real grid in a window 1280 by 800, with the PIPs, and with
// opts.write the write scripts too (the item menu, the select mode).
// opts.mouse false: no fine pointer. The slideshow is a stand-in that
// records what it's asked to open.
function setup(opts) {
  opts = opts || {};
  const opened = [];
  const hands = [];
  // Whether the slideshow's dialog stands open over the page.
  let ssOpen = false;
  // What the slideshow's dock says its slide shows, for a hand-over.
  const slide = { tagName: 'VIDEO', paused: false, pause() { this.paused = true; } };
  // With opts.diag, what the page sends to the server, batch by batch.
  const sent = [];
  const pg = page('<header class="hero" id="hero"><nav id="crumbs"></nav><h1 class="title" id="title">Trip</h1><p id="summary"></p></header>' +
    '<p id="no-match" hidden></p><div class="toolbar" id="toolbar"><span class="tb-title" id="tb-title">Trip</span><input id="filter">' +
    '<button id="theme"></button><button id="pip-sound" type="button" aria-pressed="false"></button></div><div id="files-body"></div><div id="media"></div><dialog id="ss"></dialog>', {
    media: Object.assign({ [FINE]: opts.mouse !== false, [HOVER]: opts.mouse !== false, [REDUCE]: !!opts.reduce }),
    stored: opts.stored,
    navigator: opts.diag ? {
      sendBeacon(url, blob) { sent.push({ url, events: blob.parts.join('').split('\n').map((l) => JSON.parse(l)) }); return true; },
    } : undefined,
    globals: {
      GOWS: Object.assign({ sort: 'name', thumbs: true, videoThumbs: true, files: [], media: folder(), diag: opts.diag || '' }, opts.write ? { write: { ops: { delete: true }, readOnly: false } } : {}),
      Blob: class { constructor(parts) { this.parts = parts; } },
      setInterval() { return 0; },
      IntersectionObserver: class { observe() { } unobserve() { } },
      CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
      fetch: () => new Promise(() => { }),
      pageAmbient: { show() { } },
      accent: { from() { } },
      scrubber: { measure() { }, place() { }, refresh() { } },
      slideshow: {
        open: (list, pos, tile, autoplay, at) => {
          opened.push([list.length, pos]);
          // A PIP handing its item over (full()), in full.
          if (tile && tile.classList.contains('pip')) hands.push({ list, pos, tile, autoplay, at });
        },
        isOpen: () => ssOpen,
        dock: { current: () => slide },
      },
    },
  });
  const el = pg.document.getElementById('media');
  el.clientWidth = 1280;
  el.getBoundingClientRect = () => ({ top: 100 - pg.scrollY });
  const files = ['page-theme/hover-panel.js', 'custom-index/util.js', 'custom-index/diag.js', 'custom-index/thumbs.js', 'custom-index/data.js',
    'custom-index/pip.js', 'custom-index/folders.js', 'custom-index/list.js', 'custom-index/grid.js'];
  if (opts.write) files.push('custom-index/write.js', 'custom-index/select.js', 'custom-index/details.js', 'custom-index/mode.js');
  const want = ['grid', 'applyFilter', 'pip', 'pipStretch', 'PIP_TEAR_PX', 'PIP_FALL_MS', 'TEAR_BAND', 'LIFT'].concat(opts.write ? ['enterMode', 'leaveMode'] : []);
  const g = load(pg, files, want);
  g.applyFilter('');
  const doc = pg.document;
  // The tile named name, placed at (left, top), w by h.
  const tile = (name, r) => {
    const a = el.querySelectorAll('.tile').find((t) => t.getAttribute('aria-label') === name);
    a.rect = Object.assign({ top: 200, left: 100, width: 200, height: 200 }, r);
    return a;
  };
  return Object.assign(g, {
    pg, el, doc, opened, hands, slide, tile, sent,
    ss: doc.getElementById('ss'),
    ssOpen: function (v) { ssOpen = v; },
    // Answers every thumbnail request, batch after batch, until all
    // the tiles show.
    async arrive() {
      for (let i = 0; i < 10; i++) {
        await pg.settle();
        pg.requests.splice(0).forEach((r) => { if (r.el.tagName === 'IMG' && r.el.closest('.tile')) r.el.fire('load'); });
        pg.frame();
      }
    },
    pulled: () => doc.querySelector('.pip-pull'),
    pips: () => doc.querySelectorAll('.pip:not(.pip-pull)'),
  });
}

const mouse = (x, y, more) => Object.assign({ pointerType: 'mouse', pointerId: 1, button: 0, clientX: x, clientY: y, cancelable: true }, more);
// A move with the button held.
const drag = (x, y, more) => mouse(x, y, Object.assign({ buttons: 1 }, more));
const finger = (id, x, y) => ({ pointerType: 'touch', pointerId: id, isPrimary: id === 1, button: 0, clientX: x, clientY: y, cancelable: true });

test('the top band of a tile shows its frame, for a mouse only', () => {
  const g = setup();
  const a = g.tile('p3.jpg');
  const img = a.querySelector('img');
  img.fire('pointermove', mouse(150, 210));
  assert.ok(a.classList.contains('tear'), 'in the band');
  img.fire('pointermove', mouse(150, 200 + g.TEAR_BAND + 2));
  assert.ok(!a.classList.contains('tear'), 'below it');
  img.fire('pointermove', mouse(150, 220));
  assert.ok(a.classList.contains('tear'));
  a.fire('pointerout', { relatedTarget: g.doc.body });
  assert.ok(!a.classList.contains('tear'), 'off the tile');
  // A finger, or a page without a fine pointer, never.
  img.fire('pointermove', Object.assign(mouse(150, 210), { pointerType: 'touch' }));
  assert.ok(!a.classList.contains('tear'));
  const c = setup({ mouse: false });
  const b = c.tile('p3.jpg');
  b.fire('pointermove', mouse(150, 210));
  assert.ok(!b.classList.contains('tear'), 'no fine pointer');
  b.fire('pointerdown', mouse(150, 210));
  b.fire('pointermove', drag(150, 300));
  assert.equal(c.pulled(), null);
  assert.equal(c.pips().length, 0);
  // Its look: a frame sliding down, a hand to grab it with.
  const css = fs.readFileSync(path.join(__dirname, '../custom-index.css'), 'utf8');
  assert.match(css, /\.tile\.tear \{[^}]*cursor: grab;/);
  assert.match(css, /\.tile\.tear:not\(\.err\)::before \{[^}]*height: 28px;[^}]*animation: tear-frame 0\.12s/);
});

test('a click in the band, with no pull, opens the slideshow', () => {
  const g = setup();
  const a = g.tile('p3.jpg');
  a.fire('pointerdown', mouse(150, 210));
  a.fire('pointermove', drag(151, 211));
  a.fire('pointerup', mouse(151, 211));
  const e = a.fire('click', { cancelable: true });
  assert.ok(e.defaultPrevented);
  assert.deepEqual(g.opened, [[12, 3]]);
  assert.equal(g.pulled(), null);
  assert.equal(g.pips().length, 0);
});

test('pulled, the picture stretches toward the pointer, then snaps free into a PIP the pointer drags on', async () => {
  const g = setup();
  await g.arrive();
  const a = g.tile('p3.jpg');
  a.fire('pointermove', mouse(150, 210));
  a.fire('pointerdown', mouse(150, 210));
  a.fire('pointermove', drag(150, 222));
  const copy = g.pulled();
  assert.ok(copy, 'a copy over the tile');
  assert.ok(copy !== a && !copy.closest('.tile'), 'not the tile');
  assert.ok(!a.classList.contains('tear'), 'the frame gives way to it');
  assert.equal(copy.style.left, '100px');
  assert.equal(copy.style.top, '200px');
  assert.match(copy.style.transform, /scale\(1\.\d+, 0\.\d+\)/, 'longer along the pull, narrower across');
  assert.equal(copy.querySelector('img.low').src, a.querySelector('img').src, 'the tile\'s thumbnail, loaded');
  assert.equal(g.pips().length, 0, 'not free yet');
  assert.equal(g.el.captured, 1, 'the grid holds the pointer');
  a.fire('pointermove', drag(150, 210 + g.PIP_TEAR_PX + 6));
  const p = g.pips();
  assert.equal(p.length, 1, 'snapped free');
  assert.ok(p[0] === copy, 'the copy it was');
  assert.ok(p[0].classList.contains('item-pip') && !p[0].classList.contains('pip-pull'));
  assert.equal(p[0].style.transform, '', 'its own shape');
  assert.equal(p[0].getAttribute('role'), 'group');
  assert.equal(p[0].getAttribute('aria-label'), 'Picture in picture: p3.jpg');
  assert.ok(p[0].classList.contains('dragging') && p[0].captured === 1, 'the same pointer has it');
  const spring = p[0].animations[p[0].animations.length - 1];
  assert.equal(spring.options.duration, 140, 'a short spring back');
  assert.match(spring.keyframes[0].transform, /scale/);
  assert.equal(spring.keyframes[1].transform, 'none');
  // It moves with the pointer from where it came free.
  assert.equal(p[0].style.left, '100px');
  assert.equal(p[0].style.top, '230px');
  p[0].fire('pointermove', drag(250, 300));
  assert.equal(p[0].style.left, '200px');
  assert.equal(p[0].style.top, '290px');
  p[0].fire('pointerup', mouse(250, 300));
  assert.ok(!p[0].classList.contains('dragging'));
  // The sharper picture, sized to it, ahead of the queue.
  await g.pg.settle();
  assert.ok(g.pg.requests.some((r) => r.url === 'p3.jpg?width=256&height=256&fit=inside'));
  // The click the press ends in is the PIP's (it holds the pointer),
  // not the tile's.
  p[0].fire('click', { cancelable: true });
  assert.deepEqual(g.opened, [], 'no slideshow');
  // And nothing is left armed to eat the next: Enter on the tile opens.
  a.fire('click', { cancelable: true });
  assert.deepEqual(g.opened, [[12, 3]]);
});

test('a pull whose pointerup was lost stops at the next move without the button', () => {
  const g = setup();
  const a = g.tile('p3.jpg');
  a.fire('pointerdown', mouse(150, 210));
  a.fire('pointermove', drag(150, 222));
  const copy = g.pulled();
  assert.ok(copy);
  a.fire('pointermove', mouse(150, 300));
  assert.equal(g.pips().length, 0, 'nothing comes free');
  g.pg.tick(200);
  assert.ok(!copy.isConnected, 'it sprang back');
  a.fire('pointermove', drag(150, 300));
  assert.equal(g.pips().length, 0);
});

test('a click elsewhere disarms the swallow a pull let go of early left', () => {
  const g = setup();
  const a = g.tile('p3.jpg');
  a.fire('pointerdown', mouse(150, 210));
  a.fire('pointermove', drag(150, 222));
  // Let go over something else, whose click it was.
  g.doc.body.fire('pointerup', mouse(150, 222));
  g.doc.body.fire('click', { cancelable: true });
  a.fire('click', { cancelable: true });
  assert.deepEqual(g.opened, [[12, 3]], 'Enter on the tile opens');
});

test('opening the slideshow from a tile takes its frame away', () => {
  const g = setup();
  const a = g.tile('p3.jpg');
  a.fire('pointermove', mouse(150, 210));
  assert.ok(a.classList.contains('tear'));
  a.fire('pointerdown', mouse(150, 210));
  a.fire('pointerup', mouse(150, 210));
  a.fire('click', { cancelable: true });
  assert.deepEqual(g.opened, [[12, 3]]);
  assert.ok(!a.classList.contains('tear'));
});

test('let go before it snaps, it springs back into the tile, and the click is swallowed', () => {
  const g = setup();
  const a = g.tile('p3.jpg');
  a.fire('pointerdown', mouse(150, 210));
  a.fire('pointermove', drag(160, 220));
  const copy = g.pulled();
  assert.ok(copy);
  a.fire('pointerup', mouse(160, 220));
  const back = copy.animations[copy.animations.length - 1];
  assert.equal(back.keyframes[1].transform, 'none');
  assert.equal(back.options.duration, 140);
  assert.ok(copy.isConnected, 'springing back');
  g.pg.tick(140);
  assert.ok(!copy.isConnected, 'then gone');
  assert.equal(g.pips().length, 0);
  assert.equal(g.el.captured, undefined, 'the pointer let go');
  const e = a.fire('click', { cancelable: true });
  assert.ok(e.defaultPrevented);
  assert.deepEqual(g.opened, []);
});

test('the stretch eases: it gives way less the farther it goes, from the near edge', () => {
  const g = setup();
  assert.equal(g.pipStretch(200, 200, 0, 0), 'none');
  const long = (dy) => +/scale\(([\d.]+),/.exec(g.pipStretch(200, 200, 0, dy))[1];
  const a = long(6) - 1, b = long(12) - 1, c = long(18) - 1, d = long(1000) - 1;
  assert.ok(a > 0 && b > a && c > b && d > c, 'longer with the pull');
  assert.ok(b - a > c - b, 'by less and less');
  assert.ok(d * 200 <= g.PIP_TEAR_PX + 1e-6, 'never past TEAR_PX');
  // The near edge stays: it shifts half the stretch toward the pull.
  assert.match(g.pipStretch(200, 200, 0, 1000), /^translate\(0\.00px, 12\.00px\)/);
  // A pinch stretches from the middle.
  assert.match(g.pipStretch(200, 200, 1000, 0, true), /^translate\(0\.00px, 0\.00px\)/);
});

test('under reduced motion there is no stretch: it comes free at TEAR_PX', () => {
  const g = setup({ reduce: true });
  const a = g.tile('p3.jpg');
  a.fire('pointerdown', mouse(150, 210));
  a.fire('pointermove', drag(150, 225));
  assert.equal(g.pulled(), null, 'nothing stretches');
  a.fire('pointermove', drag(150, 240));
  assert.equal(g.pips().length, 1);
  assert.ok(!(g.pips()[0].animations || []).length, 'and doesn\'t spring');
});

test('two fingers spreading on a tile lift it out, centered on them; one finger never does', () => {
  const g = setup({ mouse: false });
  const a = g.tile('p3.jpg');
  const img = a.querySelector('img');
  // One finger, dragged: a scroll, nothing comes off.
  img.fire('pointerdown', finger(1, 150, 250));
  img.fire('pointermove', finger(1, 150, 350));
  img.fire('pointermove', finger(1, 250, 350));
  img.fire('pointerup', finger(1, 250, 350));
  assert.equal(g.pulled(), null);
  assert.equal(g.pips().length, 0);
  // A tap opens it.
  img.fire('pointerdown', finger(1, 150, 250));
  img.fire('pointerup', finger(1, 150, 250));
  a.fire('click', { cancelable: true });
  assert.deepEqual(g.opened, [[12, 3]]);
  // Two, spreading: it stretches with them, then comes free past LIFT.
  img.fire('pointerdown', finger(1, 160, 300));
  img.fire('pointerdown', finger(2, 240, 300));
  const pm = img.fire('pointermove', finger(2, 245, 300));
  assert.ok(pm.defaultPrevented, 'the page\'s pinch, not the browser\'s');
  const copy = g.pulled();
  assert.ok(copy, 'stretching');
  assert.match(copy.style.transform, /^translate\(0\.00px, 0\.00px\)/, 'from its middle');
  assert.equal(g.pips().length, 0, 'short of LIFT');
  img.fire('pointermove', finger(2, 250, 300)); // 90 / 80, short of it
  assert.equal(g.pips().length, 0);
  img.fire('pointermove', finger(1, 150, 300)); // 100 / 80 = 1.25
  const p = g.pips();
  assert.equal(p.length, 1, 'lifted');
  assert.ok(p[0] === copy);
  // 200 square, centered on (200, 300).
  assert.equal(p[0].style.left, '100px');
  assert.equal(p[0].style.top, '200px');
  assert.equal(p[0].captured, 2, 'both fingers carry onto the PIP');
  img.fire('pointerup', finger(1, 150, 300));
  img.fire('pointerup', finger(2, 250, 300));
});

test('a pinch in, or one let go short of LIFT, does nothing', () => {
  const g = setup({ mouse: false });
  const a = g.tile('p3.jpg');
  const img = a.querySelector('img');
  img.fire('pointerdown', finger(1, 140, 300));
  img.fire('pointerdown', finger(2, 260, 300));
  img.fire('pointermove', finger(1, 170, 300));
  img.fire('pointermove', finger(2, 230, 300));
  assert.equal(g.pulled(), null, 'pinched in: nothing');
  img.fire('pointerup', finger(1, 170, 300));
  img.fire('pointerup', finger(2, 230, 300));
  img.fire('pointerdown', finger(3, 160, 300));
  img.fire('pointerdown', finger(4, 240, 300));
  img.fire('pointermove', finger(4, 250, 300)); // 90 / 80
  const copy = g.pulled();
  assert.ok(copy);
  img.fire('pointerup', finger(4, 250, 300));
  g.pg.tick(200);
  assert.ok(!copy.isConnected, 'settled back');
  assert.equal(g.pips().length, 0);
  // Tiles let one finger scroll up and down, and take two themselves.
  const css = fs.readFileSync(path.join(__dirname, '../custom-index.css'), 'utf8');
  assert.match(css, /\.tile \{\s*touch-action: pan-y;\s*\}/);
});

test('P on a focused tile lifts it where it is; the PIP is raised a frame later', async () => {
  const g = setup();
  await g.arrive();
  const a = g.tile('p3.jpg', { width: 208, height: 208, left: 300, top: 220 });
  const e = a.fire('keydown', { key: 'p', cancelable: true });
  assert.ok(e.defaultPrevented);
  const p = g.pips();
  assert.equal(p.length, 1);
  assert.equal(p[0].style.left, '300px');
  assert.equal(p[0].style.top, '220px');
  assert.equal(p[0].style.width, '208px');
  assert.ok(!p[0].classList.contains('raised'));
  g.pg.frame();
  assert.ok(p[0].classList.contains('raised'), 'raised, so its shadow eases in');
  // Not with a modifier, nor from inside something else.
  a.fire('keydown', { key: 'p', ctrlKey: true });
  g.el.fire('keydown', { key: 'P' });
  assert.equal(g.pips().length, 1);
});

test('a PIP is a copy: the grid dropping the tile\'s row leaves it be', () => {
  const g = setup();
  const a = g.tile('p3.jpg');
  a.fire('keydown', { key: 'p' });
  const p = g.pips()[0];
  assert.ok(!a.contains(p) && !p.contains(a));
  g.grid.relayout();
  assert.ok(!a.isConnected, 'the tile is gone');
  assert.ok(p.isConnected, 'the PIP isn\'t');
  p.querySelector('.pip-close').click();
  assert.equal(g.pips().length, 0);
});

test('a torn-off video starts where its hover preview was, muted', async () => {
  const g = setup();
  await g.arrive();
  const a = g.tile('v0.mp4', { width: 400, height: 225 });
  a.fire('pointerover', mouse(150, 300));
  g.pg.tick(300);
  const v = a.querySelector('video');
  v.fire('playing');
  v.currentTime = 12.5;
  a.fire('pointerdown', mouse(150, 210));
  a.fire('pointermove', drag(150, 260));
  const p = g.pips()[0];
  const pv = p.querySelector('video');
  assert.ok(pv && pv !== v, 'a video of its own');
  assert.equal(pv.src, 'v0.mp4#t=12.50');
  assert.equal(pv.muted, true);
  assert.ok(p.querySelector('.pip-play'), 'with play/pause');
});

test('the item menu has Picture in picture for a tile, with writes on', () => {
  const g = setup({ write: true });
  const a = g.tile('p3.jpg');
  a.fire('contextmenu', { clientX: 150, clientY: 250, cancelable: true });
  const items = g.doc.querySelectorAll('.item-menu [role=menuitem]');
  const pipItem = items.find((b) => b.textContent === 'Picture in picture');
  assert.ok(pipItem, 'there: ' + items.map((b) => b.textContent).join(', '));
  pipItem.click();
  assert.equal(g.pips().length, 1);
  assert.equal(g.pips()[0].style.left, '100px');
});

test('nothing comes off in the select mode: no frame, no pull, no pinch, no P, no menu entry', () => {
  const g = setup({ write: true });
  g.enterMode();
  const a = g.tile('p3.jpg');
  const img = a.querySelector('img');
  img.fire('pointermove', mouse(150, 210));
  assert.ok(!a.classList.contains('tear'), 'no frame');
  img.fire('pointerdown', mouse(150, 210));
  img.fire('pointermove', drag(150, 280));
  img.fire('pointerup', mouse(150, 280));
  img.fire('pointerdown', finger(5, 160, 300));
  img.fire('pointerdown', finger(6, 240, 300));
  img.fire('pointermove', finger(6, 300, 300));
  a.fire('keydown', { key: 'p' });
  assert.equal(g.pulled(), null);
  assert.equal(g.pips().length, 0);
  a.fire('contextmenu', { clientX: 150, clientY: 250, cancelable: true });
  const items = g.doc.querySelectorAll('.item-menu [role=menuitem]').map((b) => b.textContent);
  assert.ok(items.indexOf('Picture in picture') < 0, items.join(', '));
});

test('a PIP is raised: a soft two-layer shadow and a lift, deeper while held, for either theme', () => {
  const css = fs.readFileSync(path.join(__dirname, '../custom-index.css'), 'utf8');
  assert.match(css, /\.pip \{[^}]*box-shadow: none;[^}]*transition: box-shadow 0\.16s[^;]*, translate 0\.16s/);
  assert.match(css, /\.pip\.raised \{\s*translate: 0 -2px;\s*box-shadow: var\(--pip-shadow\);/);
  assert.match(css, /\.pip\.raised\.dragging \{\s*box-shadow: var\(--pip-shadow-held\);/);
  assert.match(css, /\s--pip-shadow: 0 2px 6px rgba\([^)]+\), 0 10px 28px rgba\([^)]+\);/);
  assert.match(css, /:root\[data-theme="dark"\] \{\s*--pip-shadow:/);
  assert.match(css, /prefers-color-scheme: dark\) \{\s*:root:not\(\[data-theme="light"\]\) \{\s*--pip-shadow:/);
  // A torn-off one is raised as it comes free: a frame later, so it
  // eases in from the flat copy.
  const g = setup();
  const a = g.tile('p3.jpg');
  a.fire('pointerdown', mouse(150, 210));
  a.fire('pointermove', drag(150, 220));
  a.fire('pointermove', drag(150, 260));
  assert.ok(!g.pips()[0].classList.contains('raised'));
  g.pg.frame();
  assert.ok(g.pips()[0].classList.contains('raised'));
  // With reduced motion, at once.
  const r = setup({ reduce: true });
  r.tile('p3.jpg').fire('keydown', { key: 'p' });
  assert.ok(r.pips()[0].classList.contains('raised'));
});

test('P held down lifts one PIP, not one each repeat', () => {
  const g = setup();
  const a = g.tile('p3.jpg');
  a.fire('keydown', { key: 'p' });
  a.fire('keydown', { key: 'p', repeat: true });
  a.fire('keydown', { key: 'p', repeat: true });
  assert.equal(g.pips().length, 1);
});

test('after a pinch lift, its fingers are the PIP\'s: one finger on the tile does nothing, a new pinch lifts it again', () => {
  const g = setup({ mouse: false });
  const a = g.tile('p3.jpg');
  const img = a.querySelector('img');
  img.fire('pointerdown', finger(1, 160, 300));
  img.fire('pointerdown', finger(2, 240, 300));
  img.fire('pointermove', finger(2, 260, 300));
  img.fire('pointermove', finger(1, 140, 300));
  const pip = g.pips()[0];
  assert.ok(pip, 'lifted');
  // The first finger's up goes to the PIP, which took it; the second's
  // to the tile.
  pip.fire('pointerup', finger(1, 140, 300));
  img.fire('pointerup', finger(2, 260, 300));
  // One finger, sideways on the same tile: nothing.
  img.fire('pointerdown', finger(3, 150, 300));
  img.fire('pointermove', finger(3, 250, 300));
  img.fire('pointermove', finger(3, 350, 300));
  img.fire('pointerup', finger(3, 350, 300));
  assert.equal(g.pips().length, 1);
  assert.equal(g.pulled(), null);
  // Two new fingers: it lifts again.
  img.fire('pointerdown', finger(4, 160, 300));
  img.fire('pointerdown', finger(5, 240, 300));
  img.fire('pointermove', finger(5, 260, 300));
  img.fire('pointermove', finger(4, 140, 300));
  assert.equal(g.pips().length, 2);
});

test('the page doesn\'t scroll under a pinch, nor under the fingers dragging what it lifted; otherwise it does', () => {
  const g = setup({ mouse: false });
  const a = g.tile('p3.jpg');
  const img = a.querySelector('img');
  const tm = () => img.fire('touchmove', { cancelable: true }).defaultPrevented;
  img.fire('pointerdown', finger(1, 160, 300));
  assert.equal(tm(), false, 'one finger scrolls');
  img.fire('pointerdown', finger(2, 240, 300));
  assert.equal(tm(), true, 'pinching');
  img.fire('pointermove', finger(2, 260, 300));
  img.fire('pointermove', finger(1, 140, 300));
  assert.equal(g.pips().length, 1);
  assert.equal(tm(), true, 'the PIP has the fingers, not the page');
  // Both fingers carry onto the PIP and pinch it; let one go and the
  // other drags it on.
  const pip = g.pips()[0], top = parseFloat(pip.style.top);
  assert.equal(pip.captured, 2, 'both');
  pip.fire('pointerup', finger(2, 260, 300));
  pip.fire('pointermove', finger(1, 140, 420));
  assert.equal(parseFloat(pip.style.top), top + 120, 'the finger left drags it');
  pip.fire('pointerup', finger(1, 140, 420));
  assert.equal(tm(), false, 'all up: scrolling again');
});

test('a pinch on a tile the grid dropped stops', () => {
  const g = setup({ mouse: false });
  const a = g.tile('p3.jpg');
  const img = a.querySelector('img');
  img.fire('pointerdown', finger(1, 160, 300));
  img.fire('pointerdown', finger(2, 240, 300));
  img.fire('pointermove', finger(2, 250, 300));
  const copy = g.pulled();
  assert.ok(copy);
  g.grid.relayout();
  // The tile gone, its capture goes with it: the moves come to the grid.
  g.el.fire('pointermove', finger(2, 300, 300));
  assert.equal(g.pips().length, 0, 'nothing lifted');
  g.pg.tick(200);
  assert.ok(!copy.isConnected, 'and the copy settled back');
});

// ===== Full screen: a PIP hands its item to the slideshow =====

test('the full screen bar button hands the item to the slideshow, and the PIP is gone', async () => {
  const g = setup();
  await g.arrive();
  g.tile('p3.jpg').fire('keydown', { key: 'p' });
  const p = g.pips()[0];
  const grow = p.querySelector('.pip-full');
  assert.ok(grow, 'a bar button');
  assert.equal(grow.getAttribute('aria-label'), 'Full screen');
  grow.click();
  assert.deepEqual(g.opened, [[12, 3]], 'the folder\'s photos, where the tile was');
  const hand = g.hands[0];
  assert.equal(hand.tile, p, 'it grows from the PIP itself');
  assert.ok(p.classList.contains('ready'), 'so the slideshow will fly it');
  assert.equal(hand.list[3].url, 'p3.jpg');
  assert.equal(hand.autoplay, false);
  assert.equal(g.pips().length, 0, 'the PIP doesn\'t come back');
  assert.ok(!p.isConnected, 'gone with it');
  // The grid tile was never touched.
  assert.ok(g.tile('p3.jpg'));
});

test('a double click on the PIP, or F in it, does the same; on a bar button, neither', () => {
  const g = setup();
  const a = g.tile('p3.jpg');
  a.fire('keydown', { key: 'p' });
  const p = g.pips()[0];
  p.querySelector('.pip-full').fire('dblclick', { bubbles: true });
  assert.equal(g.hands.length, 0, 'the button\'s, not the PIP\'s');
  p.querySelector('img').fire('dblclick', { bubbles: true });
  assert.equal(g.hands.length, 1);
  assert.equal(g.pips().length, 0);
  a.fire('keydown', { key: 'p' });
  const q = g.pips()[0];
  const e = q.fire('keydown', { key: 'F', cancelable: true });
  assert.ok(e.defaultPrevented, 'and the page doesn\'t see it');
  assert.equal(g.hands.length, 2);
  assert.equal(g.hands[1].pos, 3);
});

test('one going full screen, the rest fall away; with reduced motion, straight off', () => {
  const g = setup();
  g.tile('p3.jpg').fire('keydown', { key: 'p' });
  g.tile('p4.jpg').fire('keydown', { key: 'p' });
  assert.equal(g.pips().length, 2);
  const [one, other] = g.pips();
  one.querySelector('.pip-full').click();
  assert.equal(g.hands.length, 1, 'only one hands over');
  assert.ok(one.classList.contains('falling') === false, 'the one that went just leaves');
  assert.ok(other.classList.contains('falling'), 'the other tips away');
  const anim = other.animations[other.animations.length - 1];
  assert.equal(anim.options.duration, g.PIP_FALL_MS);
  assert.equal(anim.keyframes[1].opacity, 0);
  g.pg.tick(g.PIP_FALL_MS + 60);
  assert.ok(!other.isConnected, 'and is gone');
  assert.equal(g.pips().length, 0, 'nothing waits to come back');
  const r = setup({ reduce: true });
  r.tile('p3.jpg').fire('keydown', { key: 'p' });
  r.tile('p4.jpg').fire('keydown', { key: 'p' });
  const gone = r.pips()[1];
  r.pips()[0].querySelector('.pip-full').click();
  assert.ok(!gone.isConnected, 'no falling, just gone');
});

test('a stopped video PIP hands over its time, and the slide stays stopped', async () => {
  const g = setup();
  await g.arrive();
  const a = g.tile('v0.mp4', { width: 400, height: 225 });
  a.fire('pointerover', mouse(150, 300));
  g.pg.tick(300);
  const v = a.querySelector('video');
  v.fire('playing');
  v.currentTime = 12.5;
  a.fire('pointerdown', mouse(150, 210));
  a.fire('pointermove', drag(150, 260));
  const p = g.pips()[0];
  const pv = p.querySelector('video');
  pv.currentTime = 12.5;
  pv.pause();
  p.querySelector('.pip-full').click();
  assert.deepEqual(g.opened, [[2, 0]], 'the folder\'s two videos');
  assert.equal(g.hands[0].at, 12.5, 'from where the PIP left it');
  assert.ok(g.slide.paused, 'the slide, which open started, stops again');
  assert.ok(pv.paused, 'and the PIP\'s own video is released');
  // Playing, it hands over without calling the slideshow's start off.
  const g2 = setup();
  await g2.arrive();
  const b = g2.tile('v0.mp4', { width: 400, height: 225 });
  b.fire('keydown', { key: 'p' });
  const q = g2.pips()[0];
  q.querySelector('.pip-full').click();
  assert.equal(g2.hands[0].at, undefined, 'where the slideshow likes');
  assert.ok(!g2.slide.paused, 'left playing');
});

// ===== Sound =====

test('videos play muted; the sound option is the toolbar button\'s and every video\'s', async () => {
  const g = setup();
  await g.arrive();
  g.tile('v0.mp4').fire('keydown', { key: 'p' });
  const p = g.pips()[0];
  const v = p.querySelector('video');
  assert.equal(v.muted, true, 'muted, so it plays on its own');
  const tb = g.doc.getElementById('pip-sound');
  assert.equal(tb.getAttribute('aria-pressed'), 'false', 'off by default');
  assert.equal(g.pg.stored['gows-pip-sound'], undefined, 'nothing written while it stays off');
  const snd = p.querySelector('.pip-snd');
  assert.ok(snd, 'a sound button on a video');
  assert.equal(snd.getAttribute('aria-pressed'), 'false');
  snd.click();
  assert.equal(v.muted, false, 'the front video, at once');
  assert.equal(g.pg.stored['gows-pip-sound'], '1');
  assert.equal(tb.getAttribute('aria-pressed'), 'true');
  assert.equal(g.doc.documentElement.dataset.pipSound, '1');
  g.tile('p3.jpg').fire('keydown', { key: 'p' });
  assert.equal(g.pips()[1].querySelector('.pip-snd'), null, 'a photo has no sound button');
  snd.click();
  assert.equal(v.muted, true, 'and off again');
  assert.ok(!('gows-pip-sound' in g.pg.stored), 'the key goes away');
  assert.equal(tb.getAttribute('aria-pressed'), 'false');
});

test('with the option on, the front video is the audible one; the others wait', async () => {
  const g = setup({ stored: { 'gows-pip-sound': '1' } });
  await g.arrive();
  g.tile('v0.mp4').fire('keydown', { key: 'p' });
  g.tile('v1.mp4').fire('keydown', { key: 'p' });
  const [a, b] = g.pips(); // v0 came first; v1, last out, is at the front
  assert.equal(b.querySelector('video').muted, false, 'the front one speaks');
  assert.equal(a.querySelector('video').muted, true, 'the one under it doesn\'t');
  // The one touched comes to the front, and the sound with it.
  a.fire('pointerdown', mouse(150, 210));
  a.fire('pointerup', mouse(150, 210));
  assert.equal(a.querySelector('video').muted, false);
  assert.equal(b.querySelector('video').muted, true);
  // Close it: the next takes the floor.
  a.querySelector('.pip-close').click();
  assert.equal(b.querySelector('video').muted, false);
  assert.equal(g.pg.stored['gows-pip-sound'], '1', 'read, not written');
  assert.equal(g.doc.documentElement.dataset.pipSound, '1');
});

// ===== Resize =====

// Starts a drag on h and moves it by (dx, dy).
function dragBy(h, dx, dy, id) {
  h.fire('pointerdown', { pointerType: 'mouse', pointerId: id, button: 0, clientX: 500, clientY: 300 });
  h.fire('pointermove', { pointerType: 'mouse', pointerId: id, buttons: 1, clientX: 500 + dx, clientY: 300 + dy });
  h.fire('pointerup', { pointerType: 'mouse', pointerId: id, clientX: 500 + dx, clientY: 300 + dy });
}
const style = (b) => ['left', 'top', 'width', 'height'].reduce((o, k) => (o[k] = parseFloat(b.style[k]), o), {});

test('every edge and corner resizes at the ratio, the opposite edge kept put', async () => {
  const g = setup();
  await g.arrive();
  g.tile('p3.jpg').fire('keydown', { key: 'p' });
  const b = g.pips()[0];
  const at = (edge) => b.querySelectorAll('.pip-h').find((h) => h.dataset.edge === edge);
  assert.equal(b.querySelectorAll('.pip-h').length, 8, 'n, e, s, w and the four corners');
  let box = style(b);
  const w0 = box.width, x0 = box.left, y0 = box.top;
  assert.ok(w0 > 160 && w0 < 340, 'its starting size: ' + w0);

  dragBy(at('e'), 40, 12, 2);
  box = style(b);
  assert.ok(Math.abs(box.width - (w0 + 40)) < 1.5, 'the width follows the pointer: ' + box.width);
  assert.ok(Math.abs(box.width / box.height - 1) < 0.02, 'at its ratio');
  assert.ok(Math.abs(box.left - x0) < 1.5 && Math.abs(box.top - y0) < 1.5, 'left and top stay put');
  let right = box.left + box.width, bottom = box.top + box.height;

  dragBy(at('w'), 40, 0, 3); // back the way it came
  box = style(b);
  assert.ok(Math.abs(box.width - w0) < 1.5, 'back: ' + box.width);
  assert.ok(Math.abs(box.left + box.width - right) < 1.5, 'the right edge stays put');

  dragBy(at('n'), 0, -40, 4);
  bottom = box.top + box.height;
  box = style(b);
  assert.ok(Math.abs(box.width - (w0 + 40)) < 1.5 && Math.abs(box.height - (w0 + 40)) < 1.5);
  assert.ok(Math.abs(box.top + box.height - bottom) < 1.5, 'the bottom edge stays put');

  right = box.left + box.width;
  dragBy(at('sw'), -50, 0, 5);
  box = style(b);
  assert.ok(Math.abs(box.width - (w0 + 90)) < 1.5, 'west under the south, pulled left grows it: ' + box.width);
  assert.ok(Math.abs(box.left + box.width - right) < 1.5, 'the right edge stays put');
  assert.ok(Math.abs(box.top - (bottom - (w0 + 40))) < 1.5, 'and the top with it');

  dragBy(at('nw'), 0, -300, 6);
  box = style(b);
  assert.ok(box.height <= 400 && box.width <= 640, 'at most half the window each way');
  assert.ok(box.top >= 8, 'kept in the window');
  dragBy(at('se'), 0, -300, 7);
  box = style(b);
  assert.ok(Math.abs(box.width - 160) < 1.5, 'and no smaller than its least: ' + box.width);
});

test('on a touch-only page the grip is still what grabs; a handle is not a double click', async () => {
  const g = setup({ mouse: false });
  await g.arrive();
  g.tile('p3.jpg').fire('keydown', { key: 'p' });
  const b = g.pips()[0];
  const w0 = style(b).width;
  b.querySelector('.pip-resize').fire('pointerdown', { pointerType: 'touch', pointerId: 1, button: 0, clientX: 500, clientY: 300 });
  b.fire('pointermove', { pointerType: 'touch', pointerId: 1, clientX: 550, clientY: 350 });
  const box = style(b);
  assert.ok(Math.abs(box.width - (w0 + 50)) < 1.5, 'the grip, its south east corner: ' + box.width);
  b.querySelector('.pip-h[data-edge="e"]').fire('dblclick', {});
  assert.equal(g.hands.length, 0, 'the handle is for grabbing, not for full screen');
  b.fire('dblclick', {});
  assert.equal(g.hands.length, 1, 'the picture itself still is');
});

// ---------- Covered, and hidden =====

test('a video rests while another covers it, and plays again when it shows', async () => {
  const g = setup();
  await g.arrive();
  g.tile('v0.mp4').fire('keydown', { key: 'p' });
  g.tile('v1.mp4').fire('keydown', { key: 'p' });
  const p = g.pips();
  const back = p[0].querySelector('video'), top = p[1].querySelector('video');
  assert.equal(top.paused, false, 'the one in front plays');
  assert.equal(back.paused, true, 'the one under it rests');
  // Half over: not all of it is covered, so it plays.
  p[1].fire('pointerdown', mouse(200, 300));
  p[1].fire('pointermove', drag(100, 300));
  assert.equal(back.paused, false, 'covered less than all: playing');
  // Fully away: now it is the front one that rests.
  p[1].fire('pointermove', drag(1000, 300));
  assert.equal(back.paused, false);
  p[1].fire('pointerup', drag(1000, 300));
  p[0].fire('pointerdown', mouse(200, 300));
  p[0].fire('pointermove', drag(1000, 300));
  assert.equal(top.paused, true, 'the one underneath: resting');
  p[0].fire('pointerup', drag(1000, 300));
});

test('a pause of their own holds, and a hidden page rests every video out', async () => {
  const g = setup();
  await g.arrive();
  g.tile('v0.mp4').fire('keydown', { key: 'p' });
  g.tile('v1.mp4').fire('keydown', { key: 'p' });
  const p = g.pips(), a = p[0].querySelector('video'), b = p[1].querySelector('video');
  const move = (pip, from, to) => {
    pip.fire('pointerdown', mouse(from, 300));
    pip.fire('pointermove', drag(to, 300));
    pip.fire('pointerup', drag(to, 300));
  };
  move(p[1], 200, 1100);
  assert.equal(a.paused, false, 'showing, so playing');
  p[0].querySelector('.pip-play').click();
  assert.equal(a.paused, true, 'paused by hand');
  move(p[1], 1100, 200);
  assert.equal(a.paused, true, 'covered');
  move(p[1], 200, 1100);
  assert.equal(a.paused, true, 'uncovered, still its own pause');
  g.doc.hidden = true;
  g.doc.fire('visibilitychange');
  assert.equal(b.paused, true, 'the page hidden rests what was playing');
  g.doc.hidden = false;
  g.doc.fire('visibilitychange');
  assert.equal(b.paused, false, 'back, it plays');
  assert.equal(a.paused, true, 'and its own pause still holds');
});

test('the slideshow, opened over the page by a tile, rests every video out', async () => {
  const g = setup();
  await g.arrive();
  g.tile('v0.mp4').fire('keydown', { key: 'p' });
  g.tile('v1.mp4').fire('keydown', { key: 'p' });
  const p = g.pips(), a = p[0].querySelector('video'), b = p[1].querySelector('video');
  // Apart, so neither is under the other and both play.
  p[1].fire('pointerdown', mouse(200, 300));
  p[1].fire('pointermove', drag(1100, 300));
  p[1].fire('pointerup', drag(1100, 300));
  assert.equal(a.paused, false, 'showing, so playing');
  assert.equal(b.paused, false, 'the front one too');
  // A tile's click, and the dialog is over everything, PIPs included.
  g.ssOpen(true);
  g.ss.fire('toggle', {});
  assert.equal(a.paused, true, 'under the slideshow: resting');
  assert.equal(b.paused, true, 'the front one as well, unheard');
  g.ssOpen(false);
  g.ss.fire('toggle', {});
  assert.equal(a.paused, false, 'closed, and both play again');
  assert.equal(b.paused, false, 'the front one too');
});

// ---------- A pinch ----------

test('two fingers pinch a PIP: at its ratio, centred on them, up to a quarter of the window', async () => {
  const g = setup();
  await g.arrive();
  g.tile('p3.jpg').fire('keydown', { key: 'p' });
  const b = g.pips()[0];
  const w0 = parseFloat(b.style.width), ratio = w0 / parseFloat(b.style.height);
  const cx = parseFloat(b.style.left) + w0 / 2, cy = parseFloat(b.style.top) + w0 / 2;
  b.fire('pointerdown', finger(1, cx - 30, cy));
  b.fire('pointerdown', finger(2, cx + 30, cy));
  assert.equal(b.captured, 2, 'both fingers, on the PIP');
  b.fire('pointermove', finger(2, cx + 60, cy)); // 90 / 60
  let box = style(b);
  assert.ok(Math.abs(box.width - w0 * 1.5) < 1.5, 'the pinch sizes it: ' + box.width);
  assert.ok(Math.abs(box.height - w0 * 1.5 / ratio) < 1.5, 'at its ratio');
  assert.ok(Math.abs(cx + 15 - (box.left + box.width / 2)) < 1.5, 'centred on the fingers');
  // In again, past its least: the least holds, as always.
  b.fire('pointermove', finger(2, cx - 30 + 2, cy));
  box = style(b);
  assert.ok(Math.abs(box.width - Math.min(w0 * 1.5, Math.max(w0 * (32 / 60), 160))) < 1.5, 'pinched in: ' + box.width);
  b.fire('pointerup', finger(1, cx - 30, cy));
  b.fire('pointerup', finger(2, cx - 28, cy));
  assert.equal(g.hands.length, 0, 'a pinch in never goes full screen');
});

test('pinching past the largest size previews the full screen; let go past half and it commits', async () => {
  const g = setup();
  await g.arrive();
  g.tile('p3.jpg').fire('keydown', { key: 'p' });
  g.tile('p3.jpg').fire('keydown', { key: 'p' });
  const [q, b] = [g.pips()[0], g.pips()[1]];
  const w0 = parseFloat(b.style.width), ratio = w0 / parseFloat(b.style.height);
  const maxW = Math.min(1280 / 2, (800 / 2) * ratio);
  const cx = parseFloat(b.style.left) + w0 / 2, cy = parseFloat(b.style.top) + w0 / 2;
  const over = (f) => finger(2, cx + 30 + (maxW * (1 + 0.35 * f) / w0) * 60 - 60, cy);
  b.fire('pointerdown', finger(1, cx - 30, cy));
  b.fire('pointerdown', finger(2, cx + 30, cy));
  b.fire('pointermove', over(0.2));   // a fifth of the way to full screen
  assert.equal(g.hands.length, 0, 'a preview, not yet');
  assert.ok(parseFloat(b.style.width) > maxW, 'grown past the maximum it keeps: ' + b.style.width);
  assert.ok(parseFloat(q.style.opacity) < 1, 'the other PIP dims with it');
  assert.ok(q.style.transform, 'and starts to tip');
  // Short of half: let go, and it is a PIP again, at its maximum,
  // the finger left dragging it on.
  b.fire('pointerup', finger(2, cx + 30 + (maxW * 1.1 / w0) * 60 - 60, cy));
  assert.equal(g.hands.length, 0, 'not past half');
  assert.equal(g.pips().length, 2);
  assert.ok(!q.style.opacity, 'the other back to plain');
  const lft = parseFloat(b.style.left);
  assert.ok(Math.abs(parseFloat(b.style.width) - maxW) < 1.5, 'back at the maximum: ' + b.style.width);
  b.fire('pointermove', finger(1, cx - 30 + 50, cy));
  assert.ok(Math.abs(parseFloat(b.style.left) - (lft + 50)) < 1.5, 'the finger left drags it: ' + b.style.left);
  // On past half: a release hands the item to the slideshow, and the
  // PIP does not come back.
  b.fire('pointerdown', finger(2, cx + 30, cy));
  b.fire('pointermove', over(0.8));
  b.fire('pointerup', finger(2, cx + 30 + (maxW * 1.28 / w0) * 60 - 60, cy));
  assert.equal(g.hands.length, 1, 'full screen');
  assert.equal(g.hands[0].tile, b, 'growing from the PIP');
  assert.equal(g.pips().length, 1, 'this one is gone');
  assert.ok(!b.isConnected);
});

test('an outward flick past the maximum commits it, however little past', async () => {
  const g = setup();
  await g.arrive();
  g.tile('p3.jpg').fire('keydown', { key: 'p' });
  const b = g.pips()[0];
  const w0 = parseFloat(b.style.width), ratio = w0 / parseFloat(b.style.height);
  const maxW = Math.min(1280 / 2, (800 / 2) * ratio);
  const cx = parseFloat(b.style.left) + w0 / 2, cy = parseFloat(b.style.top) + w0 / 2;
  const spread = (f) => finger(2, cx + (maxW * (1 + 0.35 * f) / w0) * 60, cy);
  b.fire('pointerdown', finger(1, cx - 30, cy));
  b.fire('pointerdown', finger(2, cx + 30, cy));
  b.fire('pointermove', spread(0.02)); // barely over, and slowly
  g.pg.tick(40);
  b.fire('pointermove', spread(0.4));  // well short of half, but fast
  assert.equal(g.hands.length, 0, 'still holding');
  b.fire('pointerup', spread(0.4));
  assert.equal(g.hands.length, 1, 'the flick commits it');
});

test('a pinch the browser takes away mid-overshoot springs back rather than going full screen', async () => {
  const g = setup();
  await g.arrive();
  g.tile('p3.jpg').fire('keydown', { key: 'p' });
  const b = g.pips()[0];
  const w0 = parseFloat(b.style.width), ratio = w0 / parseFloat(b.style.height);
  const maxW = Math.min(1280 / 2, (800 / 2) * ratio);
  const cx = parseFloat(b.style.left) + w0 / 2, cy = parseFloat(b.style.top) + w0 / 2;
  const over = (f) => finger(2, cx + (maxW * (1 + 0.35 * f) / w0) * 60, cy);
  b.fire('pointerdown', finger(1, cx - 30, cy));
  b.fire('pointerdown', finger(2, cx + 30, cy));
  b.fire('pointermove', over(0.8));   // far past the half way to full screen
  // A system gesture wins: both fingers' pointercancel, not a release.
  b.fire('pointercancel', finger(1, cx - 30, cy));
  b.fire('pointercancel', over(0.8));
  assert.equal(g.hands.length, 0, 'nobody let go, so nothing commits');
  assert.ok(b.isConnected, 'the PIP is still there');
  assert.ok(Math.abs(parseFloat(b.style.width) - maxW) < 1.5, 'sprung back to the maximum: ' + b.style.width);
});

// ---------- Diagnostics ----------

test('the page tells the server when a PIP opens, goes full screen and closes', async () => {
  const g = setup({ diag: './../__diag' });
  await g.arrive();
  g.tile('p3.jpg').fire('keydown', { key: 'p' });
  g.pips()[0].querySelector('.pip-full').click();
  g.tile('v0.mp4').fire('keydown', { key: 'p' });
  g.pips()[0].querySelector('.pip-close').click();
  g.pg.tick(2000);
  const pip = g.sent.flatMap((b) => b.events).filter((e) => e.ev === 'pip');
  assert.deepEqual(pip.map((e) => [e.state, e.kind, e.count]),
    [['open', 'grid', 1], ['full', 'grid', 0], ['open', 'grid', 1], ['close', 'grid', 0]],
    'each with where it came from and how many are open');
  assert.ok(pip.every((e) => !('name' in e) && !('url' in e)), 'never its name');
});

test('the PIPs that fall away with a full screen do not each say close', async () => {
  const g = setup({ diag: './../__diag' });
  await g.arrive();
  g.tile('p3.jpg').fire('keydown', { key: 'p' });
  g.tile('p4.jpg').fire('keydown', { key: 'p' });
  g.pips()[1].querySelector('.pip-full').click();
  g.pg.tick(2000);
  const pip = g.sent.flatMap((b) => b.events).filter((e) => e.ev === 'pip');
  assert.deepEqual(pip.map((e) => [e.state, e.kind, e.count]),
    [['open', 'grid', 1], ['open', 'grid', 2], ['full', 'grid', 0]],
    'the two that fell away with it ride in the one full event');
});
