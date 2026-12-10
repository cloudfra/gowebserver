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

// [kind, url, name, icon, size, date] and [isVideo, url, name, size, t],
// as the page is sent them.
const FILES = [
  [2, 'Trip%20%231', 'Trip #1', 'folder', 4096, '2024-01-01'],
  [0, 'a%20b.txt', 'a b.txt', 'text', 12, '2024-01-02'],
];
const MEDIA = [[1, 'v.mp4', 'v.mp4', 20, 200], [0, 'p.jpg', 'p.jpg', 10, 100]];

// A page showing FILES and MEDIA with write.js loaded. answer is what the
// stand-in fetch answers: {status, body}, or an Error for a network
// failure. The grid is a stand-in; a test puts tiles in #media.
function setup(answer, opts) {
  opts = opts || {};
  const sent = [];
  const tiles = new Map();
  const relayouts = [];
  const pg = page('<p id="summary"></p><p id="no-match" hidden></p><input id="filter"><div id="files-body"></div><div id="media"></div>', {
    media: opts.media,
    globals: {
      GOWS: { sort: 'name', thumbs: false, videoThumbs: false, files: opts.files || FILES, media: MEDIA, write: { ops: { delete: true }, readOnly: false } },
      fetch: (url, init) => {
        sent.push({ url, init });
        if (answer instanceof Error) return Promise.reject(answer);
        return Promise.resolve({ ok: answer.status === 200, status: answer.status, json: () => Promise.resolve(answer.body) });
      },
    },
  });
  const media = pg.document.getElementById('media');
  pg.grid = { relayout: (keep) => relayouts.push(keep) };
  // A tile for an item, as the grid builds them near the screen.
  pg.tileFor = (it) => {
    if (!tiles.has(it)) {
      const a = pg.document.createElement('a');
      a.className = 'tile';
      a._item = it;
      media.appendChild(a);
      tiles.set(it, a);
    }
    return tiles.get(it);
  };
  const filter = pg.document.getElementById('filter');
  filter.value = opts.filter || '';
  const d = load(pg, ['custom-index/util.js', 'custom-index/data.js', 'custom-index/folders.js', 'custom-index/list.js', 'custom-index/write.js'],
    ['all', 'listEntries', 'vis', 'applyFilter', 'fileList', 'writeRequest', 'dropEntries', 'toast', 'animateTrash', 'shake', 'trashItems']);
  d.applyFilter(filter.value);
  const rowOf = (name) => d.fileList.rows().find((r) => r._file.name === name) || null;
  return {
    pg, d, sent, filter, relayouts, rowOf,
    names: () => plain(d.listEntries.map((f) => f.name)),
    summary: () => pg.document.getElementById('summary').textContent,
    toastText: () => (pg.document.querySelector('.toast') || { textContent: '' }).textContent,
  };
}

const OK = (paths) => ({ status: 200, body: { results: paths.map((p) => ({ path: p, ok: true })) } });

test('writeRequest posts JSON to ./?write', async () => {
  const t = setup(OK(['Trip #1']));
  const body = await t.d.writeRequest('delete', ['Trip #1']);
  assert.equal(t.sent.length, 1);
  const s = t.sent[0];
  assert.equal(s.url, './?write');
  assert.equal(s.init.method, 'POST');
  assert.equal(s.init.credentials, 'same-origin');
  assert.equal(s.init.headers['Content-Type'], 'application/json');
  assert.equal(s.init.body, '{"op":"delete","paths":["Trip #1"]}');
  assert.deepEqual(plain(body), { results: [{ path: 'Trip #1', ok: true }] });
});

test('writeRequest rejects with the refusal', async () => {
  const t = setup({ status: 403, body: { error: 'read-only', reason: 'git' } });
  await assert.rejects(t.d.writeRequest('delete', ['x']), (e) => e.status === 403 && e.error === 'read-only' && e.reason === 'git');
  const n = setup(new Error('offline'));
  await assert.rejects(n.d.writeRequest('delete', ['x']), (e) => e.status === 0 && e.error === 'network');
});

