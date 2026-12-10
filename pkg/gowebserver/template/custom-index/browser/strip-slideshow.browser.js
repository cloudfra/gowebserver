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

// A folder row's slideshow over its strip (folders.js), opened by resting
// the pointer on the row.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, open, png } = require('../../browser.js');

let srv, b;

test.before(async () => {
  const files = { 'Solo/only.png': png(64, 64, 200, 40, 40) };
  for (let i = 0; i < 3; i++) files['Few/f' + i + '.png'] = png(96, 96, 40 + i * 70, 120, 200 - i * 60);
  for (let i = 0; i < 14; i++) files['Trip/p' + String(i).padStart(2, '0') + '.png'] = png(96, 96, i * 47, i * 83, i * 29);
  srv = await serve({ files });
  b = await open();
  await b.page.goto(srv.url);
  await b.page.waitForFunction(() => document.querySelectorAll('.row.has-strip').length === 3);
});

test.after(async () => {
  if (b) await b.close();
  if (srv) srv.close();
});

const row = (name) => b.page.locator('.row', { has: b.page.locator('.name', { hasText: name }) });
const shift = () => row('Trip').locator('.strip-track').evaluate((el) => getComputedStyle(el).transform);

test('resting on a folder plays its photos over its strip, in the strip\'s box', async () => {
  const strip = await row('Trip').locator('.row-strip').boundingBox();
  const height = (await row('Trip').boundingBox()).height;
  await row('Trip').locator('.name').hover();
  await b.page.waitForSelector('.strip-show.hp-open');
  const panel = await row('Trip').locator('.strip-show').boundingBox();
  for (const k of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(panel[k] - strip[k]) < 1, k + ': ' + panel[k] + ' vs ' + strip[k]);
  assert.equal((await row('Trip').boundingBox()).height, height, 'the row keeps its height');
  assert.equal(await row('Trip').locator('.strip-show button, .strip-show a').count(), 0, 'no controls');
  const first = await shift();
  await b.page.waitForFunction((was) => getComputedStyle(document.querySelector('.strip-track')).transform !== was, first, { timeout: 3000 });
});

test('the row is still a link under it', async () => {
  // The panel takes no pointer: a click at its middle lands on the row.
  const panel = await row('Trip').locator('.strip-show').boundingBox();
  const hit = await b.page.evaluate(([x, y]) => document.elementFromPoint(x, y).closest('a').className, [panel.x + panel.width / 2, panel.y + panel.height / 2]);
  assert.equal(hit, 'row-main');
});

test('moving off the row closes it, leaving the strip', async () => {
  await b.page.mouse.move(5, 5);
  await b.page.waitForFunction(() => !document.querySelector('.strip-show'));
  assert.ok(await row('Trip').locator('.row-strip img.ready').count() > 0);
});

test('a folder of fewer photos than fit fills every slot as it plays', async () => {
  await b.page.mouse.move(5, 5);
  await row('Few').locator('.name').hover();
  await b.page.waitForSelector('.strip-show.hp-open');
  // Through the loop's reset, and past it.
  for (let i = 0; i < 6; i++) {
    const gaps = await row('Few').locator('.strip-show').evaluate((panel) => {
      const box = panel.getBoundingClientRect();
      // Every slot of the panel's width, but the edge the strip fades out at.
      const imgs = Array.from(panel.querySelectorAll('img')).map((img) => img.getBoundingClientRect());
      let empty = 0;
      for (let x = box.right - 20; x > box.left + 44; x -= 44) {
        if (!imgs.some((r) => r.left <= x && x <= r.right)) empty++;
      }
      return empty;
    });
    assert.equal(gaps, 0, 'no empty slot, at step ' + i);
    await b.page.waitForTimeout(350);
  }
});

test('the next row waits out its own dwell', async () => {
  await b.page.mouse.move(5, 5);
  await row('Few').locator('.name').hover();
  await b.page.waitForSelector('.strip-show.hp-open');
  // Rows touch: straight down onto the next one.
  await row('Solo').locator('.name').hover();
  await row('Trip').locator('.name').hover();
  await b.page.waitForTimeout(200);
  assert.equal(await b.page.locator('.strip-show.hp-open').count(), 0, 'the one left is closed, the next not open yet');
  await b.page.waitForSelector('.strip-show.hp-open');
  assert.equal(await row('Trip').locator('.strip-show').count(), 1);
});

test('a folder of one photo has nothing to play', async () => {
  await row('Solo').locator('.name').hover();
  await b.page.waitForTimeout(1200);
  assert.equal(await b.page.locator('.strip-show').count(), 0);
});

test('with reduced motion the strip stays still', async () => {
  await b.page.mouse.move(5, 5);
  await b.page.emulateMedia({ reducedMotion: 'reduce' });
  await row('Trip').locator('.name').hover();
  await b.page.waitForTimeout(1200);
  assert.equal(await b.page.locator('.strip-show').count(), 0);
  await b.page.emulateMedia({ reducedMotion: 'no-preference' });
});

test('resting on a strip\'s picture bubbles it out, larger, at its own ratio', async () => {
  await b.page.mouse.move(5, 5);
  const pic = row('Trip').locator('.row-strip > img.ready').first();
  const small = await pic.boundingBox();
  await pic.hover();
  await b.page.waitForSelector('.strip-bubble.hp-open img:not(.low).ready');
  // Once it has grown out.
  await b.page.waitForTimeout(600);
  const big = await b.page.locator('.strip-bubble.hp-open').boundingBox();
  assert.ok(big.width > small.width * 4, 'larger: ' + big.width);
  assert.ok(Math.abs(big.width - big.height) < 2, 'square, as its photo is');
  assert.ok(big.y + big.height <= small.y, 'above the picture');
  // A click on the picture still opens the folder.
  const hit = await b.page.evaluate(([x, y]) => document.elementFromPoint(x, y).closest('a').className,
    [small.x + small.width / 2, small.y + small.height / 2]);
  assert.equal(hit, 'row-main');
  await b.page.mouse.move(5, 5);
  await b.page.waitForFunction(() => !document.querySelector('.strip-bubble'));
});

test('a picture in the slideshow holds it still and bubbles out over it', async () => {
  await b.page.mouse.move(5, 5);
  await row('Trip').locator('.name').hover();
  await b.page.waitForSelector('.strip-show.hp-open');
  const box = await row('Trip').locator('.strip-show').boundingBox();
  await b.page.mouse.move(box.x + box.width - 20, box.y + box.height / 2);
  await b.page.waitForSelector('.strip-bubble.hp-open');
  const held = await shift();
  await b.page.waitForTimeout(1600);
  assert.equal(await shift(), held, 'held still');
  assert.equal(await b.page.locator('.strip-show.hp-open').count(), 1, 'the slideshow stays open beneath');
  // Back onto the name: the bubble goes, the slideshow steps on.
  await row('Trip').locator('.name').hover();
  await b.page.waitForFunction(() => !document.querySelector('.strip-bubble'));
  await b.page.waitForFunction((was) => getComputedStyle(document.querySelector('.strip-track')).transform !== was, held, { timeout: 3000 });
  await b.page.mouse.move(5, 5);
});

test('nothing went wrong along the way', () => {
  assert.deepEqual(b.problems, []);
});
