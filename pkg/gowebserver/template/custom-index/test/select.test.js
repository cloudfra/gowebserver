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
  [0, 'a%20b.txt', 'a b.txt', 'text', 12, '2024-01-02'],
];
const MEDIA = [[1, 'v.mp4', 'v.mp4', 20, 200], [0, 'p.jpg', 'p.jpg', 10, 100]];
const REDUCE = '(prefers-reduced-motion: reduce)';

// A page showing FILES and MEDIA with write.js and select.js loaded, and
// hover-panel.js, whose panels the menu closes. opts.write is CFG.write,
// opts.answer the body of every answer to a write (else each name is ok).
// The grid is a stand-in; a test puts tiles in #media (tileFor).
function setup(opts) {
  opts = opts || {};
  const sent = [], infos = [];
  const pg = page('<p id="summary"></p><p id="no-match" hidden></p><input id="filter"><div id="files-body"></div><div id="media"></div><div id="elsewhere"></div>', {
    media: opts.media,
    globals: {
      GOWS: { sort: 'name', thumbs: false, videoThumbs: false, files: opts.files || FILES, media: MEDIA, write: opts.write || { ops: { delete: true }, readOnly: false } },
      IntersectionObserver: class { observe() { } unobserve() { } },
      fetch: (url, init) => {
        if (/\?info$/.test(url)) {
          infos.push(url);
          if (opts.info === undefined) return new Promise(() => { });
          if (opts.info instanceof Error) return Promise.reject(opts.info);
          return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(opts.info) });
        }
        sent.push({ url, init });
        if (opts.answer) return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(opts.answer) });
        const paths = JSON.parse(init.body).paths;
        const result = (p) => (opts.queued ? { path: p, ok: true, id: 'id:' + p, remaining: 15000 } : { path: p, ok: true });
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ results: paths.map(result) }) });
      },
    },
  });
  const media = pg.document.getElementById('media');
  pg.grid = { relayout: () => { } };
  const d = load(pg, ['page-theme/hover-panel.js', 'custom-index/util.js', 'custom-index/data.js', 'custom-index/pip.js', 'custom-index/folders.js', 'custom-index/list.js',
    'custom-index/write.js', 'custom-index/select.js', 'custom-index/details.js', 'custom-index/mode.js'],
  ['all', 'listEntries', 'applyFilter', 'fileList', 'openItemMenu', 'closeItemMenu', 'openSwipe', 'closeSwipe']);
  d.applyFilter('');
  const rowOf = (name) => d.fileList.rows().find((r) => r._file.name === name) || null;
  const doc = pg.document;
  return {
    pg, d, sent, infos, rowOf, doc,
    tileFor: (name) => {
      const a = doc.createElement('a');
      a.className = 'tile';
      a._item = d.all.find((it) => it.name === name);
      a.rect = { top: 100, left: 40, width: 120, height: 90 };
      media.appendChild(a);
      return a;
    },
    menu: () => doc.querySelector('.item-menu:not(.closing)'),
    // The open swipe panel in el, if any.
    panel: (el) => el.querySelector('.swipe-panel:not(.closing)'),
    toastText: () => (doc.querySelector('.toast') || { textContent: '' }).textContent,
    paths: () => plain(sent.map((s) => JSON.parse(s.init.body).paths)),
  };
}

// Right-clicks el where the pointer is.
const rightClick = (el, x, y) => el.fire('contextmenu', { clientX: x || 30, clientY: y || 40, cancelable: true });

// Opens the menu on a row and picks "Move to trash".
function chooseTrash(t, name) {
  const row = t.rowOf(name);
  rightClick(row.querySelector('.name'));
  t.menu().querySelector('[role=menuitem]').click();
  return row;
}

test('contextmenu on a row opens the menu', () => {
  const t = setup();
  const row = t.rowOf('Trip #1');
  const e = rightClick(row.querySelector('.name'), 30, 40);
  assert.ok(e.defaultPrevented, 'the browser\'s own menu is not shown');
  const menu = t.menu();
  assert.ok(menu, 'the menu');
  assert.equal(menu.getAttribute('role'), 'menu');
  assert.equal(menu.parentNode, t.doc.body);
  assert.equal(menu.style.left, '30px');
  assert.equal(menu.style.top, '40px');
  const items = menu.querySelectorAll('[role=menuitem]');
  assert.equal(items.length, 2);
  assert.equal(items[0].textContent, 'Move to trash');
  assert.ok(items[0].querySelector('svg'), 'with a trash glyph');
  assert.equal(items[1].textContent, 'Select', 'and Select (mode.js)');
  assert.ok(t.doc.activeElement === items[0], 'its item has the focus');
});

