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

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { page, load } = require('../../harness.js');

// An entry of the list as the page is sent it: [kind, url, name, icon,
// size, date], where kind 2 is a folder and 3 an archive.
const KINDS = { file: 0, folder: 2, archive: 3 };
function entry(name, kind) {
  return [KINDS[kind], encodeURIComponent(name), name, kind === 'file' ? 'text' : 'folder', 10, '2024-01-01'];
}

// The query hover-panel.js asks for a mouse or trackpad.
const FINE = '(hover: hover) and (pointer: fine), (any-hover: hover) and (any-pointer: fine)';

// A page listing rows, whose server answers ?preview with previews[folder].
// seen(i) brings the i-th observed row near the screen.
function setup(rows, covers, opts) {
  opts = opts || {};
  const asked = [];
  let observer = null;
  // What a PIP hands to the slideshow (full()); it is a stand-in here.
  const hands = [];
  const pg = page('<p id="summary"></p><p id="no-match" hidden></p><div id="files-body"></div>', {
    media: opts.media || { [FINE]: true },
    globals: {
      grid: null,
      slideshow: {
        open: (list, pos, tile, autoplay, at) => hands.push({ list, pos, tile, autoplay, at }),
        isOpen: () => false,
        dock: { current: () => null },
      },
      GOWS: { sort: 'name', thumbs: opts.thumbs !== false, videoThumbs: opts.videoThumbs !== false, files: rows.map((r) => entry(r[0], r[1])), media: [], diag: '' },
      IntersectionObserver: class {
        constructor(fn) { this.fn = fn; this.rows = []; observer = this; }
        observe(el) { this.rows.push(el); }
        unobserve(el) { this.rows = this.rows.filter((r) => r !== el); }
      },
      fetch(url) {
        asked.push(url);
        const name = decodeURIComponent(url.replace(/\/\?preview$/, ''));
        const c = covers[name];
        return Promise.resolve({ ok: !!c, json: () => Promise.resolve(c) });
      },
    },
  });
  // The stand-in browser has no layout: a strip is as wide as the test
  // says (opts.room, 400 px by default).
  // A canvas gives back, in every pixel, the color opts.colors has for
  // the thumbnail drawn into it last (gray when it has none).
  const create = pg.document.createElement.bind(pg.document);
  pg.document.createElement = (tag) => {
    if (tag === 'canvas') {
      let last = null;
      const node = { width: 0, height: 0 };
      node.getContext = () => ({
        clearRect() { last = null; },
        drawImage(pic) { last = pic; },
        getImageData() {
          const rgb = (last && (opts.colors || {})[last.src]) || [128, 128, 128];
          const data = new Uint8ClampedArray(node.width * node.height * 4);
          for (let i = 0; i < data.length; i += 4) data.set(rgb.concat(255), i);
          return { data };
        },
      });
      return node;
    }
    const el = create(tag);
    // Only in the page: a strip out of it has no room, as in a browser.
    if (tag === 'span') {
      Object.defineProperty(el, 'clientWidth', { get: () => (el.isConnected ? (opts.room === undefined ? 400 : opts.room) : 0) });
    }
    return el;
  };
  const d = load(pg, ['page-theme/hover-panel.js', 'custom-index/util.js', 'custom-index/diag.js', 'custom-index/thumbs.js', 'custom-index/data.js',
    'custom-index/pip.js', 'custom-index/folders.js', 'custom-index/accent.js', 'custom-index/list.js'], ['applyFilter', 'fileList', 'folderPreviews']);
  d.applyFilter('');
  const rowsEl = pg.document.querySelectorAll('.row');
  return {
    pg, asked, hands, rows: rowsEl, fileList: d.fileList, applyFilter: d.applyFilter, previews: d.folderPreviews,
    // The rows as they are now, once the list has built them again.
    current: () => pg.document.querySelectorAll('.row'),
    observed: () => observer ? observer.rows.slice() : [],
    seen: (els) => observer.fn(els.map((target) => ({ target, isIntersecting: true }))),
    settle: async () => { for (let i = 0; i < 5; i++) await pg.settle(); },
  };
}

const it = (file, video) => (video ? { file, video: true } : { file });
const many = (n) => Array.from({ length: n }, (_, i) => it('p' + (i + 1) + '.jpg'));
const COVERS = {
  'Trip': { items: [it('a b.jpg'), it('c.jpg'), it('d.jpg')] },
  'Clips': { items: [it('one.mp4', true), it('two.mp4', true)] },
  'Years': { items: [it('2024/x.jpg')] },
  'Mixed': { items: [it('p.jpg'), it('v.mp4', true)] },
  'Empty': { items: [] },
  'Big': { items: many(20) },
};

const strip = (row) => row.querySelector('.row-strip');
const chip = (row) => row.querySelector('.chip');
// Whether the folder's icon has its photos' color (folders.js paint).
const tinted = (row) => chip(row).classList.contains('tinted');
const stripImgs = (row) => (strip(row) ? strip(row).querySelectorAll('img') : []);

test('only folders are watched: not files, not archives', () => {
  const t = setup([['Trip', 'folder'], ['notes.txt', 'file'], ['pics.zip', 'archive'], ['Clips', 'folder']], COVERS);
  assert.deepEqual(t.observed().map((r) => r.querySelector('.name').textContent), ['Trip', 'Clips']);
});

test('a folder is asked about once it comes near the screen, not before', async () => {
  const t = setup([['Trip', 'folder'], ['Clips', 'folder']], COVERS);
  await t.settle();
  assert.deepEqual(t.asked, []);
  t.seen([t.rows[0]]);
  await t.settle();
  assert.deepEqual(t.asked, ['Trip/?preview']);
  assert.equal(t.observed().length, 1, 'and is no longer watched');
});

test('a strip of the folder\'s photos goes between its name and its size, through the thumbnail queue', async () => {
  const t = setup([['Trip', 'folder']], COVERS);
  t.seen([t.rows[0]]);
  await t.settle();
  const row = t.rows[0];
  const s = strip(row);
  assert.ok(s, 'a strip');
  assert.equal(s.getAttribute('aria-hidden'), 'true');
  assert.ok(s.nextSibling === row.querySelector('.meta'), 'between the name and the size');
  assert.ok(row.classList.contains('has-strip'));
  // Heavy thumbnails: two of HTTP/1.1's four slots at a time.
  assert.deepEqual(t.pg.requests.map((r) => r.url), ['Trip/a%20b.jpg', 'Trip/c.jpg'].map((u) => u + '?width=128&height=128&fit=outside'));
  assert.equal(stripImgs(row).length, 3, 'all three in the strip, the third waiting its turn');
  assert.ok(row.querySelector('.chip svg'), 'the folder icon stays');
  assert.equal(row.querySelector('.size').textContent, 'Folder', 'and so does "Folder"');
});

