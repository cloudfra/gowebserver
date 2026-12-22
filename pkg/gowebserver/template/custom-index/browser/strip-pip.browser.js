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

// A strip picture's bubble (folders.js): the pointer goes from the
// picture onto it, and pulls it off as a picture in picture. The videos
// are a few seconds the browser encodes itself (longVideo); without
// ffmpeg the server makes no video thumbnails, so the page is told it
// does and their thumbnails are a PNG.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { serve, open, png, longVideo } = require('../../browser.js');

let srv, b, video = null;

test.before(async () => {
  const files = {};
  // Rows above the one used, so its bubble has room over it.
  for (const name of ['Aa', 'Ab', 'Ac', 'Ad']) {
    for (let i = 0; i < 3; i++) files[name + '/p' + i + '.png'] = png(96, 64, i * 60, 90, 160);
  }
  for (let i = 0; i < 8; i++) files['Trip/p' + i + '.png'] = png(96, 64, i * 31, i * 70, 200 - i * 20);
  b = await open({ viewport: { width: 1280, height: 800 } });
  srv = await serve({ files });
  await b.page.goto(srv.url);
  video = await longVideo(b.page, 6, 1, 320, 180);
  if (video) {
    fs.mkdirSync(path.join(srv.dir, 'Clips'));
    fs.writeFileSync(path.join(srv.dir, 'Clips', 'one.webm'), video);
    fs.writeFileSync(path.join(srv.dir, 'Clips', 'two.webm'), video);
    const still = png(160, 90, 30, 160, 90);
    await b.page.route(/\.webm\?width=/, (r) => r.fulfill({ contentType: 'image/png', body: still }));
    await b.page.route((u) => u.pathname === '/', async (r) => {
      const res = await r.fetch();
      r.fulfill({ response: res, body: (await res.text()).replace(/videoThumbs:\s*false/, 'videoThumbs: true') });
    });
  }
  await b.page.goto(srv.url);

  await b.page.waitForFunction((n) => document.querySelectorAll('.row.has-strip').length === n, video ? 6 : 5);
  await b.page.waitForFunction(() => document.querySelectorAll('.row.has-strip .row-strip > img.ready').length >= 20);
});

test.after(async () => {
  if (b) await b.close();
  if (srv) srv.close();
});

const row = (name) => b.page.locator('.row', { has: b.page.locator('.name', { hasText: name }) });
const center = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
const pips = () => b.page.locator('.strip-pip');

// Rests the pointer on picture i of folder's strip until its bubble is
// open and grown, and returns the picture's and the bubble's boxes.
async function bubbleOut(folder, i) {
  await b.page.mouse.move(5, 5);
  await b.page.waitForFunction(() => !document.querySelector('.strip-bubble.hover-panel'));
  const pic = await row(folder).locator('.row-strip > img.ready').nth(i).boundingBox();
  const at = center(pic);
  await b.page.mouse.move(at.x, at.y, { steps: 3 });
  await b.page.waitForSelector('.strip-bubble.hp-open');
  await b.page.waitForTimeout(500);
  return { pic, bubble: await b.page.locator('.strip-bubble.hp-open').boundingBox() };
}

// Presses at from and lets go at (x, y), in the window: the pointer
// leaving it is the test's browser's, not a person's.
async function dragTo(el, from, x, y) {
  await b.page.mouse.move(from.x, from.y, { steps: 2 });
  await b.page.mouse.down();
  await b.page.mouse.move(x, y, { steps: 8 });
  await b.page.mouse.up();
  await b.page.waitForFunction(() => !document.querySelector('.strip-pip.dragging'));
  assert.ok(el);
}

// Pulls the open bubble by (dx, dy) and lets go: a picture in picture.
async function pullOff(dx, dy) {
  const box = await b.page.locator('.strip-bubble.hp-open').boundingBox();
  const at = center(box);
  await b.page.mouse.move(at.x, at.y, { steps: 4 });
  await b.page.mouse.down();
  await b.page.mouse.move(at.x + dx, at.y + dy, { steps: 8 });
  await b.page.mouse.up();
}

