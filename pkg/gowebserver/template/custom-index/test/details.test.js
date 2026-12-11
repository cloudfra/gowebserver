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
