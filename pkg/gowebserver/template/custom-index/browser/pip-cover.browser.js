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

// The pictures in picture rest when nothing of them shows (pip.js): a
// video PIP fully behind another stops decoding, and starts again when
// it is dragged out or clicked to the front; partly covered, it plays.

const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, open } = require('../../browser.js');

let srv, b;

// A second of WebM, recorded by the browser itself, as in
// pip-sound.browser.js: no ffmpeg, plays everywhere.
async function recordVideo(page) {
  const bytes = await page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 360;
    const g = c.getContext('2d');
    const rec = new MediaRecorder(c.captureStream(30), { mimeType: 'video/webm' });
    const chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    const stopped = new Promise((r) => { rec.onstop = r; });
    rec.start();
    const t0 = performance.now();
    await new Promise((done) => {
      (function draw() {
        const t = performance.now() - t0;
        g.fillStyle = 'hsl(' + (t / 5) + ',70%,50%)';
        g.fillRect(0, 0, c.width, c.height);
        if (t < 1000) requestAnimationFrame(draw); else done();
      })();
    });
    rec.stop();
    await stopped;
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  });
  return Buffer.from(bytes);
}

test.before(async () => {
  b = await open({ viewport: { width: 1280, height: 800 } });
  await b.page.goto('about:blank');
  const video = await recordVideo(b.page);
  const files = {};
  for (let i = 0; i < 4; i++) files['clip-' + i + '.webm'] = video;
  srv = await serve({ photos: 8, files });
  await b.page.goto(srv.url);
});

test.after(async () => {
  if (b) await b.close();
  if (srv) srv.close();
});

// Each PIP video's box and whether it plays, oldest first.
function pips(p) {
  return p.evaluate(() => Array.from(document.querySelectorAll('.pip')).map((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height, playing: !el.querySelector('video').paused };
  }));
}

// Drag the i-th PIP's middle to (x, y).
async function dragTo(p, i, x, y) {
  const at = await pips(p);
  const from = { x: at[i].x + at[i].width / 2, y: at[i].y + at[i].height / 2 };
  await p.mouse.move(from.x, from.y);
  await p.mouse.down();
  for (let k = 1; k <= 8; k++) {
    await p.mouse.move(from.x + ((x - from.x) * k) / 8, from.y + ((y - from.y) * k) / 8);
    await p.waitForTimeout(16);
  }
  await p.mouse.up();
}

test('a video PIP fully behind another rests, and plays again when it shows', async () => {
  const p = b.page;
  await p.waitForFunction(() => document.querySelectorAll('.tile').length >= 4);
  // The four clips sort first, so tiles 0 and 1 are videos.
  for (const i of [0, 1]) {
    await p.evaluate((i) => document.querySelectorAll('.tile')[i].focus(), i);
    await p.keyboard.press('p');
  }
  assert.equal(await p.locator('.pip').count(), 2, 'two video PIPs, the second in front');
  await p.waitForFunction(() => Array.from(document.querySelectorAll('.pip video')).every((v) => !v.paused), null, { timeout: 4000 });
  let out = await pips(p);
  assert.deepEqual(out.map((o) => o.playing), [true, true], 'both playing, side by side');

  // Half over: the one behind still shows, so it still plays.
  out = await pips(p);
  await dragTo(p, 1, out[0].x + out[0].width / 2, out[0].y + out[0].height / 2);
  assert.deepEqual((await pips(p)).map((o) => o.playing), [true, true], 'partly covered is still playing');

  // Right on top of it: nothing of the first shows, so it rests.
  out = await pips(p);
  await dragTo(p, 1, out[0].x + out[0].width / 2, out[0].y + out[0].height / 2);
  assert.deepEqual((await pips(p)).map((o) => o.playing), [false, true], 'the covered one rests');
  await p.screenshot({ path: 'pip-cover-behind.png' });

  // Clicking it brings it forward: it plays, and the other rests.
  out = await pips(p);
  await p.mouse.click(out[0].x + out[0].width / 2, out[0].y + out[0].height / 2);
  await p.waitForTimeout(200);
  assert.deepEqual((await pips(p)).map((o) => o.playing), [true, false], 'the front one plays, the covered one rests');

  // Away to a corner of its own: both play again.
  await dragTo(p, 0, 80, 120);
  assert.deepEqual((await pips(p)).map((o) => o.playing), [true, true], 'uncovered, both play');
  await p.screenshot({ path: 'pip-cover-front.png' });
});

test('a hidden page rests every PIP video, and the page showing again starts them', async () => {
  const p = b.page;
  assert.deepEqual((await pips(p)).map((o) => o.playing), [true, true], 'both playing to start with');
  const other = await b.newPage();
  await p.waitForFunction(() => document.hidden);
  assert.deepEqual((await pips(p)).map((o) => o.playing), [false, false], 'the hidden page rests them');
  await p.bringToFront();
  await p.waitForFunction(() => !document.hidden);
  await p.waitForTimeout(200);
  assert.deepEqual((await pips(p)).map((o) => o.playing), [true, true], 'back, they play');
  await other.close();
});
