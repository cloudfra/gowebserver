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

// The answer for one file that joined: write_upload.go has it in the
// folder and sends it back as the page's lists take an item, so the page
// needs ask nothing more to show it.
const joined = (name, entry, media) => ({ uploads: [{ path: name, ok: true, entry, media }] });

const ENTRY = (name, size) => [0, name, name, 'text', size, '2024-02-02'];
const MEDIA_ITEM = (name, size) => [0, name, name, size, 300];

// What the server of a folder where Trash works at once answers a page
// that asks it for something: each name it was given is in the trash,
// with no undo window on it.
const deleted = (url, init) => {
  if (!init || init.method !== 'POST') return { status: 200, body: { results: [] } };
  const b = JSON.parse(init.body);
  return { status: 200, body: { results: (b.paths || []).map((p) => ({ path: p, ok: true })) } };
};

// A page showing FILES and MEDIA with upload.js loaded. write is the
// page's CFG.write; status(url, init) answers what the page asks the
// server, and each file's own transfer the test settles later.
function setup(opts) {
  opts = opts || {};
  const write = Object.assign({ ops: { delete: true, upload: true }, undo: 15000, pending: [], readOnly: false }, opts.write);
  const sent = [];
  const posts = [];
  const pg = page('<p id="summary"></p><p id="no-match" hidden></p><input id="filter"><div id="files-body"></div><div id="media"></div>', {
    media: opts.media,
    globals: Object.assign({
      GOWS: { sort: 'name', thumbs: false, videoThumbs: false, files: FILES, media: MEDIA, write },
      fetch: (url, init) => {
        sent.push({ url, init });
        const a = opts.status ? opts.status(url, init) : deleted(url, init);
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
          p.progress = (loaded, total) => { if (!aborted) x.upload.onprogress({ lengthComputable: true, loaded, total }); };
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
    ['all', 'listEntries', 'vis', 'applyFilter', 'fileList', 'upCards', 'droppedFiles', 'uploadKind', 'upSkeletonRow', 'upSkeletonTile',
      'upEntry', 'canDrop', 'closeUploads', 'UPLOAD_AT_ONCE', 'UPLOAD_SETTLE_MS']);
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
    bar: (i) => { const c = d.upCards[i]; return c && c.el.querySelector('.up-bar i'); },
    title: () => { const p = doc.querySelector('.up-panel'); return p && p.querySelector('.up-title').textContent; },
    names: () => plain(d.listEntries.map((f) => f.name)),
    media: () => plain(d.all.map((it) => it.name)),
    // What's only standing in for a file on its way up: the entry, and the
    // row built for it.
    waiting: () => plain(d.listEntries.filter((f) => f.up).map((f) => f.name)),
    waitingMedia: () => plain(d.all.filter((it) => it.up).map((it) => it.name)),
    skels: () => doc.querySelectorAll('.row.up-skel'),
    rowUp: (i) => doc.querySelectorAll('.row.up-skel')[i],
    level: (i) => { const r = doc.querySelectorAll('.row.up-skel')[i]; return r && r.querySelector('.up-meter i'); },
    rowOf: (name) => d.fileList.rows().filter((r) => r._file.name === name)[0] || null,
    postsOf: () => posts.map((p) => ({ url: p.x.url, method: p.x.method, name: p.form.fields[0].name })),
    gets: () => sent.filter((s) => !s.init || !s.init.method).map((s) => s.url),
    postsJson: () => sent.filter((s) => s.init && s.init.method === 'POST').map((s) => JSON.parse(s.init.body)),
    toastWords: () => { const t = doc.querySelector('.toast'); return t && t.querySelector('.toast-text').textContent; },
  };
}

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
  t.posts[0].progress(1, 4);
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
  t.posts[0].progress(1, 7);
  assert.equal(t.level(0).style.height, '14%', 'and climbing from the bottom with the bytes');
  assert.equal(row.querySelector('.up-words').textContent, 'Sending 14%');
  t.posts[0].progress(7, 7);
  assert.equal(t.level(0).style.height, '100%');
  assert.ok(row.classList.contains('up-full'), 'the server has all of it');
  assert.equal(t.bar(0).style.width, '100%', 'the card bar keeps the same share');
});

test('a file still waiting its turn to be sent shows an empty meter', () => {
  const t = setup();
  const many = [file('1.txt'), file('2.txt'), file('3.txt'), file('4.txt')];
  t.drop(dropOf(many));
  assert.equal(t.posts.length, t.d.UPLOAD_AT_ONCE);
  assert.equal(t.words(3), 'Waiting to send');
  assert.equal(t.level(3).style.height, '0%');
});

test('a photo waits among the grid\'s tiles, not the file list', () => {
  const t = setup();
  t.drop(dropOf([file('p.jpg', 11, 'image/jpeg')]));
  assert.deepEqual(t.media(), ['p.jpg', 'v.mp4'], 'where the tile it sorts to will be');
  assert.ok(t.d.all[0].up && t.d.all[0].upTile, 'a grid item, standing in');
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'zoo.txt'], 'not in the file list');
  assert.equal(t.d.vis.photos.length, 1);
});

