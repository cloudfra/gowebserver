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

// Dropping files on the page in a real browser against the real server,
// with -write.enabled and -write.upload.enabled: what a drop brings stands
// in the listing at once, as a skeleton row among the files or a skeleton
// tile among the photos, and the entries around it are seen making room. A
// meter in it fills from the bottom as its bytes go up, and when the file
// joins the folder it is built like any other file, in the place it held.
// Calling a file off, or a file the server won't take, takes the place
// away again.
//
// In Chromium the drop's upload is throttled, so that the meter is caught
// part way up. UPLOAD_SCREENSHOTS=dir saves what the page looks like at
// every step, and the frames of one drop spreading and filling, for the
// pull request.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { serve, open } = require('../../browser.js');

// Short enough to wait out inside a test, long enough to see the meter
// full and the countdown going.
const DELAY = 6;
const WRITE = ['-write.enabled', '-write.upload.enabled', '-write.upload.delay=' + DELAY + 's'];
// What a throttled upload sends in a second: 400 kB takes about a second
// and a half of it, so the meter is seen climbing.
const THROTTLE = 300 * 1024;
const SHOTS = process.env.UPLOAD_SCREENSHOTS || '';

let srv, b;

test.before(async () => {
  b = await open({ viewport: { width: 1000, height: 760 } });
  srv = await serve({
    photos: 2,
    files: {
      'alpha.txt': 'first\n',
      'bravo.txt': 'second\n',
      'charlie.txt': 'third\n',
      'delta.txt': 'fourth\n',
    },
    args: WRITE,
  });
  await b.page.goto(srv.url);
  await b.page.waitForSelector('#files-body .row');
  await b.page.waitForSelector('#media .tile');
});

test.after(async () => {
  if (b) await b.close();
  if (srv) srv.close();
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The list's rows and the grid's tiles: what each stands for, and where
// it is drawn.
const listBox = (p) => p.evaluate(() => Array.from(document.querySelectorAll('#files-body .row')).map((r) => {
  const box = r.getBoundingClientRect();
  return { name: r._file.name, up: !!r._file.up, top: Math.round(box.top), height: Math.round(box.height) };
}));
const tileBox = (p) => p.evaluate(() => Array.from(document.querySelectorAll('#media .tile')).map((t) => {
  const box = t.getBoundingClientRect();
  return { name: t._item.name, up: !!t._item.up, top: Math.round(box.top), left: Math.round(box.left) };
}));

// How far the meter of the skeleton named has filled, as a percent.
const level = (p, name) => p.evaluate((name) => {
  const el = Array.from(document.querySelectorAll('.row.up-skel, .tile.up-skel'))
    .find((e) => ((e._file || e._item) || {}).name === name);
  const fill = el && el.querySelector('.up-meter i');
  return fill ? fill.style.height || '0%' : null;
}, name);

// The drop: files from outside the browser, by name, size and type. A real
// DataTransfer, since that's what a drop hands the page.
const drop = (p, files) => p.evaluate(async ([files]) => {
  const dt = new DataTransfer();
  for (const f of files) {
    const bytes = new Uint8Array(f.size);
    for (let i = 0; i < bytes.length; i += 4096) bytes[i] = i & 255;
    dt.items.add(new File([bytes], f.name, { type: f.type || 'application/octet-stream' }));
  }
  const at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: 400, clientY: 300 };
  document.dispatchEvent(new DragEvent('dragenter', at));
  document.dispatchEvent(new DragEvent('dragover', at));
  document.dispatchEvent(new DragEvent('drop', at));
  document.dispatchEvent(new DragEvent('dragleave', at));
}, [files]);

// Every animation the page starts on a skeleton from now on, so that a
// test can tell what was seen moving even after it finished moving: the
// first keyframe of each, and whether it was a row or a tile.
const watchSkels = (p) => p.evaluate(() => {
  window.upSeen = [];
  if (window.upWatch) return;
  window.upWatch = Element.prototype.animate;
  Element.prototype.animate = function (frames) {
    if (this.classList.contains('up-skel')) {
      window.upSeen.push({ what: this._file ? 'row' : 'tile', first: frames[0] });
    }
    return window.upWatch.apply(this, arguments);
  };
});
const seenSkels = (p) => p.evaluate(() => window.upSeen.splice(0, 1e6));

// Waits until each named file stands in the listing as a skeleton.
const waiting = (p, names) => p.waitForFunction((names) => {
  const els = Array.from(document.querySelectorAll('.row.up-skel, .tile.up-skel'));
  return names.every((n) => els.some((e) => ((e._file || e._item) || {}).name === n));
}, names, { timeout: 5000 });

// The card of name, so its button can be found among several.
const card = (p, name) => p.locator('.up-card').filter({ has: p.locator('.up-name', { hasText: name }) });

// A frame of the PR's clip is the whole page, listing and upload panel
// together; a still of one part of it takes the box of that part.
async function shot(p, name, clip) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  const at = { path: path.join(SHOTS, (b.name === 'chromium' ? '' : b.name + '-') + name + '.png') };
  if (clip) at.clip = clip;
  await p.screenshot(at);
}

