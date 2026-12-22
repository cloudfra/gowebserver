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
const { page, load, plain } = require('../../harness.js');

// [kind, url, name, icon, size, date] and [isVideo, url, name, size, t],
// as the page is sent them.
const FILES = [
  [2, 'Trip%20%231', 'Trip #1', 'folder', 4096, '2024-01-01'],
  [0, 'a%20b.txt', 'a b.txt', 'text', 4404019, '2024-01-02'],
  [0, 'c.mp3', 'c.mp3', 'audio', 7759462, '2024-01-03'],
  [0, 'd.txt', 'd.txt', 'text', 12, '2024-01-04'],
];
const MEDIA = [[1, 'v.mp4', 'v.mp4', 431882240, 200], [0, 'p.jpg', 'p.jpg', 3984588, 100]];
const FACTS = {
  'a b.txt': { name: 'a b.txt', size: 4404019 },
  'c.mp3': { name: 'c.mp3', size: 7759462, duration: 192, bitrate: 320000 },
  'd.txt': { name: 'd.txt', size: 12 },
  'v.mp4': { name: 'v.mp4', size: 431882240, w: 3840, h: 2160, duration: 42, bitrate: 24500000 },
  'p.jpg': { name: 'p.jpg', size: 3984588, w: 4032, h: 3024 },
};
const REDUCE = '(prefers-reduced-motion: reduce)';
const FINE = '(hover: hover) and (pointer: fine), (any-hover: hover) and (any-pointer: fine)';

// A page showing FILES and MEDIA with the write scripts and mode.js
// loaded. opts.write is CFG.write. Every ?details request is recorded
// and answered from FACTS; opts.hold keeps the answers back.
function setup(opts) {
  opts = opts || {};
  const details = [], held = [], writes = [];
  const pg = page('<header class="hero" id="hero"><nav id="crumbs"></nav><h1 class="title" id="title">Trip</h1><p id="summary"></p></header>' +
    '<p id="no-match" hidden></p><div class="toolbar" id="toolbar"><span class="tb-title" id="tb-title">Trip</span><input id="filter">' +
    '<button id="theme"></button></div><div id="files-body"></div><div id="media"></div><div id="elsewhere"></div>', {
    media: Object.assign({ [FINE]: true }, opts.media),
    globals: {
      GOWS: { sort: 'name', thumbs: false, videoThumbs: false, files: opts.files || FILES, media: opts.mediaItems || MEDIA, write: opts.write || { ops: { delete: true }, readOnly: false } },
      IntersectionObserver: class { observe() { } unobserve() { } },
      CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
      Event: class { constructor(type, init) { this.type = type; this.bubbles = !!(init && init.bubbles); } },
      fetch: (url, init) => {
        const body = init && init.body ? JSON.parse(init.body) : {};
        if (opts.server && (body.op || !init || !init.method)) {
          writes.push(body);
          const a = opts.server(url, init);
          return Promise.resolve({ ok: a.status === 200, status: a.status, json: () => Promise.resolve(a.body) });
        }
        const names = body.names;
        details.push(plain(names));
        const reply = { ok: true, status: 200, json: () => Promise.resolve({ results: names.map((n) => FACTS[n] || { name: n, size: 1 }) }) };
        if (opts.hold) return new Promise((resolve) => held.push(() => resolve(reply)));
        return Promise.resolve(reply);
      },
    },
  });
  const media = pg.document.getElementById('media');
  pg.grid = { relayout: () => { } };
  const d = load(pg, ['page-theme/hover-panel.js', 'custom-index/util.js', 'custom-index/data.js', 'custom-index/pip.js', 'custom-index/folders.js', 'custom-index/list.js',
    'custom-index/write.js', 'custom-index/select.js', 'custom-index/details.js', 'custom-index/mode.js'],
  ['all', 'applyFilter', 'fileList', 'enterMode', 'leaveMode', 'inMode', 'selected', 'toggle', 'selectRange', 'tombstone', 'selectAll', 'clearSelection', 'modeActions']);
  d.applyFilter('');
  const doc = pg.document;
  const rowOf = (name) => d.fileList.rows().find((r) => r._file.name === name) || null;
  return {
    pg, d, doc, details, held, rowOf, writes,
    tileFor: (name, rect) => {
      const a = doc.createElement('a');
      a.className = 'tile';
      a._item = d.all.find((it) => it.name === name);
      a.rect = rect || { top: 100, left: 40, width: 120, height: 90 };
      const row = doc.createElement('div');
      row.className = 'm-row';
      row.appendChild(a);
      media.appendChild(row);
      return a;
    },
    sel: () => plain([...d.selected].sort()),
    selecting: () => doc.documentElement.classList.contains('selecting'),
    button: () => doc.getElementById('select'),
    toastText: () => (doc.querySelector('.toast') || { textContent: '' }).textContent,
  };
}

// Puts each named row on the screen, one under the other (the stand-in
// browser has no layout).
function onScreen(t, names) {
  names.forEach((n, i) => { t.rowOf(n).rect = { top: 100 + i * 60, left: 0, width: 800, height: 60 }; });
}

const at = (type, x, y) => ({ pointerType: type, isPrimary: true, pointerId: 1, button: 0, clientX: x, clientY: y });

// Holds a pointer on el for ms, moving it (dx, dy) on the way; returns
// the events: the down, the moves, the up and the click that follows.
function press(t, el, opts) {
  opts = opts || {};
  const type = opts.type || 'mouse', ms = opts.ms === undefined ? 500 : opts.ms, dx = opts.dx || 0, dy = opts.dy || 0;
  const down = el.fire('pointerdown', Object.assign(at(type, 100, 140), { cancelable: true }));
  const moves = [];
  for (let i = 1; i <= 4; i++) {
    t.pg.tick(ms / 5);
    moves.push(el.fire('pointermove', Object.assign(at(type, 100 + dx * i / 4, 140 + dy * i / 4), { cancelable: true })));
  }
  t.pg.tick(ms / 5);
  const up = el.fire('pointerup', at(type, 100 + dx, 140 + dy));
  const click = el.fire('click', { cancelable: true });
  return { down, moves, up, click };
}

