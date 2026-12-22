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

// A picture in picture pinched on a touch screen (pip.js): the two
// fingers that lifted a tile go on pinching the PIP; within the bounds
// they size it, past the largest size the overshoot previews the full
// screen, and a release past half of that commits it. Two fingers need
// CDP: Playwright's touchscreen API only has one.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { serve, open, png } = require('../../browser.js');

// With SHOT_DIR set to a folder, the test also saves what it looks like
// at each step; unset, as the plain run is, it saves nothing.
const SHOTS = process.env.SHOT_DIR || '';

let srv, b;

async function shot(p, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await p.screenshot({ path: path.join(SHOTS, (b.name === 'chromium' ? '' : b.name + '-') + name + '.png') });
}

test.before(async () => {
  const files = {};
  for (let i = 0; i < 20; i++) files['photo-' + String(i).padStart(2, '0') + '.png'] = png(400, 300, i * 37, i * 91, i * 13);
  srv = await serve({ files });
  b = await open({ viewport: { width: 1280, height: 800 } });
});

test.after(async () => {
  if (b) await b.close();
  if (srv) srv.close();
});

// The two fingers, d apart on a level line about (x, y).
const apart = (c, d) => [{ x: Math.round(c.x - d / 2), y: c.y, id: 0 }, { x: Math.round(c.x + d / 2), y: c.y, id: 1 }];

const box = (p, sel) => p.evaluate((s) => {
  const r = document.querySelector(s).getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
}, sel);

// A touch page with the tile in the middle of the window pinched out and
// both fingers still down: to(points) moves them, up(points) lets go of
// some and up() of all of them, and most
// is how far apart they are when the PIP is at its largest.
async function lifted(t) {
  const ctx = await b.browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
  t.after(() => ctx.close());
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  await p.goto(srv.url);
  await p.waitForFunction(() => document.querySelectorAll('.tile.ready').length >= 6);
  const tile = await p.evaluate(() => {
    const r = document.elementFromPoint(innerWidth / 2, innerHeight / 2).closest('.tile').getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  const c = { x: Math.round(tile.x + tile.w / 2), y: Math.round(tile.y + tile.h / 2) };
  const to = async (touchPoints) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints });
    await p.waitForTimeout(120);
  };
  const up = (points) => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: points || [] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: apart(c, 80) });
  for (const d of [84, 88, 92, 96, 100]) await to(apart(c, d));
  await p.waitForSelector('.pip');
  const pip = await box(p, '.pip');
  // At most half the window each way, at the PIP's own ratio.
  const largest = Math.min(640, 400 * pip.w / pip.h);
  return { p, tile, c, to, up, pip, largest, most: 100 * largest / pip.w };
}

test('a pinch out lifts the tile, keeps pinching its PIP, and past the largest size a release goes full screen', async (t) => {
  if (b.name !== 'chromium') return t.skip('only Chromium can be sent real touches');
  const { p, tile, c, to, up, pip, largest, most } = await lifted(t);
  assert.equal(await p.evaluate(() => document.getElementById('ss').open), false, 'a PIP, not full screen');
  assert.ok(pip.w > tile.w * 0.5, 'the PIP where the tile was: ' + pip.w);
  // On, spread: the PIP grows to its largest.
  await to(apart(c, most * 0.99));
  const max = await box(p, '.pip');
  assert.ok(Math.abs(max.w - largest) < largest * 0.03, 'about the largest size: ' + max.w + ' of ' + largest);
  await shot(p, 'pip-pinch-max');
  // Further still: the preview of the full screen, the PIP still one.
  await to(apart(c, most * 1.3));
  const big = await box(p, '.pip');
  assert.ok(big.w > max.w + 100, 'the overshoot previews it: ' + big.w);
  assert.equal(await p.evaluate(() => document.getElementById('ss').open), false, 'not yet');
  await shot(p, 'pip-pinch-over');
  // Let go: the whole screen, from this picture.
  await up();
  await p.waitForSelector('#ss-stage img');
  assert.equal(await p.locator('.pip').count(), 0, 'the PIP is gone, not put back');
  await shot(p, 'pip-pinch-full');
});

test('a pinch that only just overshoots is let go back to a PIP, and the other finger drags it', async (t) => {
  if (b.name !== 'chromium') return t.skip('only Chromium can be sent real touches');
  const { p, c, to, up, largest, most } = await lifted(t);
  // Slowly, or the release would be a flick.
  for (const k of [0.8, 0.9, 1, 1.05, 1.1]) await to(apart(c, most * k));
  assert.ok((await box(p, '.pip')).w > largest + 10, 'a little over is a preview');
  // The first finger lets go, the second stays.
  const [first, held] = apart(c, most * 1.1);
  await up([first]);
  await p.waitForTimeout(300);
  assert.equal(await p.evaluate(() => document.getElementById('ss').open), false, 'short of half, it stays a PIP');
  assert.equal(await p.locator('.pip').count(), 1);
  const back = await box(p, '.pip');
  assert.ok(Math.abs(back.w - largest) < 2, 'back at the largest size: ' + back.w);
  // The finger left holding it drags it down.
  await to([{ x: held.x, y: held.y + 120, id: held.id }]);
  const moved = await box(p, '.pip');
  assert.ok(moved.y > back.y + 60, 'the finger drags it: ' + back.y + ' to ' + moved.y);
  await up();
});