// The box a frame of the clip shows: the listing, with the room beside it
// and below it for what the drop adds there.
async function clipOf(p, sel) {
  return p.evaluate((sel) => {
    const r = document.querySelector(sel).getBoundingClientRect();
    return {
      x: 0, y: Math.max(0, Math.round(r.y) - 8),
      width: Math.round(Math.min(r.width + 320, document.documentElement.clientWidth)),
      height: Math.round(Math.min(r.height + 80, document.documentElement.clientHeight)),
    };
  }, sel);
}

// Chromium only: how fast the page may send, so the meter is caught part
// way up rather than full at once.
async function throttle(ms) {
  if (b.name !== 'chromium') return;
  const cdp = await b.page.context().newCDPSession(b.page);
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: 5, downloadThroughput: -1, uploadThroughput: ms === null ? -1 : THROTTLE,
  });
}

test('a dropped file stands in the list while its bytes go up', async () => {
  const p = b.page;
  await throttle(THROTTLE);
  const before = await listBox(p);
  await shot(p, 'list-before');
  const clip = await clipOf(p, '#files-body');

  // chilly.txt sorts between charlie.txt and delta.txt, so it makes room
  // in the middle of the list.
  await watchSkels(p);
  await drop(p, [{ name: 'chilly.txt', size: 400000, type: 'text/plain' }]);
  await waiting(p, ['chilly.txt']);

  // The meter's levels, one look at a time, each one a frame of the clip:
  // the room opening is in the first of them, the filling in the rest.
  let frame = 0;
  const step = () => shot(p, 'frame-' + String(frame++).padStart(2, '0'), null);
  const levels = [];
  for (let i = 0; i < 30 && levels[levels.length - 1] !== '100%'; i++) {
    levels.push(await level(p, 'chilly.txt'));
    await step();
    await sleep(60);
  }

  const spread = await seenSkels(p);
  assert.deepEqual(spread.map((a) => [a.what, a.first.height]), [['row', '0px']], 'the row was seen growing open');
  const during = await listBox(p);
  assert.deepEqual(during.map((r) => r.name), ['alpha.txt', 'bravo.txt', 'charlie.txt', 'chilly.txt', 'delta.txt']);
  // It counts as one of the folder's files the whole time it is on its
  // way, the same as it does once it is there.
  assert.equal(await p.textContent('#summary'), '5 files, 2 photos', 'its bytes count in the summary');
  const held = during.find((r) => r.name === 'chilly.txt');
  assert.ok(held.up, 'it stands in for a file the folder doesn\'t have yet');
  assert.ok(held.height > 0, 'and its row has the height a row goes by');
  const moved = (name) => during.find((r) => r.name === name).top - before.find((r) => r.name === name).top;
  assert.ok(moved('delta.txt') >= held.height - 2, 'the file below made room');
  assert.equal(moved('charlie.txt'), 0, 'the ones above didn\'t move');
  assert.equal(await p.locator('#files-body .row.up-skel a').count(), 0, 'nothing to open yet');

  // The meter climbs from the bottom as the bytes go, saying the same as
  // the card beside it.
  const gone = levels.filter((h) => h !== null && h !== '0%');
  assert.ok(gone.length, 'a meter that filled: ' + levels.join(' '));
  if (b.name === 'chromium') {
    assert.ok(gone.length > 1, 'seen part way up, not jumped to full: ' + levels.join(' '));
    const top = (h) => parseInt(h, 10);
    assert.deepEqual(gone.map(top), gone.map(top).sort((x, y) => x - y), 'and only ever going up');
  }
  assert.equal(levels[levels.length - 1], '100%', 'all of it is up');
  assert.match(await p.evaluate(() => document.querySelector('.row.up-skel .up-words').textContent),
    /Sending|server is taking it|Adds in/, 'the row says what the card says');
  await shot(p, 'list-full', clip);

  // Its time is up: the file joins the folder, and its row is built like
  // every other file's, in the place it held. The wait counting down and
  // the turn to solid are the last frames of the clip.
  if (SHOTS) {
    for (let i = 0; i < 6; i++) {
      await step();
      await sleep(900);
    }
  }
  await p.waitForFunction(() => !document.querySelector('.row.up-skel'), null, { timeout: DELAY * 1000 + 8000 });
  await throttle(null);
  if (SHOTS) {
    for (let i = 0; i < 5; i++) await step();
  }
  const after = await listBox(p);
  assert.deepEqual(after.map((r) => r.name), ['alpha.txt', 'bravo.txt', 'charlie.txt', 'chilly.txt', 'delta.txt'], 'nothing moved');
  assert.equal(after.find((r) => r.name === 'chilly.txt').up, false, 'a file the folder has now');
  assert.equal(await p.locator('#files-body .row').filter({ has: p.locator('.row-main', { hasText: 'chilly.txt' }) })
    .locator('a.row-main').count(), 1, 'a row like any other file\'s');
  assert.ok(fs.existsSync(path.join(srv.dir, 'chilly.txt')), 'the file is on disk');
  await shot(p, 'list-solid');
});