test('the menu stays in the window', () => {
  const t = setup();
  // The stand-in browser has no layout: a menu is as big as this.
  const create = t.doc.createElement.bind(t.doc);
  t.doc.createElement = (tag) => {
    const el = create(tag);
    if (tag === 'div') el.rect = { top: 0, left: 0, width: 180, height: 48 };
    return el;
  };
  rightClick(t.rowOf('Trip #1'), 1270, 790);
  const m = t.menu();
  assert.ok(parseFloat(m.style.left) + 180 <= 1280 - 8, 'inside on the right: ' + m.style.left);
  assert.ok(parseFloat(m.style.top) + 48 <= 800 - 8, 'inside at the bottom: ' + m.style.top);
  assert.ok(parseFloat(m.style.top) >= 8);
});

test('menu Move to trash trashes at once', async () => {
  const t = setup({ queued: true });
  const row = chooseTrash(t, 'Trip #1');
  assert.ok(t.menu() === null, 'the menu closes');
  assert.ok(t.doc.querySelector('.trash-sheet') === null, 'nothing asks');
  assert.deepEqual(t.paths(), [['Trip #1']], 'sent from the tap itself');
  await t.pg.settle();
  assert.ok(row.querySelector('.tomb'), 'and its tombstone is up');
  assert.ok(t.doc.activeElement === row.querySelector('.tomb-undo'));
});

test('a tombstone has no menu', async () => {
  const t = setup({ queued: true });
  chooseTrash(t, 'Trip #1');
  await t.pg.settle();
  const e = rightClick(t.rowOf('Trip #1').querySelector('.tomb'));
  assert.ok(t.menu() === null);
  assert.ok(e.defaultPrevented, 'nor the browser\'s');
});

test('the menu: Escape closes it and gives the focus back to the row', () => {
  const t = setup();
  const row = t.rowOf('a b.txt');
  row.querySelector('.row-main').focus();
  rightClick(row);
  const menu = t.menu();
  const [item, second] = menu.querySelectorAll('[role=menuitem]');
  item.fire('keydown', { key: 'ArrowDown', cancelable: true });
  assert.ok(t.doc.activeElement === second, 'arrows go down its items');
  second.fire('keydown', { key: 'ArrowDown', cancelable: true });
  assert.ok(t.doc.activeElement === item, 'and round');
  const e = item.fire('keydown', { key: 'Escape', cancelable: true });
  assert.ok(e.defaultPrevented);
  assert.ok(t.menu() === null);
  assert.ok(t.doc.activeElement === row.querySelector('.row-main'));
  t.pg.tick(500);
  assert.ok(t.doc.querySelector('.item-menu') === null, 'and it leaves the page');
});

test('the menu: Enter picks the item, a press elsewhere closes it', () => {
  const t = setup();
  rightClick(t.rowOf('a b.txt'));
  t.menu().querySelector('[role=menuitem]').fire('keydown', { key: 'Enter', cancelable: true });
  assert.deepEqual(t.paths(), [['a b.txt']], 'Enter trashes');
  rightClick(t.rowOf('a b.txt'));
  t.doc.getElementById('elsewhere').fire('pointerdown');
  assert.ok(t.menu() === null);
});

// A finger down on el, moving (dx, dy) in a few steps and lifting, as a
// swipe; hold: it stays down. Returns the click the browser may send
// after it, as fire would.
function drag(el, dx, dy, opts) {
  opts = opts || {};
  const x = 100, y = 140;
  const at = (f) => ({ pointerType: opts.pointerType || 'touch', isPrimary: true, pointerId: 1, clientX: x + dx * f, clientY: y + dy * f });
  el.fire('pointerdown', at(0));
  for (let i = 1; i <= 4; i++) el.fire('pointermove', at(i / 4));
  if (!opts.hold) el.fire('pointerup', at(1));
}
// A finger tapping el: down, up and the click they end in. Returns the click.
function tap(el) {
  const at = { pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: 100, clientY: 140 };
  el.fire('pointerdown', at);
  el.fire('pointerup', at);
  return el.fire('click', { cancelable: true });
}
// How far el is slid along, as a CSS length ('' when it isn't).
const shift = (el) => el.style.getPropertyValue('--swipe-x');
const px = (el) => parseFloat(shift(el)) || 0;
// p.jpg's ?info: a photo's.
const PHOTO_INFO = {
  kind: 'image', width: 4032, height: 3024,
  groups: [{ title: 'Camera', fields: [{ label: 'Camera', value: 'Apple iPhone 15 Pro' }] }],
};
const lines = (panel) => panel.querySelectorAll('li').map((li) => li.textContent);