test('only as many as fit are loaded, and one more for the edge it fades out at', async () => {
  const t = setup([['Big', 'folder']], COVERS, { room: 300 }); // 6 of 44 px, and a bit
  t.seen([t.rows[0]]);
  await t.settle();
  assert.equal(stripImgs(t.rows[0]).length, 7);
  assert.ok(strip(t.rows[0]).classList.contains('fade'));
});

test('a new density makes the strips again at its thumbnails\' size, keeping the icon\'s color', async () => {
  const t = setup([['Big', 'folder']], COVERS, { room: 300, colors: { [thumb('Big', 'p1.jpg')]: [0, 90, 255] } });
  t.seen([t.rows[0]]);
  await t.settle();
  await arriveAll(t);
  assert.equal(stripImgs(t.rows[0]).length, 7, '40 px thumbnails: 6 fit, and one more');
  assert.ok(tinted(t.rows[0]));
  // Compact: 28 px thumbnails (DENSITIES in util.js).
  t.pg.document.documentElement.dataset.density = 'compact';
  t.previews.restrip(t.fileList.rows());
  assert.equal(stripImgs(t.rows[0]).length, 10, '9 of 32 px fit, and one more');
  assert.ok(tinted(t.rows[0]), 'the icon keeps its color');
  assert.ok(t.rows[0].classList.contains('has-strip'));
  assert.equal(t.pg.document.querySelectorAll('.row-strip').length, 1, 'one strip, the old one gone');
});

test('a name too long to leave room gets no strip', async () => {
  const t = setup([['Big', 'folder']], COVERS, { room: 0 });
  t.seen([t.rows[0]]);
  await t.settle();
  assert.ok(strip(t.rows[0]) === null);
  assert.ok(!t.rows[0].classList.contains('has-strip'));
  assert.deepEqual(t.pg.requests, []);
});

test('each thumbnail fades in once it has arrived; one that fails goes', async () => {
  const t = setup([['Trip', 'folder']], COVERS);
  t.seen([t.rows[0]]);
  await t.settle();
  const imgs = stripImgs(t.rows[0]);
  assert.ok(imgs.every((img) => !img.classList.contains('ready')), 'hidden until loaded');
  imgs[0].fire('load');
  imgs[1].fire('error');
  t.pg.frame();
  await t.settle();
  imgs[2].fire('load'); // the next batch
  t.pg.frame();
  assert.deepEqual(stripImgs(t.rows[0]).map((img) => img.classList.contains('ready')), [true, true]);
});

test('videos need video thumbnails', async () => {
  const t = setup([['Clips', 'folder'], ['Mixed', 'folder']], COVERS, { videoThumbs: false });
  t.seen([...t.rows]);
  await t.settle();
  assert.ok(strip(t.rows[0]) === null, 'no strip of videos that can\'t be shown');
  assert.equal(stripImgs(t.rows[1]).length, 1, 'only the photo');
});

test('a strip from a folder below; none for an empty folder', async () => {
  const t = setup([['Years', 'folder'], ['Empty', 'folder']], COVERS);
  t.seen([...t.rows]);
  await t.settle();
  assert.equal(t.pg.requests[0].url, 'Years/2024/x.jpg?width=128&height=128&fit=outside');
  assert.ok(strip(t.rows[1]) === null);
});

test('a couple of folders are asked about at a time', async () => {
  const t = setup([['Trip', 'folder'], ['Clips', 'folder'], ['Years', 'folder'], ['Mixed', 'folder']], COVERS);
  t.seen([...t.rows]);
  assert.equal(t.asked.length, 2);
  await t.settle();
  assert.equal(t.asked.length, 4, 'the rest once those are answered');
});

test('without thumbnails nothing is asked', async () => {
  const t = setup([['Trip', 'folder']], COVERS, { thumbs: false });
  assert.deepEqual(t.observed(), []);
});

// Every thumbnail request so far arrives, a batch at a time.
async function arriveAll(t) {
  for (let i = 0; i < 4; i++) {
    t.pg.requests.forEach((r) => { if (r.el._thumb === 'loading') r.el.fire('load'); });
    t.pg.frame();
    await t.settle();
  }
}

const thumb = (folder, file) => folder + '/' + file + '?width=128&height=128&fit=outside';

test('a folder of vivid photos tints its icon, not its row, with their color', async () => {
  const t = setup([['Trip', 'folder']], COVERS, {
    colors: { [thumb('Trip', 'a%20b.jpg')]: [255, 120, 0], [thumb('Trip', 'c.jpg')]: [255, 120, 0], [thumb('Trip', 'd.jpg')]: [128, 128, 128] },
  });
  t.seen([t.rows[0]]);
  await t.settle();
  assert.ok(!tinted(t.rows[0]), 'not before the strip is in');
  await arriveAll(t);
  const row = t.rows[0];
  assert.ok(tinted(row));
  const h = parseFloat(chip(row).style.getPropertyValue('--tint-h'));
  assert.ok(h > 30 && h < 80, 'an orange hue, got ' + h);
  assert.ok(parseFloat(chip(row).style.getPropertyValue('--tint-c')) >= 0.14, 'never a muted one');
  // The icon only: the row itself keeps the list's look, no wash.
  assert.ok(!row.classList.contains('row-accent'), 'the row has no tint class');
  assert.deepEqual([row.style.getPropertyValue('--row-h'), row.style.getPropertyValue('--row-c'), row.style.getPropertyValue('--tint-h')], ['', '', '']);
  assert.equal(row.style.getPropertyValue('background-image') || row.style.backgroundImage || '', '');
});

// The stand-in browser has no stylesheet, so the stylesheet is read: the
// strip's color is the icon's (.chip.tinted), and no rule paints a row
// with it.
test('the stylesheet colors a tinted folder\'s icon, never its row', () => {
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'custom-index.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
  const using = rules.filter((r) => /--tint-[hc]|--row-[hc]\b/.test(r.body));
  assert.deepEqual(using.map((r) => r.sel), ['.chip.tinted'], 'only the icon takes the color');
  assert.match(using[0].body, /--c:\s*oklch\(var\(--accent-l\) var\(--tint-c\) var\(--tint-h\)\)/);
  assert.ok(!rules.some((r) => /row-accent/.test(r.sel)), 'no row-level tint rule is left');
});

