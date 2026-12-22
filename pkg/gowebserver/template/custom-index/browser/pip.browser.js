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

// A grid tile taken off as a picture in picture (grid.js, pip.js): a
// mouse on its top shows a frame, and pulling the frame stretches the
// picture until it tears off into a PIP the pointer goes on dragging,
// raised with its shadow. On touch (Chromium, real touches through CDP)
// two fingers spreading on a tile lift it out, and one finger dragged
// scrolls the page and lifts nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, open, png } = require('../../browser.js');

let srv, b;

test.before(async () => {
  const files = {};
  for (let i = 0; i < 60; i++) files['photo-' + String(i).padStart(2, '0') + '.png'] = png(400, 300, i * 37, i * 91, i * 13);
  srv = await serve({ files });
  b = await open({ viewport: { width: 1280, height: 800 } });
});

test.after(async () => {
  if (b) await b.close();
  if (srv) srv.close();
});

// Opens the folder in p and waits for its first tiles to show; returns
// the box of the tile at index i, which is on screen.
async function ready(p, i) {
  await p.goto(srv.url);
  await p.waitForFunction(() => document.querySelectorAll('.tile.ready').length >= 12);
  const tile = p.locator('.tile').nth(i);
  await tile.scrollIntoViewIfNeeded();
  // Its top a third of the way down the window, with room around it.
  await p.evaluate((i) => {
    const r = document.querySelectorAll('.tile')[i].getBoundingClientRect();
    scrollBy(0, r.top - innerHeight / 3);
  }, i);
  await p.waitForTimeout(200);
  return tile.boundingBox();
}

test('a mouse on a tile\'s top shows its frame; pulled, the picture stretches, then tears off into a PIP that follows', async () => {
  const p = b.page;
  const box = await ready(p, 7);
  const x = box.x + box.width / 2, y = box.y + 10;
  await p.mouse.move(x, box.y + box.height / 2);
  assert.equal(await p.locator('.tile.tear').count(), 0, 'not in the middle');
  await p.mouse.move(x, y, { steps: 3 });
  await p.waitForSelector('.tile.tear');
  assert.equal(await p.locator('.tile.tear').evaluate((e) => getComputedStyle(e).cursor), 'grab');
  assert.equal(await p.locator('.tile.tear').evaluate((e) => getComputedStyle(e, '::before').height), '28px', 'the frame along its top');

  await p.mouse.down();
  await p.mouse.move(x, y + 12, { steps: 3 });
  const stretched = await p.evaluate(() => {
    const e = document.querySelector('.pip-pull');
    return e && { t: e.style.transform, h: e.getBoundingClientRect().height, tile: document.querySelectorAll('.tile.tear').length };
  });
  assert.ok(stretched, 'a copy of the picture, pulled');
  assert.match(stretched.t, /scale\(1\.\d+/);
  assert.ok(stretched.h > box.height + 1 && stretched.h < box.height + 24, 'stretched, a little: ' + stretched.h);
  assert.equal(await p.locator('.pip:not(.pip-pull)').count(), 0, 'not yet free');

  await p.mouse.move(x + 100, y + 160, { steps: 10 });
  const pip = p.locator('.pip.item-pip:not(.pip-pull)');
  assert.equal(await pip.count(), 1, 'torn off');
  await p.waitForTimeout(250);
  const a = await pip.boundingBox();
  await p.mouse.move(x + 200, y + 200, { steps: 6 });
  const c = await pip.boundingBox();
  assert.ok(Math.abs(c.x - a.x - 100) < 3 && Math.abs(c.y - a.y - 40) < 3, 'it follows the pointer: ' + JSON.stringify([a, c]));
  assert.ok(await pip.evaluate((e) => e.classList.contains('dragging')));
  const held = await pip.evaluate((e) => getComputedStyle(e).boxShadow);
  await p.mouse.up();
  await p.waitForTimeout(250);
  const look = await pip.evaluate((e) => ({ raised: e.classList.contains('raised'), shadow: getComputedStyle(e).boxShadow, translate: getComputedStyle(e).translate }));
  assert.ok(look.raised, 'raised');
  assert.ok(look.shadow !== 'none' && (look.shadow.match(/rgba?\(/g) || []).length === 2, 'two soft layers: ' + look.shadow);
  assert.notEqual(held, look.shadow, 'deeper while held');
  assert.equal(look.translate, '0px -2px');
  assert.equal(await p.evaluate(() => document.getElementById('ss').open), false, 'the pull opened no slideshow');
  assert.equal(await p.locator('.pip-pull').count(), 0);
  assert.deepEqual(b.problems, []);

  // A plain click on the tile still opens the slideshow.
  await pip.locator('.pip-close').click();
  assert.equal(await p.locator('.pip').count(), 0);
  await p.mouse.click(x, y);
  await p.waitForFunction(() => document.getElementById('ss').open);
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => !document.getElementById('ss').open);
});

// Touches through CDP, which only Chromium can be sent: fingers is a
// list of [startX, startY, endX, endY], moved together in steps.
async function touch(p, fingers) {
  const cdp = await p.context().newCDPSession(p);
  const at = (k) => fingers.map((f, id) => ({ x: Math.round(f[0] + (f[2] - f[0]) * k), y: Math.round(f[1] + (f[3] - f[1]) * k), id }));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  for (let i = 1; i <= 10; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i / 10) });
    await p.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