const click = (el, mods) => el.fire('click', Object.assign({ cancelable: true, button: 0 }, mods));
const checkOf = (el) => el.querySelector('.sel-check');
const lineOf = (el) => (el.querySelector('.sel-line') || { textContent: null }).textContent;

test('a long press (500 ms, still) enters with the item selected, and no click', () => {
  const t = setup();
  const row = t.rowOf('a b.txt');
  const e = press(t, row.querySelector('.name'));
  assert.ok(t.d.inMode(), 'in the mode');
  assert.ok(t.selecting(), 'html.selecting');
  assert.deepEqual(t.sel(), ['a b.txt']);
  assert.ok(e.click.defaultPrevented && e.click.stopped, 'the click it ends in opens nothing');
  assert.ok(row.classList.contains('selected'), 'and doesn\'t unselect it either');
  assert.equal(checkOf(row).getAttribute('aria-checked'), 'true');
});

test('a finger\'s long press on a tile enters too; the browser\'s menu is the press\'s', () => {
  const t = setup();
  const tile = t.tileFor('p.jpg');
  tile.fire('pointerdown', at('touch', 100, 140));
  t.pg.tick(400);
  // Android sends its long-press contextmenu while the finger is down.
  const menu = tile.fire('contextmenu', { clientX: 100, clientY: 140, cancelable: true });
  assert.ok(menu.defaultPrevented, 'no browser menu');
  assert.ok(t.doc.querySelector('.item-menu') === null, 'nor the item\'s');
  assert.ok(t.d.inMode());
  assert.deepEqual(t.sel(), ['p.jpg']);
  t.pg.tick(200);
  tile.fire('pointerup', at('touch', 100, 140));
  assert.ok(click(tile).defaultPrevented);
  assert.deepEqual(t.sel(), ['p.jpg'], 'entered once, still selected');
});

test('a press that moves 10 px is a scroll: no mode, and nothing stops it', () => {
  const t = setup();
  const row = t.rowOf('a b.txt');
  for (const type of ['touch', 'mouse']) {
    const e = press(t, row, { type, dy: 10 });
    assert.ok(!t.d.inMode(), type + ': not in the mode');
    assert.ok(!e.down.defaultPrevented, 'the press isn\'t held back');
    e.moves.forEach((m) => assert.ok(!m.defaultPrevented, 'nor the moves'));
    assert.ok(!e.click.defaultPrevented, 'a click is a click');
  }
  const short = press(t, row, { ms: 400 });
  assert.ok(!t.d.inMode(), 'too short');
  assert.ok(!short.click.defaultPrevented);
});

test('the toolbar\'s Select enters; the bar\'s Done leaves', () => {
  const t = setup();
  const b = t.button();
  assert.ok(b, 'the button');
  assert.ok(b.parentNode === t.doc.getElementById('toolbar'));
  assert.ok(b.nextSibling === t.doc.getElementById('theme'), 'before the theme switch');
  assert.equal(b.textContent, 'Select');
  click(b);
  assert.ok(t.d.inMode());
  assert.deepEqual(t.sel(), [], 'nothing selected yet');
  assert.equal(b.textContent, 'Select', 'hidden in the mode, as it was');
  click(t.doc.querySelector('#hero [data-act=done]'));
  assert.ok(!t.d.inMode(), 'Done leaves');
});

test('the item menu\'s Select enters with the item selected', () => {
  const t = setup();
  const row = t.rowOf('d.txt');
  row.fire('contextmenu', { clientX: 30, clientY: 40, cancelable: true });
  const items = t.doc.querySelector('.item-menu').querySelectorAll('[role=menuitem]');
  assert.deepEqual(items.map((i) => i.textContent), ['Move to trash', 'Select']);
  items[1].click();
  assert.ok(t.d.inMode());
  assert.deepEqual(t.sel(), ['d.txt']);
  row.fire('contextmenu', { clientX: 30, clientY: 40, cancelable: true });
  const again = t.doc.querySelector('.item-menu:not(.closing)').querySelectorAll('[role=menuitem]');
  assert.deepEqual(again.map((i) => i.textContent), ['Move to trash'], 'in the mode, no Select');
});

test('Escape leaves; with a menu open it closes the menu first', () => {
  const t = setup();
  t.d.enterMode('a b.txt');
  t.rowOf('d.txt').fire('contextmenu', { clientX: 30, clientY: 40, cancelable: true });
  t.doc.body.focus();
  t.doc.body.fire('keydown', { key: 'Escape', cancelable: true });
  assert.ok(t.doc.querySelector('.item-menu:not(.closing)') === null, 'the menu closes');
  assert.ok(t.d.inMode(), 'the mode stays');
  const e = t.doc.body.fire('keydown', { key: 'Escape', cancelable: true });
  assert.ok(e.defaultPrevented);
  assert.ok(!t.d.inMode());
  assert.deepEqual(t.sel(), [], 'leaving clears the selection');
});

test('toggling: click, Ctrl+click, Shift+click a range, Space', () => {
  const t = setup();
  const tile = t.tileFor('v.mp4');
  t.d.enterMode();
  click(t.rowOf('a b.txt').querySelector('.name'));
  assert.deepEqual(t.sel(), ['a b.txt'], 'a click selects');
  click(t.rowOf('a b.txt'));
  assert.deepEqual(t.sel(), [], 'and again unselects');
  click(t.rowOf('Trip #1'), { ctrlKey: true });
  assert.deepEqual(t.sel(), ['Trip #1'], 'Ctrl toggles');
  const e = click(tile, { shiftKey: true });
  assert.ok(e.defaultPrevented && e.stopped);
  assert.deepEqual(t.sel(), ['Trip #1', 'a b.txt', 'c.mp3', 'd.txt', 'v.mp4'], 'Shift: the run in the page\'s order, into the grid');
  click(t.rowOf('c.mp3'), { metaKey: true });
  assert.deepEqual(t.sel(), ['Trip #1', 'a b.txt', 'd.txt', 'v.mp4'], 'Cmd toggles');
  const main = t.rowOf('c.mp3').querySelector('.row-main');
  main.focus();
  const k = main.fire('keydown', { key: ' ', cancelable: true });
  assert.ok(k.defaultPrevented, 'Space doesn\'t scroll');
  assert.ok(t.d.selected.has('c.mp3'), 'Space toggles the focused item');
  assert.equal(checkOf(t.rowOf('c.mp3')).getAttribute('aria-checked'), 'true');
  assert.ok(tile.classList.contains('selected'));
});

