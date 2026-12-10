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

// Taps in a full-screen slideshow, on a tablet (a touch screen) and with
// a mouse: one that misses a control never leaves full screen or closes
// the slideshow, and a double tap at a video's side skips ten seconds.
// The video is two minutes the browser encodes itself (longVideo).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { serve, open, longVideo } = require('../../browser.js');

let srv, b, video = null;

test.before(async () => {
  b = await open({ viewport: { width: 1280, height: 800 } });
  srv = await serve({});
  // WebCodecs wants a secure context, as the server's page is.
  await b.page.goto(srv.url);
  video = await longVideo(b.page, 120, 1, 320, 180);
  if (!video) return;
  fs.writeFileSync(path.join(srv.dir, 'reel.webm'), video);
  fs.writeFileSync(path.join(srv.dir, 'reel-2.webm'), video);
  await b.page.goto('about:blank');
});

test.after(async () => {
  if (b) await b.close();
  if (srv) srv.close();
});

// Opens reel.webm full screen in p, its video held at 60 s.
async function openFull(p, touch) {
  await p.goto(srv.url + '#v=reel.webm');
  await p.waitForSelector('dialog#ss[open] #ss-stage .vdock:not([hidden])');
  await p.waitForFunction(() => {
    const v = document.querySelector('#ss-stage .vdock').parentNode.querySelector('video');
    return v.readyState >= 1 && v.duration > 100;
  });
  await p.waitForTimeout(400);
  if (touch) await p.tap('#ss-full'); else await p.click('#ss-full');
  await p.waitForFunction(() => document.fullscreenElement === document.getElementById('ss-frame'));
  await p.waitForTimeout(400);
  await hold(p, 60);
}

async function hold(p, t) {
  await p.evaluate((t) => new Promise((done) => {
    const v = document.querySelector('#ss-stage .vdock').parentNode.querySelector('video');
    v.pause();
    if (Math.abs(v.currentTime - t) < 0.01) return done();
    v.addEventListener('seeked', done, { once: true });
    v.currentTime = t;
  }), t);
}

const state = (p) => p.evaluate(() => {
  const v = document.querySelector('#ss-stage .vdock').parentNode.querySelector('video');
  const badge = document.querySelector('#ss-stage .vd-skip');
  return {
    full: document.fullscreenElement === document.getElementById('ss-frame'),
    open: document.getElementById('ss').classList.contains('open'),
    t: Math.round(v.currentTime * 10) / 10,
    paused: v.paused,
    badge: badge.classList.contains('on') ? badge.textContent : '',
  };
});

const rect = (p, sel) => p.evaluate((sel) => {
  const r = document.querySelector(sel).getBoundingClientRect();
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
}, sel);

// Full screen is the screen's size, which can differ from the window's
// (Firefox's is its headless screen): where a tap goes is found from it.
const screen = (p) => rect(p, '#ss-frame');

// Brings the controls back, as a tap or a move would.
const chrome = (p) => p.evaluate(() => document.getElementById('ss').classList.remove('chrome-off'));

test('on a tablet, taps just beside the buttons never leave full screen', async (t) => {
  if (!video) return t.skip('this browser can\'t encode the video');
  const ctx = await b.browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true });
  const p = await ctx.newPage();
  try {
    await openFull(p, true);
    const misses = [];
    const close = await rect(p, '#ss-close');
    misses.push(['just below close', close.x, close.bottom + 6]);
    const full = await rect(p, '#ss-stage .vd-full');
    misses.push(['just left of the dock\'s full screen', full.left - 4, full.y]);
    misses.push(['just above it', full.x, full.top - 4]);
    const left = await rect(p, '#ss-stage .vd-left'), right = await rect(p, '#ss-stage .vd-right');
    misses.push(['in the gap between the dock\'s controls', (left.right + right.left) / 2, left.y]);
    const f = await screen(p);
    misses.push(['at the bottom edge', f.x, f.bottom - 2]);
    for (const [where, x, y] of misses) {
      await chrome(p);
      await p.touchscreen.tap(x, y);
      await p.waitForTimeout(500);
      const s = await state(p);
      assert.equal(s.full, true, where + ': still full screen');
      assert.equal(s.open, true, where + ': still open');
      await p.waitForTimeout(300);
    }
    // The button itself still leaves.
    await chrome(p);
    await p.waitForTimeout(300);
    await p.touchscreen.tap(full.x, full.y);
    await p.waitForFunction(() => !document.fullscreenElement);
  } finally {
    await ctx.close();
  }
});

