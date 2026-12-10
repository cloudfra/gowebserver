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

// A grid tile's picture grows into the slideshow when it opens, and the
// current slide's shrinks back into its own tile when it closes
// (slideshow.js, flyIn and flyOut): what's seen of the moving picture
// starts on one box and ends on the other. The flight is held still at
// its first and last moments to look at it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, open, png } = require('../../browser.js');

let srv, b;

test.before(async () => {
  const files = {};
  for (let i = 0; i < 80; i++) files['photo-' + String(i).padStart(2, '0') + '.png'] = png(800, 500, i * 37, i * 91, i * 13);
  srv = await serve({ files });
  b = await open({ viewport: { width: 1280, height: 800 } });
});

test.after(async () => {
  if (b) await b.close();
  if (srv) srv.close();
});

const rectOf = (p, sel) => p.$eval(sel, (e) => {
  const r = e.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
});

// What's seen of the moving picture at time t of its flight (ms, or
// 'end'): its box as transformed, less its clip-path's inset, scaled
// with it. The flight then goes on.
function seenAt(p, t) {
  return p.evaluate((t) => {
    const fly = document.querySelector('.ss-fly');
    const a = fly.getAnimations()[0];
    a.pause();
    a.currentTime = t === 'end' ? a.effect.getTiming().duration - 0.01 : t;
    const r = fly.getBoundingClientRect(), s = r.width / fly.offsetWidth;
    const m = /inset\(([\d.]+)px(?: ([\d.]+)px)?/.exec(getComputedStyle(fly).clipPath) || [0, 0, 0];
    const iy = parseFloat(m[1]) * s, ix = parseFloat(m[2] === undefined ? m[1] : m[2]) * s;
    return { left: r.left + ix, top: r.top + iy, width: r.width - 2 * ix, height: r.height - 2 * iy };
  }, t);
}

function near(got, want, what) {
  for (const k of ['left', 'top', 'width', 'height']) {
    assert.ok(Math.abs(got[k] - want[k]) < 3, what + ': ' + k + ' is ' + got[k].toFixed(1) + ', want ' + want[k].toFixed(1));
  }
}

const closed = (p) => p.waitForFunction(() => !document.getElementById('ss').open);
const resume = (p) => p.evaluate(() => document.querySelector('.ss-fly').getAnimations()[0].play());

test('opening grows the tile into the slide; closing shrinks the slide moved on to into its own tile', async () => {
  const p = b.page;
  await p.goto(srv.url);
  const tileSel = '.tile[aria-label="photo-05.png"]';
  await p.waitForSelector(tileSel + '.ready');
  const tile = await rectOf(p, tileSel);

  await p.click(tileSel);
  await p.waitForSelector('.ss-fly');
  near(await seenAt(p, 0), tile, 'the flight starts on the tile');
  const end = await seenAt(p, 'end');
  await resume(p);
  await p.waitForSelector('.ss-fly', { state: 'detached' });
  const slide = await rectOf(p, '#ss-stage .slide img.ready[alt="photo-05.png"]');
  near(end, slide, 'and ends on the slide');

  // On to the next photo, then closed: back into that one's tile.
  await p.keyboard.press('ArrowRight');
  await p.waitForSelector('#ss-stage .slide img.ready[alt="photo-06.png"]');
  await p.waitForTimeout(600);
  const from = await rectOf(p, '#ss-stage .slide img[alt="photo-06.png"]');
  await p.keyboard.press('Escape');
  await p.waitForSelector('.ss-fly');
  const next = await rectOf(p, '.tile[aria-label="photo-06.png"]');
  near(await seenAt(p, 0), from, 'closing starts on the slide');
  near(await seenAt(p, 'end'), next, 'and ends on the tile of the slide it closed on');
  await resume(p);
  await closed(p);
  assert.equal(await p.evaluate(() => document.activeElement.getAttribute('aria-label')), 'photo-06.png', 'focus is back on that tile');
  assert.deepEqual(b.problems, []);
});

test('closing scrolls the grid to a tile that was off the screen first', async () => {
  const p = b.page;
  await p.goto(srv.url);
  const tileSel = '.tile[aria-label="photo-00.png"]';
  await p.waitForSelector(tileSel + '.ready');
  await p.click(tileSel);
  await p.waitForSelector('dialog#ss[open]');
  await p.waitForSelector('.ss-fly', { state: 'detached' });
  await p.keyboard.press('End');
  await p.waitForSelector('#ss-stage .slide img.ready[alt="photo-79.png"]');
  await p.waitForTimeout(600);
  await p.click('#ss-close');
  await p.waitForSelector('.ss-fly');
  const last = await rectOf(p, '.tile[aria-label="photo-79.png"]');
  assert.ok(last.top >= 0 && last.top + last.height <= 800, 'the tile is on the screen');
  near(await seenAt(p, 'end'), last, 'and the picture goes into it');
  await resume(p);
  await closed(p);
});

test('with reduced motion the slideshow only fades', async () => {
  const p = b.page;
  await p.emulateMedia({ reducedMotion: 'reduce' });
  try {
    await p.goto(srv.url);
    const tileSel = '.tile[aria-label="photo-02.png"]';
    await p.waitForSelector(tileSel + '.ready');
    await p.evaluate(() => {
      window.flew = false;
      new MutationObserver(() => { if (document.querySelector('.ss-fly')) window.flew = true; })
        .observe(document.body, { childList: true, subtree: true });
    });
    await p.click(tileSel);
    await p.waitForSelector('#ss-stage .slide img.ready[alt="photo-02.png"]');
    await p.keyboard.press('Escape');
    await closed(p);
    assert.equal(await p.evaluate(() => window.flew), false);
  } finally {
    await p.emulateMedia({ reducedMotion: 'no-preference' });
  }
});