test('selectRange skips what the filter hides', () => {
  const t = setup();
  t.d.applyFilter('.txt');
  t.d.enterMode();
  t.d.selectRange('a b.txt', 'd.txt');
  assert.deepEqual(t.sel(), ['a b.txt', 'd.txt']);
});

test('in the mode nothing opens', () => {
  const t = setup();
  const tile = t.tileFor('p.jpg');
  const head = t.doc.createElement('button');
  head.setAttribute('data-play', 'photo');
  t.doc.getElementById('media').appendChild(head);
  assert.ok(!click(tile).defaultPrevented, 'outside the mode a click opens');
  t.d.enterMode();
  for (const el of [tile, t.rowOf('Trip #1').querySelector('.row-icon'), t.rowOf('Trip #1').querySelector('.name'), head]) {
    const e = click(el);
    assert.ok(e.defaultPrevented && e.stopped, 'not opened');
  }
});

test('a tombstoned item can\'t be selected', () => {
  const t = setup();
  t.d.tombstone('d.txt', 'id1', 15000, false, 0);
  t.d.enterMode('d.txt');
  assert.deepEqual(t.sel(), []);
  assert.equal(t.d.toggle('d.txt'), false);
  t.d.selectRange('a b.txt', 'd.txt');
  assert.deepEqual(t.sel(), ['a b.txt', 'c.mp3']);
});

test('checkboxes and details lines: on entering, only the items near the screen are asked for', async () => {
  const t = setup();
  onScreen(t, ['Trip #1', 'a b.txt', 'c.mp3']);
  t.rowOf('d.txt').rect = { top: 2000, left: 0, width: 800, height: 60 };
  t.tileFor('v.mp4', { top: 300, left: 0, width: 400, height: 225 });
  t.d.enterMode();
  for (const r of t.d.fileList.rows()) {
    assert.ok(checkOf(r), 'every built row has its checkbox');
    assert.equal(checkOf(r).getAttribute('role'), 'checkbox');
  }
  assert.deepEqual(t.details, [['a b.txt', 'c.mp3', 'v.mp4']], 'the folder and what\'s far away are not asked');
  assert.equal(lineOf(t.rowOf('c.mp3')), '7.4M', 'the size until the facts come');
  await t.pg.settle();
  assert.equal(lineOf(t.rowOf('c.mp3')), '3:12 · 320Kb/s · 7.4M');
  assert.equal(lineOf(t.rowOf('Trip #1')), '', 'a folder has no line');
  const tile = t.doc.querySelector('.tile');
  assert.equal(lineOf(tile), '4K · 24.5Mb/s · 0:42 · 412M');
});

test('a list row of a picture is told so', async () => {
  const t = setup();
  const row = t.rowOf('a b.txt');
  row._file.icon = 'image';
  onScreen(t, ['a b.txt']);
  FACTS['a b.txt'].w = 640; FACTS['a b.txt'].h = 480;
  try {
    t.d.enterMode();
    await t.pg.settle();
    assert.equal(lineOf(row), '640×480 · 4.2M');
  } finally {
    delete FACTS['a b.txt'].w; delete FACTS['a b.txt'].h;
  }
});

test('a row built again keeps its checkbox and line, with no request', async () => {
  const t = setup();
  onScreen(t, ['a b.txt', 'c.mp3']);
  t.d.enterMode('c.mp3');
  await t.pg.settle();
  const old = t.rowOf('c.mp3');
  const asked = t.details.length;
  t.d.applyFilter('zzz');
  t.d.applyFilter('');
  const row = t.rowOf('c.mp3');
  assert.ok(row !== old, 'a new row');
  await t.pg.settle();
  assert.ok(checkOf(row), 'its checkbox');
  assert.equal(checkOf(row).getAttribute('aria-checked'), 'true');
  assert.ok(row.classList.contains('selected'));
  assert.equal(lineOf(row), '3:12 · 320Kb/s · 7.4M');
  assert.equal(t.details.length, asked, 'no new request');
  assert.ok(!checkOf(t.rowOf('a b.txt')).parentNode.classList.contains('selected'));
});

test('scrolling asks for the rows come near, once it settles', async () => {
  const t = setup();
  t.d.enterMode();
  assert.deepEqual(t.details, [], 'nothing near yet');
  onScreen(t, ['d.txt']);
  t.pg.scroll(100);
  t.pg.scroll(200);
  assert.deepEqual(t.details, [], 'not while scrolling');
  t.pg.tick(200);
  assert.deepEqual(t.details, [['d.txt']]);
});

test('leaving takes the checkboxes away and the rows back', () => {
  const t = setup();
  let restyled = 0;
  const restyle = t.d.fileList.restyle;
  t.d.fileList.restyle = (a) => { restyled++; restyle(a); };
  t.d.enterMode('a b.txt');
  assert.equal(restyled, 1, 'the rows grow: the list measures them again');
  t.d.leaveMode();
  t.pg.tick(1000);
  assert.ok(!t.selecting());
  assert.equal(restyled, 2);
  assert.ok(t.doc.querySelector('.sel-check') === null);
  assert.ok(t.doc.querySelector('.sel-line') === null);
  assert.ok(t.doc.querySelector('.selected') === null);
  // A row built now has none.
  t.d.applyFilter('zzz');
  t.d.applyFilter('');
  assert.ok(t.doc.querySelector('.sel-check') === null);
});

