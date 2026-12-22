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

// Selecting many items and moving them to the trash together, in a real
// browser against the real server with -write.enabled and
// -write.delete.enabled. A long press on an item (mouse or finger), or
// the toolbar's Select, enters the select mode: each item shows a
// checkbox and its details line (the server's ?details: a photo's frame,
// a video's frame, bitrate and length), the title bar holds the count,
// Select all, Clear, Trash and Done, and nothing opens: a click, a tap
// or Enter toggles the item. Trash queues the selection's deletes in one
// request; each item gets its tombstone, and the toast's Undo all brings
// them all back. The trash is XDG_DATA_HOME's, a folder of the test's
// own, and the undo window is short.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { serve, open } = require('../../browser.js');

const UNDO = 5000;
const WRITE = ['-write.enabled', '-write.delete.enabled', '-write.delete.undo=' + UNDO / 1000 + 's'];
// Long enough for the window to be over, the page to ask what became
// of the deletes and the tombstones to crumble.
const COMMITTED = UNDO + 3000;
const MEDIA = path.join(__dirname, '..', '..', '..', '..', '..', 'internal', 'gowebserver', 'testing', 'media');

let srv, b, home;

test.before(async () => {
  b = await open({ viewport: { width: 1280, height: 800 } });
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'gows-select-'));
  fs.mkdirSync(path.join(home, 'Trash'));
  const files = {
    'eiffel-tower.jpg': fs.readFileSync(path.join(MEDIA, 'eiffel-tower.jpg')),
    'night-walk.mp4': fs.readFileSync(path.join(MEDIA, 'night-walk.mp4')),
    'Album/inside.txt': 'inside\n',
  };
  for (const n of ['notes.txt', 'keep.txt', 'drag.txt', 'touch.txt', 'enter.txt',
    'log-a.txt', 'log-b.txt', 'log-c.txt',
    'batch-1.txt', 'batch-2.txt', 'batch-3.txt',
    'undo-1.txt', 'undo-2.txt', 'undo-3.txt',
    'tab-1.txt', 'tab-2.txt', 'tab-3.txt',
    'reload-1.txt', 'reload-2.txt', 'reload-3.txt']) files[n] = n + '\n';
  srv = await serve({ photos: 2, files, args: WRITE, env: { XDG_DATA_HOME: home } });
});

test.after(async () => {
  if (b) await b.close();
  if (srv) srv.close();
  if (home) fs.rmSync(home, { recursive: true, force: true });
});

const trashed = (name) => fs.existsSync(path.join(home, 'Trash', 'files', name));
const trashNow = () => ['files', 'info'].map((d) => {
  const dir = path.join(home, 'Trash', d);
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
});
const served = (name) => fs.existsSync(path.join(srv.dir, name));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const row = (p, name) => p.locator('#files-body .row').filter({ has: p.locator('.row-main', { hasText: name }) });
const rowMain = (p, name) => row(p, name).locator('.row-main');
// The bar's button act (all, clear, trash, done), on the bar shown.
const act = (p, a) => p.locator('.sel-bar [data-act="' + a + '"]').filter({ visible: true }).first();
const count = (p) => p.locator('.sel-bar .sel-count').filter({ visible: true }).first().textContent();
const selecting = (p) => p.evaluate(() => document.documentElement.classList.contains('selecting'));
// The names selected, as their checkboxes say, of the rows and tiles in
// the page.
const checked = (p) => p.evaluate(() => Array.from(document.querySelectorAll('#files-body .row, #media .tile'))
  .filter((el) => el._selCheck && el._selCheck.getAttribute('aria-checked') === 'true')
  .map((el) => (el._file || el._item).name).sort());
// Whether anything opened: the URL changed or a slideshow shows.
async function nothingOpened(p, url) {
  assert.equal(p.url(), url, 'nothing followed');
  assert.equal(await p.locator('dialog#ss[open]').count(), 0, 'no slideshow');
}

