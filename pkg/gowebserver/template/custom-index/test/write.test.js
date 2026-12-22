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
// stand-in fetch answers: {status, body}, an Error for a network
// failure, or a function of (url, init) that returns one of those. The
// grid is a stand-in; a test puts tiles in #media.
function setup(answer, opts) {
  opts = opts || {};
  const sent = [];
  const tiles = new Map();
  const relayouts = [];
  const write = Object.assign({ ops: { delete: true }, undo: 15000, pending: [], readOnly: false }, opts.write);
  const pg = page('<p id="summary"></p><p id="no-match" hidden></p><input id="filter"><div id="files-body"></div><div id="media"></div>', {
    media: opts.media,
    globals: Object.assign({
      GOWS: { sort: 'name', thumbs: !!opts.thumbs, videoThumbs: false, files: opts.files || FILES, media: MEDIA, write },
      IntersectionObserver: opts.thumbs ? class { observe() { } unobserve() { } } : undefined,
      fetch: (url, init) => {
        sent.push({ url, init });
        const a = typeof answer === 'function' ? answer(url, init) : answer;
        if (a instanceof Error) return Promise.reject(a);
        return Promise.resolve({ ok: a.status === 200, status: a.status, json: () => Promise.resolve(a.body) });
      },
    }, opts.globals),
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
  // Every element made, so a test can look at what's left the page too
  // (a falling copy goes once it's down).
  const made = [];
  const create = pg.document.createElement.bind(pg.document);
  pg.document.createElement = (tag) => {
    const el = create(tag);
    made.push(el);
    // The stand-in browser has no layout: a filmstrip's room is what the
    // test says it is, and none when its row isn't in the page.
    if (opts.room !== undefined && tag === 'span')
      Object.defineProperty(el, 'clientWidth', { get: () => (el.isConnected ? opts.room : 0) });
    return el;
  };
  const filter = pg.document.getElementById('filter');
  filter.value = opts.filter || '';
  // The page's scripts run this long after its load began.
  if (opts.startAt) pg.tick(opts.startAt);
  // A page whose folders have their filmstrips (opts.thumbs): thumbs.js
  // for the queue they load through, hover-panel.js for their slideshow.
  const scripts = ['custom-index/util.js', 'custom-index/data.js', 'custom-index/pip.js'];
  if (opts.thumbs) scripts.push('page-theme/hover-panel.js', 'custom-index/diag.js', 'custom-index/thumbs.js');
  const d = load(pg, scripts.concat(['custom-index/folders.js', 'custom-index/list.js', 'custom-index/write.js']),
    ['all', 'listEntries', 'vis', 'applyFilter', 'fileList', 'writeRequest', 'dropEntries', 'toast', 'shake', 'trashItems',
      'tombstone', 'tombstones', 'undoDelete', 'undoLatest', 'undoAll', 'writeStats', 'UNDO_MARGIN_MS', 'SHAKE_G', 'SHAKE_WINDOW_MS',
      'renameCovers', 'renameable', 'nameable', 'renameItems', 'renameTo', 'renameInline', 'mkdirItems']);
  d.applyFilter(filter.value);
  const rowOf = (name) => d.fileList.rows().find((r) => r._file.name === name) || null;
  const doc = pg.document;
  return {
    pg, d, sent, filter, relayouts, rowOf, doc, made,
    names: () => plain(d.listEntries.map((f) => f.name)),
    summary: () => doc.getElementById('summary').textContent,
    toastText: () => (doc.querySelector('.toast') || { textContent: '' }).textContent,
    toastWords: () => (doc.querySelector('.toast .toast-text') || { textContent: '' }).textContent,
    undoAllButton: () => { const b = doc.querySelector('.toast.show .toast-act'); return b && b.isConnected ? b : null; },
    tomb: (name) => { const r = rowOf(name); return r && r.querySelector('.tomb'); },
    undoButton: (name) => { const r = rowOf(name); return r && r.querySelector('.tomb-undo'); },
    gets: () => sent.filter((s) => !s.init || !s.init.method || s.init.method === 'GET').map((s) => s.url),
    heads: () => sent.filter((s) => s.init && s.init.method === 'HEAD').map((s) => s.url),
    posts: () => sent.filter((s) => s.init && s.init.method === 'POST').map((s) => JSON.parse(s.init.body)),
  };
}

// The server with an undo window: a delete is queued for remaining ms
// (id "id:NAME"), undo cancels it, and a status is what states says for
// its id (pending, else). A HEAD of an entry's URL answers head(url):
// 200, else.
function queue(opts) {
  opts = opts || {};
  const states = opts.states || {};
  const undo = opts.undo || 'canceled';
  return (url, init) => {
    if (init && init.method === 'HEAD') return opts.head ? opts.head(url) : { status: 200 };
    if (init && init.method === 'POST') {
      const b = JSON.parse(init.body);
      if (b.op === 'delete') {
        return { status: 200, body: { results: b.paths.map((p) => ({ path: p, ok: true, id: 'id:' + p, remaining: opts.remaining === undefined ? 15000 : opts.remaining })) } };
      }
      return { status: 200, body: { results: b.ids.map((id) => ({ id, state: undo })) } };
    }
    const ids = decodeURIComponent(url.split('ids=')[1]).split(',');
    return { status: 200, body: { results: ids.map((id) => Object.assign({ id, state: 'pending' }, states[id])) } };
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
  assert.ok(t.rowOf('a b.txt') === null, 'its row is gone');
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

test('trashItems with several failures counts them, with the first one\'s words', async () => {
  const t = setup({ status: 200, body: { results: [{ path: 'Trip #1', ok: false, error: 'io', message: 'in use' }, { path: 'a b.txt', ok: false, error: 'io', message: 'gone' }] } });
  await t.d.trashItems(['Trip #1', 'a b.txt']);
  assert.equal(t.toastText(), "2 couldn't be moved: in use");
  assert.ok(t.undoAllButton() === null, 'nothing to undo');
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
    [{ status: 403, body: { error: 'read-only', reason: 'unsupported' } }, "Read-only: deleting isn't available for this folder"],
    [{ status: 403, body: { error: 'disabled' } }, 'Deleting is turned off on this server'],
    [{ status: 503, body: { error: 'stopping' } }, 'The server is stopping; try again in a moment'],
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
  assert.equal(el[0].getAttribute('aria-live'), null, 'read out from its live node');
  assert.ok(el[0].classList.contains('show'));
  t.pg.tick(3999);
  assert.ok(el[0].classList.contains('show'));
  t.pg.tick(1);
  assert.ok(!el[0].classList.contains('show'));
  t.d.toast('three', 'ok');
  el[0].fire('click');
  assert.ok(!el[0].classList.contains('show'));
});

test('a name with quotes, percent, question mark and accents is sent and dropped as it is', async () => {
  const name = "It's 50% done? café.txt";
  const t = setup(OK([name]), { files: FILES.concat([[0, "It's%2050%25%20done%3F%20caf%C3%A9.txt", name, 'text', 3, '2024-01-03']]) });
  const row = t.rowOf(name);
  assert.ok(row);
  const done = t.d.trashItems([name]);
  await t.pg.settle();
  assert.equal(JSON.parse(t.sent[0].init.body).paths[0], name);
  await done;
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt']);
  assert.ok(t.rowOf(name) === null);
  assert.equal(t.toastText(), 'Moved ' + name + ' to the trash');
});

test('trashing the focused row leaves no ghost and gives the focus to the next row', async () => {
  const t = setup(OK(['Trip #1']));
  const row = t.rowOf('Trip #1');
  row.querySelector('.row-main').focus();
  const done = t.d.trashItems(['Trip #1']);
  await t.pg.settle();
  await done;
  assert.ok(t.d.fileList.parked() === null, 'no parked ghost');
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
  assert.ok(t.pg.document.activeElement === t.filter);
});

test('dropped entries no longer count as shown', () => {
  const t = setup(OK([]));
  const f = t.d.listEntries[0], m = t.d.all[0];
  t.d.dropEntries(['Trip #1', 'v.mp4']);
  assert.equal(f.pos, -1);
  assert.equal(m.pos, -1);
});

// ===== Undo: the fall, the tombstone, and what becomes of it =====

const ANIMS = (el) => (el.animations || []).map((a) => JSON.stringify(a.keyframes)).join(' ');
const MOVES = /transform|translate|rotate|scale/;

test('trash queues: the item falls and a tombstone with Undo takes its place', async () => {
  const t = setup(queue());
  const row = t.rowOf('Trip #1');
  row.rect = { top: 200, left: 0, width: 600, height: 41 };
  const done = t.d.trashItems(['Trip #1']);
  await t.pg.settle();
  await done;
  assert.equal(t.sent.length, 1, 'one request, the delete');
  assert.deepEqual(t.posts(), [{ op: 'delete', paths: ['Trip #1'] }]);
  assert.ok(t.doc.querySelector('.trash-sheet') === null, 'no confirmation');
  // A copy of the row falls, from where the row is.
  const ghost = t.doc.querySelector('.fall-ghost');
  assert.ok(ghost, 'a copy of the row falls');
  assert.equal(ghost.parentNode, t.doc.body);
  assert.equal(ghost.style.top, '200px');
  assert.equal(ghost.style.width, '600px');
  assert.match(ANIMS(ghost), /rotate\(-?(8|9|1[0-4])(\.\d+)?deg\)/, 'it tips');
  assert.match(ANIMS(ghost), /translate/, 'and drops');
  assert.ok(ghost.querySelector('.tomb') === null, 'without the tombstone');
  // The row stays, its entry too, and becomes the tombstone.
  assert.ok(row.isConnected);
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt']);
  assert.ok(row.classList.contains('tombed'));
  const tomb = t.tomb('Trip #1');
  assert.ok(tomb, 'a tombstone');
  assert.ok(tomb.querySelector('svg use[href="#ui-tomb"]'), 'with a headstone');
  assert.equal(tomb.querySelector('.tomb-name').textContent, 'Trip #1');
  assert.ok(tomb.querySelector('.tomb-ring'), 'a ring');
  assert.equal(t.undoButton('Trip #1').textContent, 'Undo');
  assert.ok(t.doc.activeElement === t.undoButton('Trip #1'), 'Undo has the focus');
  assert.equal(t.d.tombstones.get('Trip #1').id, 'id:Trip #1');
  t.pg.tick(2000);
  assert.equal(ghost.isConnected, false, 'the copy is gone once down');
});

test('a tile falls too and gets its tombstone', async () => {
  const t = setup(queue());
  const tile = t.pg.tileFor(t.d.all[0]);
  tile.rect = { top: 300, left: 900, width: 200, height: 150 };
  await t.d.trashItems(['v.mp4']);
  const ghost = t.doc.querySelector('.fall-ghost');
  assert.ok(ghost);
  assert.equal(ghost.style.left, '900px');
  assert.match(ANIMS(ghost), /rotate\((8|9|1[0-4])(\.\d+)?deg\)/, 'on the right, it tips right');
  assert.ok(tile.querySelector('.tomb .tomb-undo'));
});

test('clicking a tombstone does not open it; Enter on it focuses Undo', async () => {
  const t = setup(queue());
  const tile = t.pg.tileFor(t.d.all[0]);
  await t.d.trashItems(['v.mp4']);
  t.doc.body.focus();
  const c = tile.querySelector('.tomb-name').fire('click', { cancelable: true });
  assert.ok(c.defaultPrevented, 'the tile\'s link isn\'t followed');
  assert.ok(c.stopped, 'nor the slideshow opened');
  assert.ok(t.doc.activeElement === tile.querySelector('.tomb-undo'));
  tile.focus();
  const e = tile.fire('keydown', { key: 'Enter', cancelable: true });
  assert.ok(e.defaultPrevented);
  assert.ok(t.doc.activeElement === tile.querySelector('.tomb-undo'));
  assert.equal(t.posts().length, 1, 'no undo from that');
});

test('undo brings the item back and focuses it', async () => {
  const t = setup(queue());
  const row = t.rowOf('Trip #1');
  row.rect = { top: 200, left: 0, width: 600, height: 41 };
  await t.d.trashItems(['Trip #1']);
  const tomb = t.tomb('Trip #1');
  t.undoButton('Trip #1').click();
  await t.pg.settle();
  assert.deepEqual(t.posts()[1], { op: 'undo', ids: ['id:Trip #1'] });
  assert.equal(t.d.tombstones.size, 0);
  assert.ok(!row.classList.contains('tombed'), 'the row shows again');
  assert.ok(row.querySelector('.tomb:not(.sinking)') === null, 'the tombstone sinks away');
  assert.match(ANIMS(tomb), /translateY/, 'sinking');
  const back = t.doc.querySelector('.fly-back');
  assert.ok(back, 'a copy flies back up');
  assert.ok(back.animations.some((a) => a.options.easing === 'cubic-bezier(.34,1.56,.64,1)'), 'and lands with a bounce');
  assert.ok(t.doc.activeElement === row.querySelector('.row-main'), 'the focus is back on the item');
  t.pg.tick(2000);
  assert.ok(row.querySelector('.tomb') === null, 'and goes');
  assert.equal(back.isConnected, false);
  assert.ok(!row.classList.contains('landing'));
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt']);
  t.pg.tick(20000);
  assert.deepEqual(t.gets(), [], 'nothing left to ask about');
});

test('the tombstone survives the row being rebuilt', async () => {
  const t = setup(queue());
  const row = t.rowOf('Trip #1');
  await t.d.trashItems(['Trip #1']);
  // list.js drops the row as it scrolls away, and builds a new one for
  // the entry when it comes back.
  const body = t.doc.getElementById('files-body');
  row.remove();
  const again = t.doc.createElement('div');
  again.className = 'row';
  again._file = row._file;
  again.innerHTML = '<a class="row-main" href="x"><span class="name">Trip #1</span></a>';
  body.appendChild(again);
  await t.pg.settle();
  assert.ok(again.classList.contains('tombed'));
  assert.ok(again.querySelector('.tomb .tomb-undo'), 'the overlay is back');
  assert.equal(again.querySelector('.tomb-name').textContent, 'Trip #1');
  // A grid row of tiles is built and added whole.
  const media = t.doc.getElementById('media');
  await t.d.trashItems(['p.jpg']);
  const mrow = t.doc.createElement('div');
  mrow.className = 'm-row';
  const tile = t.doc.createElement('a');
  tile.className = 'tile';
  tile._item = t.d.all.find((it) => it.name === 'p.jpg');
  mrow.appendChild(tile);
  media.appendChild(mrow);
  await t.pg.settle();
  assert.ok(tile.querySelector('.tomb .tomb-undo'), 'a tile gets it back too');
});

test('Undo is disabled UNDO_MARGIN_MS before the end', async () => {
  const t = setup(queue({ remaining: 15000 }));
  await t.d.trashItems(['Trip #1']);
  assert.equal(t.d.UNDO_MARGIN_MS, 1000);
  t.pg.tick(15000 - 1000 - 1);
  assert.ok(!t.undoButton('Trip #1').disabled);
  t.pg.tick(1);
  const b = t.undoButton('Trip #1');
  assert.equal(b.disabled, true);
  assert.equal(b.textContent, 'Moving to the trash…');
  b.disabled = false; // as if it weren't: still nothing is sent
  b.click();
  await t.pg.settle();
  assert.equal(t.posts().length, 1);
});

test('committed: the tombstone goes and the entry is dropped', async () => {
  const t = setup(queue({ remaining: 5000, states: { 'id:Trip #1': { state: 'committed' } } }));
  await t.d.trashItems(['Trip #1']);
  const row = t.rowOf('Trip #1');
  t.pg.tick(5000 + 249);
  assert.deepEqual(t.gets(), [], 'not asked before its time');
  t.pg.tick(1);
  assert.deepEqual(t.gets(), ['./?write&ids=' + encodeURIComponent('id:Trip #1')]);
  await t.pg.settle();
  assert.match(ANIMS(row.querySelector('.tomb')), /scale/, 'it crumbles');
  assert.ok(t.made.some((el) => el.classList.contains('tomb-bit')), 'into a few pieces');
  t.pg.tick(1000);
  assert.deepEqual(t.names(), ['a b.txt']);
  assert.equal(t.d.tombstones.size, 0);
  assert.ok(t.rowOf('a b.txt').contains(t.doc.activeElement), 'the focus goes on to the next row');
  t.pg.tick(5000);
  assert.equal(t.gets().length, 1, 'asked once');
});

test('failed not-found: dropped with "was already gone"', async () => {
  const t = setup(queue({ remaining: 3000, states: { 'id:a b.txt': { state: 'failed', error: 'not-found', message: 'gone' } } }));
  await t.d.trashItems(['a b.txt']);
  t.pg.tick(3250);
  await t.pg.settle();
  t.pg.tick(1000);
  assert.deepEqual(t.names(), ['Trip #1']);
  assert.equal(t.toastText(), 'a b.txt was already gone');
});

test('failed otherwise: the item comes back, shakes, and the toast says why', async () => {
  const t = setup(queue({ remaining: 3000, states: { 'id:a b.txt': { state: 'failed', error: 'no-trash', message: 'There is no trash here' } } }));
  await t.d.trashItems(['a b.txt']);
  const row = t.rowOf('a b.txt');
  t.pg.tick(3250);
  await t.pg.settle();
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt']);
  assert.ok(row.querySelector('.tomb:not(.sinking)') === null);
  assert.ok(row.classList.contains('shake'));
  assert.equal(t.toastText(), "Couldn't move a b.txt to the trash: There is no trash here");
});

test('undo answered committed: "Already in the trash"', async () => {
  const t = setup(queue({ undo: 'committed' }));
  await t.d.trashItems(['Trip #1']);
  t.undoButton('Trip #1').click();
  await t.pg.settle();
  t.pg.tick(1000);
  assert.deepEqual(t.names(), ['a b.txt']);
  assert.equal(t.toastText(), 'Already in the trash');
});

test('canceled at the poll: the item comes back, "The delete was canceled"', async () => {
  const t = setup(queue({ remaining: 2000, states: { 'id:Trip #1': { state: 'canceled' } } }));
  await t.d.trashItems(['Trip #1']);
  t.pg.tick(2250);
  await t.pg.settle();
  assert.ok(t.rowOf('Trip #1').querySelector('.tomb:not(.sinking)') === null);
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt']);
  assert.equal(t.toastText(), 'The delete was canceled');
  assert.deepEqual(t.heads(), [], 'nothing to look at');
});

// unknown: the server forgot the delete (it restarted, or long ago). A
// graceful stop commits what's queued, so the item itself says which.
test('unknown at the poll, the item gone: buried, "Moved to the trash"', async () => {
  const t = setup(queue({ remaining: 2000, states: { 'id:Trip #1': { state: 'unknown' } }, head: () => ({ status: 404 }) }));
  await t.d.trashItems(['Trip #1']);
  t.pg.tick(2250);
  await t.pg.settle();
  assert.deepEqual(t.heads(), ['Trip%20%231/'], 'its own URL, once');
  t.pg.tick(1000);
  assert.deepEqual(t.names(), ['a b.txt']);
  assert.equal(t.d.tombstones.size, 0);
  assert.equal(t.toastText(), 'Moved to the trash');
});

test('unknown at the poll, the item still there: it comes back, "The delete was canceled"', async () => {
  const t = setup(queue({ remaining: 2000, states: { 'id:a b.txt': { state: 'unknown' } } }));
  await t.d.trashItems(['a b.txt']);
  t.pg.tick(2250);
  await t.pg.settle();
  assert.deepEqual(t.heads(), ['a%20b.txt']);
  assert.ok(t.rowOf('a b.txt').querySelector('.tomb:not(.sinking)') === null);
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt']);
  assert.equal(t.toastText(), 'The delete was canceled');
});

test('unknown at the poll, the look fails: locked, and asked again at the next poll', async () => {
  let head = new Error('offline');
  const t = setup(queue({ remaining: 2000, states: { 'id:a b.txt': { state: 'unknown' } }, head: () => head }));
  await t.d.trashItems(['a b.txt']);
  t.pg.tick(2250);
  await t.pg.settle();
  assert.equal(t.heads().length, 1);
  assert.ok(t.tomb('a b.txt'), 'the tombstone stays');
  assert.equal(t.undoButton('a b.txt').disabled, true, 'locked');
  assert.equal(t.undoButton('a b.txt').textContent, 'Moving to the trash…');
  assert.equal(t.d.tombstones.size, 1);
  t.pg.tick(999);
  assert.equal(t.gets().length, 1);
  head = { status: 404 };
  t.pg.tick(1);
  await t.pg.settle();
  assert.equal(t.gets().length, 2, 'the next poll');
  assert.equal(t.heads().length, 2, 'and a second look');
  t.pg.tick(1000);
  assert.deepEqual(t.names(), ['Trip #1']);
  assert.equal(t.toastText(), 'Moved to the trash');
});

test('undo answered unknown: the item is looked at, not taken as back', async () => {
  for (const [status, back, words] of [[404, false, 'Already in the trash'], [200, true, '']]) {
    const t = setup(queue({ undo: 'unknown', head: () => ({ status }) }));
    await t.d.trashItems(['Trip #1']);
    const got = await t.d.undoDelete('id:Trip #1');
    await t.pg.settle();
    t.pg.tick(1000);
    assert.equal(got, back, String(status));
    assert.deepEqual(t.heads(), ['Trip%20%231/'], String(status));
    assert.equal(t.d.tombstones.size, 0, String(status));
    assert.deepEqual(t.names(), back ? ['Trip #1', 'a b.txt'] : ['a b.txt'], String(status));
    if (words) assert.equal(t.toastText(), words);
  }
  // The look fails: still locked, the poll asks again.
  const t = setup(queue({ undo: 'unknown', head: () => new Error('offline') }));
  await t.d.trashItems(['Trip #1']);
  assert.equal(await t.d.undoDelete('id:Trip #1'), false);
  await t.pg.settle();
  assert.equal(t.undoButton('Trip #1').disabled, true);
  assert.equal(t.d.tombstones.size, 1);
});

// Ticks the page's clock by ms and lets what it answers run.
async function tickSettle(t, ms) {
  t.pg.tick(ms);
  await t.pg.settle();
}

test('a status request that fails is asked again later each time, up to 30 s; locked meanwhile', async () => {
  const server = queue({ remaining: 2000 });
  let down = true;
  const t = setup((url, init) => (down && (!init || !init.method) ? new Error('offline') : server(url, init)));
  await t.d.trashItems(['a b.txt']);
  await tickSettle(t, 2250);
  assert.equal(t.gets().length, 1);
  let asked = 1;
  for (const wait of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
    await tickSettle(t, wait - 1);
    assert.equal(t.gets().length, asked, 'not before ' + wait + ' ms');
    await tickSettle(t, 1);
    assert.equal(t.gets().length, ++asked, 'again after ' + wait + ' ms');
    assert.ok(t.tomb('a b.txt'), 'the tombstone stays');
    assert.equal(t.undoButton('a b.txt').disabled, true, 'locked');
  }
  // Answered (still pending): back to each second.
  down = false;
  await tickSettle(t, 30000);
  assert.equal(t.gets().length, ++asked);
  await tickSettle(t, 1000);
  assert.equal(t.gets().length, ++asked, 'the wait starts over once answered');
  // A failure after that waits a second again.
  down = true;
  await tickSettle(t, 1000);
  assert.equal(t.gets().length, ++asked);
  await tickSettle(t, 1000);
  assert.equal(t.gets().length, ++asked);
  await tickSettle(t, 1999);
  assert.equal(t.gets().length, asked);
});

test('a look that can\'t tell (not 2xx, 404 or 410) is made again later each time', async () => {
  let head = { status: 503 };
  const t = setup(queue({ remaining: 2000, states: { 'id:a b.txt': { state: 'unknown' } }, head: () => head }));
  await t.d.trashItems(['a b.txt']);
  await tickSettle(t, 2250);
  assert.equal(t.heads().length, 1);
  let looked = 1;
  for (const wait of [1000, 2000, 4000, 8000]) {
    await tickSettle(t, wait - 1);
    assert.equal(t.heads().length, looked, 'not before ' + wait + ' ms');
    await tickSettle(t, 1);
    assert.equal(t.heads().length, ++looked, 'again after ' + wait + ' ms');
    assert.equal(t.undoButton('a b.txt').disabled, true, 'locked');
  }
  head = { status: 410 };
  await tickSettle(t, 16000);
  assert.equal(t.heads().length, ++looked);
  t.pg.tick(1000);
  assert.equal(t.d.tombstones.size, 0, 'gone: buried');
  assert.deepEqual(t.names(), ['Trip #1']);
});

test('the rows built are watched only while there\'s a tombstone', async () => {
  const t = setup(queue());
  const watchers = () => ['files-body', 'media'].map((id) => (t.doc.getElementById(id).observers || []).length);
  assert.deepEqual(watchers(), [0, 0], 'none at first');
  await t.d.trashItems(['Trip #1', 'a b.txt']);
  assert.deepEqual(watchers(), [1, 1], 'watched with a tombstone');
  await t.d.undoDelete('id:Trip #1');
  assert.deepEqual(watchers(), [1, 1], 'and while one is left');
  await t.d.undoDelete('id:a b.txt');
  assert.deepEqual(watchers(), [0, 0], 'not once none is');
  await t.d.trashItems(['Trip #1']);
  assert.deepEqual(watchers(), [1, 1], 'again with the next');
});

test('one status request for tombstones due together', async () => {
  const t = setup(queue({ remaining: 4000 }));
  await t.d.trashItems(['Trip #1', 'a b.txt']);
  assert.ok(t.tomb('Trip #1') && t.tomb('a b.txt'), 'each has its tombstone');
  t.pg.tick(4250);
  await t.pg.settle();
  assert.deepEqual(t.gets(), ['./?write&ids=' + encodeURIComponent('id:Trip #1') + ',' + encodeURIComponent('id:a b.txt')]);
  // Still pending (the commit running): asked again each second.
  t.pg.tick(999);
  assert.equal(t.gets().length, 1);
  t.pg.tick(1);
  assert.equal(t.gets().length, 2);
});

test('a reloaded page draws GOWS.write.pending as tombstones', async () => {
  const t = setup(queue(), { write: { pending: [{ id: 'p1', name: 'a b.txt', state: 'pending', remaining: 6000 }] } });
  await t.pg.settle();
  const tomb = t.tomb('a b.txt');
  assert.ok(tomb, 'its tombstone');
  assert.ok(t.doc.querySelector('.fall-ghost') === null, 'without the fall');
  assert.equal(t.d.tombstones.get('a b.txt').id, 'p1');
  t.pg.tick(4999);
  assert.ok(!t.undoButton('a b.txt').disabled);
  t.pg.tick(1);
  assert.equal(t.undoButton('a b.txt').disabled, true, 'with the time it had left');
  t.pg.tick(1249);
  assert.deepEqual(t.gets(), []);
  t.pg.tick(1);
  assert.deepEqual(t.gets(), ['./?write&ids=p1'], 'asked about at its time');
});

test('Ctrl+Z undoes the latest; not while typing in the filter', async () => {
  const t = setup(queue());
  await t.d.trashItems(['Trip #1']);
  t.pg.tick(1000);
  await t.d.trashItems(['a b.txt']);
  const typed = t.filter.fire('keydown', { key: 'z', ctrlKey: true, cancelable: true });
  assert.ok(!typed.defaultPrevented);
  await t.pg.settle();
  assert.equal(t.posts().length, 2, 'the filter\'s own undo');
  const e = t.doc.body.fire('keydown', { key: 'z', ctrlKey: true, cancelable: true });
  assert.ok(e.defaultPrevented);
  await t.pg.settle();
  assert.deepEqual(t.posts()[2], { op: 'undo', ids: ['id:a b.txt'] });
  t.doc.body.fire('keydown', { key: 'z', metaKey: true, cancelable: true });
  await t.pg.settle();
  assert.deepEqual(t.posts()[3], { op: 'undo', ids: ['id:Trip #1'] }, 'Cmd+Z, the one before');
  const none = t.doc.body.fire('keydown', { key: 'z', ctrlKey: true, cancelable: true });
  assert.ok(!none.defaultPrevented, 'nothing left to undo');
});

// A page where motion events exist; requestPermission, when given, is
// DeviceMotionEvent.requestPermission.
function motionGlobals(requestPermission) {
  class DeviceMotionEvent { }
  if (requestPermission) DeviceMotionEvent.requestPermission = requestPermission;
  return { DeviceMotionEvent };
}

const jolt = (t, g) => t.pg.fire('devicemotion', { acceleration: { x: g, y: 0, z: 0 } });

test('a shake undoes the latest; one jolt doesn\'t; no listener without a tombstone', async () => {
  const t = setup(queue(), { globals: motionGlobals() });
  const listening = () => (t.pg.listeners.devicemotion || []).length;
  assert.equal(listening(), 0, 'nothing to undo, no listener');
  await t.d.trashItems(['Trip #1']);
  assert.equal(listening(), 1);
  const g = t.d.SHAKE_G + 1;
  // One jolt, over several samples.
  jolt(t, g); t.pg.tick(16); jolt(t, g); t.pg.tick(16); jolt(t, g);
  t.pg.tick(16); jolt(t, 0);
  await t.pg.settle();
  assert.equal(t.posts().length, 1, 'one jolt isn\'t a shake');
  t.pg.tick(t.d.SHAKE_WINDOW_MS + 1);
  jolt(t, g); t.pg.tick(100); jolt(t, 0); t.pg.tick(100);
  jolt(t, 2); // under SHAKE_G
  t.pg.tick(100);
  // Gravity only: acceleration missing, the other reading less 9.81.
  t.pg.fire('devicemotion', { acceleration: null, accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 + g } });
  await t.pg.settle();
  assert.deepEqual(t.posts()[1], { op: 'undo', ids: ['id:Trip #1'] }, 'two jolts are');
  assert.equal(listening(), 0, 'nothing left to undo: no listener');
});

test('motion permission is asked once, in the first Trash tap; denied: no shake listener, Undo still works', async () => {
  let asked = 0;
  const t = setup(queue(), { globals: motionGlobals(() => { asked++; return Promise.resolve('denied'); }) });
  const p = t.d.trashItems(['Trip #1']);
  assert.equal(asked, 1, 'at once, inside the tap');
  await p;
  await t.d.trashItems(['a b.txt']);
  assert.equal(asked, 1, 'once');
  assert.equal((t.pg.listeners.devicemotion || []).length, 0);
  t.undoButton('a b.txt').click();
  await t.pg.settle();
  assert.deepEqual(t.posts()[2], { op: 'undo', ids: ['id:a b.txt'] });
  // Granted, the listener comes with a tombstone; a throw is a refusal.
  const g = setup(queue(), { globals: motionGlobals(() => Promise.resolve('granted')) });
  await g.d.trashItems(['Trip #1']);
  await g.pg.settle();
  assert.equal((g.pg.listeners.devicemotion || []).length, 1);
  const x = setup(queue(), { globals: motionGlobals(() => { throw new Error('no gesture'); }) });
  await x.d.trashItems(['Trip #1']);
  assert.ok(x.tomb('Trip #1'), 'the tombstone all the same');
  assert.equal((x.pg.listeners.devicemotion || []).length, 0);
});

test('names needing escaping show as text', async () => {
  const name = '<b>x</b>.txt';
  const t = setup(queue(), { files: FILES.concat([[0, '%3Cb%3Ex%3C%2Fb%3E.txt', name, 'text', 3, '2024-01-03']]) });
  await t.d.trashItems([name, 'Trip #1']);
  for (const n of [name, 'Trip #1']) {
    const tomb = t.tomb(n);
    assert.equal(tomb.querySelector('.tomb-name').textContent, n);
    assert.ok(tomb.querySelector('b') === null, 'no markup from the name');
  }
});

test('undo 0: no tombstone, the gap closes', async () => {
  const t = setup(OK(['Trip #1']), { write: { undo: 0 } });
  await t.d.trashItems(['Trip #1']);
  assert.ok(t.doc.querySelector('.fall-ghost'), 'it falls');
  assert.ok(t.doc.querySelector('.tomb') === null);
  assert.equal(t.d.tombstones.size, 0);
  assert.deepEqual(t.names(), ['a b.txt']);
  assert.equal(t.toastText(), 'Moved Trip #1 to the trash');
  t.pg.tick(20000);
  assert.deepEqual(t.gets(), []);
});

test('reduced motion: no transform animations run', async () => {
  const t = setup(queue({ remaining: 5000, states: { 'id:a b.txt': { state: 'committed' } } }), { media: { '(prefers-reduced-motion: reduce)': true } });
  await t.d.trashItems(['Trip #1', 'a b.txt']);
  const tomb = t.tomb('Trip #1');
  assert.equal(tomb.querySelector('.tomb-secs').textContent, '4', 'the seconds left, as text');
  t.pg.tick(1000);
  assert.equal(tomb.querySelector('.tomb-secs').textContent, '3');
  t.undoButton('Trip #1').click();
  await t.pg.settle();
  t.pg.tick(5250);
  await t.pg.settle();
  t.pg.tick(1000);
  assert.deepEqual(t.names(), ['Trip #1']);
  const moved = t.made.concat(t.doc.body.descendants()).filter((el) => MOVES.test(ANIMS(el)));
  assert.deepEqual(moved.map((el) => el.className), [], 'nothing moves');
  assert.ok(t.made.some((el) => (el.animations || []).length), 'things fade');
});

test('an undo that fails after its delete came due: the poll still settles it', async () => {
  const server = queue({ remaining: 3000, states: { 'id:Trip #1': { state: 'committed' } } });
  const t = setup(server);
  await t.d.trashItems(['Trip #1']);
  // The undo goes out just before the end, and its answer is slow.
  t.pg.tick(1900);
  let fail;
  t.pg.fetch = ((orig) => (url, init) => (init && init.method === 'POST' && JSON.parse(init.body).op === 'undo' ?
    new Promise((resolve, reject) => { fail = () => reject(new Error('offline')); t.sent.push({ url, init }); }) : orig(url, init)))(t.pg.fetch);
  t.undoButton('Trip #1').click();
  t.pg.tick(3250 - 1900 + 500);
  assert.deepEqual(t.gets(), [], 'not asked while the undo is out');
  fail();
  await t.pg.settle();
  assert.equal(t.toastText(), "Couldn't reach the server");
  t.pg.tick(0);
  await t.pg.settle();
  assert.equal(t.gets().length, 1, 'asked once the undo failed');
  t.pg.tick(1000);
  assert.deepEqual(t.names(), ['a b.txt'], 'and settled');
  assert.equal(t.d.tombstones.size, 0);
});

// Holds t's delete requests until the test calls the function returned
// (which answers the latest), the rest going to server.
function holdDeletes(t, server) {
  let answer = null;
  t.pg.fetch = (url, init) => {
    if (init && init.method === 'POST' && JSON.parse(init.body).op === 'delete') {
      t.sent.push({ url, init });
      return new Promise((resolve) => {
        answer = () => resolve({ ok: true, status: 200, json: () => Promise.resolve(server(url, init).body) });
      });
    }
    const a = server(url, init);
    t.sent.push({ url, init });
    return Promise.resolve({ ok: a.status === 200, status: a.status, json: () => Promise.resolve(a.body) });
  };
  return () => answer();
}

test('the window is counted from when the delete was sent, not answered', async () => {
  const server = queue({ remaining: 15000 });
  const t = setup(server);
  const answer = holdDeletes(t, server);
  const done = t.d.trashItems(['Trip #1']);
  // The answer takes 4 s: the server counted its 15 s from about when
  // it was sent.
  t.pg.tick(4000);
  answer();
  await done;
  await t.pg.settle();
  assert.equal(t.d.tombstones.get('Trip #1').deadline, 15000, 'anchored at the send');
  t.pg.tick(15000 - 4000 - 1000 - 1);
  assert.ok(!t.undoButton('Trip #1').disabled);
  t.pg.tick(1);
  assert.equal(t.undoButton('Trip #1').disabled, true, 'locked 1 s before the server commits');

  // An answer slower than the window: the tombstone is locked at once.
  const slow = queue({ remaining: 3000 });
  const late = setup(slow);
  const answerLate = holdDeletes(late, slow);
  const d2 = late.d.trashItems(['a b.txt']);
  late.pg.tick(2500);
  answerLate();
  await d2;
  await late.pg.settle();
  assert.equal(late.undoButton('a b.txt').disabled, true);
  assert.equal(late.undoButton('a b.txt').textContent, 'Moving to the trash…');
});

test('a reloaded page whose scripts start late counts from the load', async () => {
  const pending = [{ id: 'p1', name: 'a b.txt', state: 'pending', remaining: 6000 }, { id: 'p2', name: 'Trip #1', state: 'pending', remaining: 2500 }];
  const t = setup(queue(), { startAt: 3000, write: { pending } });
  await t.pg.settle();
  assert.equal(t.d.tombstones.get('a b.txt').deadline, 6000);
  assert.ok(!t.undoButton('a b.txt').disabled);
  t.pg.tick(6000 - 1000 - 3000 - 1);
  assert.ok(!t.undoButton('a b.txt').disabled);
  t.pg.tick(1);
  assert.equal(t.undoButton('a b.txt').disabled, true, '1 s before 6 s from the load');
  // One whose window had ended by the time the scripts ran starts locked.
  const b = t.undoButton('Trip #1');
  assert.equal(b.disabled, true);
  assert.equal(b.textContent, 'Moving to the trash…');
});

test('a second Trash of the same item, while the first is out or tombstoned, is ignored', async () => {
  const server = queue();
  const t = setup(server);
  const answer = holdDeletes(t, server);
  const first = t.d.trashItems(['Trip #1']);
  await t.d.trashItems(['Trip #1']);
  assert.equal(t.posts().length, 1, 'not sent twice while out');
  answer();
  await first;
  await t.pg.settle();
  assert.equal(t.doc.querySelectorAll('.fall-ghost').length, 1, 'it falls');
  await t.d.trashItems(['Trip #1']);
  await t.pg.settle();
  assert.equal(t.posts().length, 1, 'not sent while tombstoned');
  assert.equal(t.doc.querySelectorAll('.fall-ghost').length, 1, 'it falls once');
  // Another item still goes, and with it only what isn't on its way.
  const other = t.d.trashItems(['Trip #1', 'a b.txt']);
  answer();
  await other;
  assert.deepEqual(t.posts().map((p) => p.paths), [['Trip #1'], ['a b.txt']]);
});

test('a refused Trash can be tapped again', async () => {
  const t = setup({ status: 403, body: { error: 'disabled' } });
  await t.d.trashItems(['Trip #1']);
  await t.d.trashItems(['Trip #1']);
  assert.equal(t.posts().length, 2);
});

test('a lock timer that comes late: no undo once the time has passed', async () => {
  const t = setup(queue({ remaining: 15000 }));
  await t.d.trashItems(['Trip #1', 'a b.txt']);
  // The clock moves on without the timers (a throttled tab).
  const now = t.pg.performance.now();
  t.pg.performance.now = () => now + 14000;
  t.undoButton('Trip #1').click();
  await t.pg.settle();
  const e = t.doc.body.fire('keydown', { key: 'z', ctrlKey: true, cancelable: true });
  await t.pg.settle();
  assert.ok(!e.defaultPrevented, 'Ctrl+Z has nothing to undo');
  assert.equal(t.posts().length, 1, 'no undo sent');
  assert.equal(t.undoButton('Trip #1').textContent, 'Moving to the trash…', 'locked then');
});

// ===== Many at once =====

const many = (n) => Array.from({ length: n }, (_, i) => [0, 'f' + i + '.txt', 'f' + i + '.txt', 'text', i, '2024-01-01']);
const manyNames = (n) => Array.from({ length: n }, (_, i) => 'f' + i + '.txt');

test('three at once: one request, three tombstones, a toast with Undo all', async () => {
  const t = setup(queue(), { files: many(3) });
  await t.d.trashItems(manyNames(3));
  assert.deepEqual(t.posts(), [{ op: 'delete', paths: manyNames(3) }]);
  for (const n of manyNames(3)) assert.ok(t.tomb(n), n + ' has its tombstone');
  assert.equal(t.toastWords(), '3 items moved to the trash');
  assert.equal(t.undoAllButton().textContent, 'Undo all');
  t.pg.tick(10000);
  assert.ok(t.undoAllButton(), 'it stays while they can be undone');
});

test('Undo all: one undo request with every id; each comes back', async () => {
  const t = setup(queue(), { files: many(3) });
  await t.d.trashItems(manyNames(3));
  const rows = manyNames(3).map(t.rowOf);
  t.undoAllButton().click();
  await t.pg.settle();
  assert.deepEqual(t.posts()[1], { op: 'undo', ids: manyNames(3).map((n) => 'id:' + n) });
  assert.equal(t.posts().length, 2, 'one request');
  assert.equal(t.d.tombstones.size, 0);
  rows.forEach((r) => assert.ok(!r.classList.contains('tombed')));
  assert.equal(t.doc.querySelectorAll('.fly-back').length, 3, 'each flies back');
  assert.ok(!t.doc.querySelector('.toast').classList.contains('show'), 'the toast goes');
  t.pg.tick(2000);
  assert.deepEqual(t.names(), manyNames(3));
});

test('undoAll resolves to how many came back', async () => {
  const t = setup(queue(), { files: many(3) });
  await t.d.trashItems(manyNames(3));
  assert.equal(await t.d.undoAll(['id:f0.txt', 'id:f2.txt', 'id:nothing']), 2);
  assert.deepEqual(t.posts()[1], { op: 'undo', ids: ['id:f0.txt', 'id:f2.txt'] });
  assert.equal(await t.d.undoAll(['id:nothing']), 0);
  assert.equal(t.posts().length, 2, 'nothing to undo, nothing sent');
});

test('a mixed batch: the refused one is counted with its words; Undo all is for the rest', async () => {
  const server = queue();
  const t = setup((url, init) => {
    const a = server(url, init);
    if (init && init.method === 'POST' && JSON.parse(init.body).op === 'delete') {
      a.body.results[1] = { path: 'f1.txt', ok: false, error: 'permission', message: 'not allowed' };
    }
    return a;
  }, { files: many(3) });
  await t.d.trashItems(manyNames(3));
  assert.ok(t.tomb('f0.txt') && t.tomb('f2.txt'));
  assert.ok(t.tomb('f1.txt') === null);
  assert.ok(t.rowOf('f1.txt').classList.contains('shake'), 'the refused one shakes');
  assert.equal(t.toastWords(), "2 items moved to the trash · 1 couldn't be moved: not allowed");
  assert.equal(t.doc.querySelector('.toast').dataset.kind, 'error');
  t.undoAllButton().click();
  await t.pg.settle();
  assert.deepEqual(t.posts()[1], { op: 'undo', ids: ['id:f0.txt', 'id:f2.txt'] });
});

test('more than 1000: two delete requests, one batch', async () => {
  const t = setup(queue(), { files: many(1001) });
  await t.d.trashItems(manyNames(1001));
  const posts = t.posts();
  assert.equal(posts.length, 2);
  assert.equal(posts[0].paths.length, 1000);
  assert.deepEqual(posts[1].paths, ['f1000.txt']);
  assert.equal(t.d.tombstones.size, 1001);
  assert.equal(t.toastWords(), '1,001 items moved to the trash');
  t.undoAllButton().click();
  await t.pg.settle();
  const undos = t.posts().slice(2);
  assert.deepEqual(undos.map((p) => p.ids.length), [1000, 1], 'undone in requests the server takes');
  assert.equal(t.d.tombstones.size, 0);
});

test('the status of more than 1000 is asked 1000 at a time', async () => {
  const t = setup(queue({ remaining: 3000 }), { files: many(1001) });
  await t.d.trashItems(manyNames(1001));
  await tickSettle(t, 3250);
  await tickSettle(t, 0);
  const asked = t.gets().map((u) => u.split('ids=')[1].split(',').length);
  assert.deepEqual(asked, [1000, 1]);
});

test('Ctrl+Z undoes the latest batch whole', async () => {
  const t = setup(queue(), { files: many(5) });
  await t.d.trashItems(['f0.txt']);
  t.pg.tick(1000);
  await t.d.trashItems(['f1.txt', 'f2.txt', 'f3.txt']);
  t.doc.body.fire('keydown', { key: 'z', ctrlKey: true, cancelable: true });
  await t.pg.settle();
  assert.deepEqual(t.posts()[2], { op: 'undo', ids: ['id:f1.txt', 'id:f2.txt', 'id:f3.txt'] });
  assert.deepEqual([...t.d.tombstones.keys()], ['f0.txt']);
  t.doc.body.fire('keydown', { key: 'z', ctrlKey: true, cancelable: true });
  await t.pg.settle();
  assert.deepEqual(t.posts()[3], { op: 'undo', ids: ['id:f0.txt'] }, 'then the one before');
});

test('a batch undone in part: Undo all and Ctrl+Z take what is left', async () => {
  const t = setup(queue(), { files: many(3) });
  await t.d.trashItems(manyNames(3));
  await t.d.undoDelete('id:f1.txt');
  t.doc.body.fire('keydown', { key: 'z', ctrlKey: true, cancelable: true });
  await t.pg.settle();
  assert.deepEqual(t.posts()[2], { op: 'undo', ids: ['id:f0.txt', 'id:f2.txt'] });
});

test('Undo all goes once none of the batch can be undone', async () => {
  const t = setup(queue({ remaining: 5000 }), { files: many(3) });
  await t.d.trashItems(manyNames(3));
  t.pg.tick(3999);
  assert.ok(t.undoAllButton());
  t.pg.tick(1);
  assert.ok(t.undoAllButton() === null, 'every window is over');
});

test('only 12 fall, 30 ms apart; the rest just get their tombstones', async () => {
  const t = setup(queue(), { files: many(40) });
  const rows = manyNames(40).map(t.rowOf);
  assert.ok(rows.every(Boolean), 'all 40 rows are built');
  await t.d.trashItems(manyNames(40));
  const ghosts = t.doc.querySelectorAll('.fall-ghost');
  assert.equal(ghosts.length, 12);
  const delays = ghosts.map((g) => g.animations[g.animations.length - 1].options.delay || 0);
  assert.deepEqual(delays, Array.from({ length: 12 }, (_, i) => i * 30));
  assert.equal(t.d.tombstones.size, 40);
  rows.forEach((r) => assert.ok(r.querySelector('.tomb'), 'every one has its tombstone'));
  t.undoAllButton().click();
  await t.pg.settle();
  assert.equal(t.doc.querySelectorAll('.fly-back').length, 12, 'only 12 fly back');
  rows.forEach((r) => assert.ok(!r.classList.contains('tombed'), 'every one is back'));
});

test('reduced motion: a batch falls without a stagger', async () => {
  const t = setup(queue(), { files: many(3), media: { '(prefers-reduced-motion: reduce)': true } });
  await t.d.trashItems(manyNames(3));
  const ghosts = t.doc.querySelectorAll('.fall-ghost');
  assert.equal(ghosts.length, 3);
  ghosts.forEach((g) => g.animations.forEach((a) => assert.ok(!a.options.delay)));
});

test('a name in the toast is text', async () => {
  const name = '<img src=x onerror=alert(1)>.txt';
  const t = setup({ status: 200, body: { results: [{ path: name, ok: false, error: 'io', message: 'in use' }] } },
    { files: FILES.concat([[0, 'x', name, 'text', 3, '2024-01-03']]) });
  await t.d.trashItems([name]);
  assert.equal(t.toastText(), "Couldn't move " + name + ': in use');
  assert.ok(t.doc.querySelector('.toast img') === null, 'no markup from the name');
});

// ===== Many at once: fix round 1 =====

test('a batch of thousands plans its status requests once, not once an item', async () => {
  const n = 3000;
  const t = setup(queue({ remaining: 3000 }), { files: many(n) });
  const walks = () => t.d.writeStats.checkWalks;
  let was = walks();
  await t.d.trashItems(manyNames(n));
  assert.ok(walks() - was <= 3, 'a Trash: ' + (walks() - was));
  was = walks();
  await t.d.undoAll(manyNames(n).map((x) => 'id:' + x));
  await t.pg.settle();
  assert.equal(t.d.tombstones.size, 0);
  assert.ok(walks() - was <= 10, 'an Undo all: ' + (walks() - was));
  // And a batch committed together.
  const c = setup(queue({ remaining: 3000, states: Object.fromEntries(manyNames(n).map((x) => ['id:' + x, { state: 'committed' }])) }), { files: many(n) });
  await c.d.trashItems(manyNames(n));
  was = c.d.writeStats.checkWalks;
  for (let i = 0; i < 12; i++) await tickSettle(c, 500);
  assert.equal(c.d.tombstones.size, 0);
  assert.ok(c.d.writeStats.checkWalks - was <= 20, 'a commit: ' + (c.d.writeStats.checkWalks - was));
  assert.deepEqual(c.names(), []);
});

test('Undo all says how many were past their window', async () => {
  const t = setup(queue({ remaining: 15000 }), { files: many(3) });
  await t.d.trashItems(['f0.txt', 'f1.txt']);
  t.pg.tick(1000);
  await t.d.trashItems(['f2.txt']);
  const batch = t.d.tombstones.get('f0.txt').batch;
  // f1's window is over (as for a late timer).
  t.d.tombstones.get('f1.txt').deadline = 0;
  assert.equal(await t.d.undoAll(batch.ids, batch), 1);
  assert.equal(t.toastWords(), '1 was already on its way to the trash');
  assert.ok(t.undoAllButton() === null, 'nothing left of it to undo');
  // Two past their window, none to send: said, and nothing sent.
  const u = setup(queue({ remaining: 15000 }), { files: many(2) });
  await u.d.trashItems(['f0.txt', 'f1.txt']);
  u.d.tombstones.forEach((tb) => { tb.deadline = 0; });
  const b2 = u.d.tombstones.get('f0.txt').batch;
  assert.equal(await u.d.undoAll(b2.ids, b2), 0);
  assert.equal(u.posts().length, 1);
  assert.equal(u.toastWords(), '2 were already on their way to the trash');
});

test('a failed Undo all keeps Undo all, and two failed requests say it once', async () => {
  const server = queue();
  let down = false, undos = 0;
  const t = setup((url, init) => {
    if (down && JSON.parse(init.body).op === 'undo') { undos++; return new Error('offline'); }
    return server(url, init);
  }, { files: many(1001) });
  await t.d.trashItems(manyNames(1001));
  down = true;
  t.undoAllButton().click();
  await t.pg.settle();
  assert.equal(undos, 2);
  assert.equal(t.toastWords(), "Couldn't reach the server");
  assert.equal(t.doc.querySelector('.toast').dataset.kind, 'error');
  assert.ok(t.undoAllButton(), 'Undo all, again');
  down = false;
  t.undoAllButton().click();
  await t.pg.settle();
  assert.equal(t.d.tombstones.size, 0, 'and it works');
});

test('Undo all of items already in the trash: one counted toast; looks a few at a time', async () => {
  const committed = setup(queue({ undo: 'committed' }), { files: many(3) });
  await committed.d.trashItems(manyNames(3));
  committed.undoAllButton().click();
  await committed.pg.settle();
  assert.equal(committed.toastWords(), '3 already in the trash');

  let out = 0, most = 0;
  const pend = [];
  const server = queue({ undo: 'unknown' });
  const t = setup((url, init) => server(url, init), { files: many(20) });
  await t.d.trashItems(manyNames(20));
  t.pg.fetch = ((orig) => (url, init) => {
    if (init && init.method === 'HEAD') {
      out++; most = Math.max(most, out); t.sent.push({ url, init });
      return new Promise((resolve) => pend.push(() => { out--; resolve({ ok: false, status: 404 }); }));
    }
    return orig(url, init);
  })(t.pg.fetch);
  const done = t.d.undoAll(manyNames(20).map((x) => 'id:' + x));
  for (let i = 0; i < 40 && (pend.length || t.heads().length < 20); i++) {
    await t.pg.settle();
    while (pend.length) pend.shift()();
  }
  await done;
  await t.pg.settle();
  assert.equal(t.heads().length, 20);
  assert.ok(most <= 4, 'at most 4 at once: ' + most);
  assert.equal(t.toastWords(), '20 already in the trash');
});

test('Undo all is a button Tab reaches; a click on it is its own; put away, nothing in the toast takes the focus', async () => {
  const t = setup(queue(), { files: many(3) });
  await t.d.trashItems(manyNames(3));
  const toastEl = t.doc.querySelector('.toast');
  assert.equal(toastEl.inert, false);
  const b = t.undoAllButton();
  assert.equal(b.tagName, 'BUTTON');
  assert.equal(b.type, 'button');
  // The pending undo holds the toast while the click goes through.
  let hidden = null;
  t.pg.fetch = ((orig) => (url, init) => { hidden = !toastEl.classList.contains('show'); return orig(url, init); })(t.pg.fetch);
  b.click();
  assert.equal(hidden, false, 'the toast was still up when Undo all ran');
  await t.pg.settle();
  assert.ok(!toastEl.classList.contains('show'), 'it goes once they are back');
  assert.equal(toastEl.inert, true);
});

test('a tombstone drawn again later rises with no stagger', async () => {
  const t = setup(queue(), { files: many(5) });
  await t.d.trashItems(manyNames(5));
  assert.equal(t.d.tombstones.get('f4.txt').lag, 0);
});

// ===== Task 5's review, carried =====

test('every toast is announced: its words go to a live node there from the start, never inert', async () => {
  const t = setup(queue(), { files: many(3) });
  const live = t.doc.querySelector('.toast-live');
  assert.ok(live, 'there before any toast');
  assert.equal(live.getAttribute('role'), 'status');
  assert.equal(live.getAttribute('aria-live'), 'polite');
  assert.ok(live.classList.contains('sr-only'));
  assert.ok(!t.doc.querySelector('.toast').contains(live), 'not inside the toast, which is inert while put away');
  assert.equal(t.doc.querySelector('.toast').inert, true);
  t.d.toast('one', 'info');
  assert.equal(live.textContent, 'one');
  assert.equal(t.doc.querySelector('.toast .toast-text').getAttribute('aria-hidden'), 'true', 'not read twice');
  t.pg.tick(4000);
  assert.equal(t.doc.querySelector('.toast').inert, true, 'put away');
  assert.ok(!live.inert);
  t.d.toast('two', 'error');
  assert.equal(live.textContent, 'two');
  // The same words again still change the region.
  t.d.toast('two', 'error');
  assert.notEqual(live.textContent, 'two');
  assert.equal(live.textContent.trim(), 'two');
  // A batch's toast too, with its Undo all still a button in the toast.
  await t.d.trashItems(manyNames(3));
  assert.equal(live.textContent, '3 items moved to the trash');
  assert.ok(t.undoAllButton());
});

test('a run of looks at forgotten deletes plans the next status request once', async () => {
  const n = 20;
  const t = setup(queue({ remaining: 2000, states: Object.fromEntries(manyNames(n).map((x) => ['id:' + x, { state: 'unknown' }])) }), { files: many(n) });
  await t.d.trashItems(manyNames(n));
  const pend = [];
  t.pg.fetch = ((orig) => (url, init) => {
    if (init && init.method === 'HEAD') {
      t.sent.push({ url, init });
      // Half are gone, half still there.
      const there = pend.length % 2 === 0;
      return new Promise((resolve) => pend.push(() => resolve({ ok: there, status: there ? 200 : 404 })));
    }
    return orig(url, init);
  })(t.pg.fetch);
  t.pg.tick(2250);
  await t.pg.settle();
  const was = t.d.writeStats.checkWalks;
  // They come back one at a time, each in its own turn.
  for (let i = 0; i < 40 && (pend.length || t.heads().length < n); i++) {
    if (pend.length) pend.shift()();
    await t.pg.settle();
  }
  assert.equal(t.heads().length, n);
  assert.equal(t.d.tombstones.size, 0);
  assert.ok(t.d.writeStats.checkWalks - was <= n + 2, 'one walk a result at most: ' + (t.d.writeStats.checkWalks - was));
});

test('a look that never answers holds up no one: the others are still polled, and it gives up in 10 s', async () => {
  const t = setup(queue({ remaining: 2000, states: { 'id:a b.txt': { state: 'unknown' } } }));
  await t.d.trashItems(['a b.txt']);
  t.pg.fetch = ((orig) => (url, init) => {
    if (init && init.method === 'HEAD') { t.sent.push({ url, init }); return new Promise(() => { }); }
    return orig(url, init);
  })(t.pg.fetch);
  t.pg.tick(2250);
  await t.pg.settle();
  assert.equal(t.heads().length, 1, 'the look is out');
  // Another item trashed now is polled when its window is over.
  await t.d.trashItems(['Trip #1']);
  const polls = () => t.gets().filter((u) => u.includes('Trip%20%231') || u.includes('Trip #1')).length;
  for (let i = 0; i < 6; i++) await tickSettle(t, 500);
  assert.ok(polls() >= 1, 'Trip #1 was polled: ' + JSON.stringify(t.gets()));
  // The look gives up: the item stays locked and is asked again later.
  for (let i = 0; i < 16; i++) await tickSettle(t, 500);
  assert.ok(t.tomb('a b.txt'), 'its tombstone stays');
  assert.equal(t.undoButton('a b.txt').disabled, true);
  assert.ok(t.heads().length >= 2, 'looked at again: ' + t.heads().length);
});

test('an item\'s row and tile both rise with its stagger', async () => {
  // A photo is in the list and in the grid.
  const t = setup(queue(), { files: many(2).concat([[0, 'p.jpg', 'p.jpg', 'image', 10, '2024-01-01']]) });
  const it = t.d.all.find((m) => m.name === 'p.jpg');
  const tile = t.pg.tileFor(it);
  const name = 'p.jpg';
  assert.ok(t.rowOf(name), 'it has a row too');
  await t.d.trashItems(['f0.txt', name]);
  const delays = [t.rowOf(name), tile].map((el) => {
    const a = (el.querySelector('.tomb').animations || [])[0];
    return a && a.options.delay;
  });
  assert.ok(delays[0] > 140, 'the row: ' + delays[0]);
  assert.equal(delays[1], delays[0], 'the tile, the same');
  assert.equal(t.d.tombstones.get(name).lag, 0, 'none for one built later');
});

// ===== Renaming =====
// FILES with a photo the rules cover, a spreadsheet, and a sound.
const RFILES = FILES.concat([
  [0, 'IMG_0001.jpg', 'IMG_0001.jpg', 'image', 9, '2024-01-03'],
  [0, 'notes.pdf', 'notes.pdf', 'text', 7, '2024-01-04'],
  [0, 'c.mp3', 'c.mp3', 'audio', 5, '2024-01-05'],
]);

// A rename answer: rows is [from, ok, to-or-message, icon]. A name that
// comes back ok carries the entry the server makes for the new name,
// [kind, url, name, icon, size, date], which is where the page's new
// link comes from.
function renameAnswer(rows) {
  return {
    status: 200,
    body: {
      results: rows.map(([from, ok, what, icon]) => ok ?
        { path: from, ok: true, to: what, entry: [0, encodeURIComponent(what), what, icon || 'image', 9, '2024-05-01'] } :
        { path: from, ok: false, error: 'io', message: what }),
    },
  };
}

const RENAME_OPS = { ops: { delete: true, rename: ['images', 'videos', 'audio', '.pdf'] } };

test('the rules say what Rename covers: kinds, extensions, and nothing else', () => {
  const t = setup(OK([]), { files: RFILES, write: RENAME_OPS });
  const covers = (name) => t.d.renameable([name]).length === 1;
  assert.ok(covers('IMG_0001.jpg'), 'a photo, named by images');
  assert.ok(covers('v.mp4'), 'a video, named by videos');
  assert.ok(covers('c.mp3'), 'a sound, named by audio');
  assert.ok(covers('notes.pdf'), 'a spreadsheet, named by its extension');
  assert.ok(!covers('a b.txt'), 'no rule names a text file');
  assert.ok(!covers('Trip #1'), 'nor a folder');
  // Without the rules there's nothing to rename, and the page says so
  // rather than offering it.
  const off = setup(OK([]), { files: RFILES });
  assert.equal(off.d.renameable(['IMG_0001.jpg', 'v.mp4']).length, 0);
});

test('Rename asks only for what it covers, and changes the row and tile where they are', async () => {
  const t = setup(renameAnswer([['IMG_0001.jpg', true, '2024-05-01.jpg'], ['p.jpg', true, '2024-05-01_18-45-10.jpg']]),
    { files: RFILES, write: RENAME_OPS });
  const tile = t.pg.tileFor(t.d.all.find((m) => m.name === 'p.jpg'));
  tile.rect = { top: 300, left: 20, width: 200, height: 150 };
  const row = t.rowOf('IMG_0001.jpg');
  await t.d.renameItems(['IMG_0001.jpg', 'p.jpg', 'a b.txt', 'Trip #1']);
  assert.deepEqual(t.posts(), [{ op: 'rename', paths: ['IMG_0001.jpg', 'p.jpg'] }], 'the rest would only be refused');
  assert.equal(t.rowOf('IMG_0001.jpg'), null, 'the old name is gone');
  const moved = t.rowOf('2024-05-01.jpg');
  assert.ok(moved === row, 'the same row, patched, not a rebuilt one');
  assert.equal(tile._item.name, '2024-05-01_18-45-10.jpg', 'the tile too');
  assert.equal(tile.href, '2024-05-01_18-45-10.jpg');
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', '2024-05-01.jpg', 'notes.pdf', 'c.mp3'], 'and nothing moved in the list');
  const entry = t.d.listEntries.find((f) => f.name === '2024-05-01.jpg');
  assert.equal(entry.url, '2024-05-01.jpg', 'the server\'s link, not the page\'s own');
  assert.equal(entry.lower, '2024-05-01.jpg', 'what the filter matches');
  assert.equal(row.querySelector('.name').textContent, 'IMG_0001.jpg', 'its words swap over, not at once');
  assert.equal(row.querySelector('.row-main').getAttribute('href'), '2024-05-01.jpg');
  assert.equal(row.querySelector('.row-icon').getAttribute('href'), '2024-05-01.jpg');
  t.pg.tick(600);
  assert.equal(row.querySelector('.name').textContent, '2024-05-01.jpg');
  assert.match(t.toastText(), /Renamed 2 items/);
});

test('a renamed name with spaces and a percent keeps the link the server sent', async () => {
  const name = '2024-05-01 (100%).jpg';
  const t = setup(renameAnswer([['IMG_0001.jpg', true, name]]), { files: RFILES, write: RENAME_OPS });
  await t.d.renameItems(['IMG_0001.jpg']);
  assert.equal(t.rowOf(name).querySelector('.row-main').getAttribute('href'), encodeURIComponent(name));
  t.filter.value = '100';
  t.d.applyFilter('100');
  assert.ok(t.rowOf(name), 'the filter matches the new name');
});

test('a name the rules already gave is said, not shaken', async () => {
  const t = setup(renameAnswer([['IMG_0001.jpg', true, 'IMG_0001.jpg']]), { files: RFILES, write: RENAME_OPS });
  const row = t.rowOf('IMG_0001.jpg');
  await t.d.renameItems(['IMG_0001.jpg']);
  assert.ok(!row.classList.contains('shake'), 'nothing was refused');
  assert.equal(t.rowOf('IMG_0001.jpg'), row, 'the row stays');
  assert.match(t.toastText(), /already has the name its metadata gives it/);
});

test('a refused rename stays where it is and shakes, with the reason', async () => {
  const t = setup(renameAnswer([['IMG_0001.jpg', false, 'another program has it']]), { files: RFILES, write: RENAME_OPS });
  const row = t.rowOf('IMG_0001.jpg');
  await t.d.renameItems(['IMG_0001.jpg']);
  assert.ok(row.classList.contains('shake'));
  assert.equal(row.querySelector('.name').textContent, 'IMG_0001.jpg');
  assert.equal(t.toastText(), "Couldn't rename IMG_0001.jpg: another program has it");
});

test('a rename the whole request refuses shakes each name it sent', async () => {
  const t = setup({ status: 403, body: { error: 'read-only', reason: 'archive' } }, { files: RFILES, write: RENAME_OPS });
  const rows = ['IMG_0001.jpg', 'c.mp3'].map((n) => t.rowOf(n));
  await t.d.renameItems(['IMG_0001.jpg', 'c.mp3', 'a b.txt']);
  rows.forEach((r) => assert.ok(r.classList.contains('shake')));
  assert.equal(t.toastText(), 'Read-only: this folder is inside an archive');
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'IMG_0001.jpg', 'notes.pdf', 'c.mp3']);
});

test('several renames patch every row where it stands, in its order', async () => {
  const files = Array.from({ length: 5 }, (_, i) => [0, 'IMG_000' + i + '.jpg', 'IMG_000' + i + '.jpg', 'image', i, '2024-01-03']);
  const t = setup(renameAnswer(files.map((f, i) => [f[2], true, '2024-05-0' + i + '.jpg'])), { files, write: RENAME_OPS });
  const rows = files.map((f) => t.rowOf(f[2]));
  await t.d.renameItems(files.map((f) => f[2]));
  assert.deepEqual(t.names(), files.map((f, i) => '2024-05-0' + i + '.jpg'), 'the same places, the new names');
  assert.ok(rows.every((r, i) => t.rowOf('2024-05-0' + i + '.jpg') === r), 'the same rows');
  assert.equal(t.toastText(), 'Renamed 5 items');
});


// A name typed in the info panel's Name row (info.js): it needs no rule,
// and it's one file's, so the answer is one row.
test('a typed name renames the one file it was typed for, rule or none', async () => {
  const t = setup(renameAnswer([['a b.txt', true, 'Shopping list.txt']]), { files: RFILES, write: RENAME_OPS });
  const row = t.rowOf('a b.txt');
  await t.d.renameTo('a b.txt', 'Shopping list.txt');
  assert.deepEqual(t.posts(), [{ op: 'rename', paths: ['a b.txt'], to: 'Shopping list.txt' }], 'what was typed, for one file');
  assert.ok(t.rowOf('Shopping list.txt') === row, 'the same row, patched');
  assert.equal(t.rowOf('a b.txt'), null, 'the old name is gone');
  assert.match(t.toastText(), /Renamed to Shopping list\.txt/);
});

test('a typed name the folder has is refused, and the row keeps its own', async () => {
  const t = setup(renameAnswer([['a b.txt', false, 'Something with that name is already there.']]),
    { files: RFILES, write: RENAME_OPS });
  const row = t.rowOf('a b.txt');
  await t.d.renameTo('a b.txt', 'notes');
  assert.ok(row.classList.contains('shake'));
  assert.equal(t.rowOf('a b.txt'), row, 'the file is where it was');
  assert.equal(t.toastText(), "Couldn't rename a b.txt: Something with that name is already there.");
});

test('nothing typed, or the name it already has, asks for nothing', async () => {
  const t = setup(OK([]), { files: RFILES, write: RENAME_OPS });
  await t.d.renameTo('a b.txt', '');
  await t.d.renameTo('a b.txt', 'a b.txt');
  assert.deepEqual(t.posts(), []);
  assert.equal(t.toastText(), '', 'and says nothing either');
});

// ===== New folder =====
// Nothing is asked first: the folder is made, its row joins the list, and
// its name waits in a field in that row (renameInline), the same field an
// older folder's Rename opens.

const MK_FILES = [
  [2, 'Trip%20%231', 'Trip #1', 'folder', 4096, '2024-01-01'],
  [0, 'IMG_0001.jpg', 'IMG_0001.jpg', 'image', 9, '2024-01-03'],
  [0, 'IMG_0002.jpg', 'IMG_0002.jpg', 'image', 9, '2024-01-03'],
  [0, 'a%20b.txt', 'a b.txt', 'text', 12, '2024-01-02'],
];
// Rename on, with the rules' tokens: a folder takes the name it's typed
// whatever the tokens, which is what renameOn tells the page.
const MK_OPS = { ops: { delete: true, mkdir: true, renameOn: true, rename: ['images', 'videos', 'audio'] } };
const MK_NAME = 'IMG 2024-01-03';

// A mkdir server: it names the folder for the selection and moves rows
// ([name, ok, message-or-none]) into it, with its first pictures beside
// the entry the list takes. A rename answers what it's told to.
function mkServer(rows, name) {
  const folder = name || MK_NAME;
  const entry = (n) => [2, encodeURIComponent(n), n, 'folder', 0, '2024-06-01'];
  return (url, init) => {
    const b = JSON.parse(init.body);
    if (b.op === 'rename') {
      return { status: 200, body: { results: [{ path: b.paths[0], ok: true, to: b.to, entry: entry(b.to) }] } };
    }
    return {
      status: 200,
      body: {
        results: rows.map((r) => (r[1]
          ? { path: r[0], ok: true, to: folder + '/' + r[0] }
          : { path: r[0], ok: false, error: 'exists', message: r[2] })),
        folder: {
          name: folder,
          entry: entry(folder),
          previews: { items: rows.filter((r) => r[1] && /\.jpg$/.test(r[0])).map((r) => ({ file: r[0] })) },
        },
      },
    };
  };
}

test('New folder makes it at once, and the row joins the list under the server\'s name', async () => {
  const t = setup(mkServer([['IMG_0001.jpg', true], ['IMG_0002.jpg', true]]), { files: MK_FILES, write: MK_OPS });
  await t.d.mkdirItems(['IMG_0001.jpg', 'IMG_0002.jpg']);
  assert.deepEqual(t.posts(), [{ op: 'mkdir', paths: ['IMG_0001.jpg', 'IMG_0002.jpg'] }], 'one request, nothing asked first');
  assert.deepEqual(t.names(), [MK_NAME, 'Trip #1', 'a b.txt'], 'the folder takes their place, among the folders');
  assert.match(t.toastText(), new RegExp('Moved 2 items into ' + MK_NAME));
});

test('the new folder\'s name waits in a field in its own row, ready to type', async () => {
  const t = setup(mkServer([['IMG_0001.jpg', true]]), { files: MK_FILES, write: MK_OPS });
  await t.d.mkdirItems(['IMG_0001.jpg']);
  const row = t.rowOf(MK_NAME);
  assert.ok(row, 'its row is in the list');
  assert.ok(row.classList.contains('renaming'), 'the row says its name is being typed');
  const field = row.querySelector('.name-edit');
  assert.ok(field, 'the name is a field in the row, not a sheet over the page');
  assert.equal(field.value, MK_NAME, 'the server\'s name, ready to change');
  assert.ok(t.doc.activeElement === field, 'the caret is in it');
  assert.ok(field.parentNode === row.querySelector('.name'), 'and it stands where the name shows');
  assert.ok(row.querySelector('.meta'), 'the row keeps its look; only the size words step aside');
});

test('a folder\'s name typed in its row is asked as a rename of the folder', async () => {
  const t = setup(mkServer([['IMG_0001.jpg', true]]), { files: MK_FILES, write: MK_OPS });
  await t.d.mkdirItems(['IMG_0001.jpg']);
  const field = t.rowOf(MK_NAME).querySelector('.name-edit');
  field.value = 'Summer Party';
  field.fire('keydown', { key: 'Enter', cancelable: true });
  await t.pg.settle();
  assert.deepEqual(t.posts()[1], { op: 'rename', paths: [MK_NAME], to: 'Summer Party' });
  t.pg.tick(600); // the old name sways out and the new one sways in (swapName)
  assert.deepEqual(t.names(), ['Summer Party', 'Trip #1', 'IMG_0002.jpg', 'a b.txt'], 'the same row, named where it stands');
  const row = t.rowOf('Summer Party');
  assert.ok(!row.querySelector('.name-edit'), 'the field is done');
  assert.ok(!row.classList.contains('renaming'));
  assert.equal(row.querySelector('.name').textContent, 'Summer Party', 'the name, swapped where it stands');
  assert.match(t.toastText(), /Renamed to Summer Party/);
});

test('walking away from the field leaves the folder named as it was', async () => {
  const t = setup(mkServer([['IMG_0001.jpg', true]]), { files: MK_FILES, write: MK_OPS });
  await t.d.mkdirItems(['IMG_0001.jpg']);
  const row = t.rowOf(MK_NAME);
  const field = row.querySelector('.name-edit');
  field.value = 'not this';
  field.fire('blur');
  await t.pg.settle();
  assert.equal(t.posts().length, 1, 'the mkdir only, no rename');
  assert.equal(row.querySelector('.name').textContent, MK_NAME, 'the name is back where it was');
  assert.ok(!row.querySelector('.name-edit'));
  assert.ok(!row.classList.contains('renaming'));
});

test('Esc in the row\'s field leaves the folder named as it was', async () => {
  const t = setup(mkServer([['IMG_0001.jpg', true]]), { files: MK_FILES, write: MK_OPS });
  await t.d.mkdirItems(['IMG_0001.jpg']);
  const row = t.rowOf(MK_NAME);
  const field = row.querySelector('.name-edit');
  field.value = 'not this';
  field.fire('keydown', { key: 'Escape', cancelable: true });
  await t.pg.settle();
  assert.equal(t.posts().length, 1, 'the mkdir only, no rename');
  assert.equal(row.querySelector('.name').textContent, MK_NAME);
  assert.ok(!row.querySelector('.name-edit'));
  assert.ok(!row.classList.contains('renaming'));
});

test('an older folder takes the same field, all of its name picked out', async () => {
  const t = setup(mkServer([]), { files: MK_FILES, write: MK_OPS });
  t.d.renameInline('Trip #1');
  const field = t.rowOf('Trip #1').querySelector('.name-edit');
  assert.ok(field, 'a folder that was already here can be named too');
  assert.equal(field.value, 'Trip #1');
  assert.deepEqual([field.selectionStart, field.selectionEnd], [0, 'Trip #1'.length], 'no suffix of a folder to leave out');
  field.value = 'Rome';
  field.fire('keydown', { key: 'Enter', cancelable: true });
  await t.pg.settle();
  assert.deepEqual(t.posts(), [{ op: 'rename', paths: ['Trip #1'], to: 'Rome' }]);
  assert.match(t.toastText(), /Renamed to Rome/);
});

test('nameable is a folder with rename on, and the field opens nowhere else', async () => {
  const t = setup(mkServer([]), { files: MK_FILES, write: MK_OPS });
  assert.equal(t.d.nameable('Trip #1'), true, 'a folder takes a typed name');
  assert.equal(t.d.nameable('a b.txt'), false, 'a file\'s name is the rules\' business');
  assert.equal(t.d.nameable('no such thing'), false);
  await t.d.renameInline('a b.txt');
  assert.ok(!t.rowOf('a b.txt').querySelector('.name-edit'), 'and its row opens no field');
  const off = setup(mkServer([]), { files: MK_FILES, write: { ops: { delete: true, mkdir: true } } });
  assert.equal(off.d.nameable('Trip #1'), false, 'rename off, no field');
  await off.d.renameInline('Trip #1');
  assert.ok(!off.rowOf('Trip #1').querySelector('.name-edit'));
});

test('the previews the answer brings ride along on the folder\'s entry', async () => {
  const t = setup(mkServer([['IMG_0001.jpg', true], ['IMG_0002.jpg', true]]), { files: MK_FILES, write: MK_OPS });
  await t.d.mkdirItems(['IMG_0001.jpg', 'IMG_0002.jpg']);
  const e = t.d.listEntries.find((x) => x.name === MK_NAME);
  assert.deepEqual(e.preview, { items: [{ file: 'IMG_0001.jpg' }, { file: 'IMG_0002.jpg' }] },
    'the new row\'s filmstrip has the moved pictures to fill it');
});

// The same page with the folders' filmstrips on: the new row has a strip
// to fill, which is where the items land.
const mkStrip = (rows) => setup(mkServer(rows), { files: MK_FILES, write: MK_OPS, thumbs: true, room: 400 });
const middle = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });

test("the moved pictures are the new row's filmstrip, without a question for them", async () => {
  const t = mkStrip([['IMG_0001.jpg', true], ['IMG_0002.jpg', true]]);
  await t.d.mkdirItems(['IMG_0001.jpg', 'IMG_0002.jpg']);
  const strip = t.rowOf(MK_NAME).querySelector('.row-strip');
  assert.ok(strip, 'the row springs in with its strip already there');
  assert.deepEqual(strip.all.map((it) => it.url), [
    encodeURIComponent(MK_NAME) + '/IMG_0001.jpg', encodeURIComponent(MK_NAME) + '/IMG_0002.jpg',
  ], 'its cells are the items that just came');
  assert.equal(strip.querySelectorAll('img').length, 2);
  assert.deepEqual(t.gets().filter((u) => /\?preview$/.test(u)), [], 'nothing asked for what the answer brought');
});

test('the selection swoops out of its rows into the strip, and the cells pop as they land', async () => {
  const t = mkStrip([['IMG_0001.jpg', true], ['IMG_0002.jpg', true]]);
  const src = ['IMG_0001.jpg', 'IMG_0002.jpg'].map((n) => {
    const row = t.rowOf(n);
    row.rect = { top: 100, left: 40, width: 300, height: 44 };
    return row;
  });
  await t.d.mkdirItems(['IMG_0001.jpg', 'IMG_0002.jpg']);
  const strip = t.rowOf(MK_NAME).querySelector('.row-strip');
  const cells = strip.querySelectorAll('img');
  const ghosts = t.doc.querySelectorAll('.swoop-ghost');
  assert.equal(ghosts.length, 2, 'a copy of each row flies');
  ghosts.forEach((g, i) => {
    assert.deepEqual(g.rect, src[i].rect, 'it starts on top of the row it came from');
    assert.equal(g.getAttribute('aria-hidden'), 'true');
    const a = g.animations[0], from = middle(src[i].rect), to = middle(cells[i].getBoundingClientRect());
    assert.equal(a.keyframes.length, 3, 'they come together over the top, then down into the cell');
    assert.equal(a.keyframes[2].transform, `translate(${Math.round(to.x - from.x)}px, ${Math.round(to.y - from.y)}px) scale(0.2)`);
    assert.ok(a.options.delay >= 0);
  });
  t.pg.tick(500); // the flight is most of the way in: the strip's cells arrive
  cells.forEach((img, i) => {
    const pop = img.animations[0];
    assert.equal(pop.keyframes[0].transform, 'scale(0.6)', 'each cell pops into place');
    assert.ok(pop.options.delay <= i * 90, 'a moment after the one before');
  });
  t.pg.tick(400);
  assert.equal(t.doc.querySelectorAll('.swoop-ghost').length, 0, 'the copies are gone once they have flown');
});