test('hover panels close on entering and stay shut', () => {
  const t = setup();
  let opened = 0, open = false;
  t.pg.gowsHoverPanel.attach(t.doc.getElementById('files-body'), '.row', { open: () => { opened++; open = true; }, close: () => { open = false; } });
  const row = t.rowOf('a b.txt');
  row.fire('pointerover', { pointerType: 'mouse' });
  t.pg.tick(1000);
  assert.ok(open, 'outside the mode it opens');
  t.d.enterMode();
  assert.ok(!open, 'entering closes it');
  const e = t.rowOf('d.txt').fire('pointerover', { pointerType: 'mouse' });
  assert.ok(e.stopped, 'the pointer arriving isn\'t heard');
  t.rowOf('d.txt').querySelector('.row-main').fire('focusin', {});
  t.pg.tick(1000);
  assert.equal(opened, 1, 'nothing opens in the mode');
  const tile = t.tileFor('v.mp4');
  assert.ok(tile.fire('pointerover', { pointerType: 'mouse' }).stopped, 'nor a video\'s preview');
});

test('entering stops a video tile\'s preview', () => {
  const t = setup();
  const tile = t.tileFor('v.mp4');
  tile.classList.add('vid');
  tile._hovering = true;
  let outs = 0;
  t.doc.getElementById('media').addEventListener('pointerout', () => { outs++; });
  t.d.enterMode();
  assert.equal(outs, 1, 'the grid is told the pointer left it');
});

test('a finger in the mode doesn\'t swipe', () => {
  const t = setup();
  const row = t.rowOf('a b.txt');
  t.d.enterMode();
  row.fire('pointerdown', at('touch', 100, 140));
  for (let i = 1; i <= 4; i++) row.fire('pointermove', at('touch', 100 + i * 20, 140));
  row.fire('pointerup', at('touch', 180, 140));
  assert.ok(row.querySelector('.swipe-panel') === null);
});

test('read-only: no button, a long press shakes and says why', () => {
  const t = setup({ write: { ops: { delete: true }, readOnly: 'archive' } });
  assert.ok(t.button() === null, 'no Select');
  const row = t.rowOf('a b.txt');
  const e = press(t, row);
  assert.ok(!t.d.inMode());
  assert.ok(row.classList.contains('shake'));
  assert.equal(t.toastText(), 'Read-only: this folder is inside an archive');
  assert.ok(e.click.defaultPrevented, 'the press isn\'t a click');
  t.d.enterMode('a b.txt');
  assert.ok(!t.d.inMode(), 'nor can it be entered otherwise');
});

test('with motion: the checkboxes on screen pop in, 20 ms apart; a toggle bounces', () => {
  const t = setup();
  onScreen(t, ['Trip #1', 'a b.txt', 'c.mp3']);
  t.d.enterMode();
  const pops = ['Trip #1', 'a b.txt', 'c.mp3'].map((n) => (checkOf(t.rowOf(n)).animations || [])[0]);
  pops.forEach((a) => assert.ok(a, 'a pop'));
  assert.deepEqual(pops.map((a) => a.options.delay), [0, 20, 40]);
  assert.deepEqual(checkOf(t.rowOf('d.txt')).animations, undefined, 'off screen: none');
  assert.ok((t.rowOf('a b.txt').querySelector('.sel-line').animations || []).length, 'the line fades up');
  t.d.toggle('a b.txt');
  assert.equal(checkOf(t.rowOf('a b.txt')).animations.length, 2, 'the bounce');
  t.d.leaveMode();
  assert.ok(t.doc.querySelector('.sel-check'), 'they go out first');
  t.pg.tick(1000);
  assert.ok(t.doc.querySelector('.sel-check') === null);
});

test('reduced motion: no springs, no stagger', () => {
  const t = setup({ media: { [REDUCE]: true } });
  onScreen(t, ['Trip #1', 'a b.txt']);
  t.d.enterMode();
  t.d.toggle('a b.txt');
  t.doc.querySelectorAll('.sel-check, .sel-line').forEach((el) => assert.deepEqual(el.animations, undefined));
  t.d.leaveMode();
  assert.ok(t.doc.querySelector('.sel-check') === null, 'leaving is at once');
});

test('entering again while leaving keeps the items as they are', () => {
  const t = setup();
  onScreen(t, ['a b.txt']);
  t.d.enterMode();
  t.d.leaveMode();
  t.d.enterMode('a b.txt');
  t.pg.tick(1000);
  assert.ok(t.selecting());
  const row = t.rowOf('a b.txt');
  assert.ok(checkOf(row));
  assert.ok(row.classList.contains('selected'));
  (checkOf(row).animations || []).filter((a) => a.options.fill === 'forwards').forEach((a) => assert.notEqual(a.playState, 'finished', 'the way out was called off'));
});

// ===== The action bar =====

const bars = (t) => [t.doc.querySelector('#hero .sel-bar'), t.doc.querySelector('#toolbar .sel-bar')];
const countOf = (bar) => bar.querySelector('.sel-count').textContent;
const act = (bar, name) => bar.querySelector('[data-act=' + name + ']');
const acts = (bar) => bar.querySelectorAll('[data-act]').map((b) => b.getAttribute('data-act'));
const actions = (t) => t.doc.documentElement.classList.contains('sel-actions');

// n files, every third with "x" in its name.
function many(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const name = 'f' + String(i).padStart(5, '0') + (i % 3 ? '' : 'x') + '.dat';
    out.push([0, name, name, 'text', 100 + i, '2024-01-01']);
  }
  return out;
}