test('a folder of gray photos keeps the usual look', async () => {
  const t = setup([['Trip', 'folder']], COVERS);
  t.seen([t.rows[0]]);
  await t.settle();
  await arriveAll(t);
  assert.ok(!tinted(t.rows[0]));
  assert.equal(chip(t.rows[0]).style.getPropertyValue('--tint-h'), '');
});

// ===== A strip's slideshow =====

const DWELL = 600, STEP = 700;
const show = (row) => row.querySelector('.strip-show');
const frames = (row) => show(row).querySelector('.strip-track').querySelectorAll('img');
const shift = (row) => show(row).querySelector('.strip-track').style.transform || '';
const hover = (el, pointerType) => el.fire('pointerover', { pointerType: pointerType || 'mouse' });

// Moves the clock ms on, a half step at a time, every thumbnail asked for
// arriving as it goes: the slideshow steps only onto frames that are in.
async function run(t, ms) {
  for (let left = ms; left > 0; left -= STEP / 2) {
    for (let i = 0; i < 4; i++) await arriveAll(t);
    t.pg.tick(Math.min(STEP / 2, left));
  }
}

// A page whose rows' strips are in, the pointer elsewhere.
async function strips(rows, opts) {
  const t = setup(rows, COVERS, opts);
  t.seen([...t.rows]);
  await t.settle();
  return t;
}

test('resting on a folder with a strip plays its photos over the strip, after a dwell', async () => {
  const t = await strips([['Big', 'folder']]); // 400 px: 9 fit
  const row = t.rows[0];
  hover(row.querySelector('.name'));
  t.pg.tick(DWELL - 1);
  assert.ok(show(row) === null, 'not as the pointer crosses it');
  t.pg.tick(1);
  const panel = show(row);
  assert.ok(panel, 'a panel');
  assert.equal(panel.parentNode, strip(row), 'inside the strip, so it takes the strip\'s box');
  assert.equal(panel.getAttribute('aria-hidden'), 'true');
  t.pg.frame();
  assert.ok(panel.classList.contains('hp-open'), 'revealed a frame later, so it transitions');
  // Every one of the folder's twenty, then the first ones again for the loop.
  assert.equal(frames(row).length, 20 + 10);
  assert.equal(panel.querySelectorAll('button').length + panel.querySelectorAll('a').length, 0, 'no controls');
  assert.equal(strip(row).querySelectorAll('img').length, 10 + 30, 'the strip itself is untouched underneath');
});

test('the slideshow steps along on its own, loads only what is about to show, and loops', async () => {
  const t = await strips([['Big', 'folder']]);
  const row = t.rows[0];
  hover(row);
  t.pg.tick(DWELL);
  const loading = () => frames(row).filter((img) => img._wanted).length;
  assert.equal(loading(), 11, 'what fits, and the next');
  assert.equal(frames(row)[0]._thumbURL, thumb('Big', 'p1.jpg'), 'at the strip\'s own size, from the browser\'s cache');
  await run(t, STEP);
  assert.equal(shift(row), 'translateX(44px)');
  assert.equal(loading(), 12);
  await run(t, STEP * 19);
  assert.equal(shift(row), 'translateX(880px)', 'on the copy of the first');
  await run(t, STEP / 2);
  assert.equal(shift(row), '', 'and back to the start, unseen');
  assert.ok(show(row).querySelector('.strip-track').classList.contains('jump'));
  await run(t, STEP / 2);
  assert.equal(shift(row), 'translateX(44px)', 'round again');
});

test('leaving the row closes the slideshow at once, leaving the strip', async () => {
  const t = await strips([['Big', 'folder'], ['Trip', 'folder']]);
  const row = t.rows[0];
  hover(row);
  t.pg.tick(DWELL);
  t.pg.frame();
  hover(t.pg.document.body);
  t.pg.tick(0);
  assert.ok(!show(row).classList.contains('hp-open'), 'fading out');
  t.pg.tick(STEP * 3);
  assert.ok(show(row) === null, 'and gone');
  assert.ok(strip(row));
});

test('the next row waits out its own dwell: a sweep down the list plays nothing', async () => {
  const t = await strips([['Big', 'folder'], ['Trip', 'folder'], ['Mixed', 'folder']]);
  hover(t.rows[0]);
  t.pg.tick(DWELL);
  const asked = t.pg.requests.length;
  // Rows touch: the pointer goes straight from one to the next.
  hover(t.rows[1]);
  t.pg.tick(0);
  assert.ok(show(t.rows[1]) === null, 'not at once');
  t.pg.tick(DWELL / 3);
  hover(t.rows[2]);
  t.pg.tick(DWELL - 1);
  assert.ok(show(t.rows[1]) === null, 'passed over');
  assert.ok(show(t.rows[2]) === null);
  assert.equal(t.pg.requests.length, asked, 'and nothing was fetched for them');
  t.pg.tick(1);
  assert.ok(show(t.rows[2]), 'the one it rests on plays');
  t.pg.tick(STEP);
  assert.ok(show(t.rows[0]) === null, 'the first is long gone');
});

test('a folder of fewer photos than fit fills every slot, all the way round the loop', async () => {
  const t = await strips([['Trip', 'folder']]); // 3 photos, 9 slots
  const row = t.rows[0];
  hover(row);
  t.pg.tick(DWELL);
  const fr = frames(row);
  assert.ok(fr.length >= 3 + 9 + 1, 'the slots, and one more, wherever the loop is: ' + fr.length);
  fr.forEach((img, i) => assert.equal(img._item.url, ['Trip/a%20b.jpg', 'Trip/c.jpg', 'Trip/d.jpg'][i % 3], 'frame ' + i));
  await run(t, STEP * 3);
  assert.equal(shift(row), 'translateX(132px)', 'on the copy of the start');
  await run(t, STEP / 2);
  assert.equal(shift(row), '', 'and back, seen in the same place');
});