test('on touch, two fingers spreading on a tile lift it out; one finger scrolls and lifts nothing', async (t) => {
  if (b.name !== 'chromium') return t.skip('only Chromium can be sent real touches');
  const ctx = await b.browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true });
  const p = await ctx.newPage();
  try {
    const box = await ready(p, 4);
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    // One finger, dragged up: the page scrolls.
    const before = await p.evaluate(() => scrollY);
    await touch(p, [[cx, cy + 40, cx, cy - 200]]);
    await p.waitForTimeout(300);
    assert.ok(await p.evaluate(() => scrollY) > before + 50, 'scrolled');
    assert.equal(await p.locator('.pip').count(), 0, 'nothing lifted');
    // Two, spreading apart on the tile in the middle of the window.
    const box2 = await p.evaluate(() => {
      const r = document.elementFromPoint(innerWidth / 2, innerHeight / 2).closest('.tile').getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    });
    const mx = box2.x + box2.width / 2, my = box2.y + box2.height / 2;
    await touch(p, [[mx - 25, my, mx - 60, my], [mx + 25, my, mx + 60, my]]);
    await p.waitForTimeout(250);
    const pip = p.locator('.pip.item-pip');
    assert.equal(await pip.count(), 1, 'lifted');
    const r = await pip.boundingBox();
    assert.ok(Math.abs(r.x + r.width / 2 - mx) < 40 && Math.abs(r.y + r.height / 2 - my) < 40, 'over the fingers');
    assert.equal(await p.evaluate(() => document.getElementById('ss').open), false, 'no slideshow');

    // Again on another tile, and then the second finger lets go and the
    // first drags the PIP straight down: it follows, and the page
    // doesn't scroll.
    await pip.locator('.pip-close').tap();
    await p.waitForTimeout(100);
    const box3 = await p.evaluate(() => {
      const r = document.elementFromPoint(innerWidth / 2, innerHeight / 3).closest('.tile').getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    });
    const nx = box3.x + box3.width / 2, ny = box3.y + box3.height / 2;
    const cdp = await p.context().newCDPSession(p);
    const send = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x: Math.round(x), y: Math.round(y), id })) });
    await send('touchStart', [[nx - 25, ny], [nx + 25, ny]]);
    for (let i = 1; i <= 10; i++) {
      await send('touchMove', [[nx - 25 - 2 * i, ny], [nx + 25 + 2 * i, ny]]);
      await p.waitForTimeout(16);
    }
    assert.equal(await pip.count(), 1, 'lifted again');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [{ x: Math.round(nx + 45), y: Math.round(ny), id: 1 }] });
    await p.waitForTimeout(250);
    const scrolled = await p.evaluate(() => scrollY);
    const a = await pip.boundingBox();
    for (let i = 1; i <= 10; i++) {
      await send('touchMove', [[nx - 45, ny + 15 * i]]);
      await p.waitForTimeout(16);
    }
    await send('touchEnd', []);
    await cdp.detach();
    await p.waitForTimeout(250);
    const c = await pip.boundingBox();
    assert.ok(Math.abs(c.y - a.y - 150) < 6 && Math.abs(c.x - a.x) < 6, 'it follows the finger down: ' + JSON.stringify([a, c]));
    assert.equal(await p.evaluate(() => scrollY), scrolled, 'the page stayed');
  } finally {
    await ctx.close();
  }
});

test('full screen: a PIP grows into the slideshow, the other falls away, and closing shrinks into the tile', async () => {
  const p = b.page;
  await ready(p, 7);
  for (const i of [7, 8]) {
    await p.evaluate((i) => document.querySelectorAll('.tile')[i].focus(), i);
    await p.keyboard.press('p');
  }
  const pips = p.locator('.pip');
  assert.equal(await pips.count(), 2, 'two lifted, the second in front');
  await pips.nth(1).locator('.pip-full').click();
  await p.waitForFunction(() => document.getElementById('ss').open, null, { timeout: 2000 });
  await p.waitForTimeout(500); // the flight in, the other falling away
  assert.equal(await pips.count(), 0, 'both PIPs are gone');
  assert.ok(await p.evaluate(() => !!document.querySelector('#ss-stage img, #ss-stage video')), 'the slide shows');
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => !document.getElementById('ss').open);
  await p.waitForTimeout(500); // the flight back to the tile
  assert.equal(await pips.count(), 0, 'nothing comes back');
  assert.deepEqual(b.problems, []);
});