test('swipe right opens the actions in line, not the popover', () => {
  const t = setup();
  const row = t.rowOf('a b.txt');
  drag(row, 25, 0, { hold: true });
  assert.equal(px(row), 25, 'the row follows the finger');
  assert.ok(row.classList.contains('swipe-drag'), 'with no transition while it does');
  drag(row, 60, 5);
  assert.ok(t.menu() === null, 'no popover');
  const panel = t.panel(row);
  assert.ok(panel, 'the actions, in the row');
  assert.equal(panel.parentNode, row);
  assert.ok(panel.classList.contains('swipe-actions'));
  assert.ok(px(row) > 0, 'the row stays slid right: ' + shift(row));
  assert.ok(!row.classList.contains('swipe-drag'), 'and springs there');
  const buttons = panel.querySelectorAll('button');
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].textContent, 'Trash');
  assert.ok(buttons[0].querySelector('svg'), 'with the trash glyph');
});

test('Trash in the swipe actions queues the delete', async () => {
  const t = setup({ queued: true });
  const tile = t.tileFor('p.jpg');
  drag(tile, 60, 0);
  const e = tap(t.panel(tile).querySelector('button'));
  assert.ok(e.stopped, 'the tile itself is not clicked');
  assert.deepEqual(t.paths(), [['p.jpg']], 'sent from the tap itself');
  assert.ok(t.panel(tile) === null, 'the actions close');
  assert.equal(shift(tile), '', 'at once: the tile is back in its place');
  await t.pg.settle();
  assert.ok(tile.querySelector('.tomb'), 'and its tombstone is up');
});

test('swipe left on a photo fetches ?info once and shows the details', async () => {
  const t = setup({ info: PHOTO_INFO });
  const tile = t.tileFor('p.jpg');
  drag(tile, -60, 0, { hold: true });
  assert.deepEqual(t.infos, ['p.jpg?info'], 'asked as the swipe starts');
  assert.ok(px(tile) < 0, 'the tile follows the finger left');
  tile.fire('pointerup', { pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: 40, clientY: 140 });
  const panel = t.panel(tile);
  assert.ok(panel && panel.classList.contains('swipe-details'), 'the details, in the tile');
  assert.ok(panel.querySelector('.swipe-spin'), 'a spinner until they come');
  assert.equal(panel.getAttribute('aria-busy'), 'true');
  await t.pg.settle();
  assert.deepEqual(plain(lines(t.panel(tile))), ['4032×3024', '10B', 'Apple iPhone 15 Pro']);
  assert.ok(t.panel(tile).querySelector('.swipe-spin') === null);
  t.doc.body.fire('keydown', { key: 'Escape', cancelable: true });
  assert.ok(t.panel(tile) === null, 'Escape closes it');
  drag(tile, -60, 0);
  assert.deepEqual(t.infos, ['p.jpg?info'], 'kept: not asked again');
  assert.deepEqual(plain(lines(t.panel(tile))), ['4032×3024', '10B', 'Apple iPhone 15 Pro'], 'and shown at once');
});

test('the details of a photo that has none to give: its size', async () => {
  const t = setup({ info: new Error('offline') });
  const tile = t.tileFor('p.jpg');
  drag(tile, -60, 0);
  await t.pg.settle();
  assert.deepEqual(plain(lines(t.panel(tile))), ['10B']);
  assert.ok(t.panel(tile).querySelector('.swipe-spin') === null);
});

test('swipe left on a text file rubber-bands and fetches nothing', () => {
  const t = setup({ info: PHOTO_INFO });
  const row = t.rowOf('a b.txt');
  drag(row, -100, 0, { hold: true });
  assert.ok(px(row) < 0 && px(row) >= -12, 'a few px at most: ' + shift(row));
  row.fire('pointerup', { pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: 0, clientY: 140 });
  assert.ok(t.panel(row) === null);
  assert.equal(px(row), 0, 'and springs back');
  assert.deepEqual(t.infos, []);
  t.pg.tick(1000);
  assert.equal(shift(row), '', 'then lets go of the row');
});