test('the stand-in stands behind the generic icon of what it will be', () => {
  const t = setup();
  const photo = t.d.upEntry({ name: 'p.jpg', file: file('p.jpg', 11, 'image/jpeg') });
  const clip = t.d.upEntry({ name: 'c.mp4', file: file('c.mp4', 11, 'video/mp4') });
  assert.equal(photo.icon, 'image');
  assert.equal(clip.icon, 'video');
  const note = t.d.upEntry({ name: 'mid.txt', file: file('mid.txt', 11, 'text/plain') });
  assert.equal(note.icon, 'text', 'and a file the browser names stands behind that kind');
  const tile = t.doc.createElement('div');
  t.d.upSkeletonTile(tile, clip);
  assert.ok(tile.innerHTML.includes('#icon-video'), 'the photo and video icons, not a blank tile');
  const row = t.doc.createElement('div');
  t.d.upSkeletonRow(row, photo);
  assert.ok(row.innerHTML.includes('#icon-image'));
  assert.ok(row.innerHTML.includes('up-meter'), 'and the meter that fills from the bottom');
});

test('the skeleton turns solid where the file joins the folder', () => {
  const t = setup();
  t.drop(dropOf([file('mid.txt', 7)]));
  t.posts[0].progress(7, 7);
  t.posts[0].answer(joined('mid.txt', ENTRY('mid.txt', 7)));
  assert.deepEqual(t.waiting(), [], 'no skeleton left');
  assert.equal(t.rowUp(0), undefined);
  const row = t.rowOf('mid.txt');
  assert.ok(row.querySelector('a.row-main'), 'a row like any other file\'s');
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'mid.txt', 'zoo.txt'], 'in the place it held, so nothing moved');
  assert.equal(t.gets().length, 0, 'the answer carried the file: nothing else is asked');
});

test('the file that joins is posted up into its place', () => {
  const t = setup();
  t.drop(dropOf([file('mid.txt', 7)]));
  t.posts[0].answer(joined('mid.txt', ENTRY('mid.txt', 7)));
  const ghost = t.doc.querySelector('.ghost.fly-back');
  assert.ok(ghost, 'a copy of it flies up into the place its skeleton held');
  assert.ok(t.rowOf('mid.txt').classList.contains('landing'), 'the row shows once the copy lands');
  t.pg.tick(700);
  assert.ok(!t.doc.querySelector('.ghost.fly-back'), 'and the copy is gone when it has landed');
  assert.ok(!t.rowOf('mid.txt').classList.contains('landing'));
});

test('a second batch while the first is still going both join', () => {
  const t = setup();
  t.drop(dropOf([file('one.txt', 7), file('two.txt', 7)]));
  t.drop(dropOf([file('three.txt', 7)]));
  assert.equal(t.live(), 3);
  assert.deepEqual(t.waiting(), ['one.txt', 'three.txt', 'two.txt'], 'all three hold their place at once');
  t.posts[0].answer(joined('one.txt', ENTRY('one.txt', 7)));
  t.posts[1].answer(joined('two.txt', ENTRY('two.txt', 7)));
  t.posts[2].answer(joined('three.txt', ENTRY('three.txt', 7)));
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'one.txt', 'three.txt', 'two.txt', 'zoo.txt']);
  assert.deepEqual(t.waiting(), []);
  assert.equal(t.title(), '3 files added');
});