test('closing fades the slideshow out with its pictures in place', async () => {
  const t = await strips([['Trip', 'folder']]);
  const row = t.rows[0];
  hover(row);
  t.pg.tick(DWELL);
  const fr = frames(row);
  await arriveAll(t);
  const loaded = fr.filter((img) => img.classList.contains('ready'));
  assert.ok(loaded.length > 0);
  hover(t.pg.document.body);
  t.pg.tick(0);
  assert.ok(loaded.every((img) => img.src), 'still showing as it fades');
  t.pg.tick(300);
  assert.ok(show(row) === null, 'then gone');
  assert.ok(fr.every((img) => !img._thumb || img._thumb === ''), 'and nothing left loading');
});

test('no slideshow for a finger, without a mouse, with reduced motion, or with one photo', async () => {
  const reduced = '(prefers-reduced-motion: reduce)';
  for (const [why, opts, name, pointer] of [
    ['touch', {}, 'Big', 'touch'],
    ['no fine pointer', { media: {} }, 'Big'],
    ['reduced motion', { media: { [FINE]: true, [reduced]: true } }, 'Big'],
    ['one photo', {}, 'Years'],
  ]) {
    const t = await strips([[name, 'folder']], opts);
    hover(t.rows[0], pointer);
    t.pg.tick(DWELL * 2);
    assert.ok(show(t.rows[0]) === null, why);
  }
});

test('no slideshow for a row with no strip, or before its strip is in', async () => {
  const t = setup([['Big', 'folder']], COVERS);
  hover(t.rows[0]);
  t.pg.tick(DWELL);
  assert.ok(show(t.rows[0]) === null, 'not before');
  const u = await strips([['Big', 'folder']], { room: 0 });
  hover(u.rows[0]);
  u.pg.tick(DWELL);
  assert.ok(strip(u.rows[0]) === null);
});

// The list drops every row and builds them again: a filter that shows
// none of them, then none at all.
function rebuild(t) {
  t.applyFilter('zzz-nothing');
  t.applyFilter('');
}

test('a row built again shows its strip and color once near the screen, without asking again', async () => {
  const t = setup([['Trip', 'folder']], COVERS, {
    colors: { [thumb('Trip', 'a%20b.jpg')]: [255, 120, 0], [thumb('Trip', 'c.jpg')]: [255, 120, 0], [thumb('Trip', 'd.jpg')]: [255, 120, 0] },
  });
  t.seen([t.rows[0]]);
  await t.settle();
  await arriveAll(t);
  assert.ok(tinted(t.rows[0]));
  rebuild(t);
  const row = t.current()[0];
  assert.notEqual(row, t.rows[0], 'a new row');
  assert.ok(strip(row) === null, 'not before it is near the screen');
  assert.deepEqual(t.observed(), [row], 'but watched for it');
  t.seen([row]);
  assert.ok(strip(row), 'then with its strip');
  assert.ok(tinted(row), 'and its color');
  assert.deepEqual(t.asked, ['Trip/?preview'], 'asked once');
});

test('a short list built whole lays out no strip until its row is near the screen', async () => {
  const names = Array.from({ length: 30 }, (_, i) => ['Trip ' + i, 'folder']);
  const covers = {};
  names.forEach((n) => { covers[n[0]] = COVERS.Trip; });
  const t = setup(names, covers);
  t.seen([...t.rows]);
  await t.settle();
  rebuild(t);
  const rows = t.current();
  assert.equal(rows.length, 30);
  assert.equal(rows.filter((r) => strip(r)).length, 0, 'answers are in, but no strip is shown yet');
  t.seen([rows[0], rows[1]]);
  assert.equal(rows.filter((r) => strip(r)).length, 2, 'only the rows that came near');
});

test('a color worked out while the row was built again goes to the new row', async () => {
  const t = setup([['Trip', 'folder']], COVERS, {
    colors: { [thumb('Trip', 'a%20b.jpg')]: [255, 120, 0], [thumb('Trip', 'c.jpg')]: [255, 120, 0], [thumb('Trip', 'd.jpg')]: [255, 120, 0] },
  });
  t.seen([t.rows[0]]);
  await t.settle();
  // Every thumbnail arrives; the last starts the color, and before it's
  // worked out the row is dropped and built again.
  // (Two at a time: two batches.)
  for (let i = 0; i < 2; i++) {
    t.pg.requests.forEach((r) => { if (r.el._thumb === 'loading') r.el.fire('load'); });
    t.pg.frame();
    if (i < 1) await t.settle();
  }
  rebuild(t);
  const row = t.current()[0];
  t.seen([row]);
  assert.ok(strip(row));
  assert.ok(!tinted(row), 'not yet');
  // The color is worked out before the new row's thumbnails are in.
  for (let i = 0; i < 4; i++) { t.pg.frame(); await t.settle(); }
  await arriveAll(t);
  assert.ok(tinted(row), 'the new row has the color');
  assert.ok(parseFloat(chip(row).style.getPropertyValue('--tint-c')) > 0);
});

test('a row dropped before it was asked about is asked about when built again', async () => {
  const t = setup([['Trip', 'folder'], ['Clips', 'folder'], ['Years', 'folder']], COVERS);
  t.seen([...t.rows]); // two asked, one waiting
  rebuild(t);
  await t.settle();
  assert.deepEqual(t.asked, ['Trip/?preview', 'Clips/?preview'], 'the waiting one was dropped with its row');
  assert.deepEqual(t.observed().map((r) => r.querySelector('.name').textContent), ['Years'],
    'the two being asked about aren\'t watched: their answers go to their new rows');
  assert.ok(strip(t.current()[0]), 'an answer for a dropped row shows on the new one');
});

test('a filter keeps the rows that still match, strip and all', async () => {
  const t = await strips([['Big', 'folder'], ['Trip', 'folder'], ['Clips', 'folder']]);
  const big = t.rows[0], s = strip(big);
  const loading = t.pg.requests.filter((r) => r.el._thumb === 'loading').length;
  t.applyFilter('i'); // Big, Trip, Clips all have an i
  t.applyFilter('bi');
  assert.deepEqual(t.current().map((r) => r.querySelector('.name').textContent), ['Big']);
  assert.equal(t.current()[0], big, 'the same row');
  assert.equal(strip(big), s, 'the same strip');
  assert.ok(t.pg.requests.filter((r) => r.el._thumb === 'loading').length <= loading, 'nothing loaded again');
  t.applyFilter('');
  assert.equal(t.current()[0], big, 'and still, once the others are back');
  assert.notEqual(t.current()[1], t.rows[1], 'the others are new');
});

// ===== The slideshow on rows the list builds again =====

