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
const { page, load, plain } = require('../../harness.js');

function details() {
  return load(page('', { globals: { GOWS: { media: [] } } }), ['custom-index/details.js'],
    ['fmtSize', 'fmtFrame', 'fmtLength', 'fmtBitrate', 'detailsFromInfo']);
}

test('fmtSize: binary units, one letter, one decimal under 10', () => {
  const d = details();
  assert.equal(d.fmtSize(870400), '850K');
  assert.equal(d.fmtSize(4404019), '4.2M');
  assert.equal(d.fmtSize(12582912), '12M');
  assert.equal(d.fmtSize(1395864371), '1.3G');
  assert.equal(d.fmtSize(2199023255552), '2T');
  assert.equal(d.fmtSize(512), '512B');
  assert.equal(d.fmtSize(1048575), '1M', 'rounding up into the next unit');
});

test('fmtFrame: named by the shorter side', () => {
  const d = details();
  assert.equal(d.fmtFrame(3840, 2160), '4K');
  assert.equal(d.fmtFrame(1080, 1920), '1080p');
  assert.equal(d.fmtFrame(1280, 720), '720p');
  assert.equal(d.fmtFrame(7680, 4320), '8K');
  assert.equal(d.fmtFrame(4032, 3024), '4032×3024');
  assert.equal(d.fmtFrame(1920, 1088), '1080p', 'within 2%');
});

test('fmtLength: m:ss, h:mm:ss, hours keep counting past a day', () => {
  const d = details();
  assert.equal(d.fmtLength(42), '0:42');
  assert.equal(d.fmtLength(3725), '1:02:05');
  assert.equal(d.fmtLength(93790), '26:03:10');
});

test('fmtBitrate', () => {
  const d = details();
  assert.equal(d.fmtBitrate(24500000), '24.5Mb/s');
  assert.equal(d.fmtBitrate(850000), '850Kb/s');
});

test('detailsFromInfo: a video is frame, bitrate, length, size', () => {
  const d = details();
  const info = {
    kind: 'video', size: 999, width: 3840, height: 2160, duration: 42,
    groups: [{ title: 'Video', fields: [{ label: 'Codec', value: 'H.264' }, { label: 'Bit rate', value: '24500 kb/s' }] }],
  };
  assert.deepEqual(plain(d.detailsFromInfo(info, { size: 432013312 })), ['4K', '24.5Mb/s', '0:42', '412M']);
});

test('detailsFromInfo: a song is length, bitrate, size', () => {
  const d = details();
  const info = {
    kind: 'audio', duration: 192,
    groups: [{ title: 'Audio', fields: [{ label: 'Codec', value: 'MP3' }, { label: 'Bit rate', value: '320 kb/s' }] }],
  };
  assert.deepEqual(plain(d.detailsFromInfo(info, { size: 7759462 })), ['3:12', '320Kb/s', '7.4M']);
});

test('detailsFromInfo leaves out what is absent', () => {
  const d = details();
  assert.deepEqual(plain(d.detailsFromInfo({ kind: 'video', width: 1280, height: 720 }, { size: 4404019 })), ['720p', '4.2M']);
  assert.deepEqual(plain(d.detailsFromInfo(null, { size: 4404019 })), ['4.2M'], 'no document: the size');
});

test('detailsFromInfo: a photo with its date taken and camera', () => {
  const d = details();
  const info = {
    kind: 'image', width: 4032, height: 3024, taken: '2024-05-03T18:45:00+02:00',
    groups: [{ title: 'Camera', fields: [{ label: 'Camera', value: 'Apple iPhone 15 Pro' }, { label: 'Lens', value: 'x' }] }],
  };
  const lines = plain(d.detailsFromInfo(info, { size: 3984588 }));
  assert.equal(lines.length, 4, 'frame, size, date taken, camera: ' + lines);
  assert.deepEqual([lines[0], lines[1]], ['4032×3024', '3.8M']);
  assert.ok(lines[2].includes('2024') && /18:45|6:45/.test(lines[2]), 'the camera\'s wall clock: ' + lines[2]);
  assert.equal(lines[3], 'Apple iPhone 15 Pro');
});

// ===== The details line and its batches =====

// A page whose fetch answers each ?details batch by the function (or
// leaves it pending), and records what was sent and the events fired.
function batches(answer) {
  const sent = [], events = [];
  const pg = page('', {
    globals: {
      GOWS: { media: [] },
      CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
      fetch: (url, init) => {
        const body = JSON.parse(init.body);
        sent.push({ url, init, names: plain(body.names) });
        const a = answer(body.names, sent.length - 1);
        if (a instanceof Error) return Promise.reject(a);
        if (a && a.pending) return new Promise((resolve) => { a.pending.push(() => resolve(a.reply)); });
        return Promise.resolve({ ok: a.status === 200, status: a.status, json: () => (a.html ? Promise.reject(new SyntaxError('Unexpected token <')) : Promise.resolve(a.body)) });
      },
    },
  });
  pg.document.addEventListener("gows-details", (e) => events.push(plain(e.detail.names)));
  const d = load(pg, ['custom-index/details.js'], ['detailsLine', 'detailsWanted', 'detailsCached']);
  return { d, sent, events, pg };
}