test('opening one closes the other', () => {
  const t = setup({ info: PHOTO_INFO });
  const row = t.rowOf('a b.txt');
  const tile = t.tileFor('p.jpg');
  drag(row, 60, 0);
  assert.ok(t.panel(row));
  drag(tile, -60, 0);
  assert.ok(t.panel(row) === null, 'the row closes');
  assert.equal(px(row), 0);
  assert.ok(t.panel(tile), 'the tile opens');
  t.d.openSwipe(row, 'a b.txt', 'actions');
  assert.ok(t.panel(tile) === null, 'and the other way round');
  assert.ok(t.panel(row));
  t.d.closeSwipe();
  assert.ok(t.panel(row) === null);
});

test('a short swipe springs back', () => {
  const t = setup();
  const row = t.rowOf('a b.txt');
  drag(row, 30, 0);
  assert.ok(t.panel(row) === null, '30 px is not enough');
  assert.equal(px(row), 0);
  drag(row, 60, 25);
  assert.ok(t.panel(row) === null, 'too far down: a scroll');
  drag(row, 60, 0);
  assert.ok(t.panel(row));
  drag(row, -60, 0);
  assert.ok(t.panel(row) === null, 'a swipe back closes it');
  assert.equal(px(row), 0);
});

test('a tap elsewhere or scrolling closes it', () => {
  const t = setup();
  const row = t.rowOf('a b.txt');
  drag(row, 60, 0);
  t.doc.getElementById('elsewhere').fire('pointerdown', { pointerType: 'touch' });
  assert.ok(t.panel(row) === null, 'a tap elsewhere');
  drag(row, 60, 0);
  t.pg.scroll(10);
  assert.ok(t.panel(row) === null, 'scrolling');
});

test('a swipe never clicks', () => {
  const t = setup({ info: PHOTO_INFO });
  const tile = t.tileFor('p.jpg');
  drag(tile, -60, 0);
  let e = tile.fire('click', { cancelable: true });
  assert.ok(e.defaultPrevented && e.stopped, 'the click after a swipe that opened');
  t.d.closeSwipe();
  drag(tile, -20, 0);
  e = tile.fire('click', { cancelable: true });
  assert.ok(e.defaultPrevented && e.stopped, 'nor one that sprang back');
  t.pg.tick(1000);
  drag(tile, 60, 0);
  t.pg.tick(1000);
  e = tile.fire('click', { cancelable: true });
  assert.ok(e.defaultPrevented && e.stopped, 'a tap on the open item closes it, and doesn\'t open it');
  assert.ok(t.panel(tile) === null);
  e = tap(tile);
  assert.ok(!e.defaultPrevented && !e.stopped, 'a tap is a click');
});

test('read-only: swipe right shakes, swipe left shows details', async () => {
  const t = setup({ write: { ops: { delete: true }, readOnly: 'archive' }, info: PHOTO_INFO });
  const tile = t.tileFor('p.jpg');
  drag(tile, 60, 0);
  assert.ok(t.panel(tile) === null, 'no actions');
  assert.ok(t.menu() === null);
  assert.ok(tile.classList.contains('shake'));
  assert.equal(t.toastText(), 'Read-only: this folder is inside an archive');
  drag(tile, -60, 0);
  await t.pg.settle();
  assert.deepEqual(plain(lines(t.panel(tile))), ['4032×3024', '10B', 'Apple iPhone 15 Pro']);
});

test('a tombstone does not swipe', async () => {
  const t = setup({ queued: true });
  const row = chooseTrash(t, 'a b.txt');
  await t.pg.settle();
  drag(row, 60, 0);
  assert.ok(t.panel(row) === null);
  assert.equal(shift(row), '');
});

test('reduced motion: the item stays, the panel fades in over it', () => {
  const t = setup({ media: { [REDUCE]: true }, info: PHOTO_INFO });
  const tile = t.tileFor('p.jpg');
  drag(tile, -60, 0, { hold: true });
  assert.equal(shift(tile), '', 'the tile doesn\'t follow the finger');
  tile.fire('pointerup', { pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: 40, clientY: 140 });
  const panel = t.panel(tile);
  assert.ok(panel, 'the details');
  assert.ok(tile.classList.contains('swipe-still'), 'over the tile');
  assert.equal(shift(tile), '');
});

