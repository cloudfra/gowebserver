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
// as the page is sent them. The folder's own order is by name.
const FILES = [
  [2, 'Trip%20%231', 'Trip #1', 'folder', 4096, '2024-01-01'],
  [0, 'a%20b.txt', 'a b.txt', 'text', 12, '2024-01-02'],
  [0, 'zoo.txt', 'zoo.txt', 'text', 30, '2024-01-03'],
];
const MEDIA = [[1, 'v.mp4', 'v.mp4', 20, 200]];

// The files of a drop, as the browser hands them: an item of a folder is
// counted instead of sent.
const dropOf = (files, folders) => ({
  preventDefault() { this.defaultPrevented = true; },
  dataTransfer: {
    types: ['Files'],
    items: [].concat(
      (files || []).map((f) => ({ kind: 'file', getAsFile: () => f, webkitGetAsEntry: () => ({ isDirectory: false }) })),
      (folders || []).map((n) => ({ kind: 'file', getAsFile: () => ({ name: n, size: 0, type: '' }), webkitGetAsEntry: () => ({ isDirectory: true }) }))
    ),
  },
});

const file = (name, size, type) => ({ name, size: size === undefined ? 4 : size, type: type || '' });

// The answer for one file, as write_upload.go sends it.
const staged = (id, name, remaining) => ({ uploads: [{ id, path: name, ok: true, remaining }] });

// The answer for one upload id, joined under the entry and media the
// server would send with it.
const joined = (id, name, entry, media) => ({ id, state: 'committed', name, entry, media });

// A page showing FILES and MEDIA with upload.js loaded. write is the
// page's CFG.write; status(url, init) answers what the page asks the
// server, and each file's own transfer the test settles later.
function setup(opts) {
  opts = opts || {};
  const write = Object.assign({ ops: { delete: true, upload: true }, undo: 15000, uploadDelay: 30000, pending: [], readOnly: false }, opts.write);
  const sent = [];
  const posts = [];
  const pg = page('<p id="summary"></p><p id="no-match" hidden></p><input id="filter"><div id="files-body"></div><div id="media"></div>', {
    media: opts.media,
    globals: Object.assign({
      GOWS: { sort: 'name', thumbs: false, videoThumbs: false, files: FILES, media: MEDIA, write },
      fetch: (url, init) => {
        sent.push({ url, init });
        const a = opts.status ? opts.status(url, init) : { status: 200, body: { results: [] } };
        if (a instanceof Error) return Promise.reject(a);
        return Promise.resolve({ ok: a.status === 200, status: a.status, json: () => Promise.resolve(a.body) });
      },
      FormData: function () {
        const fields = [];
        this.append = (k, v, name) => fields.push({ k, v, name });
        this.fields = fields;
      },
      // Each file's own request, so that each card follows its own
      // transfer and a Cancel can stop just it.
      XMLHttpRequest: function () {
        const x = this;
        let aborted = false;
        this.open = (method, url) => { x.method = method; x.url = url; };
        this.send = (form) => {
          const p = { x, form };
          p.answer = (body, status) => {
            if (aborted) return;
            x.status = status || 200;
            x.responseText = JSON.stringify(body);
            x.onload();
            x.onloadend();
          };
          p.fail = () => { if (!aborted) { x.onerror(); x.onloadend(); } };
          posts.push(p);
        };
        this.abort = () => { aborted = true; x.onabort(); x.onloadend(); };
        this.upload = {};
      },
      URL: { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} },
    }, opts.globals),
  });
  pg.grid = { relayout: () => {} };
  const d = load(pg, ['custom-index/util.js', 'custom-index/data.js', 'custom-index/pip.js', 'custom-index/folders.js', 'custom-index/list.js', 'custom-index/write.js', 'custom-index/upload.js'],
    ['all', 'listEntries', 'vis', 'applyFilter', 'fileList', 'upCards', 'droppedFiles', 'uploadKind', 'upClock', 'canDrop',
      'closeUploads', 'UPLOAD_SETTLE_MS']);
  d.applyFilter(pg.document.getElementById('filter').value);
  const doc = pg.document;
  return {
    pg, d, doc, sent, posts,
    drop: (e) => doc.fire('drop', e),
    panel: () => doc.querySelector('.up-panel'),
    cards: () => doc.querySelectorAll('.up-card'),
    live: () => d.upCards.length,
    words: (i) => (d.upCards[i] ? d.upCards[i].el.querySelector('.up-words').textContent : null),
    action: (i) => (d.upCards[i] ? d.upCards[i].el.querySelector('.up-act') : null),
    title: () => { const p = doc.querySelector('.up-panel'); return p && p.querySelector('.up-title').textContent; },
    names: () => plain(d.listEntries.map((f) => f.name)),
    media: () => plain(d.all.map((it) => it.name)),
    // What's only standing in for a file on its way up: the entry, and the
    // row built for it.
    waiting: () => plain(d.listEntries.filter((f) => f.up).map((f) => f.name)),
    skels: () => doc.querySelectorAll('.row.up-skel'),
    rowUp: (i) => doc.querySelectorAll('.row.up-skel')[i],
    level: (i) => { const r = doc.querySelectorAll('.row.up-skel')[i]; return r && r.querySelector('.up-meter i'); },
    rowOf: (name) => d.fileList.rows().filter((r) => r._file.name === name)[0] || null,
    postsOf: () => posts.map((p) => ({ url: p.x.url, method: p.x.method, name: p.form.fields[0].name })),
    gets: () => sent.filter((s) => !s.init || !s.init.method).map((s) => s.url),
    undos: () => sent.filter((s) => s.init && s.init.method === 'POST').map((s) => JSON.parse(s.init.body)),
    toastWords: () => { const t = doc.querySelector('.toast'); return t && t.querySelector('.toast-text').textContent; },
  };
}

