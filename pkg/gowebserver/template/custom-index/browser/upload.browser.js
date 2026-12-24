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
// meter in it fills from the bottom as its bytes go up, and as the file
// joins the folder its skeleton is posted up into a solid entry, in the
// place it held - the reverse of the fall a delete takes. Calling a file
// off while it is still going out, or a file the server won't take, takes
// the place away again.
//
// In Chromium the drop's upload is throttled, so that the meter is caught
// part way up. UPLOAD_SCREENSHOTS=dir saves what the page looks like at
// every step, and the frames of one drop spreading, filling and landing,
// for the pull request.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { serve, open } = require('../../browser.js');

const WRITE = ['-write.enabled', '-write.upload.enabled'];
// What a throttled upload sends in a second: 400 kB takes about a second
// and a half of it, so the meter is seen climbing.
const THROTTLE = 300 * 1024;
const SHOTS = process.env.UPLOAD_SCREENSHOTS || '';

let srv, b;

test.before(async () => {
  // A capture run draws the page narrower and at two pixels per CSS
  // pixel, so the clip bands around the listing read well; the tests
  // themselves see the plain desktop view.
  b = await open(SHOTS ? { viewport: { width: 780, height: 780 }, deviceScaleFactor: 2 }
    : { viewport: { width: 1000, height: 760 } });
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

// Waits for the meter of the skeleton named to climb to n percent, so that
// the stills and the assertions see a meter part way up instead of whatever
// the clock happens to say. Nothing is timed to a moment here: a slow run
// waits, it doesn't miss the state. Only Chromium can be sent slowly, so
// elsewhere the bytes are away before a look can be taken, and waiting for
// the climb would be waiting for something that never happens.
const meterTo = async (p, name, n) => {
  if (b.name !== 'chromium') return;
  const seen = await p.waitForFunction(([name, n]) => {
    const el = Array.from(document.querySelectorAll('.row.up-skel, .tile.up-skel'))
      .find((e) => ((e._file || e._item) || {}).name === name);
    if (!el) return 'the file joined before its meter got there';
    return parseFloat(el.querySelector('.up-meter i').style.height) >= n;
  }, [name, n], { timeout: 8000 });
  const why = await seen.jsonValue();
  assert.equal(why, true, name + ': ' + why);
};

// Watching a meter from inside the page, every so often, so that no step
// of it is missed between one look from outside and the next.
const trackMeter = (p, name) => p.evaluate((name) => {
  window.upLevels = [];
  clearInterval(window.upMeterTimer);
  window.upMeterTimer = setInterval(() => {
    const el = Array.from(document.querySelectorAll('.row.up-skel, .tile.up-skel'))
      .find((e) => ((e._file || e._item) || {}).name === name);
    const fill = el && el.querySelector('.up-meter i');
    const h = fill ? (fill.style.height || '0%') : null;
    const was = window.upLevels[window.upLevels.length - 1];
    if (h !== was && !(h === null && was === '100%')) window.upLevels.push(h);
  }, 40);
}, name);
const meterLevels = (p) => p.evaluate(() => {
  clearInterval(window.upMeterTimer);
  return window.upLevels.filter((h) => h !== null);
});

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

// Every copy of a row or tile set flying up into its place, which is how
// a file that joined is posted up: the row's own name, and how far below
// the window its copy started.
const watchLandings = (p) => p.evaluate(() => {
  window.upLand = [];
  if (window.landWatch) return;
  window.landWatch = Element.prototype.animate;
  Element.prototype.animate = function (frames) {
    if (this.classList.contains('fly-back')) {
      const from = /translate\(0px, (-?\d+)px\)/.exec((frames[0] || {}).transform || '');
      window.upLand.push({ from: from ? +from[1] : null });
    }
    return window.landWatch.apply(this, arguments);
  };
});
const landings = (p) => p.evaluate(() => window.upLand.splice(0, 1e6));

// Waits until each named file stands in the listing as a skeleton.
const waiting = (p, names) => p.waitForFunction((names) => {
  const els = Array.from(document.querySelectorAll('.row.up-skel, .tile.up-skel'));
  return names.every((n) => els.some((e) => ((e._file || e._item) || {}).name === n));
}, names, { timeout: 5000 });

// Waits until each named file is one the folder has, skeleton or no.
const joined = (p, names) => p.waitForFunction((names) => {
  const rows = Array.from(document.querySelectorAll('#files-body .row'));
  const tiles = Array.from(document.querySelectorAll('#media .tile'));
  return names.every((n) => rows.some((r) => r._file.name === n && !r._file.up) ||
    tiles.some((t) => t._item.name === n && !t._item.up));
}, names, { timeout: 8000 });

// The same, asked once, without waiting: has it landed yet?
const isJoined = (p, name) => p.evaluate((name) => {
  const rows = Array.from(document.querySelectorAll('#files-body .row'));
  const tiles = Array.from(document.querySelectorAll('#media .tile'));
  return rows.some((r) => r._file.name === name && !r._file.up) ||
    tiles.some((t) => t._item.name === name && !t._item.up);
}, name);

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

// The band a clip frames: the card named, together with the upload panel
// when one is open — everything the drop touches, and nothing else. Both
// bottom edges are the panel's, so the band doesn't shift as the listing
// grows a row: every frame of a clip is the same box.
async function bandOf(p, sel) {
  return p.evaluate((sel) => {
    const r = document.querySelector(sel).getBoundingClientRect();
    let x = r.x, y = r.y, right = r.x + r.width, bottom = r.y + r.height;
    const q = document.querySelector('.up-panel');
    if (q && !q.hidden) {
      const s = q.getBoundingClientRect();
      x = Math.min(x, s.x); y = Math.min(y, s.y);
      right = Math.max(right, s.x + s.width); bottom = Math.max(bottom, s.y + s.height);
    }
    const pad = 10;
    x = Math.max(0, x - pad); y = Math.max(0, y - pad);
    return {
      x: Math.round(x), y: Math.round(y),
      width: Math.round(Math.min(right + pad, document.documentElement.clientWidth) - x),
      height: Math.round(Math.min(bottom + pad, document.documentElement.clientHeight) - y),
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

// Holding an upload request off the server for a moment, which is the
// same sight as a slow connection: the file standing in the listing while
// it is on its way, with a Cancel that has something to call off.
async function holdUploads(p, ms) {
  const match = (url) => url.pathname.endsWith('/') && url.searchParams.has('upload');
  await p.route(match, async (route) => {
    await sleep(ms);
    try {
      await route.continue();
    } catch (err) { /* the page called it off */ }
  });
  return async () => { await p.unroute(match); };
}

test('a dropped file stands in the list while its bytes go up', async () => {
  const p = b.page;
  const unhold = await holdUploads(p, b.name === 'chromium' ? 600 : 1500);
  await throttle(THROTTLE);
  const before = await listBox(p);
  await shot(p, 'list-before');

  // chilly.txt sorts between charlie.txt and delta.txt, so it makes room
  // in the middle of the list. 900 kB at the throttle's 300 kB/s: three
  // seconds of it on its way, so the frames of a capture run catch the
  // climb and the landing in one go.
  await watchSkels(p);
  await watchLandings(p);
  await drop(p, [{ name: 'chilly.txt', size: 900000, type: 'text/plain' }]);
  // A file the browser names stands in the card behind that kind's icon,
  // drawn as an outline like every other icon of the page.
  const cardIcon = await p.evaluate(() => {
    const el = document.querySelector('.up-card .up-thumb .up-icon');
    const cs = getComputedStyle(el);
    return { icon: el.querySelector('use').getAttribute('href'), fill: cs.fill, stroke: cs.stroke };
  });
  assert.deepEqual(cardIcon.icon, '#icon-text', 'the kind the browser named');
  assert.equal(cardIcon.fill, 'none', 'and not a filled blob');
  assert.notEqual(cardIcon.stroke, 'none', JSON.stringify(cardIcon));
  await waiting(p, ['chilly.txt']);

  // The band every frame of the clip shows, measured once the skeleton
  // and the panel are both up so it never moves.
  const band = await bandOf(p, '#files');

  // Half a second in, with all its bytes still to come, is what the drop
  // looks like: the row it holds, the room the files around it made.
  await sleep(400);
  const spread = await seenSkels(p);
  const grown = spread.filter((a) => a.what === 'row' && a.first.height === '0px');
  const risen = spread.filter((a) => a.what === 'row' && /translateY/.test((a.first || {}).transform || ''));
  assert.equal(grown.length, 1, 'the row was seen growing open: ' + JSON.stringify(spread));
  assert.equal(risen.length, 1, 'and the skeleton was posted up into the room');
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
  assert.ok(await level(p, 'chilly.txt') !== null, 'and a meter of its own, waiting to fill');
  assert.match(await p.evaluate(() => document.querySelector('.row.up-skel .up-words').textContent),
    /Sending|server is taking it/, 'the row says what the card says');
  // The still of the row half full: waited for, not guessed at.
  await meterTo(p, 'chilly.txt', 45);
  await shot(p, 'list-midfill', band);

  // The meter's levels, watched from inside the page while the clip's
  // frames are taken one at a time: the filling in them, the landing at
  // the end. Only Chromium can be told to send slowly, so the climb is
  // Chromium's to show; elsewhere the meter is there at the start and the
  // bytes are away before a look can be taken.
  await trackMeter(p, 'chilly.txt');
  let frame = 0;
  const step = () => shot(p, 'frame-' + String(frame++).padStart(2, '0'), band);
  for (let i = 0; i < 40 && !(await isJoined(p, 'chilly.txt')); i++) {
    await step();
    await sleep(70);
  }
  if (SHOTS) {
    for (let i = 0; i < 8; i++) {
      await step();
      await sleep(120);
    }
  }
  const levels = await meterLevels(p);
  if (b.name === 'chromium') {
    const gone = levels.filter((h) => h !== '0%');
    const top = (h) => parseInt(h, 10);
    assert.ok(gone.length > 2, 'the meter seen part way up, not jumped to full: ' + levels.join(' '));
    assert.deepEqual(gone.map(top), gone.map(top).sort((x, y) => x - y), 'and only ever going up');
    assert.ok(top(gone[gone.length - 1]) >= 50, 'well on its way at the last look: ' + levels.join(' '));
  }
  await step();
  await joined(p, ['chilly.txt']);
  await throttle(null);
  await unhold();
  const up = await landings(p);
  assert.equal(up.length, 1, 'the entry was posted up into its place');
  assert.ok(up[0].from > 100, 'starting from below the window, like a take-back: ' + JSON.stringify(up[0]));
  const after = await listBox(p);
  assert.deepEqual(after.map((r) => r.name), ['alpha.txt', 'bravo.txt', 'charlie.txt', 'chilly.txt', 'delta.txt'], 'nothing moved');
  assert.equal(after.find((r) => r.name === 'chilly.txt').up, false, 'a file the folder has now');
  assert.equal(await p.locator('#files-body .row').filter({ has: p.locator('.row-main', { hasText: 'chilly.txt' }) })
    .locator('a.row-main').count(), 1, 'a row like any other file\'s');
  assert.ok(fs.existsSync(path.join(srv.dir, 'chilly.txt')), 'the file is on disk');
  await shot(p, 'list-solid', band);
});

test('a photo waits among the tiles, and a cancel closes the grid back', async () => {
  const p = b.page;
  // A page of its own: the run before this one has its upload panel open
  // with a card in it, and this test counts the panel's cards.
  await p.reload();
  await p.waitForSelector('#files-body .row');
  await p.waitForSelector('#media .tile');
  // The clips of this one frame the grid, so bring it fully on screen
  // first and take the measurements after that.
  await p.evaluate(() => document.querySelector('#media').scrollIntoView({ behavior: 'instant', block: 'start' }));
  const before = await tileBox(p);
  assert.equal(before.length, 2);
  await throttle(THROTTLE);
  // The request is held off the server so the tile is seen in flight: its
  // spread, its stand-in icon and its meter. Chromium has a throttle as
  // well, so a short hold is enough there; the run that takes frames spends
  // longer inside them. The other browsers can't be sent slowly, so their
  // request is held for the whole of the in-flight part.
  const unhold = await holdUploads(p, b.name === 'chromium' ? (SHOTS ? 1200 : 600) : (SHOTS ? 8000 : 4000));
  await watchSkels(p);
  // 1.2 MB at the throttle's 300 kB/s: several seconds of it on its way, so
  // the frames of a capture run all land while the tile is still a skeleton.
  await drop(p, [{ name: 'aaa-hotel.jpg', size: 1200000, type: 'image/jpeg' }]);
  const tileBand = await bandOf(p, '#media');
  if (SHOTS) {
    // The panel sits over the grid's right-hand tiles, which is the part
    // of the grid a clip of this needs to see, so the captures fold it to
    // its line of words first.
    await p.locator('.up-fold').click();
    await sleep(250);
    for (let i = 0; i < 18; i++) {
      await shot(p, 'tile-' + String(i).padStart(2, '0'), tileBand);
      await sleep(40);
    }
    // and open it again, since what comes next is its Cancel.
    await p.locator('.up-fold').click();
    await sleep(250);
  }
  await waiting(p, ['aaa-hotel.jpg']);
  const sprung = await seenSkels(p);
  assert.deepEqual(sprung.map((a) => [a.what, a.first.transform]), [['tile', 'translateY(14px) scale(.4)']], 'the tile was seen springing in');
  const during = await tileBox(p);
  assert.deepEqual(during.map((t) => t.name), ['aaa-hotel.jpg', 'photo-00000.png', 'photo-00001.png'], 'among the grid\'s items');
  assert.ok(during[0].up, 'standing in for a photo the folder doesn\'t have yet');
  assert.ok(during[1].left > before[0].left, 'the photos beside it made room');
  assert.equal(await p.locator('#files-body .row.up-skel').count(), 0, 'not in the file list too');
  assert.equal(await p.locator('#media .tile.up-skel a[href]').count(), 0, 'nothing to open yet');
  assert.ok(await level(p, 'aaa-hotel.jpg'), 'with a meter of its own');
  assert.match(await p.evaluate(() => document.querySelector('.tile.up-skel .up-words').textContent),
    /Sending|server is taking it/, 'the tile says what the card says');

  // What it stands behind is the folder's own photo icon, big enough to
  // read as the picture that is coming: the same icon a photo of the
  // folder's own has, at a good share of the tile.
  await sleep(400); // the tile is still springing in
  const glyph = await p.evaluate(() => {
    const use = document.querySelector('.tile.up-skel .up-glyph use');
    const svg = document.querySelector('.tile.up-skel .up-glyph svg');
    const cs = getComputedStyle(svg);
    const tile = document.querySelector('.tile.up-skel').getBoundingClientRect();
    return {
      id: use.getAttribute('href'),
      // The box the icon is drawn in, not the box on the screen: the tile
      // is still springing, and a scale would make this look smaller than
      // the icon is.
      width: Math.round(parseFloat(cs.width)),
      fill: cs.fill, stroke: cs.stroke, tile: Math.round(tile.width),
    };
  });
  assert.equal(glyph.id, '#icon-image', 'the generic icon, not a blank tile');
  assert.equal(glyph.fill, 'none', 'drawn as an outline, like every other icon of the page');
  assert.notEqual(glyph.stroke, 'none', 'and not a filled blob: ' + JSON.stringify(glyph));
  assert.ok(glyph.width >= 40, 'and drawn well larger than the old 30px mark: ' +
    glyph.width + 'px in a ' + glyph.tile + 'px tile');
  await shot(p, 'tile-spread', tileBand);
  // One more look with the meter well up the tile: the still a reviewer can
  // read next to the clip. Waited for, so a slow run still gets it and a
  // fast one doesn't miss it.
  await meterTo(p, 'aaa-hotel.jpg', 45);
  await shot(p, 'tile-fill', tileBand);

  // Calling it off: the card's Cancel, the tile shrinks away, and the grid
  // closes back over the place it held. This is still mid-flight: 45% of
  // 1.2 MB at 300 kB/s is a third of the way through the upload.
  await watchSkels(p);
  assert.equal(await card(p, 'aaa-hotel.jpg').locator('.up-act').textContent(), 'Cancel',
    'still on its way, so its card still offers a Cancel rather than a Trash');
  await card(p, 'aaa-hotel.jpg').locator('.up-act').click();
  await unhold();
  if (SHOTS) {
    for (let i = 0; i < 8; i++) {
      await shot(p, 'tile-out-' + String(i).padStart(2, '0'), tileBand);
      await sleep(50);
    }
  }
  await p.waitForFunction(() => !document.querySelector('.tile.up-skel'), null, { timeout: 4000 });
  await throttle(null);
  const out = await seenSkels(p);
  assert.deepEqual(out.map((a) => [a.what, a.first.transform]), [['tile', 'scale(1)']], 'seen closing over it');
  assert.deepEqual(await tileBox(p), before, 'back where the photos were');
  assert.ok(!fs.existsSync(path.join(srv.dir, 'aaa-hotel.jpg')), 'and nothing was written');
  await shot(p, 'tile-cancelled', tileBand);
});

// What the reviewer ran into: dropping a second lot while the first is
// still on its way. Every file stands in at once, every one of them goes
// out, and they all join - the second under its own name when the folder
// already has that name.
test('two drops at once all join, the second under its own name', async () => {
  const p = b.page;
  await p.goto('about:blank');
  srv.close();
  srv = await serve({
    photos: 0,
    files: { 'alpha.txt': 'first\n', 'echo.txt': 'fifth\n' },
    args: WRITE,
  });
  await p.goto(srv.url);
  await p.waitForSelector('#files-body .row');
  await throttle(THROTTLE);
  // Both lots have to be in the air at the same time, in every browser,
  // which is what holding the requests to the server does.
  const unhold = await holdUploads(p, 1200);

  await drop(p, [{ name: 'bravo.txt', size: 400000, type: 'text/plain' }, { name: 'charlie.txt', size: 400000, type: 'text/plain' }]);
  await waiting(p, ['bravo.txt', 'charlie.txt']);
  assert.equal(await level(p, 'bravo.txt'), '0%', 'the first lot is still going out');
  await shot(p, 'batch-one', await bandOf(p, '#files'));

  // A second drop while the first is in the air, one of the files with a
  // name the folder already has.
  await drop(p, [{ name: 'echo.txt', size: 2000, type: 'text/plain' }, { name: 'delta.txt', size: 400000, type: 'text/plain' }]);
  await waiting(p, ['bravo.txt', 'charlie.txt', 'echo.txt', 'delta.txt']);
  assert.equal(await p.locator('#files-body .row.up-skel').count(), 4, 'four places held at once');
  await shot(p, 'batch-two', await bandOf(p, '#files'));
  if (SHOTS) {
    // Four places held and joining at their own times: a burst across
    // the whole of it, so the clip shows all four standing in the
    // listing together, filling, and being posted up one after another.
    // The panel folds first: it sits over the rows this clip is about.
    await p.locator('.up-fold').click();
    await sleep(250);
    const band = await bandOf(p, '#files');
    for (let i = 0; i < 20; i++) {
      await shot(p, 'batch-run-' + String(i).padStart(2, '0'), band);
      if (!(await p.locator('#files-body .row.up-skel').count())) break;
      await sleep(150);
    }
    await p.locator('.up-fold').click();
    await sleep(250);
  }

  await joined(p, ['bravo.txt', 'charlie.txt', 'delta.txt']);
  await p.waitForFunction(() => {
    const names = Array.from(document.querySelectorAll('#files-body .row')).map((r) => r._file.name);
    return names.includes('echo_1.txt');
  }, null, { timeout: 8000 });
  await throttle(null);

  assert.deepEqual((await listBox(p)).map((r) => r.name),
    ['alpha.txt', 'bravo.txt', 'charlie.txt', 'delta.txt', 'echo.txt', 'echo_1.txt'],
    'all of them, and the name that was taken came through with a counter');
  assert.equal(await p.locator('.up-card.up-bad').count(), 0, 'nothing was refused');
  const said = await p.evaluate(() => {
    const t = document.querySelector('.toast');
    return t && t.classList.contains('show') ? t.textContent : '';
  });
  assert.equal(said, '', 'and nothing had to be said about it: ' + said);
  assert.equal(await p.textContent('#summary'), '6 files', 'the summary counts them');
  for (const name of ['bravo.txt', 'charlie.txt', 'delta.txt', 'echo_1.txt']) {
    assert.ok(fs.existsSync(path.join(srv.dir, name)), name + ' is on disk');
  }
  await shot(p, 'batch-done', await bandOf(p, '#files'));
  await unhold();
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
  assert.match(row.words, /big|Couldn't/i, 'why, in the row as well as the card: ' + row.words);
  assert.equal(await p.evaluate(() => document.querySelectorAll('#files-body .row').length), 3, 'it keeps its place');
  assert.ok(row.top > before[before.length - 1].top, 'at the end of the list, where it sorts');
  await shot(p, 'list-refused', await bandOf(p, '#files'));
  // The panel goes when its cards have settled, and the listing closes
  // back over the red place it held.
  await p.waitForFunction(() => !document.querySelector('.row.up-skel'), null, { timeout: 12000 });
  assert.deepEqual((await listBox(p)).map((r) => r.name), before.map((r) => r.name), 'the listing closes over it');
  assert.ok(!fs.existsSync(path.join(srv.dir, 'large.txt')), 'and nothing was written');
});

test('the page had nothing wrong about it', async () => {
  assert.deepEqual(b.problems, []);
});
