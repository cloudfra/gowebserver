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
const { serve, open } = require('../../browser.js');

const PHOTOS = 300;
let srv, b;

test.before(async () => {
  srv = await serve({
    photos: PHOTOS,
    files: { 'notes.txt': 'hello\n', 'docs/readme.md': '# readme\n', 'zz-broken.jpg': 'this is not a picture' },
  });
  b = await open();
  // Notes each frame in which tiles were shown, and how many.
  await b.page.addInitScript(() => {
    window.shownPerFrame = [];
    let pending = 0;
    new MutationObserver((records) => {
      for (const r of records) {
        if (r.target.classList && r.target.classList.contains('tile') && r.target.classList.contains('ready') && !/\bready\b/.test(r.oldValue || '')) {
          if (!pending) requestAnimationFrame(() => { window.shownPerFrame.push(pending); pending = 0; });
          pending++;
        }
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
  });
  await b.page.goto(srv.url);
});

test.after(async () => {
  if (b) await b.close();
  if (srv) srv.close();
});

const count = (sel) => b.page.locator(sel).count();
// Every tile on screen has its picture.
const settled = () => b.page.waitForFunction(() => {
  const tiles = Array.from(document.querySelectorAll('.tile')).filter((t) => {
    const r = t.getBoundingClientRect();
    return r.bottom > 0 && r.top < innerHeight;
  });
  return tiles.length > 0 && tiles.every((t) => t.classList.contains('ready') || t.classList.contains('err'));
});

test('the folder is listed and counted', async () => {
  assert.equal(await b.page.locator('#summary').textContent(), '1 folder, 1 file, ' + (PHOTOS + 1) + ' photos');
  assert.equal(await count('.row'), 2);
});

test('the tiles on screen get their thumbnails, a batch at a time', async () => {
  await settled();
  const frames = await b.page.evaluate(() => window.shownPerFrame);
  const shown = frames.reduce((a, n) => a + n, 0);
  assert.ok(frames.length > 1, 'more than one batch: ' + frames);
  assert.ok(Math.max(...frames) > 1, 'tiles are shown together: ' + frames);
  // Batches of four over HTTP/1.1; two can land in one frame.
  assert.ok(frames.length <= Math.ceil(shown / 2), 'and not one by one: ' + frames);
});

test('thumbnails are the size of the tiles, not the files', async () => {
  const src = await b.page.locator('.tile.ready img').first().getAttribute('src');
  assert.match(src, /^photo-00000\.png\?width=\d+&height=\d+&fit=outside$/);
  const w = await b.page.locator('.tile.ready img').first().evaluate((img) => img.naturalWidth);
  assert.ok(w < 640, 'the server resized it: ' + w);
});

test('only the rows near the window are in the page', async () => {
  const mounted = await count('.tile');
  assert.ok(mounted > 0 && mounted < PHOTOS, mounted + ' of ' + PHOTOS + ' tiles mounted');
  await b.page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await b.page.waitForSelector('.tile[aria-label="photo-00299.png"]');
  assert.equal(await count('.tile[aria-label="photo-00000.png"]'), 0, 'the first rows are gone');
  await settled();
});

test('a picture that can\'t be shown gets the placeholder', async () => {
  const broken = b.page.locator('.tile[aria-label="zz-broken.jpg"]');
  await broken.waitFor();
  await b.page.waitForFunction(() => document.querySelector('.tile[aria-label="zz-broken.jpg"]').classList.contains('err'));
  assert.notEqual(await broken.evaluate((t) => getComputedStyle(t, '::before').content), 'none');
});

test('the filter narrows the list and the grid', async () => {
  await b.page.evaluate(() => scrollTo(0, 0));
  await b.page.fill('#filter', 'photo-0001');
  await b.page.waitForFunction(() => document.querySelectorAll('.tile').length === 10);
  assert.equal(await b.page.locator('#summary').textContent(), '10 photos');
  await b.page.fill('#filter', '');
  await b.page.waitForFunction((n) => document.getElementById('summary').textContent.indexOf(n + ' photos') >= 0, PHOTOS + 1);
});

test('the slideshow opens on a tile and holds three slides however far it goes', async () => {
  await settled();
  await b.page.locator('.tile[aria-label="photo-00002.png"]').click();
  await b.page.waitForSelector('dialog#ss[open]');
  assert.equal(await b.page.locator('#ss-name').textContent(), 'photo-00002.png');
  for (let i = 0; i < 12; i++) await b.page.keyboard.press('ArrowRight');
  assert.equal(await b.page.locator('#ss-name').textContent(), 'photo-00014.png');
  assert.equal(await count('#ss-stage > *'), 3);
  assert.ok(await count('#ss-strip > button') <= 25);
  await b.page.keyboard.press('Escape');
  await b.page.waitForSelector('dialog#ss[open]', { state: 'detached' }).catch(() => b.page.waitForFunction(() => !document.getElementById('ss').open));
  assert.equal(await count('#ss-stage > *'), 0);
});

test('the filmstrip stays when the other controls fade, except in full screen', async () => {
  await settled();
  await b.page.locator('.tile[aria-label="photo-00003.png"]').click();
  await b.page.waitForSelector('dialog#ss[open]');
  await b.page.waitForFunction(() => document.querySelectorAll('#ss-strip > button').length > 1);
  const opacity = (sel) => b.page.evaluate((s) => getComputedStyle(document.querySelector(s)).opacity, sel);
  const settle = () => b.page.waitForTimeout(600); // past the fade
  // As after a few seconds without a mouse moving, or a swipe on a
  // touch screen.
  await b.page.evaluate(() => document.getElementById('ss').classList.add('chrome-off'));
  await settle();
  assert.equal(await opacity('.ss-top'), '0', 'the other controls fade');
  assert.equal(await opacity('.ss-bottom'), '1', 'the filmstrip stays');
  // In full screen it keeps out of the way until asked for.
  await b.page.evaluate(() => document.getElementById('ss').classList.add('is-fs'));
  await settle();
  assert.equal(await opacity('.ss-bottom'), '0');
  await b.page.evaluate(() => document.getElementById('ss').classList.add('strip-on'));
  await settle();
  assert.equal(await opacity('.ss-bottom'), '1', 'near the bottom edge it shows');
  await b.page.evaluate(() => document.getElementById('ss').classList.remove('is-fs', 'strip-on', 'chrome-off'));
  await b.page.keyboard.press('Escape');
  await b.page.waitForFunction(() => !document.getElementById('ss').open);
});

test('the theme button switches between light and dark, keeping only a choice against the system', async () => {
  // The browser's system theme is light.
  const theme = () => b.page.evaluate(() => document.documentElement.dataset.theme);
  const kept = () => b.page.evaluate(() => localStorage.getItem('gows-theme'));
  const bg = () => b.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
  // The switch is made inside a view transition, a moment after the click.
  const click = async (want) => {
    await b.page.click('#theme');
    await b.page.waitForFunction((w) => (document.documentElement.dataset.theme || null) === w, want);
    await b.page.waitForFunction(() => !document.documentElement.classList.contains('theme-wipe'));
  };
  const light = await bg();
  await click('dark');
  assert.equal(await kept(), 'dark');
  await b.page.reload();
  assert.equal(await theme(), 'dark', 'before the page draws');
  assert.notEqual(await bg(), light);
  await click(null);
  assert.equal(await theme(), undefined, 'light is the system\'s: following it again');
  assert.equal(await kept(), null);
  assert.equal(await bg(), light);
  // A dark system: the kept dark is the system's now, so it's let go.
  await click('dark');
  await b.page.emulateMedia({ colorScheme: 'dark' });
  await b.page.waitForFunction(() => document.documentElement.dataset.theme === undefined && localStorage.getItem('gows-theme') === null);
  assert.equal(await b.page.getAttribute('#theme', 'aria-label'), 'Switch to light theme');
  await b.page.emulateMedia({ colorScheme: 'light' });
  assert.equal(await theme(), undefined, 'following the system back to light');
});

test('switching the theme reveals it through a circle growing from the button', async (t) => {
  if (!(await b.page.evaluate(() => !!document.startViewTransition))) return t.skip('no view transitions in this browser');
  await b.page.click('#theme');
  const anim = await b.page.waitForFunction(() => {
    const a = document.getAnimations().find((x) => x.effect && x.effect.pseudoElement === '::view-transition-new(root)');
    return a && a.effect.getKeyframes().map((k) => k.clipPath);
  });
  const frames = await anim.jsonValue();
  const box = await b.page.locator('#theme').boundingBox();
  const at = 'at ' + Math.round(box.x + box.width / 2) + 'px ' + Math.round(box.y + box.height / 2) + 'px';
  assert.match(frames[0], new RegExp('^circle\\(0px ' + at + '\\)$'), frames[0]);
  assert.match(frames[1], new RegExp('^circle\\(\\d+px ' + at + '\\)$'), frames[1]);
  await b.page.waitForFunction(() => !document.documentElement.classList.contains('theme-wipe'));
  await b.page.click('#theme');
  await b.page.waitForFunction(() => !document.documentElement.classList.contains('theme-wipe'));
});

test('nothing went wrong along the way', () => {
  // The broken picture is the one thing meant to fail.
  assert.deepEqual(b.problems.filter((p) => p.indexOf('zz-broken.jpg') < 0), []);
});