// A reply as fetch resolves to it.
const response = (a) => ({ ok: a.status === 200, status: a.status, json: () => Promise.resolve(a.body) });
const ok = (names) => ({ status: 200, body: { results: names.map((n) => ({ name: n, size: 10 })) } });
const flush = () => new Promise((r) => setImmediate(r));
const names = (n, p) => Array.from({ length: n }, (_, i) => (p || 'f') + i);

test('detailsLine: the spec examples', () => {
  const { d } = batches(ok);
  assert.equal(d.detailsLine({ name: 'a.txt' }, { size: 4404019 }), '4.2M');
  assert.equal(d.detailsLine({ name: 'a.jpg', video: false }, { size: 3984588, w: 4032, h: 3024 }), '4032×3024 · 3.8M');
  assert.equal(d.detailsLine({ name: 'a.mp4', video: true },
    { size: 431882240, w: 3840, h: 2160, duration: 42, bitrate: 24500000 }), '4K · 24.5Mb/s · 0:42 · 412M');
  assert.equal(d.detailsLine({ name: 'a.mp3' }, { size: 7759462, duration: 192, bitrate: 320000 }), '3:12 · 320Kb/s · 7.4M');
});

test('detailsLine: size only before facts, absent fields left out, errors blank', () => {
  const { d } = batches(ok);
  assert.equal(d.detailsLine({ name: 'a.mp4', video: true, size: 431882240 }, undefined), '412M');
  assert.equal(d.detailsLine({ name: 'a.mp4', video: true }, { size: 1048576, w: 1920, h: 1080 }), '1080p · 1M');
  assert.equal(d.detailsLine({ name: 'a.jpg', video: false }, { size: 1048576 }), '1M');
  assert.equal(d.detailsLine({ name: 'a.jpg', video: false, size: 5 }, { error: 'not-found' }), '');
});

test('detailsWanted: 450 names go as 200, 200, 50, two in flight at most', async () => {
  const waiting = [];
  const { d, sent, events } = batches((ns) => ({ pending: waiting, reply: response(ok(ns)) }));
  d.detailsWanted(names(450));
  assert.deepEqual(sent.map((s) => s.names.length), [200, 200]);
  assert.equal(sent[0].url, './?details');
  assert.equal(sent[0].init.method, 'POST');
  assert.equal(sent[0].init.headers['Content-Type'], 'application/json');
  waiting.shift()();
  await flush();
  assert.deepEqual(sent.map((s) => s.names.length), [200, 200, 50]);
  assert.equal(events.length, 1, 'the held reply was read');
  assert.equal(d.detailsCached('f0').size, 10);
});

test('detailsWanted: a throw after a batch is done counts it once', async () => {
  const waiting = [];
  const { d, sent, pg } = batches((ns) => ({ pending: waiting, reply: response(ok(ns)) }));
  pg.document.addEventListener('gows-details', () => { throw new Error('a listener fails'); });
  d.detailsWanted(names(650));
  assert.deepEqual(sent.map((s) => s.names.length), [200, 200]);
  waiting.shift()();
  await flush();
  assert.deepEqual(sent.map((s) => s.names.length), [200, 200, 200], 'still two in flight at most');
});

test('detailsWanted: asked twice, sent once; cached, not sent; event on arrival', async () => {
  const { d, sent, events } = batches(ok);
  d.detailsWanted(['a', 'b']);
  d.detailsWanted(['a', 'c']);
  assert.deepEqual(sent.map((s) => s.names), [['a', 'b'], ['c']]);
  await flush();
  assert.deepEqual(plain(d.detailsCached('a')), { name: 'a', size: 10 });
  assert.equal(d.detailsCached('zz'), undefined);
  assert.deepEqual(events.map((e) => e.slice().sort()), [['a', 'b'], ['c']]);
  d.detailsWanted(['a', 'b', 'c']);
  assert.equal(sent.length, 2);
});

test('detailsWanted: an error answer is cached as {error} and not asked again', async () => {
  const { d, sent } = batches((ns) => ({ status: 200, body: { results: [{ name: ns[0], error: 'not-found' }] } }));
  d.detailsWanted(['gone']);
  await flush();
  assert.deepEqual(plain(d.detailsCached('gone')), { error: 'not-found' });
  d.detailsWanted(['gone']);
  assert.equal(sent.length, 1);
});

test('detailsWanted: an answer that isn\'t JSON (no ?details there) is cached as {error}, not asked again', async () => {
  const { d, sent } = batches(() => ({ status: 200, html: true }));
  d.detailsWanted(['a.jpg', 'b.mp4']);
  await flush();
  assert.deepEqual(plain(d.detailsCached('a.jpg')), { error: 'unavailable' });
  assert.deepEqual(plain(d.detailsCached('b.mp4')), { error: 'unavailable' });
  d.detailsWanted(['a.jpg', 'b.mp4']);
  await flush();
  assert.equal(sent.length, 1);
});

test('detailsWanted: a failed batch can be asked again; names go as given', async () => {
  let fail = true;
  const { d, sent, events } = batches((ns) => (fail ? new Error('offline') : ok(ns)));
  d.detailsWanted(['Trip #1']);
  await flush();
  assert.equal(d.detailsCached('Trip #1'), undefined);
  assert.deepEqual(events, []);
  fail = false;
  d.detailsWanted(['Trip #1']);
  await flush();
  assert.deepEqual(sent.map((s) => s.names), [['Trip #1'], ['Trip #1']]);
  assert.equal(d.detailsCached('Trip #1').size, 10);
});