// The server of a folder where a joined file is trashed at once, and a
// staged one is asked back as states says.
const answering = (states) => (url, init) => {
  const one = (id) => (typeof states === 'function' ? states(id) : { id, state: states || 'canceled' });
  if (init && init.method === 'POST') {
    const b = JSON.parse(init.body);
    if (b.op === 'delete') return { status: 200, body: { results: b.paths.map((p) => ({ path: p, ok: true })) } };
    return { status: 200, body: { results: b.ids.map(one) } };
  }
  const ids = decodeURIComponent(url.split('ids=')[1]).split(',');
  return { status: 200, body: { results: ids.map(one) } };
};

test('a drop sends each file on its own and shows a card for it', () => {
  const t = setup();
  t.drop(dropOf([file('one.txt'), file('two.txt', 20)]));
  assert.equal(t.live(), 2);
  assert.equal(t.title(), 'Adding 2 files');
  assert.deepEqual(t.postsOf(), [
    { url: './?upload', method: 'POST', name: 'one.txt' },
    { url: './?upload', method: 'POST', name: 'two.txt' },
  ], 'each on its own, so each card follows its own transfer');
  assert.equal(t.words(0), 'Sending 0%');
  t.posts[0].x.upload.onprogress({ lengthComputable: true, total: 4, loaded: 1 });
  assert.equal(t.words(0), 'Sending 25%');
});

test('a dropped file stands in the listing while its bytes go up', () => {
  const t = setup();
  t.drop(dropOf([file('mid.txt', 7)]));
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'mid.txt', 'zoo.txt'], 'its place among the files, before a byte is sent');
  assert.deepEqual(t.waiting(), ['mid.txt']);
  const row = t.rowUp(0);
  assert.ok(row, 'a skeleton row, and the file list spread around it');
  assert.ok(!row.querySelector('a'), 'nothing to open yet');
  assert.equal(row.querySelector('.name').textContent, 'mid.txt');
  assert.equal(row.querySelector('.size').textContent, '7 B', 'the size the drop promised');
  assert.equal(row.querySelector('.up-words').textContent, 'Sending 0%');
  assert.equal(t.level(0).style.height, '0%', 'the meter, empty');
  t.posts[0].x.upload.onprogress({ lengthComputable: true, total: 7, loaded: 1 });
  assert.equal(t.level(0).style.height, '14%', 'and climbing with the bytes');
  assert.equal(row.querySelector('.up-words').textContent, 'Sending 14%');
  t.posts[0].x.upload.onprogress({ lengthComputable: true, total: 7, loaded: 7 });
  assert.equal(t.level(0).style.height, '100%');
  assert.ok(row.classList.contains('up-full'), 'the server has all of it');
});

