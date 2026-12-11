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

// Every X on the page switches off like an old TV (page-theme's
// .close-x): the slideshow's close button, the info panel's and the
// metadata viewer's. Hovered or focused from the keyboard, each runs the
// same animation; with reduced motion, none of them moves. With
// CLOSEX_SCREENSHOTS set to a folder, it saves frames of each mid-way.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { serve, open } = require('../../browser.js');

const MEDIA = path.join(__dirname, '..', '..', '..', '..', '..', 'internal', 'gowebserver', 'testing', 'media');
const NAME = 'sensor-data.mp4';
const SHOTS = process.env.CLOSEX_SCREENSHOTS || '';

// The X buttons.
const XS = ['#ss-close', '#ss-panel-close', '.mv-close'];

let srv, b;

test.before(async () => {
  srv = await serve({ files: { [NAME]: fs.readFileSync(path.join(MEDIA, NAME)) } });
  b = await open({ viewport: { width: 1440, height: 900 } });
  await b.page.addInitScript(() => localStorage.setItem('gows-slideshow-fullscreen', 'off'));
  await b.page.goto(srv.url);
  const p = b.page;
  await p.locator('.tile[aria-label="' + NAME + '"]').click();
  await p.waitForSelector('dialog#ss[open]');
  await p.waitForTimeout(400);
  await p.keyboard.press('i');
  await p.waitForSelector('.ssi-all');
});

// Shows the X: the metadata viewer's is in a sheet over the slideshow,
// which covers the other two.
async function show(p, sel) {
  const open = await p.evaluate(() => { const m = document.querySelector('.mv'); return !!m && !m.hidden; });
  if (sel === '.mv-close' && !open) {
    await p.click('.ssi-all');
    await p.waitForSelector('.mv:not([hidden])');
    await p.waitForTimeout(400);
  } else if (sel !== '.mv-close' && open) {
    await p.evaluate(() => document.querySelector('.mv-close').click());
    await p.waitForSelector('.mv', { state: 'hidden' });
    await p.waitForTimeout(400);
  }
}

test.after(async () => {
  if (b) await b.close();
  if (srv) srv.close();
});

// What each part of an X is doing: its icon and its two strokes.
const motion = (p, sel) => p.evaluate((s) => {
  const btn = document.querySelector(s);
  const one = (el) => {
    const cs = getComputedStyle(el);
    return { name: cs.animationName, duration: cs.animationDuration, timing: cs.animationTimingFunction, transform: cs.transform, scale: cs.scale, opacity: cs.opacity };
  };
  return { cls: btn.className, svg: one(btn.querySelector('svg')), x1: one(btn.querySelector('.i-x1')), x2: one(btn.querySelector('.i-x2')) };
}, sel);

const moved = (m) => m.transform !== 'none' && m.transform !== 'matrix(1, 0, 0, 1, 0, 0)';

async function rest(p) {
  await p.mouse.move(2, 450);
  await p.evaluate(() => document.activeElement && document.activeElement.blur());
  await p.waitForTimeout(100);
}

async function frame(p, sel, file) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  const box = await p.locator(sel).boundingBox();
  await p.screenshot({ path: path.join(SHOTS, (b.name === 'chromium' ? '' : b.name + '-') + file + '.png'), clip: { x: box.x - 16, y: box.y - 16, width: box.width + 32, height: box.height + 32 } });
}

test('every X has the shared class and two strokes', async () => {
  for (const sel of XS) {
    await show(b.page, sel);
    const m = await motion(b.page, sel);
    assert.match(m.cls, /\bclose-x\b/, sel);
  }
  // No other X-shaped icon on the page is left without it.
  const strays = await b.page.$$eval('svg path', (ps) => ps
    .filter((x) => /M6 6l12 12|M18 6L6 18/.test(x.getAttribute('d') || '') && !x.closest('.close-x'))
    .map((x) => x.closest('button') ? x.closest('button').outerHTML.slice(0, 80) : x.outerHTML));
  assert.deepEqual(strays, []);
});

test('hovered, each X switches off like the slideshow\'s, mid-way a flat line', async () => {
  const p = b.page;
  for (const sel of XS) {
    await show(p, sel);
    await rest(p);
    await p.hover(sel);
    await p.waitForTimeout(150);
    await frame(p, sel, 'closex-' + sel.replace(/\W/g, '') + '-150ms');
    await p.waitForTimeout(250);
    const m = await motion(p, sel);
    await frame(p, sel, 'closex-' + sel.replace(/\W/g, '') + '-400ms');
    assert.equal(m.x1.name, 'x-tv-off-1', sel);
    assert.equal(m.x2.name, 'x-tv-off-2', sel);
    assert.equal(m.x1.duration, '1.5s', sel);
    assert.equal(m.svg.name, 'x-shut', sel);
    assert.ok(moved(m.x1) && moved(m.x2), sel + ' strokes fold: ' + JSON.stringify(m));
    await p.waitForTimeout(500);
    await frame(p, sel, 'closex-' + sel.replace(/\W/g, '') + '-900ms');
    // And it ends at rest, still hovered.
    await p.waitForTimeout(800);
    const end = await motion(p, sel);
    assert.ok(!moved(end.x1) && !moved(end.x2), sel + ' at rest: ' + JSON.stringify(end));
    assert.equal(end.x1.opacity, '1');
  }
});

test('focused from the keyboard, each X runs the strokes\' part too', async () => {
  const p = b.page;
  for (const sel of XS) {
    await show(p, sel);
    await rest(p);
    // Reached with Tab, so the focus is the keyboard's: from the X back
    // one, then on to it again.
    await p.evaluate((s) => document.querySelector(s).focus(), sel);
    await p.keyboard.press('Shift+Tab');
    await p.keyboard.press('Tab');
    assert.ok(await p.evaluate((s) => document.activeElement === document.querySelector(s) && document.activeElement.matches(':focus-visible'), sel), sel + ' has the keyboard\'s focus');
    await p.waitForTimeout(300);
    const m = await motion(p, sel);
    assert.equal(m.x1.name, 'x-tv-off-1', sel);
    assert.ok(moved(m.x1), sel);
  }
  await rest(p);
});

test('with reduced motion, no X moves', async () => {
  const p = b.page;
  await p.emulateMedia({ reducedMotion: 'reduce' });
  try {
    for (const sel of XS) {
      await show(p, sel);
      await rest(p);
      await p.hover(sel);
      await p.waitForTimeout(150);
      const m = await motion(p, sel);
      assert.ok(!moved(m.x1) && !moved(m.x2), sel + ': ' + JSON.stringify(m));
      assert.equal(m.x1.opacity, '1', sel);
      assert.ok(m.svg.scale === 'none' || m.svg.scale === '1', sel + ' icon: ' + m.svg.scale);
    }
  } finally {
    await p.emulateMedia({ reducedMotion: null });
    await rest(p);
  }
});

test('no problems', () => {
  assert.deepEqual(b.problems, []);
});
