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

// The PIP sound option (pip.js) in a real browser: a video torn off a
// tile plays muted, the toolbar's sound button opens it up with only
// the front PIP audible, the one touched takes the sound with it, and
// the choice is remembered in localStorage.

const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, open } = require('../../browser.js');

let srv, b;

// A second of WebM with a tone-less picture, recorded by the browser
// itself, as in video.browser.js: no ffmpeg, plays everywhere.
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

// The PIP videos, muted or not, in the order they came out.
const heard = (p) => p.evaluate(() => Array.from(document.querySelectorAll('.pip video')).map((v) => !v.muted));

test('PIP videos play muted; the sound button opens only the front one, and the touch passes it on', async () => {
  const p = b.page;
  await p.waitForFunction(() => document.querySelectorAll('.tile').length >= 4);
  // The four clips sort first, so tiles 0 and 1 are videos.
  for (const i of [0, 1]) {
    await p.evaluate((i) => document.querySelectorAll('.tile')[i].focus(), i);
    await p.keyboard.press('p');
  }
  assert.equal(await p.locator('.pip').count(), 2, 'two video PIPs, the second in front');
  assert.deepEqual(await heard(p), [false, false], 'both muted, by default');
  assert.equal(await p.getAttribute('#pip-sound', 'aria-pressed'), 'false');

  await p.locator('#pip-sound').click();
  assert.deepEqual(await heard(p), [false, true], 'only the front is audible');
  assert.equal(await p.getAttribute('#pip-sound', 'aria-pressed'), 'true');
  assert.equal(await p.evaluate(() => localStorage.getItem('gows-pip-sound')), '1');

  await p.locator('.pip').nth(0).click({ position: { x: 40, y: 40 } });
  await p.waitForTimeout(100);
  assert.deepEqual(await heard(p), [true, false], 'the one touched took the sound');

  // The video PIP's own sound button switches the option off again.
  await p.locator('.pip').nth(1).locator('.pip-snd').click();
  assert.deepEqual(await heard(p), [false, false], 'all muted again');
  assert.equal(await p.evaluate(() => localStorage.getItem('gows-pip-sound')), null, 'and unremembered');
  assert.deepEqual(b.problems, []);
});

test('PIP sound turned on survives a reload: the button is pressed and the next PIP is heard', async () => {
  const p = b.page;
  await p.locator('#pip-sound').click();
  await p.reload();
  await p.waitForFunction(() => document.querySelectorAll('.tile').length >= 4);
  assert.equal(await p.getAttribute('#pip-sound', 'aria-pressed'), 'true');
  await p.evaluate(() => document.querySelectorAll('.tile')[0].focus());
  await p.keyboard.press('p');
  assert.deepEqual(await heard(p), [true]);
  assert.deepEqual(b.problems, []);
});