test('the bar: over the title in the header, in the title\'s place in the toolbar', () => {
  const t = setup();
  const [hero, tb] = bars(t);
  assert.ok(hero && tb, 'both bars');
  assert.ok(t.doc.getElementById('title').nextSibling === hero, 'after the page title');
  assert.ok(t.doc.getElementById('tb-title').nextSibling === tb, 'after the toolbar\'s title');
  for (const bar of [hero, tb]) {
    assert.deepEqual(acts(bar), ['all', 'clear', 'trash', 'done']);
    assert.deepEqual(bar.querySelectorAll('[data-act] .sel-btn-label').map((l) => l.textContent), ['Select all', 'Clear', 'Trash', 'Done']);
  }
  assert.ok(!actions(t), 'not shown outside the mode');
  t.d.enterMode('a b.txt');
  assert.ok(actions(t), 'the title gives way to the bar');
  assert.deepEqual(bars(t).map(countOf), ['1 selected', '1 selected']);
  t.d.toggle('c.mp3');
  t.d.toggle('d.txt');
  assert.deepEqual(bars(t).map(countOf), ['3 selected', '3 selected'], 'the toolbar mirrors the header');
  t.d.toggle('d.txt');
  t.d.toggle('c.mp3');
  t.d.toggle('a b.txt');
  assert.deepEqual(bars(t).map(countOf), ['0 selected', '0 selected']);
});

test('no operation on: no Select, no bars, and a long press is the browser\'s; none at all read-only', () => {
  const t = setup({ write: { ops: {}, readOnly: false } });
  assert.deepEqual(bars(t), [null, null]);
  assert.equal(t.button(), null, 'no Select');
  press(t, t.rowOf('a b.txt').querySelector('.name'));
  assert.ok(!t.d.inMode(), 'a long press doesn\'t enter');
  t.d.enterMode('a b.txt');
  assert.ok(!t.d.inMode(), 'nor anything else');
  assert.equal(t.details.length, 0, 'and ?details is never asked');
  const off = setup({ write: { ops: { delete: false }, readOnly: false } });
  assert.equal(off.button(), null);
  const ro = setup({ write: { ops: { delete: true }, readOnly: true } });
  assert.deepEqual(bars(ro), [null, null]);
});

test('a selection change is told (gows-selection) with the count', () => {
  const t = setup();
  const seen = [];
  t.doc.addEventListener('gows-selection', (e) => seen.push(e.detail.count));
  t.d.enterMode('a b.txt');
  t.d.toggle('c.mp3');
  t.d.selectRange('c.mp3', 'd.txt');
  t.d.tombstone('d.txt', 'id1', 15000, false, 0);
  click(act(bars(t)[0], 'all'));
  click(act(bars(t)[0], 'clear'));
  t.d.toggle('c.mp3');
  t.d.leaveMode();
  // Select all: Trip #1, a b.txt, c.mp3 and the grid's two; not d.txt.
  assert.deepEqual(seen, [1, 2, 3, 2, 5, 0, 1, 0]);
});

test('Select all takes what the filter shows, rows not built included; clearing the filter adds nothing', () => {
  const files = many(1200);
  const t = setup({ files });
  t.d.applyFilter('x');
  const shown = files.filter((f) => f[2].includes('x')).map((f) => f[2]);
  assert.ok(t.d.fileList.rows().length < shown.length, 'not every row is built');
  t.d.enterMode();
  t.d.tombstone(shown[5], 'id1', 15000, false, 0);
  click(act(bars(t)[1], 'all'));
  const want = shown.filter((n) => n !== shown[5]);
  assert.deepEqual(t.sel(), want.slice().sort(), 'the filtered files, but not a tombstone\'s');
  assert.deepEqual(bars(t).map(countOf), [want.length + ' selected', want.length + ' selected']);
  t.d.applyFilter('');
  assert.equal(t.d.selected.size, want.length, 'the rest aren\'t added');
  const row = t.rowOf('f00001.dat');
  assert.ok(row, 'built');
  assert.ok(!row.classList.contains('selected'), 'a row built now isn\'t selected');
});

test('Select all takes the grid\'s too, as filtered', () => {
  const t = setup();
  t.d.applyFilter('.mp');
  t.d.enterMode();
  t.d.selectAll();
  assert.deepEqual(t.sel(), ['c.mp3', 'v.mp4']);
  const tile = t.tileFor('v.mp4');
  t.d.leaveMode();
  t.d.enterMode();
  t.d.selectAll();
  assert.ok(tile.classList.contains('selected'), 'a tile in the page shows it');
});

test('Clear empties the selection and stays; Trash is off with nothing selected, and says why', () => {
  const t = setup();
  t.d.enterMode();
  for (const bar of bars(t)) {
    assert.equal(act(bar, 'trash').getAttribute('aria-disabled'), 'true');
    assert.match(act(bar, 'trash').title, /Select/);
    assert.equal(act(bar, 'clear').getAttribute('aria-disabled'), 'true');
  }
  t.d.toggle('a b.txt');
  t.d.toggle('d.txt');
  for (const bar of bars(t)) {
    assert.equal(act(bar, 'trash').getAttribute('aria-disabled'), 'false');
    assert.equal(act(bar, 'trash').title, 'Move 2 items to the trash');
  }
  t.d.toggle('d.txt');
  assert.equal(act(bars(t)[0], 'trash').title, 'Move 1 item to the trash');
  click(act(bars(t)[0], 'clear'));
  assert.ok(t.d.inMode(), 'still in the mode');
  assert.deepEqual(t.sel(), []);
  assert.ok(!t.rowOf('a b.txt').classList.contains('selected'), 'the rows show it');
  assert.equal(act(bars(t)[1], 'trash').getAttribute('aria-disabled'), 'true');
  let trashed = 0;
  t.d.modeActions.trash = () => { trashed++; };
  for (const bar of bars(t)) {
    const b = act(bar, 'trash');
    const e = click(b);
    assert.ok(e.defaultPrevented);
    // Enter on a focused button: its click.
    b.focus();
    b.fire('keydown', { key: 'Enter', cancelable: true });
    click(b);
  }
  assert.equal(trashed, 0, 'a disabled Trash does nothing, clicked or by Enter');
  t.d.toggle('a b.txt');
  click(act(bars(t)[0], 'trash'));
  assert.equal(trashed, 1, 'enabled, it runs');
});

