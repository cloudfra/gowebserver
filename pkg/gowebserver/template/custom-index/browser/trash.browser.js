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
// server with -write.enabled and -write.delete.enabled, and taking it
// back: a right-click opens the item's menu, and its Trash queues the
// delete at once, with no question asked. The item falls out of its
// place and a tombstone with Undo takes it; Undo (or Ctrl+Z) brings it
// back, and once the undo window is over (-write.delete.undo, short
// here) the tombstone crumbles and the item is in the trash. On a touch
// screen a swipe right shows the item's actions in line, and a swipe
// left a photo's details. The trash is XDG_DATA_HOME's, a folder of the
// test's own. Inside an archive nothing can be trashed, and without the
// flags nothing of it is there.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { serve, open } = require('../../browser.js');

// The server's undo window, short so the tests needn't wait long; the
// page ends it a second early.
const UNDO = 5000;
const WRITE = ['-write.enabled', '-write.delete.enabled', '-write.delete.undo=' + UNDO / 1000 + 's'];
// Long enough for the window to be over, the page to ask what became
// of the delete and the tombstone to crumble.
const COMMITTED = UNDO + 3000;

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
      'undo.txt': 'comes back\n',
      'ctrl-z.txt': 'comes back too\n',
      'reload.txt': 'outlives a reload\n',
      'swipe.txt': 'swiped\n',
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
// What's in the trash now, its files and their info, by name.
const trashNow = () => ['files', 'info'].map((d) => {
  const dir = path.join(home, 'Trash', d);
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
});
const served = (name) => fs.existsSync(path.join(srv.dir, name));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The list's row for name, by the entry it shows.
const row = (p, name) => p.locator('#files-body .row').filter({ has: p.locator('.row-main', { hasText: name }) });
const rowCount = (p, name) => p.evaluate((name) => Array.from(document.querySelectorAll('#files-body .row'))
  .filter((r) => r._file && r._file.name === name).length, name);
const tiles = (p) => p.evaluate(() => Array.from(document.querySelectorAll('#media .tile')).map((t) => t._item.name));
const tile = (p, name) => p.locator('#media .tile').filter({ has: p.locator('.tomb-name', { hasText: name }) });

// Waits until the row (or tile, with tiles) of name has a tombstone,
// or (want false) has none and is itself again.
function tombed(p, name, want, sel) {
  return p.waitForFunction(([name, want, sel]) => Array.from(document.querySelectorAll(sel))
    .some((el) => {
      const it = el._file || el._item;
      return it && it.name === name && el.classList.contains('tombed') === want && !!el.querySelector('.tomb:not(.sinking)') === want;
    }), [name, want, sel || '#files-body .row'], { timeout: 2000 });
}

// Waits until the page has no row (or tile) of name.
function goneFrom(p, name, sel) {
  return p.waitForFunction(([name, sel]) => !Array.from(document.querySelectorAll(sel))
    .some((el) => (el._file || el._item || {}).name === name), [name, sel || '#files-body .row'], { timeout: COMMITTED });
}

// Right-clicks the row of name and picks Move to trash: no question
// follows, the row gets its tombstone.
async function trashRow(p, name) {
  await row(p, name).waitFor();
  await row(p, name).locator('.row-main').click({ button: 'right' });
  const item = p.locator('.item-menu:not(.closing) .item-menu-item').first();
  assert.equal(await item.textContent(), 'Move to trash');
  await item.click();
  await tombed(p, name, true);
  assert.equal(await p.locator('.trash-sheet').count(), 0, 'nothing asks');
}

// The tombstone of the row of name: its name struck through, and Undo.
async function checkTomb(p, name) {
  const tomb = row(p, name).locator('.tomb');
  assert.equal(await tomb.locator('.tomb-name').textContent(), name);
  assert.equal(await tomb.locator('.tomb-undo').textContent(), 'Undo');
  assert.equal(await tomb.locator('.tomb-undo').isDisabled(), false);
}