test('a row the list built again plays its slideshow, from the strip it got back', async () => {
  const t = await strips([['Big', 'folder']]);
  rebuild(t);
  const row = t.current()[0];
  assert.notEqual(row, t.rows[0], 'a new row');
  t.seen([row]);
  hover(row.querySelector('.name'));
  t.pg.tick(DWELL);
  assert.ok(show(row), 'it plays');
  assert.equal(frames(row).length, 20 + 10);
  assert.deepEqual(t.asked, ['Big/?preview'], 'without asking the server again');
});

test('a filter that keeps the row keeps its slideshow playing', async () => {
  const t = await strips([['Big', 'folder'], ['Trip', 'folder']]);
  const row = t.rows[0];
  hover(row);
  t.pg.tick(DWELL);
  t.pg.frame();
  const panel = show(row);
  t.applyFilter('big');
  assert.equal(t.current()[0], row);
  assert.ok(panel.classList.contains('hp-open'), 'still open');
  await run(t, STEP);
  assert.equal(panel.querySelector('.strip-track').style.transform, 'translateX(44px)', 'and stepping');
});

test('a slideshow closes when the list drops its row, and stops stepping', async () => {
  const t = await strips([['Big', 'folder'], ['Trip', 'folder']]);
  const row = t.rows[0];
  hover(row);
  t.pg.tick(DWELL);
  t.pg.frame();
  const panel = show(row);
  assert.ok(panel.classList.contains('hp-open'));
  const track = panel.querySelector('.strip-track');
  t.applyFilter('trip'); // a filter drops the row under the pointer
  assert.ok(!panel.classList.contains('hp-open'), 'closed');
  assert.ok(!row.classList.contains('hp-anchor'), 'and the hover panel let go of the row');
  t.pg.tick(STEP * 3);
  assert.equal(track.style.transform || '', '', 'no more steps');
  // The row built in its place opens as any other.
  t.applyFilter('');
  const again = t.current()[0];
  t.seen([again]);
  hover(again);
  t.pg.tick(DWELL);
  assert.ok(show(again));
});

test('a dwell on a row the list drops before it ends opens nothing', async () => {
  const t = await strips([['Big', 'folder']]);
  const row = t.rows[0];
  hover(row);
  t.pg.tick(DWELL / 2);
  rebuild(t);
  t.pg.tick(DWELL);
  assert.ok(show(row) === null, 'nothing on the dropped row');
  const again = t.current()[0];
  t.seen([again]);
  hover(again);
  t.pg.tick(DWELL);
  assert.ok(show(again), 'and the new row still opens');
});

// ===== A strip's picture bubbling out =====

const BUBBLE_DWELL = 300, BUBBLE_GRACE = 150;
const bubbles = (t) => t.pg.document.querySelectorAll('.strip-bubble');
const openBubble = (t) => bubbles(t).find((b) => b.classList.contains('hp-open')) || null;

// A page whose rows' strips are in and loaded, the pointer elsewhere.
async function loaded(rows, opts) {
  const t = await strips(rows, opts);
  await arriveAll(t);
  return t;
}

test('resting on a strip\'s picture bubbles it out, larger, over the list', async () => {
  const t = await loaded([['Trip', 'folder']]);
  const pic = stripImgs(t.rows[0])[1];
  pic.rect = { top: 300, left: 500, width: 40, height: 40 };
  pic.naturalWidth = 192;
  pic.naturalHeight = 128;
  hover(pic);
  t.pg.tick(BUBBLE_DWELL - 1);
  assert.equal(bubbles(t).length, 0, 'not as the pointer crosses it');
  t.pg.tick(1);
  const b = bubbles(t)[0];
  assert.ok(b, 'a bubble');
  assert.equal(b.parentNode, t.pg.document.body, 'floating over the list');
  assert.equal(b.getAttribute('aria-hidden'), 'true');
  assert.equal(b.style.width, '320px', 'at the picture\'s own ratio');
  assert.equal(b.style.height, '213px');
  assert.equal(b.style.top, (300 - 10 - 213) + 'px', 'above the picture');
  assert.equal(b.style.left, (520 - 160) + 'px', 'centered on it');
  assert.equal(b.style.transformOrigin, '160px 243px', 'growing out of the thumbnail');
  assert.equal(b.querySelector('img.low').src, pic.src, 'the strip\'s thumbnail at once');
  await t.settle();
  assert.ok(t.pg.requests.some((r) => /^Trip\/c\.jpg\?width=(512|1024)&height=\1&fit=inside$/.test(r.url)), 'and the sharper picture, ahead of the queue');
  assert.equal(b.querySelector('.strip-bubble-name').textContent, 'c.jpg');
  assert.ok(!b.classList.contains('hp-open'));
  t.pg.frame();
  assert.ok(b.classList.contains('hp-open'), 'revealed a frame later, so it grows');
  assert.ok(t.rows[0].querySelector('a.row-main').contains(pic), 'the picture is still in the row\'s link');
});

test('the bubble goes under a picture with no room above it, and stays in the window', async () => {
  const t = await loaded([['Trip', 'folder']]);
  const pic = stripImgs(t.rows[0])[0];
  pic.rect = { top: 20, left: 1260, width: 40, height: 40 };
  hover(pic);
  t.pg.tick(BUBBLE_DWELL);
  const b = bubbles(t)[0];
  assert.equal(b.style.top, '70px');
  assert.equal(b.style.left, (1280 - 8 - 240) + 'px', 'a square one, 240 high');
});

test('along the strip the bubble moves at once; off the pictures it goes', async () => {
  const t = await loaded([['Trip', 'folder']]);
  const [a, b] = stripImgs(t.rows[0]);
  hover(a);
  t.pg.tick(BUBBLE_DWELL);
  t.pg.frame();
  assert.equal(openBubble(t).querySelector('.strip-bubble-name').textContent, 'a b.jpg');
  hover(t.rows[0].querySelector('.row-main')); // the gap between them
  hover(b);
  t.pg.tick(0);
  t.pg.frame();
  assert.equal(openBubble(t).querySelector('.strip-bubble-name').textContent, 'c.jpg', 'no dwell');
  hover(t.rows[0].querySelector('.name'));
  t.pg.tick(BUBBLE_GRACE);
  assert.ok(openBubble(t) === null, 'closed');
  t.pg.tick(300);
  assert.equal(bubbles(t).length, 0, 'and gone once faded');
});