test('the skeleton turns solid where the file joins the folder', async () => {
  const entry = [0, 'mid.txt', 'mid.txt', 'text', 7, '2024-02-02'];
  const t = setup({ status: answering((id) => joined(id, 'mid.txt', entry)) });
  t.drop(dropOf([file('mid.txt', 7)]));
  t.posts[0].x.upload.onprogress({ lengthComputable: true, total: 7, loaded: 7 });
  t.posts[0].answer(staged('u1', 'mid.txt', 5000));
  assert.equal(t.rowUp(0).querySelector('.up-words').textContent, 'Adds in 0:05', 'the wait it counts down');
  t.pg.tick(6100);
  await t.pg.settle();
  assert.deepEqual(t.waiting(), [], 'no skeleton left');
  assert.equal(t.rowUp(0), undefined);
  const row = t.rowOf('mid.txt');
  assert.ok(row.querySelector('a.row-main'), 'a row like any other file\'s');
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'mid.txt', 'zoo.txt'], 'in the place it held, so nothing moved');
});

test('a photo waits among the grid\'s tiles, not the file list', () => {
  const t = setup();
  t.drop(dropOf([file('p.jpg', 11, 'image/jpeg')]));
  assert.deepEqual(t.media(), ['p.jpg', 'v.mp4'], 'where the tile it sorts to will be');
  assert.ok(t.d.all[0].up && t.d.all[0].upTile, 'a grid item, standing in');
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'zoo.txt'], 'not in the file list');
  assert.equal(t.d.vis.photos.length, 1);
});

test('a file that isn\'t coming leaves the listing again', async () => {
  const t = setup();
  t.drop(dropOf([file('one.txt')]));
  assert.deepEqual(t.waiting(), ['one.txt']);
  t.action(0).fire('click');
  await t.pg.settle();
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'zoo.txt'], 'the listing closes over it');
  assert.equal(t.skels().length, 0);
});

test('a refused file keeps its place, red, until the panel goes', () => {
  const t = setup();
  t.drop(dropOf([file('big.zip', 100)]));
  t.posts[0].answer({ uploads: [{ id: '', path: 'big.zip', ok: false, error: 'too-big', message: 'That file is bigger than this server takes.' }] });
  const row = t.rowUp(0);
  assert.ok(row.classList.contains('up-bad'));
  assert.equal(row.querySelector('.up-words').textContent, 'That file is bigger than this server takes.');
  t.d.closeUploads();
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'zoo.txt'], 'gone with the panel');
});

test('so many go at a time, the rest as their turn comes', () => {
  const t = setup();
  t.drop(dropOf([file('1.txt'), file('2.txt'), file('3.txt'), file('4.txt'), file('5.txt')]));
  assert.equal(t.live(), 5);
  assert.deepEqual(t.postsOf().map((p) => p.name), ['1.txt', '2.txt', '3.txt']);
  assert.equal(t.words(3), 'Waiting to send');
  t.posts[0].answer(staged('u1', '1.txt', 30000));
  assert.deepEqual(t.postsOf().map((p) => p.name), ['1.txt', '2.txt', '3.txt', '4.txt']);
});

test('a file that joins the folder takes its place in the listing', async () => {
  const entry = [0, 'mid.txt', 'mid.txt', 'text', 7, '2024-02-02'];
  const t = setup({ status: answering((id) => joined(id, 'mid.txt', entry)) });
  t.drop(dropOf([file('mid.txt', 7)]));
  t.posts[0].answer(staged('u1', 'mid.txt', 5000));
  assert.equal(t.words(0), 'Adds in 0:05');
  t.pg.tick(6100);
  await t.pg.settle();
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'mid.txt', 'zoo.txt'], 'between the files it sorts between');
  assert.equal(t.words(0), 'Added to this folder');
  assert.equal(t.action(0).textContent, 'Trash');
  assert.equal(t.title(), '1 file added');
  t.action(0).fire('click');
  await t.pg.settle();
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'zoo.txt'], 'its Trash takes it out again');
});