test('right-click a row, Move to trash: a tombstone, and after the window the trash', async () => {
  const p = b.page;
  await p.goto(srv.url);
  await trashRow(p, 'a b.txt');
  await checkTomb(p, 'a b.txt');
  assert.equal(await p.evaluate(() => document.activeElement.className), 'tomb-undo', 'Undo has the focus');
  assert.equal(await rowCount(p, 'a b.txt'), 1, 'the row keeps its place');
  assert.ok(served('a b.txt'), 'the file is still there while it can be undone');
  assert.ok(!trashed('a b.txt'));
  await goneFrom(p, 'a b.txt');
  assert.ok(trashed('a b.txt'), 'in the trash');
  assert.ok(!served('a b.txt'), 'and no longer served');
  assert.equal(await rowCount(p, 'keep.txt'), 1, 'the rest stays');
});

test('right-click a photo tile: a tombstone in its place, then the tile goes', async () => {
  const p = b.page;
  await p.goto(srv.url);
  await p.waitForSelector('#media .tile');
  assert.deepEqual(await tiles(p), ['photo-00000.png', 'photo-00001.png', 'photo-00002.png']);
  await inView(p, '#media .tile');
  await p.locator('#media .tile').first().click({ button: 'right' });
  await p.locator('.item-menu:not(.closing) .item-menu-item').first().click();
  await tombed(p, 'photo-00000.png', true, '#media .tile');
  assert.equal(await tile(p, 'photo-00000.png').count(), 1);
  assert.equal((await tiles(p)).length, 3, 'the grid keeps its layout');
  assert.ok(served('photo-00000.png'));
  await goneFrom(p, 'photo-00000.png', '#media .tile');
  assert.deepEqual(await tiles(p), ['photo-00001.png', 'photo-00002.png']);
  assert.ok(trashed('photo-00000.png'), 'in the trash');
  assert.ok(!served('photo-00000.png'));
});

// Scrolls the first element sel finds into view, and lets the scroll
// pass: a scroll closes an item's menu and its swipe.
async function inView(p, sel) {
  await p.locator(sel).first().scrollIntoViewIfNeeded();
  await p.waitForTimeout(200);
}

// Waits out what was the window of a delete undone, and checks it never
// happened: nothing came into the trash since before (trashNow, before
// the delete).
async function neverTrashed(p, name, before) {
  await sleep(UNDO + 500);
  assert.ok(served(name), name + ' never left');
  assert.ok(!trashed(name), name + ' is not in the trash');
  assert.deepEqual(trashNow(), before, 'nothing went to the trash');
  assert.equal(await rowCount(p, name), 1, 'its row stays');
  assert.equal(await row(p, name).locator('.tomb').count(), 0);
}

test('Undo: the row is back, and the file never left', async () => {
  const p = b.page;
  await p.goto(srv.url);
  const before = trashNow();
  await trashRow(p, 'undo.txt');
  await row(p, 'undo.txt').locator('.tomb-undo').click();
  await tombed(p, 'undo.txt', false);
  assert.equal(await p.evaluate(() => document.activeElement.closest(".row")._file.name), "undo.txt", "the row has the focus");
  await neverTrashed(p, 'undo.txt', before);
});

test('Ctrl+Z undoes the latest delete', async () => {
  const p = b.page;
  await p.goto(srv.url);
  const before = trashNow();
  await trashRow(p, 'ctrl-z.txt');
  await p.keyboard.press('Control+z');
  await tombed(p, 'ctrl-z.txt', false);
  await neverTrashed(p, 'ctrl-z.txt', before);
});

test('a page reloaded within the window shows the tombstone, and its Undo works', async () => {
  const p = b.page;
  await p.goto(srv.url);
  const before = trashNow();
  await trashRow(p, 'reload.txt');
  await p.reload();
  await tombed(p, 'reload.txt', true);
  await checkTomb(p, 'reload.txt');
  await row(p, 'reload.txt').locator('.tomb-undo').click();
  await tombed(p, 'reload.txt', false);
  await neverTrashed(p, 'reload.txt', before);
});