test('on a playing slideshow, a picture holds it still and bubbles out over it', async () => {
  const t = await loaded([['Big', 'folder']]);
  const row = t.rows[0];
  hover(row.querySelector('.name'));
  t.pg.tick(DWELL);
  t.pg.frame();
  await run(t, STEP);
  assert.equal(shift(row), 'translateX(44px)');
  await arriveAll(t);
  const pic = frames(row)[3];
  hover(pic);
  t.pg.tick(STEP * 3);
  assert.equal(shift(row), 'translateX(44px)', 'held still from the moment the pointer is on it');
  assert.equal(bubbles(t).length, 1, 'a bubble');
  t.pg.frame();
  assert.ok(openBubble(t));
  assert.equal(openBubble(t).querySelector('.strip-bubble-name').textContent, 'p4.jpg');
  assert.ok(show(row).classList.contains('hp-open'), 'the slideshow stays open beneath it');
  // Back onto the row: the bubble goes, the slideshow steps on.
  hover(row.querySelector('.name'));
  t.pg.tick(BUBBLE_GRACE);
  assert.ok(openBubble(t) === null);
  assert.ok(show(row).classList.contains('hp-open'), 'still playing');
  await run(t, STEP);
  assert.equal(shift(row), 'translateX(88px)', 'and stepping again');
  // Off the row: everything closes.
  hover(pic);
  t.pg.tick(BUBBLE_DWELL);
  t.pg.frame();
  assert.ok(openBubble(t));
  hover(t.pg.document.body);
  t.pg.tick(BUBBLE_GRACE);
  assert.ok(openBubble(t) === null);
  assert.ok(!show(row).classList.contains('hp-open'), 'the slideshow too');
});

test('resting on a picture before the row\'s dwell plays no slideshow', async () => {
  const t = await loaded([['Big', 'folder']]);
  const row = t.rows[0];
  hover(stripImgs(row)[0]);
  t.pg.tick(DWELL * 2);
  assert.ok(show(row) === null);
  assert.equal(bubbles(t).length, 1);
});

test('a video bubbles out playing, muted, and lets go of it when it closes', async () => {
  const t = await loaded([['Mixed', 'folder']]);
  const pic = stripImgs(t.rows[0])[1];
  hover(pic);
  t.pg.tick(BUBBLE_DWELL);
  const v = bubbles(t)[0].querySelector('video');
  assert.ok(v);
  assert.equal(v.src, 'Mixed/v.mp4');
  assert.ok(v.muted && v.loop && v.autoplay && v.playsInline, 'muted, so it plays on its own, looping, in place');
  assert.ok(v.hasAttribute('muted'), 'muted before it loads');
  assert.equal(v.paused, false);
  hover(t.pg.document.body);
  t.pg.tick(BUBBLE_GRACE);
  assert.equal(v.paused, true);
  assert.ok(v.getAttribute('src') === null);
});

test('no bubble for a finger, or for a picture not in yet', async () => {
  const t = await loaded([['Trip', 'folder']]);
  hover(stripImgs(t.rows[0])[0], 'touch');
  t.pg.tick(BUBBLE_DWELL * 2);
  assert.equal(bubbles(t).length, 0, 'touch');
  const u = await strips([['Trip', 'folder']]);
  hover(stripImgs(u.rows[0])[0]);
  u.pg.tick(BUBBLE_DWELL * 2);
  assert.equal(bubbles(u).length, 0, 'not loaded');
});

test('a bubble goes when the list drops its row, or the page scrolls', async () => {
  const t = await loaded([['Trip', 'folder'], ['Big', 'folder']]);
  hover(stripImgs(t.rows[0])[0]);
  t.pg.tick(BUBBLE_DWELL);
  t.pg.frame();
  t.applyFilter('big');
  assert.ok(openBubble(t) === null, 'dropped');
  const row = t.current()[0];
  hover(stripImgs(row)[0]);
  t.pg.tick(BUBBLE_DWELL);
  t.pg.frame();
  assert.ok(openBubble(t));
  t.pg.window.fire('scroll');
  assert.ok(openBubble(t) === null, 'scrolled');
});

// ===== The strip never blanks out =====

test('the slideshow opens showing what the strip shows: its loaded pictures are the first frames at once', async () => {
  const t = await loaded([['Big', 'folder']]);
  const row = t.rows[0];
  const shown = stripImgs(row).filter((img) => img.classList.contains('ready'));
  assert.ok(shown.length >= 8, 'the strip is in: ' + shown.length);
  hover(row.querySelector('.name'));
  t.pg.tick(DWELL);
  const fr = frames(row);
  shown.forEach((img, i) => {
    assert.ok(fr[i].classList.contains('ready'), 'frame ' + i + ' showing at once');
    assert.equal(fr[i].src, img._thumbURL);
    assert.ok(!fr[i]._thumb, 'not waiting in the thumbnail queue');
  });
});

test('the slideshow waits for a frame not in yet rather than step an empty slot into view', async () => {
  const t = await strips([['Big', 'folder']]); // nothing loaded
  const row = t.rows[0];
  hover(row.querySelector('.name'));
  t.pg.tick(DWELL);
  t.pg.tick(STEP * 3);
  assert.equal(shift(row), '', 'still, its frames not in');
  await run(t, STEP);
  assert.equal(shift(row), 'translateX(44px)', 'and on once they are');
});

test('a new density keeps the strip\'s loaded pictures: the strip changes size, it doesn\'t go blank', async () => {
  const t = await loaded([['Big', 'folder']], { room: 300 });
  const before = stripImgs(t.rows[0]).filter((img) => img.classList.contains('ready'));
  assert.ok(before.length >= 6);
  const asked = t.pg.requests.length;
  t.pg.document.documentElement.dataset.density = 'compact';
  t.previews.restrip(t.fileList.rows());
  const after = stripImgs(t.rows[0]);
  before.forEach((img, i) => {
    assert.ok(after[i] === img, 'picture ' + i + ' kept as it was');
    assert.ok(img.classList.contains('ready') && img.src, 'showing');
  });
  await t.settle();
  const again = t.pg.requests.slice(asked).map((r) => r.url);
  before.forEach((img) => assert.ok(again.indexOf(img._thumbURL) < 0, 'not fetched again: ' + img._thumbURL));
  assert.equal(after.length, 10, 'and the ones that fit now as well');
  assert.ok(after.slice(before.length).every((img) => !img.classList.contains('ready')), 'loading');
});