test('a photo joins the grid, not the file list', async () => {
  const t = setup({
    status: answering((id) => joined(id, 'p.jpg', undefined, [0, 'p.jpg', 'p.jpg', 11, 300])),
  });
  t.drop(dropOf([file('p.jpg', 11, 'image/jpeg')]));
  t.posts[0].answer(staged('u1', 'p.jpg', 5000));
  t.pg.tick(6100);
  await t.pg.settle();
  assert.deepEqual(t.media(), ['p.jpg', 'v.mp4'], 'by name, as the grid is sorted');
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'zoo.txt'], 'the file list doesn\'t have it');
  assert.equal(t.d.vis.photos.length, 1);
});

test('a file the server refuses says why and counts as refused', () => {
  const t = setup();
  t.drop(dropOf([file('big.zip', 100)]));
  t.posts[0].answer({ uploads: [{ id: '', path: 'big.zip', ok: false, error: 'too-big', message: 'That file is bigger than this server takes.' }] });
  assert.equal(t.words(0), 'That file is bigger than this server takes.');
  assert.ok(t.cards()[0].classList.contains('up-bad'));
  assert.ok(t.action(0).hidden, 'nothing to do about it');
  assert.equal(t.title(), '0 files added · 1 file refused');
  assert.ok(t.panel(), 'the card stays until the panel goes');
});

test('a file whose transfer fails, and one the server won\'t take at all', () => {
  const t = setup();
  t.drop(dropOf([file('one.txt'), file('two.txt')]));
  t.posts[0].fail();
  assert.equal(t.words(0), "Couldn't reach the server");
  t.posts[1].answer({ error: 'nope' }, 403);
  assert.equal(t.words(1), "Couldn't add that file");
});

test('Cancel calls off a file that hasn\'t left yet', () => {
  const t = setup();
  t.drop(dropOf([file('1.txt'), file('2.txt'), file('3.txt'), file('4.txt')]));
  t.action(3).fire('click');
  assert.equal(t.live(), 3, 'its card goes with it');
  assert.deepEqual(t.postsOf().map((p) => p.name), ['1.txt', '2.txt', '3.txt'], 'and it was never sent');
});

test('Cancel stops a file going out now', () => {
  const t = setup();
  t.drop(dropOf([file('one.txt')]));
  t.action(0).fire('click');
  assert.equal(t.live(), 0, 'its card goes with it');
  assert.equal(t.gets().length, 0, 'and nothing is asked about it');
});

test('Cancel asks the server for a staged file back', async () => {
  const t = setup({ status: answering('canceled') });
  t.drop(dropOf([file('one.txt')]));
  t.posts[0].answer(staged('u1', 'one.txt', 20000));
  t.action(0).fire('click');
  assert.deepEqual(t.undos(), [{ op: 'undo', ids: ['u1'] }]);
  await t.pg.settle();
  assert.equal(t.live(), 0, 'nothing of it is left');
  assert.equal(t.gets().length, 0, 'and nothing is asked about it again');
});

test('a Cancel that comes too late finds the file in the folder', async () => {
  const entry = [0, 'one.txt', 'one.txt', 'text', 4, '2024-02-02'];
  const t = setup({ status: answering((id) => joined(id, 'one.txt', entry)) });
  t.drop(dropOf([file('one.txt')]));
  t.posts[0].answer(staged('u1', 'one.txt', 20000));
  t.action(0).fire('click');
  await t.pg.settle();
  assert.equal(t.words(0), 'Added to this folder');
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'one.txt', 'zoo.txt']);
  assert.equal(t.toastWords(), 'It joined the folder already · use Trash to take it out');
  assert.equal(t.action(0).textContent, 'Trash', 'the way back from there');
});

test('a file that joins at once is in the listing after one ask', async () => {
  const entry = [0, 'a.txt', 'a.txt', 'text', 4, '2024-02-02'];
  const t = setup({ status: answering((id) => joined(id, 'a.txt', entry)) });
  t.drop(dropOf([file('a.txt')]));
  t.posts[0].answer(staged('u1', 'a.txt', 0));
  await t.pg.settle();
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'a.txt', 'zoo.txt']);
  assert.equal(t.words(0), 'Added to this folder');
});

test('a folder in a drop is refused in words, and its files still go', () => {
  const t = setup();
  t.drop(dropOf([file('one.txt')], ['pics']));
  assert.equal(t.live(), 1);
  assert.equal(t.toastWords(), "A folder can't be added here · drop files instead");
  assert.equal(t.posts.length, 1);
});