test('the pointer goes from a picture onto its bubble, which stays open and lights up', async () => {
  const { pic, bubble } = await bubbleOut('Trip', 1);
  assert.ok(bubble.y + bubble.height <= pic.y, 'above the picture');
  const name = await b.page.locator('.strip-bubble.hp-open .strip-bubble-name').textContent();
  // Straight up, over the rows between, onto the bubble.
  const from = center(pic), to = center(bubble);
  await b.page.mouse.move(from.x, to.y, { steps: 16 });
  await b.page.waitForTimeout(800);
  const el = b.page.locator('.strip-bubble.hp-open');
  assert.equal(await el.count(), 1, 'still open');
  assert.equal(await el.locator('.strip-bubble-name').textContent(), name, 'the same picture');
  assert.ok(await el.evaluate((e) => e.classList.contains('grab')), 'lit up');
  assert.equal(await el.evaluate((e) => getComputedStyle(e).cursor), 'grab');
  // Off it and off the picture: it goes.
  await b.page.mouse.move(5, 5, { steps: 4 });
  await b.page.waitForFunction(() => !document.querySelector('.strip-bubble.hp-open'));
});

test('pulled, the bubble comes off as a picture in picture that drags anywhere, kept in the window', async () => {
  await bubbleOut('Trip', 1);
  const before = await b.page.locator('.strip-bubble.hp-open').boundingBox();
  await pullOff(-300, 60);
  assert.equal(await pips().count(), 1);
  const pip = pips().first();
  assert.equal(await pip.evaluate((e) => e.classList.contains('hover-panel')), false);
  assert.equal(await pip.getAttribute('role'), 'group');
  const now = await pip.boundingBox();
  assert.ok(Math.abs(now.x - (before.x - 300)) < 3 && Math.abs(now.y - (before.y + 60)) < 3, 'where it was dropped: ' + JSON.stringify(now));
  // Into the window's corner, its middle held: it stops inside.
  await dragTo(pip, center(now), 1279, 799);
  const end = await pip.boundingBox();
  assert.ok(end.x + end.width <= 1280 && end.y + end.height <= 800 && end.x >= 0 && end.y >= 0, 'in the window: ' + JSON.stringify(end));
  // Moving away leaves it.
  await b.page.mouse.move(5, 5, { steps: 4 });
  await b.page.waitForTimeout(400);
  assert.equal(await pips().count(), 1);
});

test('a picture in picture resizes from its corner, at its ratio, to a quarter of the window at most', async () => {
  const pip = pips().first();
  // To the top left corner first, for room to grow.
  await dragTo(pip, center(await pip.boundingBox()), 0, 0);
  const box = await pip.boundingBox();
  assert.equal(box.x, 8);
  const ratio = box.width / box.height;
  await b.page.mouse.move(center(box).x, center(box).y);
  const grip = await pip.locator('.pip-resize').boundingBox();
  await dragTo(pip, center(grip), 1279, 799);
  const big = await pip.boundingBox();
  assert.ok(big.width <= 640.5 && big.height <= 400.5, 'at most half the width and half the height: ' + big.width + 'x' + big.height);
  assert.ok(big.width * big.height <= 1280 * 800 / 4 + 1, 'a quarter of the window at most');
  assert.ok(big.width > box.width * 1.5, 'larger');
  assert.ok(Math.abs(big.width / big.height - ratio) < 0.03, 'its ratio');
  assert.ok(big.x >= 0 && big.y >= 0 && big.x + big.width <= 1280 && big.y + big.height <= 800, 'in the window');
  // And back down, no smaller than its least.
  await dragTo(pip, center(await pip.locator('.pip-resize').boundingBox()), 0, 0);
  const small = await pip.boundingBox();
  assert.ok(Math.abs(Math.max(small.width, small.height) - 160) < 1.5, 'its least: ' + small.width + 'x' + small.height);
});

