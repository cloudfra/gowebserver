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

// Moving an item to the trash, in a real browser against the real
// server with -write.enabled and -write.delete.enabled: a right-click
// (or a finger swiping sideways) opens the item's menu, its sheet asks,
// and the item leaves the page and lands in the trash. The trash is
// XDG_DATA_HOME's, a folder of the test's own. Inside an archive
// nothing can be trashed, and without the flags nothing of it is there.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { serve, open } = require('../../browser.js');

const WRITE = ['-write.enabled', '-write.delete.enabled'];

// A zip holding the files {name: content}, stored (not compressed).
function zip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content), n = Buffer.from(name), crc = zlib.crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x21, 12); // 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    centrals.push(central, n);
    offset += local.length + n.length + data.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centrals.length / 2, 8);
  end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat(locals.concat([cd, end]));
}

let srv, b, home;

test.before(async () => {
  b = await open({ viewport: { width: 1280, height: 800 } });
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'gows-trash-'));
  fs.mkdirSync(path.join(home, 'Trash'));
  srv = await serve({
    photos: 3,
    files: {
      'a b.txt': 'a few words\n',
      'keep.txt': 'stays\n',
      'Trip #1/notes.txt': 'inside\n',
      'x.zip': zip({ 'inside.txt': 'in the archive\n' }),
    },
    args: WRITE,
    env: { XDG_DATA_HOME: home },
  });
});

test.after(async () => {
  if (b) await b.close();
  if (srv) srv.close();
  if (home) fs.rmSync(home, { recursive: true, force: true });
});

const trashed = (name) => fs.existsSync(path.join(home, 'Trash', 'files', name));
const served = (name) => fs.existsSync(path.join(srv.dir, name));

// The list's row for name, by the entry it shows.
const row = (p, name) => p.locator('#files-body .row').filter({ has: p.locator('.row-main', { hasText: name }) });
const rowCount = (p, name) => p.evaluate((name) => Array.from(document.querySelectorAll('#files-body .row'))
  .filter((r) => r._file && r._file.name === name).length, name);
const tiles = (p) => p.evaluate(() => Array.from(document.querySelectorAll('#media .tile')).map((t) => t._item.name));
const toastText = (p) => p.evaluate(() => (document.querySelector('.toast.show') || { textContent: '' }).textContent);

// Picks "Move to trash" in the open menu, checks what the sheet asks
// and says yes.
async function trashFromMenu(p, name) {
  await p.locator('.item-menu:not(.closing) .item-menu-item').click();
  const sheet = p.locator('.trash-sheet:not(.closing)');
  await sheet.waitFor();
  assert.equal(await sheet.locator('.sheet-text').textContent(), 'Move ' + name + ' to the trash?');
  await sheet.locator('.sheet-trash').click();
}

test('right-click a row, Move to trash: the row goes and the file is in the trash', async () => {
  const p = b.page;
  await p.goto(srv.url);
  await row(p, 'a b.txt').waitFor();
  await row(p, 'a b.txt').locator('.row-main').click({ button: 'right' });
  await p.locator('.item-menu:not(.closing)').waitFor();
  await trashFromMenu(p, 'a b.txt');
  await p.waitForFunction(() => !Array.from(document.querySelectorAll('#files-body .row'))
    .some((r) => r._file && r._file.name === 'a b.txt'), null, { timeout: 1000 });
  assert.ok(trashed('a b.txt'), 'in the trash');
  assert.ok(!served('a b.txt'), 'and no longer served');
  assert.equal(await toastText(p), 'Moved a b.txt to the trash');
  assert.equal(await rowCount(p, 'keep.txt'), 1, 'the rest stays');
});

test('right-click a photo tile: the tile goes, one fewer in the grid', async () => {
  const p = b.page;
  await p.goto(srv.url);
  await p.waitForSelector('#media .tile');
  const before = await tiles(p);
  assert.deepEqual(before, ['photo-00000.png', 'photo-00001.png', 'photo-00002.png']);
  await p.locator('#media .tile').first().click({ button: 'right' });
  await p.locator('.item-menu:not(.closing)').waitFor();
  await trashFromMenu(p, 'photo-00000.png');
  await p.waitForFunction(() => !Array.from(document.querySelectorAll('#media .tile'))
    .some((t) => t._item.name === 'photo-00000.png'), null, { timeout: 1000 });
  assert.deepEqual(await tiles(p), ['photo-00001.png', 'photo-00002.png']);
  assert.ok(trashed('photo-00000.png'), 'in the trash');
  assert.ok(!served('photo-00000.png'));
  assert.equal(await toastText(p), 'Moved photo-00000.png to the trash');
});