test('a read-only folder says why, and shows no drop target', () => {
  const t = setup({ write: { ops: { delete: true, upload: true }, undo: 15000, readOnly: 'git' } });
  t.doc.fire('dragenter', dropOf([file('one.txt')]));
  assert.ok(!t.doc.querySelector('.drop-target.show'), 'nothing invites the drop');
  t.drop(dropOf([file('one.txt')]));
  assert.equal(t.toastWords(), 'Read-only: this folder is inside a git repository');
  assert.equal(t.posts.length, 0);
});

test('upload off takes nothing and shows nothing', () => {
  const t = setup({ write: { ops: { delete: true, upload: false }, undo: 15000 } });
  assert.equal(t.d.canDrop(), false);
  t.drop(dropOf([file('one.txt')]));
  assert.equal(t.posts.length, 0);
  assert.equal(t.live(), 0);
});

test('a drag of the page\'s own things is not a drop of files', () => {
  const t = setup();
  const e = { preventDefault() { this.defaultPrevented = true; }, dataTransfer: { types: ['text/plain'] } };
  t.doc.fire('drop', e);
  assert.ok(!e.defaultPrevented, 'the browser may still take it');
  assert.equal(t.posts.length, 0);
  assert.equal(t.live(), 0);
});

test('files come through with or without the entry each item has', () => {
  const t = setup();
  const bare = t.d.droppedFiles({ dataTransfer: { files: [file('a.txt'), file('b.txt')] } });
  assert.deepEqual(plain(bare.files.map((f) => f.name)), ['a.txt', 'b.txt']);
  assert.equal(bare.folders, 0);
  const entries = t.d.droppedFiles(dropOf([file('a.txt')], ['x', 'y']));
  assert.deepEqual(plain(entries.files.map((f) => f.name)), ['a.txt']);
  assert.equal(entries.folders, 2);
});

test('a card counts its seconds, and the panel goes on its own', async () => {
  const entry = [0, 'one.txt', 'one.txt', 'text', 4, '2024-02-02'];
  const t = setup({ status: answering((id) => joined(id, 'one.txt', entry)) });
  assert.equal(t.d.upClock(90), '1:30');
  assert.equal(t.d.uploadKind({ type: 'video/mp4' }), 'icon-video');
  t.drop(dropOf([file('one.txt')]));
  t.posts[0].answer(staged('u1', 'one.txt', 90000));
  assert.equal(t.words(0), 'Adds in 1:30');
  t.pg.tick(61000);
  assert.equal(t.words(0), 'Adds in 0:29');
  t.pg.tick(29000);
  t.pg.tick(1250);
  await t.pg.settle();
  assert.equal(t.title(), '1 file added');
  assert.ok(t.panel(), 'it stays a while to be read');
  t.pg.tick(t.d.UPLOAD_SETTLE_MS - 1000);
  assert.ok(t.panel(), 'its moment has not come yet');
  t.pg.tick(2000);
  assert.ok(!t.panel(), 'the tick after it goes');
});

test('a page drawn while files wait shows their cards again', async () => {
  const entry = [0, 'one.txt', 'one.txt', 'text', 4, '2024-02-02'];
  const t = setup({
    write: {
      ops: { delete: true, upload: true }, undo: 15000, uploadDelay: 30000, readOnly: false,
      staged: [{ id: 'u9', name: 'one.txt', state: 'pending', remaining: 20000 }],
    },
    status: answering((id) => joined(id, 'one.txt', entry)),
  });
  assert.equal(t.live(), 1, 'a waiting file has its card without a drop');
  assert.equal(t.title(), 'Adding 1 file');
  assert.equal(t.words(0), 'Adds in 0:20');
  assert.equal(t.action(0).textContent, 'Cancel', 'and it can still be called off');
  t.pg.tick(21000);
  await t.pg.settle();
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'one.txt', 'zoo.txt'], 'it joins as the others do');
  assert.equal(t.words(0), 'Added to this folder');
});

test('the panel folds, and a folded panel isn\'t hidden away', () => {
  const t = setup();
  t.drop(dropOf([file('one.txt')]));
  t.doc.querySelector('.up-fold').fire('click');
  assert.ok(t.panel().classList.contains('up-shut'));
  assert.equal(t.live(), 1, 'its file is still on its way');
  t.pg.tick(60000);
  assert.ok(t.panel(), 'a panel folded by hand stays');
});