// A tile's element handle, by the item it shows.
async function tile(p, name) {
  await p.locator('#media').scrollIntoViewIfNeeded();
  await p.waitForFunction((name) => Array.from(document.querySelectorAll('#media .tile')).some((t) => t._item && t._item.name === name), name);
  return p.evaluateHandle((name) => Array.from(document.querySelectorAll('#media .tile')).find((t) => t._item.name === name), name);
}

async function center(loc) {
  await loc.scrollIntoViewIfNeeded();
  const r = await loc.boundingBox();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

// Holds the mouse on loc for ms, moving it to (to) first when given, and
// lets go.
async function mousePress(p, loc, ms, to) {
  const c = await center(loc);
  await p.mouse.move(c.x, c.y);
  await p.mouse.down();
  if (to) await p.mouse.move(to.x, to.y, { steps: 4 });
  await p.waitForTimeout(ms);
  await p.mouse.up();
}

// Opens the folder and enters the mode with a long press on name's row.
async function pressInto(p, name) {
  await p.goto(srv.url);
  await row(p, name).waitFor();
  const url = p.url();
  await mousePress(p, rowMain(p, name), 650);
  await p.waitForFunction(() => document.documentElement.classList.contains('selecting'));
  await nothingOpened(p, url);
}

function tombed(p, name, want) {
  return p.waitForFunction(([name, want]) => Array.from(document.querySelectorAll('#files-body .row'))
    .some((el) => el._file && el._file.name === name && el.classList.contains('tombed') === want && !!el.querySelector('.tomb:not(.sinking)') === want),
  [name, want], { timeout: 3000 });
}

function goneFrom(p, name) {
  return p.waitForFunction((name) => !Array.from(document.querySelectorAll('#files-body .row'))
    .some((el) => (el._file || {}).name === name), name, { timeout: COMMITTED });
}

// Selects names (a long press on the first, clicks on the rest) and
// trashes them from the bar: each gets its tombstone, and none has left
// yet.
async function trashThree(p, names) {
  await pressInto(p, names[0]);
  for (const n of names.slice(1)) await rowMain(p, n).click();
  assert.deepEqual(await checked(p), names.slice().sort());
  assert.equal(await count(p), names.length + ' selected');
  await act(p, 'trash').click();
  for (const n of names) await tombed(p, n, true);
  for (const n of names) assert.ok(served(n), n + ' is still there while it can be undone');
  await p.waitForFunction(() => document.querySelector('.toast.show .toast-act'));
  assert.equal(await p.locator('.toast.show .toast-text').textContent(), names.length + ' items moved to the trash');
}

// Waits out the window of deletes undone, and checks they never happened.
async function neverTrashed(p, names, before) {
  await sleep(UNDO + 500);
  for (const n of names) {
    assert.ok(served(n), n + ' never left');
    assert.ok(!trashed(n), n + ' is not in the trash');
    assert.equal(await row(p, n).locator('.tomb').count(), 0);
  }
  assert.deepEqual(trashNow(), before, 'nothing went to the trash');
}

test('a long press with the mouse enters the mode, the item selected; its click opens nothing', async () => {
  const p = b.page;
  await p.goto(srv.url);
  // Far enough down that the rows above it grow.
  await row(p, 'notes.txt').scrollIntoViewIfNeeded();
  const top = () => row(p, 'notes.txt').evaluate((el) => el.getBoundingClientRect().top);
  const before = await top();
  const url = p.url();
  await mousePress(p, rowMain(p, 'notes.txt'), 650);
  await p.waitForFunction(() => document.documentElement.classList.contains('selecting'));
  await nothingOpened(p, url);
  assert.ok(Math.abs(await top() - before) < 2, 'it stays under the pointer: ' + before + ' -> ' + await top());
  assert.deepEqual(await checked(p), ['notes.txt']);
  assert.equal(await count(p), '1 selected');
  assert.equal(await p.locator('#select').isVisible(), false, 'Select gives way to the bar');
});

test('a mouse long press dragged off the list does not enter the mode', async () => {
  const p = b.page;
  await p.goto(srv.url);
  await row(p, 'drag.txt').waitFor();
  const url = p.url();
  const body = await p.locator('#files-body').boundingBox();
  // Out of the list, well past the slop: up above it.
  await mousePress(p, rowMain(p, 'drag.txt'), 700, { x: body.x + 40, y: Math.max(2, body.y - 40) });
  assert.equal(await selecting(p), false);
  await nothingOpened(p, url);
});

test('a short click is still a click, and not a press', async () => {
  const p = b.page;
  await p.goto(srv.url);
  await row(p, 'keep.txt').waitFor();
  await mousePress(p, rowMain(p, 'keep.txt'), 100);
  await p.waitForURL(/keep\.txt\?view=rich$/);
  assert.equal(await selecting(p), false);
});

test('on a touch screen, a long press enters the mode and opens nothing', async (t) => {
  if (b.name !== 'chromium') return t.skip('only Chromium can be sent real touch input');
  const ctx = await b.browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true });
  const p = await ctx.newPage();
  try {
    await p.goto(srv.url);
    await row(p, 'touch.txt').waitFor();
    const url = p.url();
    const c = await center(rowMain(p, 'touch.txt'));
    const cdp = await ctx.newCDPSession(p);
    const at = [{ x: Math.round(c.x), y: Math.round(c.y), id: 1 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at });
    await p.waitForTimeout(700);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
    await p.waitForFunction(() => document.documentElement.classList.contains('selecting'));
    await p.waitForTimeout(500);
    assert.deepEqual(await checked(p), ['touch.txt']);
    assert.equal(await p.locator('.item-menu').count(), 0, 'no menu');
    await nothingOpened(p, url);
    // A tap toggles another.
    await rowMain(p, 'keep.txt').tap();
    assert.deepEqual(await checked(p), ['keep.txt', 'touch.txt']);
    await nothingOpened(p, url);
  } finally {
    await ctx.close();
  }
});