test('every edge answers with its cursor and resizes; the quarter still bounds it', async () => {
  const p = b.page;
  const pip = pips().first();
  await dragTo(pip, center(await pip.boundingBox()), 1279, 799); // to the far corner, for room
  const cursors = { n: 'ns-resize', w: 'ew-resize', s: 'ns-resize', e: 'ew-resize', nw: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', se: 'nwse-resize' };
  for (const [edge, cursor] of Object.entries(cursors)) {
    const got = await pip.locator(`.pip-h[data-edge="${edge}"]`).evaluate((e) => getComputedStyle(e).cursor);
    assert.equal(got, cursor, edge);
  }
  const was = await pip.boundingBox();
  await dragTo(pip, center(await pip.locator('.pip-h[data-edge="w"]').boundingBox()), 1, 700);
  const box = await pip.boundingBox();
  assert.ok(box.x >= 8 && box.x + box.width <= 1272, 'still in the window: ' + JSON.stringify(box));
  assert.ok(box.width <= 640.5 && box.height <= 400.5, 'at most half the width and height');
  assert.ok(box.width > was.width, 'the west edge grew it, its left edge moving');
  assert.ok(Math.abs(box.width / box.height - was.width / was.height) < 0.03, 'at its ratio');
  assert.deepEqual(b.problems, []);
});

test('an edge is grabbed anywhere in its six pixels, and the buttons keep their own', async () => {
  const pip = pips().first();
  await b.page.mouse.move(center(await pip.boundingBox()).x, center(await pip.boundingBox()).y);
  const hit = await pip.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const mx = r.left + r.width / 2, my = r.top + r.height / 2;
    const at = (x, y) => document.elementFromPoint(x, y).dataset.edge;
    const out = { n: [], e: [], s: [], w: [] };
    for (let i = 0.5; i < 6; i++) {
      out.n.push(at(mx, r.top + i));
      out.e.push(at(r.right - i, my));
      out.s.push(at(mx, r.bottom - i));
      out.w.push(at(r.left + i, my));
    }
    const c = el.querySelector('.pip-close'), q = c.getBoundingClientRect();
    const over = [];
    for (let x = 1; x < q.width; x += 2) {
      for (let y = 1; y < q.height; y += 2) {
        if (Math.hypot(x - q.width / 2, y - q.height / 2) > q.width / 2 - 1) continue;
        const e = document.elementFromPoint(q.left + x, q.top + y);
        if (!c.contains(e)) over.push([x, y, e.className]);
      }
    }
    return { out, over };
  });
  for (const edge of ['n', 'e', 's', 'w']) assert.deepEqual(hit.out[edge], Array(6).fill(edge), edge);
  assert.deepEqual(hit.over, [], 'nothing over the close button');
});

test('another picture bubbles out as usual, leaving the first be; two at once, the one touched in front', async () => {
  const first = pips().first();
  const was = await first.boundingBox();
  await bubbleOut('Trip', 3);
  assert.deepEqual(await first.boundingBox(), was, 'the first unmoved');
  await pullOff(250, 40);
  assert.equal(await pips().count(), 2, 'two');
  const z = () => pips().evaluateAll((els) => els.map((e) => +e.style.zIndex));
  let [z1, z2] = await z();
  assert.ok(z2 > z1, 'the newer in front');
  const at = center(await first.boundingBox());
  await b.page.mouse.move(at.x, at.y);
  await b.page.mouse.down();
  await b.page.mouse.up();
  [z1, z2] = await z();
  assert.ok(z1 > z2, 'the one touched comes to the front');
  // A scroll leaves them where they are.
  const still = await first.boundingBox();
  await b.page.mouse.move(640, 700);
  await b.page.mouse.wheel(0, 300);
  await b.page.waitForTimeout(300);
  assert.equal(await pips().count(), 2);
  assert.deepEqual(await first.boundingBox(), still);
  await b.page.mouse.wheel(0, -300);
});

test('close closes its own; Escape in one closes it', async () => {
  const second = pips().nth(1);
  const box = await second.boundingBox();
  await b.page.mouse.move(center(box).x, center(box).y);
  // Its X switches off like an old TV, as every X does (.close-x).
  await second.locator('.pip-close').hover();
  await b.page.waitForTimeout(150);
  const tv = await second.locator('.pip-close').evaluate((btn) => ['.i-x1', '.i-x2'].map((s) => getComputedStyle(btn.querySelector(s)).animationName));
  assert.deepEqual(tv, ['x-tv-off-1', 'x-tv-off-2']);
  await second.locator('.pip-close').click();
  assert.equal(await pips().count(), 1);
  await pips().first().locator('.pip-close').focus();
  await b.page.keyboard.press('Escape');
  assert.equal(await pips().count(), 0);
});