test('the name the server gave a file that met another is the one shown', () => {
  const t = setup();
  t.drop(dropOf([file('zoo.txt', 7)]));
  t.posts[0].answer(joined('zoo_1.txt', ENTRY('zoo_1.txt', 7)));
  assert.equal(t.d.upCards[0].name, 'zoo_1.txt');
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'zoo.txt', 'zoo_1.txt'], 'the name it has in the folder');
  assert.deepEqual(t.waiting(), [], 'and nothing left standing in');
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
  t.posts[0].answer({ uploads: [{ path: 'big.zip', ok: false, error: 'too-big', message: 'That file is bigger than this server takes.' }] });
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
  t.posts[0].answer(joined('1.txt', ENTRY('1.txt', 4)));
  assert.deepEqual(t.postsOf().map((p) => p.name), ['1.txt', '2.txt', '3.txt', '4.txt']);
});

test('a file that joins the folder takes its place in the listing', async () => {
  const t = setup();
  t.drop(dropOf([file('mid.txt', 7)]));
  t.posts[0].answer(joined('mid.txt', ENTRY('mid.txt', 7)));
  assert.equal(t.words(0), 'Added to this folder');
  assert.equal(t.action(0).textContent, 'Trash');
  assert.equal(t.title(), '1 file added');
  t.action(0).fire('click');
  await t.pg.settle();
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'zoo.txt'], 'its Trash takes it out again');
  assert.deepEqual(t.postsJson(), [{ op: 'delete', paths: ['mid.txt'] }]);
});

test('a photo joins the grid, not the file list', () => {
  const t = setup();
  t.drop(dropOf([file('p.jpg', 11, 'image/jpeg')]));
  t.posts[0].answer(joined('p.jpg', undefined, MEDIA_ITEM('p.jpg', 11)));
  assert.deepEqual(t.media(), ['p.jpg', 'v.mp4'], 'by name, as the grid is sorted');
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'zoo.txt'], 'the file list doesn\'t have it');
  assert.equal(t.d.vis.photos.length, 1);
  assert.ok(!t.d.all[0].up, 'a solid tile, not a stand-in');
});

test('a file the server refuses says why and counts as refused', () => {
  const t = setup();
  t.drop(dropOf([file('big.zip', 100)]));
  t.posts[0].answer({ uploads: [{ path: 'big.zip', ok: false, error: 'too-big', message: 'That file is bigger than this server takes.' }] });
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

test('Cancel stops a file going out now and takes its place back', async () => {
  const t = setup();
  t.drop(dropOf([file('one.txt')]));
  t.action(0).fire('click');
  assert.equal(t.live(), 0, 'its card goes with it');
  await t.pg.settle();
  assert.deepEqual(t.names(), ['Trip #1', 'a b.txt', 'zoo.txt'], 'and the listing closes over it');
  assert.deepEqual(t.postsJson(), [], 'the server is asked nothing about it');
});

test('the one button of an added file\'s card is Trash, not Cancel', () => {
  const t = setup();
  t.drop(dropOf([file('one.txt')]));
  t.posts[0].answer(joined('one.txt', ENTRY('one.txt', 4)));
  assert.equal(t.action(0).textContent, 'Trash', 'the file is in the folder; that\'s the way back');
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

test('the panel counts what was added and goes on its own', async () => {
  const t = setup();
  assert.equal(t.d.uploadKind({ type: 'video/mp4' }), 'icon-video');
  t.drop(dropOf([file('one.txt'), file('two.txt')]));
  t.posts[0].answer(joined('one.txt', ENTRY('one.txt', 4)));
  t.posts[1].answer(joined('two.txt', ENTRY('two.txt', 4)));
  assert.equal(t.title(), '2 files added');
  assert.ok(t.panel(), 'it stays a while to be read');
  t.pg.tick(t.d.UPLOAD_SETTLE_MS - 1000);
  assert.ok(t.panel(), 'its moment has not come yet');
  t.pg.tick(2000);
  assert.ok(!t.panel(), 'the tick after it goes');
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