test("with reduced motion the items don't fly, and the strip's cells stay put", async () => {
  const t = setup(mkServer([['IMG_0001.jpg', true], ['IMG_0002.jpg', true]]),
    { files: MK_FILES, write: MK_OPS, thumbs: true, room: 400, media: { '(prefers-reduced-motion: reduce)': true } });
  await t.d.mkdirItems(['IMG_0001.jpg', 'IMG_0002.jpg']);
  const strip = t.rowOf(MK_NAME).querySelector('.row-strip');
  assert.equal(strip.querySelectorAll('img').length, 2, 'the strip is still there');
  const ghosts = t.doc.querySelectorAll('.swoop-ghost');
  assert.equal(ghosts.length, 2);
  ghosts.forEach((g) => {
    assert.equal(ANIMS(g), '[{"opacity":1},{"opacity":0}]', 'the copy only fades');
    assert.equal(g.animations[0].options.duration, 180);
  });
  t.pg.tick(900);
  assert.deepEqual(strip.querySelectorAll('img').map((img) => ANIMS(img)), ['', ''], 'and the cells do not pop');
});

test('a mkdir the server refuses shakes, with the reason', async () => {
  const t = setup(mkServer([['a b.txt', false, 'a folder of that name is already here']]), { files: MK_FILES, write: MK_OPS });
  const row = t.rowOf('a b.txt');
  await t.d.mkdirItems(['a b.txt']);
  assert.ok(row.classList.contains('shake'));
  assert.equal(t.toastText(), "Couldn't move a b.txt: a folder of that name is already here");
  assert.ok(t.names().includes('a b.txt'), 'it stays');
  assert.equal(t.names().filter((n) => n === MK_NAME).length, 0, 'and no folder row, since nothing moved');
});

test("a mkdir the server won't answer shakes its rows and says why", async () => {
  const t = setup({ status: 403, body: { error: 'read-only', reason: 'proxy' } }, { files: MK_FILES, write: MK_OPS });
  const rows = ['IMG_0001.jpg', 'IMG_0002.jpg'].map((n) => t.rowOf(n));
  await t.d.mkdirItems(['IMG_0001.jpg', 'IMG_0002.jpg']);
  assert.ok(rows.every((r) => r.classList.contains('shake')));
  assert.equal(t.toastText(), 'Read-only: this folder is a proxied site');
  assert.equal(t.names().length, MK_FILES.length, 'the list is as it was');
});