// ===== From the picture onto its bubble, and off as a picture in picture =====

// The pointer at (x, y) on el.
const at = (el, x, y) => el.fire('pointerover', { pointerType: 'mouse', clientX: x, clientY: y });
const moveOn = (el, x, y, id) => el.fire('pointermove', { pointerType: 'mouse', clientX: x, clientY: y, pointerId: id || 1 });
const pips = (t) => t.pg.document.querySelectorAll('.strip-pip');

// A bubble open over the second picture of the first row, the pointer on
// that picture at (520, 320); the picture is at (500, 300), 40 square,
// the bubble 320 by 213 above it.
async function bubbled(rows, opts) {
  const t = await loaded(rows || [['Trip', 'folder'], ['Big', 'folder']], opts);
  const pic = stripImgs(t.rows[0])[1];
  pic.rect = { top: 300, left: 500, width: 40, height: 40 };
  pic.naturalWidth = 192;
  pic.naturalHeight = 128;
  at(pic, 520, 320);
  t.pg.tick(BUBBLE_DWELL);
  t.pg.frame();
  const b = openBubble(t);
  b.rect = { top: 77, left: 360, width: 320, height: 213 };
  return { t, pic, b };
}

test('the pointer goes from a picture onto its bubble across what lies between, and it stays open', async () => {
  const { t, pic, b } = await bubbled();
  moveOn(pic, 520, 305);
  // Up out of the picture, over the row's link and another row's picture.
  const link = t.rows[0].querySelector('.row-main'), other = stripImgs(t.rows[1])[0];
  at(link, 521, 298);
  moveOn(link, 521, 298);
  at(other, 522, 294);
  t.pg.tick(BUBBLE_GRACE);
  assert.ok(openBubble(t) === b, 'neither closed nor moved to the picture it crossed');
  at(b, 523, 285);
  t.pg.tick(1000);
  assert.ok(openBubble(t) === b, 'on the bubble, it stays');
  assert.equal(b.querySelector('.strip-bubble-name').textContent, 'c.jpg');
  // Off both: it closes, after the grace.
  at(t.pg.document.body, 900, 700);
  t.pg.tick(BUBBLE_GRACE);
  assert.equal(openBubble(t), null);
});

test('a pointer that stops on its way, or turns away, is where it is: the bubble goes', async () => {
  const { t, pic } = await bubbled();
  moveOn(pic, 520, 305);
  at(t.rows[0].querySelector('.row-main'), 521, 298);
  t.pg.tick(t.pg.window.gowsHoverPanel.AIM + BUBBLE_GRACE);
  assert.equal(openBubble(t), null, 'stopped short of it');
  const u = await bubbled();
  moveOn(u.pic, 520, 305);
  at(u.t.rows[0].querySelector('.row-main'), 560, 330);
  u.t.pg.tick(BUBBLE_GRACE);
  assert.equal(openBubble(u.t), null, 'away from it, at once');
});

test('the bubble lights up and lifts with the pointer on it, but for reduced motion', async () => {
  const { b } = await bubbled();
  b.fire('pointerenter');
  assert.ok(b.classList.contains('grab'));
  b.fire('pointerleave');
  assert.ok(!b.classList.contains('grab'));
  const css = fs.readFileSync(path.join(__dirname, '../custom-index.css'), 'utf8');
  assert.match(css, /\.hover-panel\.strip-bubble\.hp-open\.grab \{[^}]*translate: 0 -3px;[^}]*\}/);
  assert.doesNotMatch(css, /bubble-jiggle/, 'the pointer on it does not rock');
  assert.match(css, /\.hover-panel\.strip-bubble\.hp-open \{[^}]*pointer-events: auto;[^}]*cursor: grab;/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{\s*\.hover-panel\.strip-bubble\.hp-open\.grab \{[^}]*translate: none;/);
});

// Presses the bubble at (520, 200) and pulls it by (dx, dy).
function pull(b, dx, dy, id) {
  b.fire('pointerdown', { pointerType: 'mouse', clientX: 520, clientY: 200, pointerId: id || 1 });
  moveOn(b, 520 + dx, 200 + dy, id);
}

test('pulling the bubble detaches it into a picture in picture that the pointer drags on', async () => {
  const { t, pic, b } = await bubbled();
  pull(b, 2, 1);
  assert.equal(pips(t).length, 0, 'a press that hardly moves is no drag');
  moveOn(b, 560, 230);
  assert.ok(pips(t).length === 1 && pips(t)[0] === b, 'the bubble itself, so what plays plays on');
  assert.ok(!b.classList.contains('hover-panel'), 'no longer a hover panel');
  // One of the page's pictures in picture (pip.js), raised a frame
  // later, so its shadow and lift ease in.
  assert.ok(b.classList.contains('pip') && b.classList.contains('strip-pip'));
  assert.ok(!b.classList.contains('raised'));
  t.pg.frame();
  assert.ok(b.classList.contains('raised'));
  assert.ok(!b.classList.contains('item-pip'));
  assert.ok(!t.pg.document.querySelector('.tile.tear'), 'no frame: strips come off through their bubble');
  assert.equal(b.getAttribute('aria-hidden'), null);
  assert.equal(b.getAttribute('role'), 'group');
  assert.equal(b.getAttribute('aria-label'), 'Picture in picture: c.jpg');
  assert.ok(!pic.classList.contains('hp-anchor'), 'the hover panel let go');
  assert.equal(b.style.left, '400px');
  assert.equal(b.style.top, '107px');
  moveOn(b, 600, 250);
  assert.equal(b.style.left, '440px', 'and drags on');
  b.fire('pointerup', { pointerId: 1 });
  moveOn(b, 700, 300);
  assert.equal(b.style.left, '440px', 'until let go');
  assert.equal(b.querySelectorAll('.pip-play').length, 0, 'a photo: no play button');
  assert.equal(b.querySelector('.pip-close').getAttribute('aria-label'), 'Close');
  // Its X switches off like every other (page-theme's .close-x): the
  // shared class, its two strokes drawn apart.
  assert.ok(b.querySelector('.pip-close').classList.contains('close-x'));
  assert.equal(b.querySelectorAll('.pip-close .i-x1').length, 1);
  assert.equal(b.querySelectorAll('.pip-close .i-x2').length, 1);
  // Nothing of the list's closes it now.
  at(t.pg.document.body, 900, 700);
  t.pg.tick(1000);
  t.pg.window.fire('scroll');
  assert.ok(b.isConnected, 'still there');
});