test('a photo waits among the tiles, and a cancel closes the grid back', async () => {
  const p = b.page;
  const before = await tileBox(p);
  assert.equal(before.length, 2);
  await throttle(THROTTLE);
  await watchSkels(p);
  await drop(p, [{ name: 'aaa-hotel.jpg', size: 90000, type: 'image/jpeg' }]);
  const tileClip = await clipOf(p, '#media');
  if (SHOTS) {
    for (let i = 0; i < 8; i++) {
      await shot(p, 'tile-' + String(i).padStart(2, '0'), null);
      await sleep(50);
    }
  }
  await waiting(p, ['aaa-hotel.jpg']);
  const sprung = await seenSkels(p);
  assert.deepEqual(sprung.map((a) => [a.what, a.first.transform]), [['tile', 'scale(.4)']], 'the tile was seen springing in');
  const during = await tileBox(p);
  assert.deepEqual(during.map((t) => t.name), ['aaa-hotel.jpg', 'photo-00000.png', 'photo-00001.png'], 'among the grid\'s items');
  assert.ok(during[0].up, 'standing in for a photo the folder doesn\'t have yet');
  assert.ok(during[1].left > before[0].left, 'the photos beside it made room');
  assert.equal(await p.locator('#files-body .row.up-skel').count(), 0, 'not in the file list too');
  assert.equal(await p.locator('#media .tile.up-skel a[href]').count(), 0, 'nothing to open yet');
  assert.ok(await level(p, 'aaa-hotel.jpg'), 'with a meter of its own');
  assert.match(await p.evaluate(() => document.querySelector('.tile.up-skel .up-words').textContent),
    /Sending|server is taking it|Adds in/, 'the tile says what the card says');
  await shot(p, 'tile-spread', tileClip);

  // Calling it off: the card's Cancel, the tile shrinks away, and the grid
  // closes back over the place it held.
  await watchSkels(p);
  await card(p, 'aaa-hotel.jpg').locator('.up-act').click();
  if (SHOTS) {
    for (let i = 0; i < 8; i++) {
      await shot(p, 'tile-out-' + String(i).padStart(2, '0'), null);
      await sleep(50);
    }
  }
  await p.waitForFunction(() => !document.querySelector('.tile.up-skel'), null, { timeout: 4000 });
  await throttle(null);
  const out = await seenSkels(p);
  assert.deepEqual(out.map((a) => [a.what, a.first.transform]), [['tile', 'scale(1)']], 'seen closing over it');
  assert.deepEqual(await tileBox(p), before, 'back where the photos were');
  assert.ok(!fs.existsSync(path.join(srv.dir, 'aaa-hotel.jpg')), 'and nothing was written');
  await shot(p, 'tile-cancelled');
});

test('a file the server won\'t take holds its place, red, until the panel goes', async () => {
  const p = b.page;
  await p.goto('about:blank');
  srv.close();
  srv = await serve({
    photos: 0,
    files: { 'alpha.txt': 'first\n', 'bravo.txt': 'second\n' },
    args: WRITE.concat(['-write.upload.maxbytes=1000']),
  });
  await p.goto(srv.url);
  await p.waitForSelector('#files-body .row');
  const before = await listBox(p);
  await drop(p, [{ name: 'large.txt', size: 60000, type: 'text/plain' }]);
  await p.waitForFunction(() => !!document.querySelector('.row.up-skel.up-bad'), null, { timeout: 5000 });
  const row = await p.evaluate(() => {
    const el = document.querySelector('.row.up-skel');
    return {
      name: el._file.name, top: Math.round(el.getBoundingClientRect().top),
      words: el.querySelector('.up-words').textContent, meter: el.querySelector('.up-meter i').style.height,
    };
  });
  assert.equal(row.name, 'large.txt');
  assert.match(row.words, /big|Couldn/i, 'why, in the row as well as the card: ' + row.words);
  assert.equal(row.meter, '100%', 'it did get through, the server just wouldn\'t keep it');
  assert.equal(await p.evaluate(() => document.querySelectorAll('#files-body .row').length), 3, 'it keeps its place');
  assert.ok(row.top > before[before.length - 1].top, 'at the end of the list, where it sorts');
  await shot(p, 'list-refused');
  // The panel goes when its cards have settled, and the listing closes
  // back over the red place it held.
  await p.waitForFunction(() => !document.querySelector('.row.up-skel'), null, { timeout: 12000 });
  assert.deepEqual((await listBox(p)).map((r) => r.name), before.map((r) => r.name), 'the listing closes over it');
  assert.ok(!fs.existsSync(path.join(srv.dir, 'large.txt')), 'and nothing was written');
});

test('the page had nothing wrong about it', async () => {
  assert.deepEqual(b.problems, []);
});