test('in a subfolder, reloaded within the window: its tombstone, and Undo', async () => {
  const p = b.page;
  await p.goto(srv.url + encodeURIComponent('Trip #1') + '/');
  const before = trashNow();
  await trashRow(p, 'notes.txt');
  await p.reload();
  await tombed(p, 'notes.txt', true);
  await checkTomb(p, 'notes.txt');
  await row(p, 'notes.txt').locator('.tomb-undo').click();
  await tombed(p, 'notes.txt', false);
  await sleep(UNDO + 500);
  assert.ok(served(path.join('Trip #1', 'notes.txt')), 'it never left');
  assert.ok(!trashed('notes.txt'));
  assert.deepEqual(trashNow(), before, 'nothing went to the trash');
  assert.equal(await row(p, 'notes.txt').locator('.tomb').count(), 0);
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
  assert.equal(await p.evaluate(() => document.querySelector('.toast.show').textContent),
    'Read-only: this folder is inside an archive');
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

// Opens the folder on a touch screen and swipes the element sel finds
// dx px sideways, from its middle. Then nothing has been opened or
// followed: no click reached the page, the URL stayed and no slideshow
// shows. Calls then(p) to look at what the swipe did.
async function swiped(t, sel, dx, then) {
  if (b.name !== 'chromium') return t.skip('only Chromium can be sent a real touch swipe');
  const ctx = await b.browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true });
  const p = await ctx.newPage();
  try {
    await p.goto(srv.url);
    await p.waitForSelector(sel);
    await inView(p, sel);
    await p.evaluate(() => {
      window.__clicks = 0;
      document.addEventListener('click', () => { window.__clicks++; }, true);
    });
    const url = p.url();
    const r = await p.$eval(sel, (el) => {
      const b = el.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    });
    await swipe(p, r.x, r.y, dx);
    await p.waitForTimeout(500);
    assert.equal(await p.evaluate(() => window.__clicks), 0, 'no click');
    assert.equal(p.url(), url, 'nothing followed');
    assert.equal(await p.locator('dialog#ss[open]').count(), 0, 'no slideshow');
    assert.equal(await p.locator('.item-menu').count(), 0, 'no menu');
    await then(p);
  } finally {
    await ctx.close();
  }
}

const swipeRow = '#files-body .row:has(.row-main[title="swipe.txt"]) .row-main';

test('on a touch screen, a swipe right on a row shows its actions in line, and Trash queues it', async (t) => {
  await swiped(t, swipeRow, 70, async (p) => {
    const panel = p.locator('#files-body .row .swipe-panel.swipe-actions:not(.closing)');
    assert.equal(await panel.count(), 1, 'the actions show');
    assert.equal(await panel.locator('.swipe-action').textContent(), 'Trash');
    assert.equal(await row(p, 'swipe.txt').locator('.swipe-panel').count(), 1, 'on the row swiped');
    const before = trashNow();
    await panel.locator('.swipe-action').tap();
    await tombed(p, 'swipe.txt', true);
    assert.equal(await p.locator('.swipe-panel:not(.closing)').count(), 0, 'and they close');
    await row(p, 'swipe.txt').locator('.tomb-undo').tap();
    await tombed(p, 'swipe.txt', false);
    await neverTrashed(p, 'swipe.txt', before);
  });
});

test('on a touch screen, a swipe left on a photo shows its details in line', async (t) => {
  await swiped(t, '#media .tile', -70, async (p) => {
    const panel = p.locator('#media .tile .swipe-panel.swipe-details:not(.closing)');
    assert.equal(await panel.count(), 1, 'the details show');
    await panel.locator('.swipe-lines li').first().waitFor();
    const lines = await panel.locator('.swipe-lines li').allTextContents();
    assert.ok(lines.includes('480p'), 'its frame: ' + JSON.stringify(lines));
  });
});

test('on a touch screen, a swipe left on a text file\'s row opens nothing', async (t) => {
  await swiped(t, swipeRow, -70, async (p) => {
    assert.equal(await p.locator('.swipe-panel').count(), 0, 'no panel');
    assert.equal(await row(p, 'swipe.txt').locator('.tomb').count(), 0);
  });
});

// After the subfolder's own test, which undoes a delete in it.
test('right-click a folder whose name needs escaping: the folder goes to the trash whole', async () => {
  const p = b.page;
  await p.goto(srv.url);
  await trashRow(p, 'Trip #1');
  await checkTomb(p, 'Trip #1');
  assert.ok(served('Trip #1'));
  await goneFrom(p, 'Trip #1');
  assert.ok(fs.statSync(path.join(home, 'Trash', 'files', 'Trip #1')).isDirectory(), 'the folder is in the trash');
  assert.ok(trashed(path.join('Trip #1', 'notes.txt')), 'with what was in it');
  assert.ok(!served('Trip #1'), 'and no longer served');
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