test('a detached bubble\'s full screen opens the slideshow over the strip\'s own pictures', async () => {
  const { t, b } = await bubbled(); // Trip: 'a b.jpg', 'c.jpg', 'd.jpg'; this one is c.jpg
  pull(b, 200, 150);
  b.fire('pointerup', { pointerId: 1 });
  b.querySelector('.pip-full').click();
  assert.equal(t.hands.length, 1);
  const hand = t.hands[0];
  assert.equal(hand.pos, 1, 'where its picture sat in the strip');
  assert.deepEqual(hand.list.map((x) => x.name), ['a b.jpg', 'c.jpg', 'd.jpg']);
  assert.ok(hand.list[1].url.endsWith('/c.jpg') && hand.list[0].url.endsWith('/a%20b.jpg'), 'the strip\'s own items: ' + hand.list[0].url);
  assert.equal(hand.tile, b, 'it grows from the PIP, not the strip');
  assert.equal(pips(t).length, 0, 'and the PIP is gone');
});

test('a picture in picture stays in the window, and resizes at its ratio up to a quarter of it', async () => {
  const { t, b } = await bubbled();
  pull(b, 2000, 2000);
  assert.equal(b.style.left, (1280 - 8 - 320) + 'px', 'kept in');
  assert.equal(b.style.top, (800 - 8 - 213) + 'px');
  b.fire('pointerup', { pointerId: 1 });
  const grip = b.querySelector('.pip-resize');
  assert.ok(grip);
  assert.equal(b.querySelectorAll('.pip-h').length, 8, 'a strip PIP gets the handles too');
  const css = fs.readFileSync(path.join(__dirname, '../custom-index.css'), 'utf8');
  for (const [edge, cursor] of [['n', 'ns'], ['e', 'ew'], ['s', 'ns'], ['w', 'ew'], ['nw', 'nwse'], ['se', 'nwse']])
    assert.match(css, new RegExp(`\\.pip-h\\[data-edge="${edge}"\\] \\{[^}]*cursor: ${cursor}-resize;`), 'the ' + edge + ' handle\'s cursor');
  assert.match(css, /hover: none\) \{\s*\.pip-h \{\s*pointer-events: none;/, 'the grip is what a finger grabs');
  grip.fire('pointerdown', { clientX: 950, clientY: 585, pointerId: 2 });
  moveOn(grip, 2950, 2585, 2);
  const w = parseFloat(b.style.width), h = parseFloat(b.style.height);
  assert.ok(w <= 640 && h <= 400, 'at most half the window\'s width and height: ' + w + 'x' + h);
  assert.ok(Math.abs(w / h - 1.5) < 0.02, 'at its ratio');
  assert.equal(Math.round(h), 400, 'as large as it gets, the height the limit');
  assert.ok(parseFloat(b.style.left) + w <= 1280 - 8 && parseFloat(b.style.top) + h <= 800 - 8, 'still in the window');
  moveOn(grip, -3000, -3000, 2);
  assert.equal(b.style.width, '160px', 'no smaller than its least');
  moveOn(grip, 2950, 2585, 2);
  b.fire('pointerup', { pointerId: 2 });
  // A smaller window: back in bounds.
  t.pg.window.innerWidth = 600;
  t.pg.window.innerHeight = 500;
  t.pg.window.fire('resize');
  assert.ok(parseFloat(b.style.width) <= 300 && parseFloat(b.style.height) <= 250, 'a quarter of the new window');
  assert.ok(parseFloat(b.style.left) + parseFloat(b.style.width) <= 600 - 8);
});

test('a video plays on in its picture in picture, with play/pause and close; Escape closes it', async () => {
  const { t, b } = await bubbled([['Mixed', 'folder'], ['Big', 'folder']]);
  const v = b.querySelector('video');
  assert.ok(v && v.paused === false);
  pull(b, 30, 30);
  assert.ok(b.querySelector('video') === v, 'the same video, from where it was');
  assert.equal(v.paused, false);
  const play = b.querySelector('.pip-play');
  assert.equal(play.getAttribute('aria-label'), 'Pause');
  play.click();
  assert.equal(v.paused, true, 'stopped');
  assert.equal(play.getAttribute('aria-label'), 'Play');
  assert.ok(b.classList.contains('paused'));
  play.click();
  assert.equal(v.paused, false, 'and started');
  const esc = b.querySelector('.pip-close').fire('keydown', { key: 'Escape' });
  assert.ok(esc.defaultPrevented);
  assert.ok(!b.isConnected, 'Escape closed it');
  assert.equal(v.paused, true);
  assert.equal(v.getAttribute('src'), null, 'and let go of the video');
  assert.equal(pips(t).length, 0);
});

test('a new bubble leaves the others be, the one touched comes to the front, and close closes only its own', async () => {
  const { t, b } = await bubbled();
  pull(b, 0, 300);
  b.fire('pointerup', { pointerId: 1 });
  const where = [b.style.left, b.style.top, b.style.width];
  // Another picture: a bubble as usual, the first left as it is.
  const pic2 = stripImgs(t.rows[0])[0];
  pic2.rect = { top: 300, left: 700, width: 40, height: 40 };
  at(pic2, 720, 320);
  t.pg.tick(BUBBLE_DWELL);
  t.pg.frame();
  const b2 = openBubble(t);
  assert.ok(b2 && b2 !== b, 'a bubble for it');
  assert.deepEqual([b.style.left, b.style.top, b.style.width], where, 'the first unmoved');
  b2.fire('pointerdown', { clientX: 700, clientY: 100, pointerId: 3 });
  moveOn(b2, 750, 150, 3);
  b2.fire('pointerup', { pointerId: 3 });
  assert.equal(pips(t).length, 2, 'two at once');
  assert.ok(+b2.style.zIndex > +b.style.zIndex, 'the newer in front');
  b.fire('pointerdown', { clientX: 450, clientY: 450, pointerId: 4 });
  b.fire('pointerup', { pointerId: 4 });
  assert.ok(+b.style.zIndex > +b2.style.zIndex, 'the one touched comes to the front');
  // The list dropping the rows leaves them be.
  t.applyFilter('zzz');
  assert.equal(pips(t).length, 2);
  b.querySelector('.pip-close').click();
  assert.ok(pips(t).length === 1 && pips(t)[0] === b2, 'close closes its own');
});