test('on a tablet, a double tap at either side skips 10 s, and more taps skip more', async (t) => {
  if (!video) return t.skip('this browser can\'t encode the video');
  const ctx = await b.browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true });
  const p = await ctx.newPage();
  try {
    await openFull(p, true);
    const f = await screen(p), left = f.left + f.width * 0.12, right = f.left + f.width * 0.88;
    await p.touchscreen.tap(left, 300);
    await p.touchscreen.tap(left + 10, 300);
    let s = await state(p);
    assert.equal(s.t, 50, 'back');
    assert.equal(s.badge, '« 10 s', 'and says so where the tap was');
    const b1 = await rect(p, '#ss-stage .vd-skip');
    assert.ok(Math.abs(b1.x - left - 10) < 2 && Math.abs(b1.y - 300) < 2, 'at the tap: ' + JSON.stringify(b1));
    await p.waitForFunction(() => !document.querySelector('#ss-stage .vd-skip').classList.contains('on'));
    await p.waitForTimeout(400);
    await hold(p, 60);
    for (let i = 0; i < 3; i++) await p.touchscreen.tap(right, 400);
    s = await state(p);
    assert.equal(s.t, 80, 'three taps on: 20 s');
    assert.equal(s.badge, '20 s »');
    assert.equal(s.full, true);
    await p.waitForTimeout(800);
    // In the middle a double tap is a single one: the controls, no skip.
    await hold(p, 60);
    await p.touchscreen.tap(f.x, 300);
    await p.touchscreen.tap(f.x, 300);
    await p.waitForTimeout(500);
    assert.equal((await state(p)).t, 60);
  } finally {
    await ctx.close();
  }
});

test('with a mouse, a click beside the controls stays, and a double click skips', async (t) => {
  if (!video) return t.skip('this browser can\'t encode the video');
  const p = b.page;
  await openFull(p, false);
  // Beside the top bar's buttons, the bottom edge, and the dock's gap:
  // the room around the slide, or the video under the dock's band.
  const close = await rect(p, '#ss-close'), f = await screen(p);
  for (const [x, y] of [[close.x, close.bottom + 8], [f.x, f.bottom - 2], [f.left + 12, f.y]]) {
    await p.mouse.click(x, y);
    await p.waitForTimeout(500);
    const s = await state(p);
    assert.equal(s.full, true, 'still full screen after a click at ' + x + ',' + y);
    assert.equal(s.open, true);
  }
  await hold(p, 60);
  await p.mouse.dblclick(f.left + f.width * 0.85, 300);
  let s = await state(p);
  assert.equal(s.t, 70, 'on');
  await p.waitForTimeout(500);
  assert.equal((await state(p)).paused, true, 'and no single click\'s play');
  await p.mouse.dblclick(f.left + f.width * 0.1, 300);
  assert.equal((await state(p)).t, 60, 'back');
  await p.waitForTimeout(500);
  // A single click plays, once the double click's moment has passed.
  await p.mouse.click(f.x, 300);
  await p.waitForFunction(() => !document.querySelector('#ss-stage .vdock').parentNode.querySelector('video').paused);
  s = await state(p);
  assert.equal(s.full, true);
  await hold(p, 60);
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => !document.fullscreenElement);
  await p.waitForTimeout(600);
});

test('nothing went wrong along the way', () => {
  assert.deepEqual(b.problems, []);
});