test('the details line shows a photo\'s and a video\'s real facts', async () => {
  const p = b.page;
  await p.goto(srv.url);
  await p.locator('#select').click();
  assert.equal(await selecting(p), true);
  // A text file's is its size.
  assert.equal(await row(p, 'notes.txt').locator('.sel-line').textContent(), '10B');
  await tile(p, 'night-walk.mp4');
  // The size first, from the listing; the rest once the facts come.
  const line = (name) => p.evaluate((name) => {
    const el = Array.from(document.querySelectorAll('#media .tile')).find((t) => t._item && t._item.name === name);
    return el && el._selLine ? el._selLine.textContent : null;
  }, name);
  const want = { 'eiffel-tower.jpg': '1200×800 · 30K', 'night-walk.mp4': '640×360 · 163Kb/s · 0:04 · 80K' };
  for (let i = 0; i < 50; i++) {
    if (await line('eiffel-tower.jpg') === want['eiffel-tower.jpg'] && await line('night-walk.mp4') === want['night-walk.mp4']) break;
    await p.waitForTimeout(100);
  }
  for (const [name, text] of Object.entries(want)) assert.equal(await line(name), text, name);
});

test('nothing opens in the mode: a click or Enter toggles the item', async () => {
  const p = b.page;
  await pressInto(p, 'enter.txt');
  const url = p.url();
  // A row's link, a folder's and a tile: clicked, each toggles.
  await rowMain(p, 'keep.txt').click();
  await rowMain(p, 'Album').click();
  await (await tile(p, 'eiffel-tower.jpg')).click();
  await p.waitForTimeout(300);
  await nothingOpened(p, url);
  assert.deepEqual(await checked(p), ['Album', 'eiffel-tower.jpg', 'enter.txt', 'keep.txt']);
  // Enter on a focused row and on a focused tile.
  await rowMain(p, 'keep.txt').focus();
  await p.keyboard.press('Enter');
  // The grid builds its tiles again as it comes back into view.
  await (await tile(p, 'eiffel-tower.jpg')).focus();
  await p.keyboard.press('Enter');
  await p.waitForTimeout(300);
  await nothingOpened(p, url);
  assert.deepEqual(await checked(p), ['Album', 'enter.txt']);
  // And Space.
  await rowMain(p, 'enter.txt').focus();
  await p.keyboard.press(' ');
  assert.deepEqual(await checked(p), ['Album']);
  await nothingOpened(p, url);
});

