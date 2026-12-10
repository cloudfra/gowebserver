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
  const sent = [];
  const pg = page('<p id="summary"></p><p id="no-match" hidden></p><input id="filter"><div id="files-body"></div><div id="media"></div><div id="elsewhere"></div>', {
    media: opts.media,
    globals: {
      GOWS: { sort: 'name', thumbs: false, videoThumbs: false, files: FILES, media: MEDIA, write: opts.write || { ops: { delete: true }, readOnly: false } },
      IntersectionObserver: class { observe() { } unobserve() { } },
      fetch: (url, init) => {
        sent.push({ url, init });
        if (opts.answer) return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(opts.answer) });
        const paths = JSON.parse(init.body).paths;
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ results: paths.map((p) => ({ path: p, ok: true })) }) });
      },
    },
  });
  const media = pg.document.getElementById('media');
  pg.grid = { relayout: () => { } };
  const d = load(pg, ['page-theme/hover-panel.js', 'custom-index/util.js', 'custom-index/data.js', 'custom-index/folders.js', 'custom-index/list.js',
    'custom-index/write.js', 'custom-index/select.js'],
  ['all', 'listEntries', 'applyFilter', 'fileList', 'openItemMenu', 'closeItemMenu', 'confirmTrash']);
  d.applyFilter('');
  const rowOf = (name) => d.fileList.rows().find((r) => r._file.name === name) || null;
  const doc = pg.document;
  return {
    pg, d, sent, rowOf, doc,
    tileFor: (name) => {
      const a = doc.createElement('a');
      a.className = 'tile';
      a._item = d.all.find((it) => it.name === name);
      a.rect = { top: 100, left: 40, width: 120, height: 90 };
      media.appendChild(a);
      return a;
    },
    menu: () => doc.querySelector('.item-menu:not(.closing)'),
    sheet: () => doc.querySelector('.trash-sheet:not(.closing)'),
    trashButton: () => doc.querySelector('.trash-sheet:not(.closing) .sheet-trash'),
    cancelButton: () => doc.querySelector('.trash-sheet:not(.closing) .sheet-cancel'),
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
  assert.equal(items.length, 1);
  assert.equal(items[0].textContent, 'Move to trash');
  assert.ok(items[0].querySelector('svg'), 'with a trash glyph');
  assert.equal(t.doc.activeElement, items[0], 'its item has the focus');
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

test('menu Move to trash asks, then trashes', async () => {
  const t = setup();
  const row = chooseTrash(t, 'Trip #1');
  assert.equal(t.menu(), null, 'the menu closes');
  const sheet = t.sheet();
  assert.ok(sheet, 'the sheet');
  assert.equal(sheet.querySelector('.sheet-text').textContent, 'Move Trip #1 to the trash?');
  assert.ok(sheet.querySelector('.sheet-icon .chip'), 'the item\'s icon');
  assert.equal(t.doc.activeElement, t.cancelButton(), 'Cancel has the focus');
  assert.equal(t.sent.length, 0, 'nothing sent yet');
  t.trashButton().click();
  await t.pg.settle();
  assert.deepEqual(t.paths(), [['Trip #1']]);
  assert.ok(row.classList.contains('trash-out'), 'and it flies');
});

test('double press sends one request', async () => {
  const t = setup();
  chooseTrash(t, 'Trip #1');
  const btn = t.trashButton();
  btn.click();
  assert.ok(btn.disabled, 'disabled after the first press');
  btn.click();
  await t.pg.settle();
  assert.equal(t.sent.length, 1);
});

test('Enter twice on Move to trash sends one request', async () => {
  const t = setup();
  chooseTrash(t, 'Trip #1');
  const btn = t.trashButton();
  btn.focus();
  const e = btn.fire('keydown', { key: 'Enter', cancelable: true });
  assert.ok(e.defaultPrevented);
  btn.fire('keydown', { key: 'Enter', cancelable: true });
  // The focus is back on the row by now: the second Enter mustn't open
  // what's on its way to the trash either.
  await t.pg.settle();
  const row = t.rowOf('Trip #1');
  assert.ok(row.contains(t.doc.activeElement));
  const again = t.doc.activeElement.fire('keydown', { key: 'Enter', cancelable: true });
  assert.ok(again.defaultPrevented, 'the row\'s link doesn\'t open');
  await t.pg.settle();
  assert.equal(t.sent.length, 1);
});

// trashItems failing (here on an answer it can't read) mustn't leave
// the item taken for one on its way to the trash.
test('when trashing fails, Enter on the row works again', async () => {
  const t = setup({ answer: { results: 'not a list' } });
  chooseTrash(t, 'a b.txt');
  t.trashButton().click();
  await t.pg.settle();
  assert.equal(t.sent.length, 1);
  const row = t.rowOf('a b.txt');
  assert.ok(row, 'the row stays');
  const e = row.querySelector('.name').fire('keydown', { key: 'Enter', cancelable: true });
  assert.ok(!e.defaultPrevented, 'Enter is the row\'s again');
});

test('Enter on the focused Cancel cancels', async () => {
  const t = setup();
  chooseTrash(t, 'Trip #1');
  t.cancelButton().fire('keydown', { key: 'Enter', cancelable: true });
  await t.pg.settle();
  assert.equal(t.sent.length, 0);
  assert.equal(t.sheet(), null);
});

test('Cancel and Escape do nothing', async () => {
  for (const how of ['cancel', 'escape', 'outside']) {
    const t = setup();
    const row = chooseTrash(t, 'Trip #1');
    if (how === 'cancel') t.cancelButton().click();
    else if (how === 'escape') t.doc.activeElement.fire('keydown', { key: 'Escape', cancelable: true });
    else t.doc.querySelector('.sheet-scrim').fire('click');
    await t.pg.settle();
    t.pg.tick(500);
    assert.equal(t.sent.length, 0, how + ': nothing sent');
    assert.equal(t.doc.querySelector('.trash-sheet'), null, how + ': the sheet is gone');
    assert.equal(t.doc.querySelector('.sheet-scrim'), null, how + ': and its scrim');
    assert.ok(row.contains(t.doc.activeElement), how + ': the focus is back on the row');
  }
});

test('confirmTrash resolves false on Cancel, true on Move to trash', async () => {
  const t = setup();
  const no = t.d.confirmTrash('a b.txt');
  t.cancelButton().click();
  assert.equal(await no, false);
  const yes = t.d.confirmTrash('a b.txt');
  t.trashButton().click();
  assert.equal(await yes, true);
  assert.equal(t.sent.length, 0, 'confirmTrash only asks');
});

test('the menu: Escape closes it and gives the focus back to the row', () => {
  const t = setup();
  const row = t.rowOf('a b.txt');
  row.querySelector('.row-main').focus();
  rightClick(row);
  const menu = t.menu();
  const item = menu.querySelector('[role=menuitem]');
  item.fire('keydown', { key: 'ArrowDown', cancelable: true });
  assert.equal(t.doc.activeElement, item, 'arrows go round its items');
  const e = item.fire('keydown', { key: 'Escape', cancelable: true });
  assert.ok(e.defaultPrevented);
  assert.equal(t.menu(), null);
  assert.equal(t.doc.activeElement, row.querySelector('.row-main'));
  t.pg.tick(500);
  assert.equal(t.doc.querySelector('.item-menu'), null, 'and it leaves the page');
});

test('the menu: Enter picks the item, a press elsewhere closes it', () => {
  const t = setup();
  rightClick(t.rowOf('a b.txt'));
  t.menu().querySelector('[role=menuitem]').fire('keydown', { key: 'Enter', cancelable: true });
  assert.ok(t.sheet(), 'Enter asks');
  assert.equal(t.sheet().querySelector('.sheet-text').textContent, 'Move a b.txt to the trash?');
  t.cancelButton().click();
  rightClick(t.rowOf('a b.txt'));
  t.doc.getElementById('elsewhere').fire('pointerdown');
  assert.equal(t.menu(), null);
});

test('swipe opens the menu', () => {
  const t = setup();
  const row = t.rowOf('Trip #1');
  row.rect = { top: 200, left: 0, width: 600, height: 48 };
  const swipe = (dx, dy) => {
    row.fire('pointerdown', { pointerType: 'touch', isPrimary: true, clientX: 100, clientY: 220 });
    row.fire('pointerup', { pointerType: 'touch', isPrimary: true, clientX: 100 + dx, clientY: 220 + dy });
  };
  swipe(30, 0);
  assert.equal(t.menu(), null, '30 px is not a swipe');
  swipe(60, 25);
  assert.equal(t.menu(), null, 'too far down: a scroll');
  swipe(-60, 5);
  const menu = t.menu();
  assert.ok(menu, '60 px sideways is');
  assert.equal(menu.style.top, '224px', 'at the row\'s end');
  const anim = (row.animations || []).find((a) => JSON.stringify(a.keyframes).includes('translateX(-24px)'));
  assert.ok(anim, 'the row slides aside the way it was swiped, and back');
});

test('swipe on a tile opens its menu', () => {
  const t = setup();
  const tile = t.tileFor('p.jpg');
  const swipe = (dx, dy) => {
    tile.fire('pointerdown', { pointerType: 'touch', isPrimary: true, clientX: 80, clientY: 140 });
    tile.fire('pointerup', { pointerType: 'touch', isPrimary: true, clientX: 80 + dx, clientY: 140 + dy });
  };
  swipe(30, 0);
  assert.equal(t.menu(), null, '30 px is not a swipe');
  swipe(60, 5);
  const menu = t.menu();
  assert.ok(menu, '60 px sideways is');
  assert.equal(menu.style.left, '160px', 'at the tile\'s end');
  assert.equal(menu.style.top, '145px');
  assert.ok((tile.animations || []).some((a) => JSON.stringify(a.keyframes).includes('translateX(24px)')), 'the tile slides aside and back');
  menu.querySelector('[role=menuitem]').click();
  assert.equal(t.sheet().querySelector('.sheet-text').textContent, 'Move p.jpg to the trash?');
});

test('a mouse drag is not a swipe', () => {
  const t = setup();
  const row = t.rowOf('Trip #1');
  row.fire('pointerdown', { pointerType: 'mouse', isPrimary: true, clientX: 100, clientY: 220 });
  row.fire('pointerup', { pointerType: 'mouse', isPrimary: true, clientX: 200, clientY: 220 });
  assert.equal(t.menu(), null);
});

test('Shift+F10 on a focused tile opens the menu', () => {
  const t = setup();
  const tile = t.tileFor('p.jpg');
  tile.focus();
  const e = tile.fire('keydown', { key: 'F10', shiftKey: true, cancelable: true });
  assert.ok(e.defaultPrevented);
  const menu = t.menu();
  assert.ok(menu);
  assert.equal(menu.style.left, '40px', 'at the tile\'s bottom left');
  assert.equal(menu.style.top, '190px');
  menu.querySelector('[role=menuitem]').click();
  assert.equal(t.sheet().querySelector('.sheet-text').textContent, 'Move p.jpg to the trash?');
  t.cancelButton().click();
  assert.equal(t.doc.activeElement, tile, 'back on the tile');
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
  assert.equal(t.menu(), null);
  assert.ok(row.classList.contains('shake'));
  assert.equal(t.toastText(), 'Read-only: this folder is inside a git repository');
});

test('with delete off the gestures do nothing', () => {
  const t = setup({ write: { ops: { delete: false }, readOnly: false } });
  const row = t.rowOf('Trip #1');
  const e = rightClick(row);
  assert.ok(!e.defaultPrevented);
  assert.equal(t.menu(), null);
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
  assert.equal(t.doc.querySelector('.item-menu'), null, 'and it goes at once');
  const row = t.rowOf('Trip #1');
  const sheet = t.sheet();
  assert.deepEqual(moves(sheet), [], 'the sheet appears in place');
  sheet.querySelectorAll('*').forEach((el) => assert.deepEqual(moves(el), [], 'no wiggle'));
  assert.deepEqual(moves(row), []);
  t.cancelButton().click();
  assert.equal(t.doc.querySelector('.trash-sheet'), null, 'and goes at once');
});

test('with motion, the menu pops, the sheet slides up and the icon wiggles', () => {
  const t = setup();
  rightClick(t.rowOf('Trip #1'));
  const menu = t.menu();
  const pop = (menu.animations || [])[0];
  assert.ok(pop, 'the menu pops');
  assert.equal(pop.options.duration, 180);
  assert.deepEqual(plain(pop.keyframes.map((k) => k.transform)), ['scale(0.6)', 'scale(1.04)', 'scale(1)']);
  menu.querySelector('[role=menuitem]').click();
  const sheet = t.sheet();
  assert.ok((sheet.animations || []).some((a) => JSON.stringify(a.keyframes).includes('translateY')), 'slides up');
  assert.ok((sheet.querySelector('.sheet-icon').animations || []).some((a) => JSON.stringify(a.keyframes).includes('rotate')), 'wiggles');
});