test('the count is written as numbers are here', () => {
  const t = setup({ files: many(12345) });
  t.d.enterMode();
  t.d.selectAll();
  assert.deepEqual(bars(t).map(countOf), [(12347).toLocaleString() + ' selected', (12347).toLocaleString() + ' selected']);
});

test('the title docking or undocking takes the focus to the shown bar\'s same button', () => {
  const t = setup();
  t.d.enterMode('a b.txt');
  const [hero, tb] = bars(t);
  const tbar = t.doc.getElementById('toolbar');
  act(hero, 'clear').focus();
  act(hero, 'clear').fire('focusin');
  tbar.classList.add('title-docked');
  t.pg.scroll(600);
  assert.ok(t.doc.activeElement === act(tb, 'clear'), 'into the toolbar');
  act(tb, 'clear').fire('focusin');
  // Hiding the toolbar's bar dropped the focus to the page.
  t.doc.body.focus();
  tbar.classList.remove('title-docked');
  t.pg.scroll(0);
  assert.ok(t.doc.activeElement === act(hero, 'clear'), 'and back');
  act(hero, 'clear').fire('focusout', { relatedTarget: t.rowOf('d.txt').querySelector('.row-main') });
  t.rowOf('d.txt').querySelector('.row-main').focus();
  tbar.classList.add('title-docked');
  t.pg.scroll(600);
  assert.ok(t.doc.activeElement === t.rowOf('d.txt').querySelector('.row-main'), 'focus elsewhere stays');
});

test('the toolbar\'s title stays laid out in the mode (page-theme.js measures it)', () => {
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'write.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]*\.tb-title[^{}]*)\{([^{}]*)\}/g)];
  assert.ok(rules.length, 'write.css has its rules');
  rules.forEach((r) => assert.doesNotMatch(r[2], /display\s*:\s*none/, r[1].trim()));
});

test('Done leaves; the focus goes from the toolbar\'s Select to the shown bar\'s Done and back', () => {
  const t = setup();
  const b = t.button();
  b.focus();
  click(b);
  assert.ok(t.doc.activeElement === act(bars(t)[0], 'done'), 'the header\'s, the title not having traveled');
  click(t.doc.activeElement);
  assert.ok(!t.d.inMode());
  assert.ok(t.doc.activeElement === b, 'back to Select');
  t.doc.getElementById('toolbar').classList.add('title-docked');
  click(b);
  assert.ok(t.doc.activeElement === act(bars(t)[1], 'done'), 'the toolbar\'s, once the title is there');
  t.doc.body.fire('keydown', { key: 'Escape', cancelable: true });
  assert.ok(t.doc.activeElement === b);
});

test('names never reach the bar, nor as HTML', () => {
  const name = '<img src=x onerror=alert(1)>.txt';
  const t = setup({ files: [[0, 'evil.txt', name, 'text', 10, '2024-01-01']] });
  t.d.enterMode(name);
  for (const bar of bars(t)) {
    assert.equal(countOf(bar), '1 selected');
    assert.equal(bar.querySelectorAll('img').length, 0);
    assert.ok(!bar.textContent.includes('img'));
    bar.querySelectorAll('[data-act]').forEach((b) => assert.ok(!b.title.includes('img')));
  }
});

test('with motion: the actions spring in, staggered; the count rolls; leaving fades the bar out', () => {
  const t = setup();
  t.d.enterMode();
  const springs = bars(t)[0].querySelectorAll('[data-act]').map((b) => (b.animations || [])[0]);
  springs.forEach((a) => assert.ok(a, 'each springs in'));
  assert.deepEqual(springs.map((a) => a.options.delay), [40, 80, 120, 160]);
  const count = bars(t)[0].querySelector('.sel-count');
  const before = (count.animations || []).length;
  t.d.toggle('a b.txt');
  assert.equal(count.animations.length, before + 1, 'the count rolls');
  t.d.leaveMode();
  assert.ok(!actions(t), 'the title comes back');
  assert.ok(t.doc.documentElement.classList.contains('sel-bar-out'), 'the bar fades out first');
  t.pg.tick(1000);
  assert.ok(!t.doc.documentElement.classList.contains('sel-bar-out'));
  t.d.enterMode();
  t.d.leaveMode();
  t.d.enterMode();
  assert.ok(!t.doc.documentElement.classList.contains('sel-bar-out'), 'entering again calls the way out off');
  t.pg.tick(1000);
  assert.ok(actions(t));
});

test('reduced motion: the bar swaps at once', () => {
  const t = setup({ media: { [REDUCE]: true } });
  t.d.enterMode();
  t.d.toggle('a b.txt');
  for (const bar of bars(t)) bar.querySelectorAll('*').forEach((el) => assert.deepEqual(el.animations, undefined));
  t.d.leaveMode();
  assert.ok(!t.doc.documentElement.classList.contains('sel-bar-out'));
});

test('a tombstone\'s item leaves the selection', () => {
  const t = setup();
  t.d.enterMode('a b.txt');
  t.d.toggle('d.txt');
  t.d.tombstone('d.txt', 'id1', 15000, false, 0);
  assert.deepEqual(t.sel(), ['a b.txt']);
  assert.equal(countOf(bars(t)[0]), '1 selected');
});

// ===== The long press, carried from select.js =====

test('a finger\'s long press with no click after it doesn\'t eat a later Enter', () => {
  const t = setup();
  const row = t.rowOf('a b.txt');
  row.fire('pointerdown', at('touch', 100, 140));
  t.pg.tick(500);
  assert.ok(t.d.inMode());
  // The browser took the touch over (its own menu, a scroll): no click.
  row.fire('pointercancel', at('touch', 100, 140));
  const other = t.rowOf('d.txt');
  other.querySelector('.row-main').fire('keydown', { key: 'Enter' });
  const e = click(other.querySelector('.name'));
  assert.ok(t.d.selected.has('d.txt'), 'the Enter\'s click toggles');
  assert.ok(e.defaultPrevented);
  t.d.leaveMode();
  // And on its own, in a while, it's let go too.
  row.fire('pointerdown', at('mouse', 100, 140));
  t.pg.tick(500);
  row.fire('pointerup', at('mouse', 100, 140));
  t.pg.tick(1000);
  click(row.querySelector('.name'));
  assert.ok(!t.d.selected.has('a b.txt'), 'a later click on the same row is a click');
});

