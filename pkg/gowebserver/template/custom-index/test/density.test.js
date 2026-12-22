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

// The toolbar's density control, as custom-index.html has it.
const CONTROL = '<div class="seg density" id="density" role="radiogroup" aria-label="Density">' +
  '<button type="button" role="radio" aria-checked="false" data-density="compact" aria-label="Compact"></button>' +
  '<button type="button" role="radio" aria-checked="true" data-density="comfortable" aria-label="Comfortable"></button>' +
  '<button type="button" role="radio" aria-checked="false" data-density="spacious" aria-label="Spacious"></button></div>';

// The list starts TOP px down the page. The stand-in browser has no
// layout, so a row is as tall as the list takes it to be until it can
// measure one: the density's height (DENSITIES in util.js).
const TOP = 300;
const many = (n) => Array.from({ length: n }, (_, i) => [0, 'file-' + i + '.txt', 'file-' + i + '.txt', 'text', i, '2024-01-01']);

function setup(n, stored) {
  const pg = page(CONTROL + '<p id="summary"></p><p id="no-match" hidden></p><input id="filter"><div id="files-body"></div>', {
    innerHeight: 800,
    stored,
    globals: { grid: null, GOWS: { sort: 'name', thumbs: false, videoThumbs: false, files: many(n), media: [] } },
  });
  const body = pg.document.getElementById('files-body');
  body.getBoundingClientRect = () => ({ top: TOP - pg.scrollY, height: 0 });
  const d = load(pg, ['custom-index/util.js', 'custom-index/density.js', 'custom-index/data.js', 'custom-index/pip.js', 'custom-index/folders.js', 'custom-index/list.js'],
    ['applyFilter', 'fileList', 'densityControl']);
  d.applyFilter('');
  const buttons = () => pg.document.getElementById('density').querySelectorAll('button');
  return {
    pg, body, d,
    button: (name) => buttons().find((b) => b.getAttribute('data-density') === name),
    // Which is chosen, as the control says it, and which Tab reaches.
    checked: () => plain(buttons().filter((b) => b.getAttribute('aria-checked') === 'true').map((b) => b.getAttribute('data-density'))),
    tabbable: () => plain(buttons().filter((b) => b.tabIndex === 0).map((b) => b.getAttribute('data-density'))),
    // The height the list gives the rows it hasn't built.
    rowH: () => {
      const below = parseFloat(body.style.paddingBottom), above = parseFloat(body.style.paddingTop);
      const unbuilt = n - body.querySelectorAll('.row').length;
      return (above + below) / unbuilt;
    },
    density: () => pg.document.documentElement.dataset.density,
  };
}

test('the usual density is comfortable: 57 px rows, nothing stored', () => {
  const t = setup(5000);
  assert.equal(t.density(), undefined);
  assert.deepEqual(t.checked(), ['comfortable']);
  assert.deepEqual(t.tabbable(), ['comfortable'], 'Tab reaches the chosen one only');
  assert.equal(t.rowH(), 57);
});

test('choosing a density changes the rows\' height the list places them by', () => {
  const t = setup(5000);
  t.button('compact').click();
  assert.equal(t.density(), 'compact');
  assert.deepEqual(t.checked(), ['compact']);
  assert.deepEqual(t.tabbable(), ['compact']);
  assert.equal(t.rowH(), 41);
  t.button('spacious').click();
  assert.equal(t.density(), 'spacious');
  assert.equal(t.rowH(), 73);
  t.button('comfortable').click();
  assert.equal(t.density(), undefined);
  assert.equal(t.rowH(), 57);
});

test('the choice is remembered, and the usual one forgotten', () => {
  const t = setup(10);
  t.button('spacious').click();
  assert.equal(t.pg.stored['gows-density'], 'spacious');
  t.button('comfortable').click();
  assert.ok(!('gows-density' in t.pg.stored), 'comfortable is the page without one');
});

test('a remembered density is restored when the page opens', () => {
  const t = setup(5000, { 'gows-density': 'compact' });
  assert.equal(t.density(), 'compact');
  assert.deepEqual(t.checked(), ['compact']);
  assert.equal(t.rowH(), 41);
});

test('a remembered value that isn\'t a density is ignored', () => {
  const t = setup(10, { 'gows-density': 'tiny' });
  assert.equal(t.density(), undefined);
  assert.deepEqual(t.checked(), ['comfortable']);
});

test('the arrow keys choose the next or last density, and move the focus with it', () => {
  const t = setup(10);
  const key = (k) => t.button(t.checked()[0]).fire('keydown', { key: k });
  key('ArrowRight');
  assert.equal(t.density(), 'spacious');
  assert.ok(t.pg.document.activeElement === t.button('spacious'));
  key('ArrowRight');
  assert.equal(t.density(), 'spacious', 'stays at the end');
  key('Home');
  assert.equal(t.density(), 'compact');
  key('ArrowDown');
  assert.equal(t.density(), undefined, 'comfortable');
  assert.ok(t.pg.document.activeElement === t.button('comfortable'));
  const e = t.button('comfortable').fire('keydown', { key: 'a' });
  assert.ok(!e.defaultPrevented, 'other keys are left alone');
});

// The top of the window is under the toolbar, 60 px down (--toolbar-h).
test('the row at the top of the window stays there', () => {
  const t = setup(5000);
  t.pg.scroll(TOP + 1000.5 * 57 - 60);
  t.button('compact').click();
  assert.equal(t.pg.scrollY, TOP + 1000.5 * 41 - 60, 'half way down row 1000 still');
  const built = t.body.querySelectorAll('.row').map((r) => Number(r.querySelector('.name').textContent.replace(/\D/g, '')));
  assert.ok(built.includes(1000) && built.includes(1010), 'the rows there are built');
  assert.equal(parseFloat(t.body.style.paddingTop), built[0] * 41);
});

test('above the list, choosing a density doesn\'t scroll', () => {
  const t = setup(5000);
  t.pg.scroll(TOP - 60 - 10);
  t.button('spacious').click();
  assert.equal(t.pg.scrollY, TOP - 60 - 10);
});

// ===== The grid =====

function gridSetup(stored) {
  const pg = page('<p id="summary"></p><p id="no-match"></p><div id="media"></div>', {
    stored,
    globals: {
      GOWS: { sort: 'name', thumbs: true, videoThumbs: true, media: Array.from({ length: 40 }, (_, i) => [0, 'p' + i + '.jpg', 'p' + i + '.jpg', 1000, 1704110400]) },
      pageAmbient: { show() { } },
      accent: { from() { } },
      scrubber: { measure() { }, place() { }, refresh() { } },
      slideshow: { open() { } },
    },
  });
  const el = pg.document.getElementById('media');
  el.clientWidth = 1280;
  el.getBoundingClientRect = () => ({ top: 100 - pg.scrollY });
  const g = load(pg, ['custom-index/util.js', 'custom-index/density.js', 'custom-index/diag.js', 'custom-index/thumbs.js', 'custom-index/data.js', 'custom-index/pip.js', 'custom-index/grid.js'],
    ['grid', 'applyFilter']);
  g.applyFilter('');
  return { pg, el, cols: () => el.querySelectorAll('.m-row')[1].children.length };
}

test('the grid\'s tiles follow the density: more and smaller when compact, fewer and larger when spacious', () => {
  assert.equal(gridSetup().cols(), 6, '208 px tiles at 1280');
  assert.equal(gridSetup({ 'gows-density': 'compact' }).cols(), 8);
  assert.equal(gridSetup({ 'gows-density': 'spacious' }).cols(), 5);
});