test('inside an archive, a right-click shows the browser\'s menu and says why', async () => {
  const p = b.page;
  await p.goto(srv.url + 'x.zip.d/');
  await row(p, 'inside.txt').waitFor();
  assert.equal(await p.evaluate(() => window.GOWS.write.readOnly), 'archive');
  await p.evaluate(() => {
    window.__prevented = null;
    // Bubbling, so it hears the event after the page's own listeners.
    window.addEventListener('contextmenu', (e) => { window.__prevented = e.defaultPrevented; e.preventDefault(); });
  });
  await row(p, 'inside.txt').locator('.row-main').click({ button: 'right' });
  assert.equal(await p.evaluate(() => window.__prevented), false, 'the page leaves the browser\'s menu be');
  assert.equal(await p.locator('.item-menu').count(), 0, 'no menu of the page\'s');
  await p.waitForFunction(() => document.querySelector('.toast.show'));
  assert.equal(await toastText(p), 'Read-only: this folder is inside an archive');
});

// A finger on (x, y), moved dx px sideways in a few steps and lifted:
// real touch input, which only Chromium can be sent (CDP).
async function swipe(p, x, y, dx) {
  const cdp = await p.context().newCDPSession(p);
  const at = (x) => [{ x: Math.round(x), y: Math.round(y), id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(x) });
  for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(x + dx * i / 6) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

// Swipes the element sel finds sideways on a touch screen; the menu
// opens, and nothing is opened or followed: no click reaches the page,
// the URL stays and no slideshow shows.
async function swipeOpensMenu(t, sel) {
  if (b.name !== 'chromium') return t.skip('only Chromium can be sent a real touch swipe');
  const ctx = await b.browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true });
  const p = await ctx.newPage();
  try {
    await p.goto(srv.url);
    await p.waitForSelector(sel);
    await p.evaluate(() => {
      window.__clicks = 0;
      document.addEventListener('click', () => { window.__clicks++; }, true);
    });
    const url = p.url();
    const r = await p.$eval(sel, (el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left + b.width / 3, y: b.top + b.height / 2 };
    });
    await swipe(p, r.x, r.y, 70);
    await p.locator('.item-menu:not(.closing)').waitFor({ timeout: 1000 });
    await p.waitForTimeout(500);
    assert.equal(await p.evaluate(() => window.__clicks), 0, 'no click');
    assert.equal(p.url(), url, 'nothing followed');
    assert.equal(await p.locator('dialog#ss[open]').count(), 0, 'no slideshow');
    assert.equal(await p.locator('.item-menu:not(.closing)').count(), 1, 'the menu stays open');
  } finally {
    await ctx.close();
  }
}

test('on a touch screen, a sideways swipe on a row opens its menu and nothing else', async (t) => {
  await swipeOpensMenu(t, '#files-body .row:has(.row-main[href^="Trip"]) .row-main');
});

test('on a touch screen, a sideways swipe on a photo opens its menu and nothing else', async (t) => {
  await swipeOpensMenu(t, '#media .tile');
});

// After the swipe tests, which swipe this folder's row.
test('right-click a folder whose name needs escaping: the folder goes to the trash whole', async () => {
  const p = b.page;
  await p.goto(srv.url);
  await row(p, 'Trip #1').waitFor();
  await row(p, 'Trip #1').locator('.row-main').click({ button: 'right' });
  await p.locator('.item-menu:not(.closing)').waitFor();
  await trashFromMenu(p, 'Trip #1');
  await p.waitForFunction(() => !Array.from(document.querySelectorAll('#files-body .row'))
    .some((r) => r._file && r._file.name === 'Trip #1'), null, { timeout: 1000 });
  assert.ok(fs.statSync(path.join(home, 'Trash', 'files', 'Trip #1')).isDirectory(), 'the folder is in the trash');
  assert.ok(trashed(path.join('Trip #1', 'notes.txt')), 'with what was in it');
  assert.ok(!served('Trip #1'), 'and no longer served');
  assert.equal(await toastText(p), 'Moved Trip #1 to the trash');
  assert.equal(await rowCount(p, 'keep.txt'), 1, 'the rest stays');
});

test('without the flags, a right-click is the browser\'s and there is no write', async () => {
  const plain = await serve({ files: { 'a b.txt': 'a few words\n' } });
  try {
    const p = b.page;
    await p.goto(plain.url);
    await row(p, 'a b.txt').waitFor();
    assert.equal(await p.evaluate(() => typeof window.GOWS.write), 'undefined');
    await row(p, 'a b.txt').locator('.row-main').click({ button: 'right' });
    await p.waitForTimeout(300);
    assert.equal(await p.locator('.item-menu').count(), 0);
    assert.ok(fs.existsSync(path.join(plain.dir, 'a b.txt')));
  } finally {
    plain.close();
  }
});

test('nothing went wrong along the way', () => {
  assert.deepEqual(b.problems, []);
});