test('the item pressed stays where it is as the rows grow; below the list, the first tile does', () => {
  const t = setup();
  // Rows above it grow by 18 px each in the mode: it would move down.
  const place = (el, top, grows) => Object.defineProperty(el, 'rect', {
    configurable: true,
    get: () => ({ top: top + (t.selecting() ? grows : 0) - t.pg.scrollY, left: 0, width: 800, height: 60 }),
    set: () => { },
  });
  const row = t.rowOf('d.txt');
  place(row, 400, 54);
  press(t, row.querySelector('.name'));
  assert.ok(t.d.inMode());
  assert.equal(row.getBoundingClientRect().top, 400, 'under the pointer still');
  // Leaving with the top of the window in the grid: its first tile stays.
  const tile = t.tileFor('v.mp4');
  place(tile, 200, 90);
  t.doc.getElementById('files-body').rect = { top: -100000, left: 0, width: 800, height: 1000 };
  const was = tile.getBoundingClientRect().top;
  t.d.leaveMode();
  t.pg.tick(1000);
  assert.ok(!t.selecting());
  assert.equal(tile.getBoundingClientRect().top, was);
});

test('a long press\'s click is its own on whichever item it lands: the rows grew under the finger', () => {
  const t = setup();
  const row = t.rowOf('a b.txt');
  row.fire('pointerdown', at('touch', 100, 140));
  t.pg.tick(500);
  assert.ok(t.d.inMode());
  row.fire('pointerup', at('touch', 100, 140));
  // The row above has grown down to where the finger was.
  const other = t.rowOf('d.txt');
  const e = click(other.querySelector('.name'));
  assert.ok(e.defaultPrevented, 'nothing opens');
  assert.deepEqual([...t.d.selected], ['a b.txt'], 'and nothing else is selected');
  click(other.querySelector('.name'));
  assert.ok(t.d.selected.has('d.txt'), 'the next click toggles');
});

test('a mouse pressed on a row and dragged out of the list isn\'t a long press', () => {
  const t = setup();
  const row = t.rowOf('a b.txt');
  const before = (t.doc.listeners.pointermove || []).length;
  row.fire('pointerdown', at('mouse', 100, 140));
  assert.equal((t.doc.listeners.pointermove || []).length, before + 1, 'the document listens while it\'s held');
  t.pg.tick(200);
  t.doc.getElementById('elsewhere').fire('pointermove', at('mouse', 100, 160));
  t.pg.tick(400);
  assert.ok(!t.d.inMode());
  assert.equal((t.doc.listeners.pointermove || []).length, before, 'and stops once it isn\'t');
  row.fire('pointerdown', at('mouse', 100, 140));
  t.pg.tick(200);
  t.doc.getElementById('elsewhere').fire('pointerup', at('mouse', 100, 140));
  t.pg.tick(400);
  assert.ok(!t.d.inMode(), 'released outside: no press either');
  row.fire('pointerdown', at('mouse', 100, 140));
  t.pg.tick(500);
  assert.ok(t.d.inMode(), 'held still, it goes off');
  assert.equal((t.doc.listeners.pointermove || []).length, before);
});

// ===== Trash in the bar =====

// The server, queueing every delete but those named in refuse.
const queueing = (refuse) => (url, init) => {
  const b = JSON.parse(init.body);
  if (b.op === 'delete') {
    return { status: 200, body: { results: b.paths.map((p) => (refuse && refuse[p] ? { path: p, ok: false, error: 'permission', message: refuse[p] } : { path: p, ok: true, id: 'id:' + p, remaining: 15000 })) } };
  }
  return { status: 200, body: { results: b.ids.map((id) => ({ id, state: 'canceled' })) } };
};

test('the bar\'s Trash trashes the selection: the queued ones leave it, the mode stays', async () => {
  const t = setup({ server: queueing() });
  t.d.enterMode('a b.txt');
  t.d.toggle('c.mp3');
  t.d.toggle('d.txt');
  click(act(bars(t)[0], 'trash'));
  await t.pg.settle();
  assert.deepEqual(t.writes, [{ op: 'delete', paths: ['a b.txt', 'c.mp3', 'd.txt'] }]);
  assert.deepEqual(t.sel(), []);
  assert.ok(t.d.inMode(), 'still in the mode');
  assert.equal(countOf(bars(t)[0]), '0 selected');
  for (const n of ['a b.txt', 'c.mp3', 'd.txt']) assert.ok(t.rowOf(n).querySelector('.tomb'), n);
  assert.equal(t.toastText().startsWith('3 items moved to the trash'), true);
});