test('reduced motion: a tap on the details, which cover the item, closes them', async () => {
  const t = setup({ media: { [REDUCE]: true }, info: PHOTO_INFO });
  const tile = t.tileFor('p.jpg');
  drag(tile, -60, 0);
  await t.pg.settle();
  const panel = t.panel(tile);
  assert.ok(panel && tile.classList.contains('swipe-still'), 'the details, over the tile');
  let e = panel.fire('click', { cancelable: true });
  assert.ok(e.defaultPrevented && e.stopped, 'the click the swipe ends in is its own');
  assert.ok(t.panel(tile) === panel, 'and leaves them open');
  t.pg.tick(1000);
  e = tap(panel.querySelector('li'));
  assert.ok(e.defaultPrevented && e.stopped, 'a tap on them doesn\'t open the photo');
  assert.ok(t.panel(tile) === null, 'it closes them');
  // With motion the item slides aside: a tap on the details leaves them.
  const m = setup({ info: PHOTO_INFO });
  const mtile = m.tileFor('p.jpg');
  drag(mtile, -60, 0);
  await m.pg.settle();
  m.pg.tick(1000);
  tap(m.panel(mtile).querySelector('li'));
  assert.ok(m.panel(mtile) !== null, 'with motion they stay');
});

test('a mouse drag is not a swipe', () => {
  const t = setup();
  const row = t.rowOf('Trip #1');
  row.fire('pointerdown', { pointerType: 'mouse', isPrimary: true, clientX: 100, clientY: 220 });
  row.fire('pointerup', { pointerType: 'mouse', isPrimary: true, clientX: 200, clientY: 220 });
  assert.ok(t.menu() === null);
  assert.ok(t.panel(row) === null);
});

test('Shift+F10 on a focused tile opens the menu', async () => {
  const t = setup({ queued: true });
  const tile = t.tileFor('p.jpg');
  tile.focus();
  const e = tile.fire('keydown', { key: 'F10', shiftKey: true, cancelable: true });
  assert.ok(e.defaultPrevented);
  const menu = t.menu();
  assert.ok(menu);
  assert.equal(menu.style.left, '40px', 'at the tile\'s bottom left');
  assert.equal(menu.style.top, '190px');
  menu.querySelector('[role=menuitem]').click();
  assert.ok(t.doc.activeElement === tile, 'back on the tile');
  await t.pg.settle();
  assert.ok(t.doc.activeElement === tile.querySelector('.tomb-undo'), 'then on its Undo');
});

test('the ContextMenu key on a row opens its menu', () => {
  const t = setup();
  const row = t.rowOf('a b.txt');
  row.querySelector('.row-main').fire('keydown', { key: 'ContextMenu', cancelable: true });
  assert.ok(t.menu());
});

test('read-only shakes and toasts', () => {
  const t = setup({ write: { ops: { delete: true }, readOnly: 'git' } });
  const row = t.rowOf('Trip #1');
  const e = rightClick(row);
  assert.ok(!e.defaultPrevented, 'the browser\'s own menu shows');
  assert.ok(t.menu() === null);
  assert.ok(row.classList.contains('shake'));
  assert.equal(t.toastText(), 'Read-only: this folder is inside a git repository');
});

test('with delete off the gestures do nothing', () => {
  const t = setup({ write: { ops: { delete: false }, readOnly: false } });
  const row = t.rowOf('Trip #1');
  const e = rightClick(row);
  assert.ok(!e.defaultPrevented);
  assert.ok(t.menu() === null);
  assert.ok(!row.classList.contains('shake'));
  assert.equal(t.toastText(), '');
});

test('hover panels close', () => {
  const t = setup();
  // A panel opened from the keyboard (ArrowDown on its anchor), as a
  // strip bubble or a breadcrumb's panel is.
  const anchor = t.doc.getElementById('elsewhere');
  let open = false;
  t.pg.gowsHoverPanel.attach(t.doc.body, '#elsewhere', { focus: true, open: () => { open = true; }, close: () => { open = false; } });
  anchor.fire('keydown', { key: 'ArrowDown', cancelable: true });
  assert.ok(open, 'the panel is open');
  rightClick(t.rowOf('Trip #1'));
  assert.ok(!open, 'the menu closes it');
});

test('reduced motion', () => {
  const t = setup({ media: { [REDUCE]: true } });
  const moves = (el) => (el.animations || []).filter((a) => JSON.stringify(a.keyframes).includes('transform'));
  rightClick(t.rowOf('Trip #1'));
  const menuEl = t.menu();
  assert.ok(menuEl, 'the menu is open');
  assert.deepEqual(moves(menuEl), [], 'the menu doesn\'t pop');
  menuEl.querySelectorAll('*').forEach((el) => assert.deepEqual(moves(el), [], 'its items don\'t slide'));
  menuEl.querySelector('[role=menuitem]').click();
  assert.ok(t.doc.querySelector('.item-menu') === null, 'and it goes at once');
});