test('a video plays on in its picture in picture, with play/pause and close', async (t) => {
  if (!video) return t.skip('this browser can\'t encode video');
  await bubbleOut('Clips', 0);
  await b.page.waitForFunction(() => {
    const v = document.querySelector('.strip-bubble.hp-open video');
    return v && !v.paused && v.currentTime > 0.3;
  });
  const was = await b.page.locator('.strip-bubble.hp-open video').evaluate((v) => v.currentTime);
  await pullOff(-200, 80);
  const pip = pips().first();
  const v = pip.locator('video');
  assert.ok(await v.evaluate((e, t0) => e.currentTime >= t0 && !e.paused, was), 'from where it was, playing');
  const btn = pip.locator('.pip-play');
  await b.page.mouse.move(center(await pip.boundingBox()).x, center(await pip.boundingBox()).y);
  assert.equal(await btn.getAttribute('aria-label'), 'Pause');
  await btn.click();
  assert.equal(await v.evaluate((e) => e.paused), true, 'stopped');
  assert.equal(await btn.getAttribute('aria-label'), 'Play');
  const still = await v.evaluate((e) => e.currentTime);
  await b.page.waitForTimeout(400);
  assert.equal(await v.evaluate((e) => e.currentTime), still);
  await btn.click();
  await b.page.waitForFunction(() => {
    const e = document.querySelector('.strip-pip video');
    return e && !e.paused;
  });
  await pip.locator('.pip-close').click();
  assert.equal(await pips().count(), 0);
});

// ---- The strips don't blank out ----

// The pictures the strips show now (or, where a slideshow plays over a
// strip, the panel's), loaded and in place.
const SHOWING = () => Array.from(document.querySelectorAll('.row-strip')).map((s) => {
  const show = s.querySelector('.strip-show');
  const imgs = show ? Array.from(show.querySelectorAll('img')).slice(0, 4) : Array.from(s.querySelectorAll(':scope > img'));
  return imgs.filter((i) => i.classList.contains('ready') && i.complete && i.naturalWidth > 0).length;
});

test('a new density leaves every strip showing its pictures, at the new size', async () => {
  await b.page.mouse.move(5, 5);
  const [before, after] = await b.page.evaluate((showing) => {
    const count = new Function('return (' + showing + ')()');
    const was = count();
    document.querySelector('[data-density="compact"]').click();
    return [was, count()];
  }, SHOWING.toString());
  assert.ok(before.every((n) => n > 0), 'all showing: ' + before);
  after.forEach((n, i) => assert.ok(n >= Math.min(before[i], 1), 'strip ' + i + ' still showing, in the same frame: ' + after));
  await b.page.locator('[data-density="comfortable"]').click();
});

test('a slideshow opens over its strip showing the strip\'s pictures, not waiting on the thumbnail queue', async () => {
  // Thumbnails asked for from now on take two seconds, as when the queue
  // is busy with a screen of them.
  await b.page.route(/\.png\?width=/, async (r) => { await new Promise((ok) => setTimeout(ok, 2000)); r.continue(); });
  await b.page.mouse.move(5, 5);
  // What the panel's first frames are the moment it goes in.
  await b.page.evaluate(() => {
    window.firstFrames = null;
    new MutationObserver((ms, obs) => {
      const show = document.querySelector('.strip-show');
      if (!show) return;
      obs.disconnect();
      window.firstFrames = Array.from(show.querySelectorAll('img')).slice(0, 4).filter((i) => i.classList.contains('ready') && i.getAttribute('src')).length;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await row('Trip').locator('.name').hover();
  await b.page.waitForSelector('.strip-show.hp-open');
  assert.equal(await b.page.evaluate(() => window.firstFrames), 4, 'its first frames in as it opens');
  const n = await row('Trip').locator('.strip-show img').evaluateAll((imgs) => imgs.slice(0, 4).filter((i) => i.complete && i.naturalWidth > 0).length);
  assert.equal(n, 4, 'and showing as it reveals');
  await b.page.mouse.move(5, 5);
  await b.page.waitForFunction(() => !document.querySelector('.strip-show'));
  await b.page.unroute(/\.png\?width=/);
});

test('nothing went wrong along the way', () => {
  assert.deepEqual(b.problems, []);
});
