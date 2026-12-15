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

// Two touch points, moved together: the fingers start at a and b, and
// each of steps is a pair of [dx, dy] from where they were.
async function pinch(cdp, a, bb, steps) {
  const pts = [{ x: a[0], y: a[1], id: 1 }, { x: bb[0], y: bb[1], id: 2 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts });
  for (const s of steps) {
    pts[0].x += s[0]; pts[0].y += s[1];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts.slice() });
    await new Promise((r) => setTimeout(r, 25));
  }
  return pts;
}

const box = (p, sel) => p.evaluate((s) => {
  const r = document.querySelector(s).getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
}, sel);

test('a pinch out lifts the tile, keeps pinching its PIP, and past the largest size a release goes full screen', async () => {
  const ctx = await b.browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  try {
    await p.goto(srv.url);
    await p.waitForFunction(() => document.querySelectorAll('.tile img.ready').length >= 6);
    const tile = await box(p, '.tile');
    const c = [tile.x + tile.w / 2, tile.y + tile.h / 2];
    // Apart, past the tear: a PIP, and both fingers still on it.
    let pts = await pinch(cdp, [c[0] - 40, c[1]], [c[0] + 40, c[1]], [[4, 0], [4, 0], [6, 0], [6, 0]]);
    await p.waitForSelector('.pip');
    assert.equal(await p.locator('#ss').count(), 0, 'a PIP, not full screen');
    let pip = await box(p, '.pip');
    assert.ok(pip.w > tile.w * 0.5, 'the PIP where the tile was: ' + pip.w);
    // On, spread: the PIP grows to a quarter of the window, and stops.
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: pts[0].x - 20, y: pts[0].y, id: 1 }, { x: pts[1].x + 160, y: pts[1].y, id: 2 }],
    });
    await p.waitForTimeout(120);
    const half = await p.evaluate(() => Math.min(innerWidth / 2, innerHeight / 2 * (document.querySelector('.pip').getBoundingClientRect().width / document.querySelector('.pip').getBoundingClientRect().height)));
    pip = await box(p, '.pip');
    assert.ok(Math.abs(pip.w - half) < 2, 'the largest size, a quarter of the window: ' + pip.w);
    await shot(p, 'pip-pinch-max');
    // Further still: the preview of the full screen, the PIP still one.
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: pts[0].x - 60, y: pts[0].y, id: 1 }, { x: pts[1].x + 260, y: pts[1].y, id: 2 }],
    });
    await p.waitForTimeout(120);
    const big = await box(p, '.pip');
    assert.ok(big.w > pip.w + 100, 'the overshoot previews it: ' + big.w);
    assert.equal(await p.locator('#ss').count(), 0, 'not yet');
    await shot(p, 'pip-pinch-over');
    // Let go: the whole screen, from this picture.
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await p.waitForSelector('#ss-stage img');
    assert.equal(await p.locator('.pip').count(), 0, 'the PIP is gone, not put back');
    await shot(p, 'pip-pinch-full');
  } finally {
    await ctx.close();
  }
});

test('a pinch that only just overshoots is let go back to a PIP, and the other finger drags it', async () => {
  const ctx = await b.browser.newContext({ viewport: { width: 1280, height: 800 }, hasTouch: true });
  const p = await ctx.newPage();
  const cdp = await ctx.newCDPSession(p);
  try {
    await p.goto(srv.url);
    await p.waitForFunction(() => document.querySelectorAll('.tile img.ready').length >= 6);
    const tile = await box(p, '.tile');
    const c = [tile.x + tile.w / 2, tile.y + tile.h / 2];
    const pts = await pinch(cdp, [c[0] - 40, c[1]], [c[0] + 40, c[1]], [[4, 0], [4, 0], [6, 0], [6, 0]]);
    await p.waitForSelector('.pip');
    // Out to the largest size, and read it.
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: pts[0].x - 20, y: pts[0].y, id: 1 }, { x: pts[1].x + 200, y: pts[1].y, id: 2 }],
    });
    await p.waitForTimeout(120);
    const max = await box(p, '.pip');
    // A little past the largest size, and let go there.
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: pts[0].x - 20, y: pts[0].y, id: 1 }, { x: pts[1].x + 230, y: pts[1].y, id: 2 }],
    });
    await p.waitForTimeout(120);
    assert.equal(await p.locator('#ss').count(), 0, 'a little over is a preview');
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [{ x: pts[1].x + 230, y: pts[1].y, id: 2 }],
    });
    await p.waitForTimeout(300);
    assert.equal(await p.locator('#ss').count(), 0, 'short of half, it stays a PIP');
    assert.equal(await p.locator('.pip').count(), 1);
    const back = await box(p, '.pip');
    assert.ok(Math.abs(back.w - max.w) < 2, 'back at the largest size: ' + back.w);
    // The finger left holding it drags it down.
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: pts[0].x, y: pts[0].y + 120, id: 1 }] });
    await p.waitForTimeout(120);
    const moved = await box(p, '.pip');
    assert.ok(moved.y > back.y + 60, 'the finger drags it: ' + back.y + ' to ' + moved.y);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await ctx.close();
  }
});