test('dropEntries keeps the filter', () => {
  const t = setup(OK([]), { filter: 't' });
  assert.equal(t.summary(), '1 folder, 1 file');
  t.d.dropEntries(['a b.txt']);
  assert.deepEqual(t.names(), ['Trip #1']);
  assert.equal(t.filter.value, 't');
  assert.equal(t.summary(), '1 folder');
  assert.equal(t.rowOf('a b.txt'), null, 'its row is gone');
});

test('dropEntries removes media', () => {
  const t = setup(OK([]));
  assert.equal(t.d.vis.videos.length, 1);
  t.d.dropEntries(['v.mp4']);
  assert.deepEqual(plain(t.d.all.map((it) => it.name)), ['p.jpg']);
  assert.equal(t.d.vis.videos.length, 0);
  assert.equal(t.d.vis.photos[0].name, 'p.jpg');
  assert.ok(t.relayouts.length >= 2, 'the grid is laid out again');
});

test('trashItems ok', async () => {
  const t = setup(OK(['Trip #1']));
  const row = t.rowOf('Trip #1');
  const done = t.d.trashItems(['Trip #1']);
  await t.pg.settle();
  assert.ok(row.classList.contains('trash-out'));
  assert.equal(t.pg.document.querySelectorAll('.trash-can').length, 1, 'the can pops up');
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt'], 'the entry stays while it flies');
  row.fire('animationend', { animationName: 'trash-out' });
  await done;
  assert.deepEqual(t.names(), ['a b.txt']);
  assert.equal(t.toastText(), 'Moved Trip #1 to the trash');
  assert.equal(t.pg.document.querySelector('.toast').getAttribute('role'), 'status');
});

test('trashItems flies a tile, and an entry with no element just goes', async () => {
  const t = setup(OK(['v.mp4', 'a b.txt']));
  const tile = t.pg.tileFor(t.d.all[0]);
  // a b.txt's row isn't built (a virtualized list): nothing to animate.
  const trip = t.rowOf('Trip #1');
  t.rowOf('a b.txt').remove();
  t.d.fileList.rows = () => [trip];
  const done = t.d.trashItems(['v.mp4', 'a b.txt']);
  await t.pg.settle();
  assert.ok(tile.classList.contains('trash-out'));
  t.pg.tick(1000);
  await done;
  assert.deepEqual(plain(t.d.all.map((it) => it.name)), ['p.jpg']);
  assert.deepEqual(t.names(), ['Trip #1']);
  assert.equal(t.toastText(), 'Moved 2 items to the trash');
});

test('trashItems failure', async () => {
  const t = setup({ status: 200, body: { results: [{ path: 'Trip #1', ok: false, error: 'locked', message: 'in use' }] } });
  const row = t.rowOf('Trip #1');
  await t.d.trashItems(['Trip #1']);
  assert.ok(row.classList.contains('shake'));
  assert.ok(!row.classList.contains('trash-out'));
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt']);
  assert.equal(t.toastText(), "Couldn't move Trip #1: in use");
  t.pg.tick(2000);
  assert.ok(!row.classList.contains('shake'), 'the red ring goes after 2 s');
});

test('trashItems with several failures counts them', async () => {
  const t = setup({ status: 200, body: { results: [{ path: 'Trip #1', ok: false, error: 'io' }, { path: 'a b.txt', ok: false, error: 'io' }] } });
  await t.d.trashItems(['Trip #1', 'a b.txt']);
  assert.equal(t.toastText(), "2 items couldn't be moved");
});

test('trashItems read-only', async () => {
  const t = setup({ status: 403, body: { error: 'read-only', reason: 'archive' } });
  await t.d.trashItems(['Trip #1']);
  assert.equal(t.toastText(), 'Read-only: this folder is inside an archive');
  assert.ok(t.rowOf('Trip #1').classList.contains('shake'));
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt']);
});

test('the refusals each have their words', async () => {
  const cases = [
    [{ status: 403, body: { error: 'read-only', reason: 'git' } }, 'Read-only: this folder is inside a git repository'],
    [{ status: 403, body: { error: 'read-only', reason: 'proxy' } }, 'Read-only: this folder is a proxied site'],
    [{ status: 403, body: { error: 'read-only', reason: 'unsupported' } }, "Read-only: this folder's path can't be used for deleting"],
    [{ status: 403, body: { error: 'disabled' } }, 'Deleting is turned off on this server'],
    [new Error('offline'), "Couldn't reach the server"],
  ];
  for (const [answer, words] of cases) {
    const t = setup(answer);
    await t.d.trashItems(['Trip #1']);
    assert.equal(t.toastText(), words);
  }
});