test('the refused stay selected and shake; the toast counts them', async () => {
  const t = setup({ server: queueing({ 'c.mp3': 'not allowed' }) });
  t.d.enterMode('a b.txt');
  t.d.toggle('c.mp3');
  t.d.toggle('d.txt');
  let told = 0;
  t.doc.addEventListener('gows-selection', () => told++);
  click(act(bars(t)[0], 'trash'));
  await t.pg.settle();
  assert.deepEqual(t.sel(), ['c.mp3']);
  assert.ok(t.rowOf('c.mp3').classList.contains('shake'));
  assert.ok(t.rowOf('c.mp3').classList.contains('selected'));
  assert.equal(countOf(bars(t)[0]), '1 selected');
  assert.equal(told, 1, 'the selection\'s change told once');
  assert.match(t.toastText(), /1 couldn't be moved: not allowed/);
});

test('what goes at once (no undo window) leaves the selection too', async () => {
  const t = setup({ server: (url, init) => ({ status: 200, body: { results: JSON.parse(init.body).paths.map((p) => ({ path: p, ok: true })) } }) });
  t.d.enterMode('a b.txt');
  t.d.toggle('d.txt');
  click(act(bars(t)[0], 'trash'));
  await t.pg.settle();
  assert.deepEqual(t.sel(), []);
  assert.equal(countOf(bars(t)[0]), '0 selected');
  click(act(bars(t)[0], 'trash'));
  await t.pg.settle();
  assert.equal(t.writes.length, 1, 'not sent again');
});

test('the bar offers Rename for what the rules cover, and the selection follows the new name', async () => {
  const to = '2024-05-01_18-45-10.jpg';
  const t = setup({
    write: { ops: { delete: true, rename: ['images'] }, readOnly: false },
    server: () => ({
      status: 200,
      body: { results: [{ path: 'p.jpg', ok: true, to, entry: [0, to, to, 'image', 3984588, '2024-05-01'] }] },
    }),
  });
  t.d.enterMode();
  for (const bar of bars(t)) {
    assert.deepEqual(acts(bar), ['all', 'clear', 'trash', 'rename', 'done']);
    assert.deepEqual(bar.querySelectorAll('[data-act] .sel-btn-label').map((l) => l.textContent), ['Select all', 'Clear', 'Trash', 'Rename', 'Done']);
  }
  const tile = t.tileFor('p.jpg');
  t.d.toggle('a b.txt');
  assert.equal(act(bars(t)[0], 'rename').getAttribute('aria-disabled'), 'true', 'a text file has no rule');
  assert.match(act(bars(t)[0], 'rename').title, /Nothing selected/);
  t.d.toggle('p.jpg');
  assert.equal(act(bars(t)[0], 'rename').getAttribute('aria-disabled'), 'false');
  assert.equal(act(bars(t)[0], 'rename').title, 'Rename 1 item to what their own details say');
  click(act(bars(t)[0], 'rename'));
  await t.pg.settle();
  assert.deepEqual(t.sel(), ['2024-05-01_18-45-10.jpg', 'a b.txt'], 'the item keeps its place in the selection');
  assert.equal(countOf(bars(t)[0]), '2 selected', 'and the count is still right');
  assert.ok(tile.classList.contains('selected'), 'the tile shows it under the new name');
  assert.equal(t.writes.length, 1);
  assert.deepEqual(t.writes[0], { op: 'rename', paths: ['p.jpg'] });
});

test("the bar's New folder makes it at once, and the selection goes with the items", async () => {
  const folder = 'Trip 2024';
  const t = setup({
    write: { ops: { delete: true, mkdir: true, renameOn: true }, readOnly: false },
    server: (url, init) => {
      const b = JSON.parse(init.body);
      return {
        status: 200,
        body: {
          results: ['a b.txt', 'd.txt'].map((p) => ({ path: p, ok: true, to: folder + '/' + p })),
          folder: { name: folder, entry: [2, encodeURIComponent(folder), folder, 'folder', 0, '2024-06-01'] },
        },
      };
    },
  });
  t.d.enterMode();
  for (const bar of bars(t)) {
    assert.deepEqual(acts(bar), ['all', 'clear', 'trash', 'mkdir', 'done']);
    assert.deepEqual(bar.querySelectorAll('[data-act] .sel-btn-label').map((l) => l.textContent), ['Select all', 'Clear', 'Trash', 'New folder', 'Done']);
  }
  assert.equal(act(bars(t)[0], 'mkdir').querySelector('use').getAttribute('href'), '#ui-mkdir', 'the folder and its plus');
  assert.equal(act(bars(t)[0], 'mkdir').getAttribute('aria-disabled'), 'true', 'nothing selected');
  t.d.toggle('a b.txt');
  t.d.toggle('d.txt');
  assert.equal(act(bars(t)[0], 'mkdir').getAttribute('aria-disabled'), 'false');
  assert.equal(act(bars(t)[0], 'mkdir').title, 'Move 2 items into a new folder');
  click(act(bars(t)[0], 'mkdir'));
  await t.pg.settle();
  assert.equal(t.writes.length, 1, 'the folder, asked for once: nothing to confirm first');
  assert.deepEqual(t.writes[0], { op: 'mkdir', paths: ['a b.txt', 'd.txt'] });
  assert.ok(!t.doc.querySelector('.mkdir-sheet'), 'and no sheet over the page');
  assert.deepEqual(t.sel(), [], "what's gone isn't selected");
  assert.equal(countOf(bars(t)[0]), '0 selected');
  assert.match(t.toastText(), /Moved 2 items into Trip 2024/);
  const row = t.rowOf(folder);
  assert.ok(row, "its row joins the list under the server's name");
  const field = row.querySelector('.name-edit');
  assert.ok(field, 'and its name waits in the row, to be typed again');
  assert.equal(field.value, folder);
});

test("typing a new folder's name in select mode is typing, not the mode", async () => {
  const folder = 'Trip 2024';
  const t = setup({
    write: { ops: { delete: true, mkdir: true, renameOn: true }, readOnly: false },
    server: (url, init) => ({
      status: 200,
      body: {
        results: [{ path: 'a b.txt', ok: true, to: folder + '/a b.txt' }],
        folder: { name: folder, entry: [2, encodeURIComponent(folder), folder, 'folder', 0, '2024-06-01'] },
      },
    }),
  });
  t.d.enterMode();
  t.d.toggle('a b.txt');
  click(act(bars(t)[0], 'mkdir'));
  await t.pg.settle();
  const field = t.rowOf(folder).querySelector('.name-edit');
  assert.ok(field, 'the name is open for typing, in the row');
  // Space in the field puts a space, it doesn't pick the row out.
  field.fire('keydown', { key: ' ', cancelable: true });
  assert.deepEqual(t.sel(), [], 'the mode keeps its hands off the field');
  // Esc leaves the name as it was, and the mode with it.
  field.fire('keydown', { key: 'Escape', cancelable: true });
  assert.ok(t.d.inMode(), 'the mode is still up');
  assert.ok(!t.rowOf(folder).querySelector('.name-edit'), 'the field is done');
  assert.equal(t.rowOf(folder).querySelector('.name').textContent, folder, 'named as the server named it');
});