test('with motion, the menu pops', () => {
  const t = setup();
  rightClick(t.rowOf('Trip #1'));
  const menu = t.menu();
  const pop = (menu.animations || [])[0];
  assert.ok(pop, 'the menu pops');
  assert.equal(pop.options.duration, 180);
  assert.deepEqual(plain(pop.keyframes.map((k) => k.transform)), ['scale(0.6)', 'scale(1.04)', 'scale(1)']);
});

test('a swipe back on the open panel closes it, and doesn\'t press its button', () => {
  const t = setup({ media: { [REDUCE]: true } });
  const row = t.rowOf('a b.txt');
  drag(row, 60, 0);
  const button = t.panel(row).querySelector('button');
  drag(button, -60, 0);
  assert.ok(t.panel(row) === null, 'closed from on the panel (with reduced motion it covers the row)');
  drag(row, 60, 0);
  drag(t.panel(row).querySelector('button'), -20, 0);
  t.panel(row).querySelector('button').fire('click', { cancelable: true });
  assert.deepEqual(t.paths(), [], 'the click a swipe ends in doesn\'t trash');
  tap(t.panel(row).querySelector('button'));
  assert.deepEqual(t.paths(), [['a b.txt']], 'a tap does');
});

test('the menu offers Rename only where a rule covers the file', async () => {
  const files = FILES.concat([[0, 'IMG_0001.jpg', 'IMG_0001.jpg', 'image', 9, '2024-01-03']]);
  const t = setup({ write: { ops: { delete: true, rename: ['images'] }, readOnly: false }, files });
  const labels = (name) => {
    rightClick(t.rowOf(name).querySelector('.name'));
    const out = t.menu().querySelectorAll('[role=menuitem]').map((i) => i.textContent);
    t.d.closeItemMenu();
    return out;
  };
  assert.deepEqual(labels('IMG_0001.jpg'), ['Move to trash', 'Rename', 'Select']);
  assert.deepEqual(labels('a b.txt'), ['Move to trash', 'Select'], 'no rule names a text file');
  assert.deepEqual(labels('Trip #1'), ['Move to trash', 'Select'], 'nor a folder');
  rightClick(t.rowOf('IMG_0001.jpg').querySelector('.name'));
  const item = t.menu().querySelectorAll('[role=menuitem]')[1];
  assert.equal(item.querySelector('use').getAttribute('href'), '#ui-rename', 'the pencil');
  assert.ok(item.classList.contains('ren'), 'wearing the accent, not the danger (write.css)');
  item.click();
  assert.ok(t.menu() === null, 'the menu closes');
  await t.pg.settle();
  assert.deepEqual(t.paths(), [['IMG_0001.jpg']]);
});

test('a folder gets a Rename of its own when renaming is on, and it opens in the row', () => {
  const files = FILES.concat([[0, 'IMG_0001.jpg', 'IMG_0001.jpg', 'image', 9, '2024-01-03']]);
  const t = setup({ write: { ops: { delete: true, renameOn: true }, readOnly: false }, files });
  rightClick(t.rowOf('Trip #1').querySelector('.name'));
  const item = t.menu().querySelectorAll('[role=menuitem]')[1];
  assert.equal(item.textContent, 'Rename');
  item.click();
  const field = t.rowOf('Trip #1').querySelector('.name-edit');
  assert.ok(field, 'the field stands in the folder\'s row');
  assert.equal(field.value, 'Trip #1');
  assert.equal(t.rowOf('IMG_0001.jpg').querySelector('.name-edit'), null, 'and only there');
});

test('the Rename a swipe offers wears the accent too', () => {
  const files = FILES.concat([[0, 'IMG_0001.jpg', 'IMG_0001.jpg', 'image', 9, '2024-01-03']]);
  const t = setup({ write: { ops: { delete: true, rename: ['images'] }, readOnly: false }, files });
  const row = t.rowOf('IMG_0001.jpg');
  drag(row, 60, 0);
  const ren = t.panel(row).querySelectorAll('button').find((b) => b.textContent === 'Rename');
  assert.ok(ren.classList.contains('ren'), 'as in the menu (select.js)');
});