test('a toast replaces the last, and goes after 4 s or on a click', () => {
  const t = setup(OK([]));
  t.d.toast('one', 'info');
  t.d.toast('two', 'error');
  const el = t.pg.document.querySelectorAll('.toast');
  assert.equal(el.length, 1);
  assert.equal(el[0].textContent, 'two');
  assert.equal(el[0].dataset.kind, 'error');
  assert.equal(el[0].getAttribute('aria-live'), 'polite');
  assert.ok(el[0].classList.contains('show'));
  t.pg.tick(3999);
  assert.ok(el[0].classList.contains('show'));
  t.pg.tick(1);
  assert.ok(!el[0].classList.contains('show'));
  t.d.toast('three', 'ok');
  el[0].fire('click');
  assert.ok(!el[0].classList.contains('show'));
});

test('reduced motion', async () => {
  const t = setup(OK(['Trip #1']), { media: { '(prefers-reduced-motion: reduce)': true } });
  const row = t.rowOf('Trip #1');
  const done = t.d.trashItems(['Trip #1']);
  await t.pg.settle();
  assert.ok(row.classList.contains('trash-fade'));
  assert.ok(!row.classList.contains('trash-out'));
  assert.equal(t.pg.document.querySelector('.trash-can'), null);
  row.fire('animationend', { animationName: 'trash-fade' });
  await done;
  assert.deepEqual(t.names(), ['a b.txt']);
});

test('a name with quotes, percent, question mark and accents is sent and dropped as it is', async () => {
  const name = "It's 50% done? café.txt";
  const t = setup(OK([name]), { files: FILES.concat([[0, "It's%2050%25%20done%3F%20caf%C3%A9.txt", name, 'text', 3, '2024-01-03']]) });
  const row = t.rowOf(name);
  assert.ok(row);
  const done = t.d.trashItems([name]);
  await t.pg.settle();
  assert.equal(JSON.parse(t.sent[0].init.body).paths[0], name);
  row.fire('animationend', { animationName: 'trash-squash' });
  await done;
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt']);
  assert.equal(t.rowOf(name), null);
  assert.equal(t.toastText(), 'Moved ' + name + ' to the trash');
});

test('a flying item keeps its own positioning (a tile stays absolute in its row)', () => {
  const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'write.css'), 'utf8');
  const rule = css.match(/(^|\n)\.trash-out \{([^}]*)\}/);
  assert.ok(rule, 'there is a .trash-out rule');
  assert.doesNotMatch(rule[2], /position\s*:/);
});

test('trashing the focused row leaves no ghost and gives the focus to the next row', async () => {
  const t = setup(OK(['Trip #1']));
  const row = t.rowOf('Trip #1');
  row.querySelector('.row-main').focus();
  const done = t.d.trashItems(['Trip #1']);
  await t.pg.settle();
  row.fire('animationend', { animationName: 'trash-squash' });
  await done;
  assert.equal(t.d.fileList.parked(), null, 'no parked ghost');
  assert.equal(row.isConnected, false);
  const next = t.rowOf('a b.txt');
  assert.ok(next.contains(t.pg.document.activeElement), 'the focus is on the next row');
});

test('trashing the focused last row gives the focus to the one before, and the only one to the filter', async () => {
  const t = setup(OK(['a b.txt']));
  t.rowOf('a b.txt').querySelector('.row-main').focus();
  const done = t.d.trashItems(['a b.txt']);
  await t.pg.settle();
  t.pg.tick(1000);
  await done;
  assert.ok(t.rowOf('Trip #1').contains(t.pg.document.activeElement));
  t.rowOf('Trip #1').querySelector('.row-main').focus();
  t.d.dropEntries(['Trip #1']);
  assert.equal(t.pg.document.activeElement, t.filter);
});

test('dropped entries no longer count as shown', () => {
  const t = setup(OK([]));
  const f = t.d.listEntries[0], m = t.d.all[0];
  t.d.dropEntries(['Trip #1', 'v.mp4']);
  assert.equal(f.pos, -1);
  assert.equal(m.pos, -1);
});