test('Shift+click selects the run from the item toggled last', async () => {
  const p = b.page;
  await pressInto(p, 'batch-1.txt');
  await rowMain(p, 'batch-3.txt').click({ modifiers: ['Shift'] });
  assert.deepEqual(await checked(p), ['batch-1.txt', 'batch-2.txt', 'batch-3.txt']);
  assert.equal(await count(p), '3 selected');
});

test('the bar in the toolbar has room for a long count and its buttons, from a tablet\'s width up', async () => {
  for (const width of [720, 960, 1000, 1024, 1100, 1280]) {
    const ctx = await b.browser.newContext({ viewport: { width, height: 600 } });
    const p = await ctx.newPage();
    try {
      await p.goto(srv.url);
      await row(p, 'notes.txt').waitFor();
      await p.locator('#select').click();
      await rowMain(p, 'keep.txt').click();
      // Scrolled: the title, and the bar, in the toolbar.
      await p.evaluate(() => scrollTo(0, 600));
      await p.waitForFunction(() => document.getElementById('toolbar').classList.contains('title-docked'));
      // A long count, as a Select all of a big folder tells it.
      await p.evaluate(() => document.dispatchEvent(new CustomEvent('gows-selection', { detail: { count: 12345 } })));
      await p.waitForTimeout(500);
      const bad = await p.evaluate(() => {
        const bar = document.querySelector('.toolbar > .sel-bar'), out = [];
        const count = bar.querySelector('.sel-count');
        if (count.textContent !== (12345).toLocaleString() + ' selected') out.push('the count says ' + count.textContent);
        if (count.scrollWidth > count.clientWidth + 1) out.push('the count is cut: ' + count.textContent);
        // Beside the filter (not covering the toolbar), Done ends before it.
        const filter = document.getElementById('filter'), done = bar.querySelector('[data-act="done"]');
        if (getComputedStyle(bar).position !== 'absolute' && done.getBoundingClientRect().right > filter.getBoundingClientRect().left) {
          out.push('Done overlaps the filter');
        }
        bar.querySelectorAll('[data-act]').forEach((btn) => {
          const r = btn.getBoundingClientRect();
          const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          if (!btn.contains(at)) out.push(btn.getAttribute('data-act') + ' is under ' + (at && (at.id || at.className)));
          if (r.right > innerWidth) out.push(btn.getAttribute('data-act') + ' is off the screen');
        });
        return out;
      });
      assert.deepEqual(bad, [], width + ' px');
    } finally {
      await ctx.close();
    }
  }
});

test('Select all with a filter selects what it shows', async () => {
  const p = b.page;
  await p.goto(srv.url);
  await row(p, 'notes.txt').waitFor();
  await p.fill('#filter', 'log-');
  await p.waitForFunction(() => document.querySelectorAll('#files-body .row').length === 3);
  await p.locator('#select').click();
  await act(p, 'all').click();
  assert.equal(await count(p), '3 selected');
  assert.deepEqual(await checked(p), ['log-a.txt', 'log-b.txt', 'log-c.txt']);
  await act(p, 'clear').click();
  assert.equal(await count(p), '0 selected');
  assert.deepEqual(await checked(p), []);
});

test('Done leaves the mode, and the rows are their usual height again', async () => {
  const p = b.page;
  await p.goto(srv.url);
  await row(p, 'keep.txt').waitFor();
  const h = () => row(p, 'keep.txt').evaluate((el) => el.getBoundingClientRect().height);
  const usual = await h();
  await p.locator('#select').click();
  await p.waitForFunction((usual) => {
    const r = Array.from(document.querySelectorAll('#files-body .row')).find((el) => el._file.name === 'keep.txt');
    return r.getBoundingClientRect().height > usual;
  }, usual);
  await rowMain(p, 'keep.txt').click();
  await act(p, 'done').click();
  await p.waitForFunction(() => !document.documentElement.classList.contains('selecting'));
  await p.waitForTimeout(400);
  assert.equal(await h(), usual);
  assert.equal(await p.locator('.sel-check').count(), 0, 'the checkboxes are gone');
  assert.equal(await p.locator('#select').isVisible(), true);
  // Out of the mode, a click opens again.
  await rowMain(p, 'keep.txt').click();
  await p.waitForURL(/keep\.txt\?view=rich$/);
});

test('Trash of three: three tombstones, the files still there, then in the trash', async () => {
  const p = b.page;
  const names = ['batch-1.txt', 'batch-2.txt', 'batch-3.txt'];
  await trashThree(p, names);
  assert.equal(await selecting(p), true, 'the mode stays');
  assert.equal(await count(p), '0 selected');
  for (const n of names) await goneFrom(p, n);
  for (const n of names) {
    assert.ok(trashed(n), n + ' is in the trash');
    assert.ok(!served(n));
  }
  assert.ok(served('keep.txt'), 'the rest stays');
});

test('Undo all brings the three back, and the trash is as it was', async () => {
  const p = b.page;
  const names = ['undo-1.txt', 'undo-2.txt', 'undo-3.txt'];
  const before = trashNow();
  await trashThree(p, names);
  await p.locator('.toast.show .toast-act').click();
  for (const n of names) await tombed(p, n, false);
  // They come back unselected: the selection was what went.
  assert.deepEqual(await checked(p), []);
  assert.equal(await count(p), '0 selected');
  await neverTrashed(p, names, before);
});

test('Undo all is reached by Tab, and works', async () => {
  const p = b.page;
  const names = ['tab-1.txt', 'tab-2.txt', 'tab-3.txt'];
  const before = trashNow();
  await trashThree(p, names);
  let on = false;
  for (let i = 0; i < 120 && !on; i++) {
    await p.keyboard.press('Tab');
    on = await p.evaluate(() => !!document.activeElement && document.activeElement.classList.contains('toast-act'));
  }
  assert.ok(on, 'Tab reaches Undo all');
  await p.keyboard.press('Enter');
  for (const n of names) await tombed(p, n, false);
  await neverTrashed(p, names, before);
});

test('a page reloaded within the window keeps the three tombstones', async () => {
  const p = b.page;
  const names = ['reload-1.txt', 'reload-2.txt', 'reload-3.txt'];
  await trashThree(p, names);
  await p.reload();
  for (const n of names) await tombed(p, n, true);
  assert.equal(await selecting(p), false, 'a page loaded is out of the mode');
  for (const n of names) await goneFrom(p, n);
  for (const n of names) assert.ok(trashed(n), n + ' is in the trash');
});

test('without the flags there is no Select, and a long press opens as a click', async () => {
  const plain = await serve({ files: { 'a b.txt': 'a few words\n' } });
  try {
    const p = b.page;
    await p.goto(plain.url);
    await row(p, 'a b.txt').waitFor();
    assert.equal(await p.locator('#select').count(), 0);
    assert.equal(await p.locator('.sel-bar').count(), 0);
    await mousePress(p, rowMain(p, 'a b.txt'), 650);
    await p.waitForURL(/a%20b\.txt\?view=rich$/);
    assert.equal(await selecting(p), false);
  } finally {
    plain.close();
  }
});

test('writes on but no operation: no Select, a long press is a click, and ?details is never asked', async () => {
  const bare = await serve({ files: { 'a b.txt': 'a few words\n' }, args: ['-write.enabled'] });
  try {
    const p = b.page;
    const asked = [];
    const hear = (r) => { if (r.url().includes('?details')) asked.push(r.url()); };
    p.on('request', hear);
    await p.goto(bare.url);
    await row(p, 'a b.txt').waitFor();
    assert.equal(await p.locator('#select').count(), 0);
    assert.equal(await p.locator('.sel-bar').count(), 0);
    await mousePress(p, rowMain(p, 'a b.txt'), 650);
    await p.waitForURL(/a%20b\.txt\?view=rich$/);
    assert.equal(await selecting(p), false);
    p.off('request', hear);
    assert.deepEqual(asked, []);
  } finally {
    bare.close();
  }
});

test('nothing went wrong along the way', () => {
  assert.deepEqual(b.problems, []);
});
