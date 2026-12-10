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

// A folder's color on its icon, not its row (folders.js), and the
// toolbar's density control (density.js): the rows' height, the strips'
// thumbnails, and the choice kept across a reload.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, open, png } = require('../../browser.js');

const FILES = 400;
let srv, b;

test.before(async () => {
  const files = { 'Plain/notes.txt': 'notes' };
  // Vivid orange photos: the folder takes their color.
  for (let i = 0; i < 12; i++) files['Trip/p' + String(i).padStart(2, '0') + '.png'] = png(96, 96, 220, 90 + i, 10);
  for (let i = 0; i < FILES; i++) files['file-' + String(i).padStart(4, '0') + '.txt'] = 'x';
  srv = await serve({ files });
  b = await open();
  await b.page.goto(srv.url);
  await b.page.waitForSelector('.row.has-strip .chip.tinted', { timeout: 15000 });
});

test.after(async () => {
  if (b) await b.close();
  if (srv) srv.close();
});

const row = (name) => b.page.locator('.row', { has: b.page.locator('.name', { hasText: name }) }).first();
const style = (loc, props) => loc.evaluate((el, ps) => {
  const cs = getComputedStyle(el);
  return Object.fromEntries(ps.map((p) => [p, cs.getPropertyValue(p)]));
}, props);
// A file's row: whichever is built (a reload can keep the scroll).
const rowH = () => b.page.locator('#files-body .row:not([data-dir])').first().evaluate((el) => el.getBoundingClientRect().height);
const choose = (name) => b.page.locator('#density [data-density="' + name + '"]').click();
const checked = () => b.page.locator('#density [aria-checked="true"]').getAttribute('data-density');

test('a folder\'s photos color its icon, and its row stays as the others', async () => {
  const trip = await style(row('Trip'), ['background-image', 'background-color']);
  const plain = await style(row('Plain'), ['background-image', 'background-color']);
  assert.equal(trip['background-image'], 'none', 'no wash on the row');
  assert.deepEqual(trip, plain, 'the row looks as a folder without a color does');
  const icon = await style(row('Trip').locator('.chip'), ['color']);
  const usual = await style(row('Plain').locator('.chip'), ['color']);
  assert.notEqual(icon.color, usual.color, 'the icon has the photos\' color');
});

test('the density control sets the rows\' height, and the strips\' thumbnails', async () => {
  assert.equal(await checked(), 'comfortable');
  assert.equal(await rowH(), 57);
  const thumb = () => row('Trip').locator('.row-strip img').first().evaluate((el) => el.getBoundingClientRect().width);
  assert.equal(await thumb(), 40);
  await choose('compact');
  assert.equal(await checked(), 'compact');
  assert.equal(await rowH(), 41);
  await b.page.waitForFunction(() => document.querySelector('.row.has-strip .row-strip img'));
  assert.equal(await thumb(), 28);
  assert.ok(await row('Trip').locator('.chip.tinted').count(), 'the icon keeps its color');
  await choose('spacious');
  assert.equal(await rowH(), 73);
  await b.page.waitForFunction(() => document.querySelector('.row.has-strip .row-strip img'));
  assert.equal(await thumb(), 52);
});

test('the list stays whole and in place: every row where its height says', async () => {
  const l = await b.page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('#files-body .row'));
    const tops = rows.map((r) => r.getBoundingClientRect().top);
    return { h: document.getElementById('files-body').getBoundingClientRect().height, n: rows.length, gaps: tops.slice(1).filter((t, i) => Math.abs(t - tops[i] - 73) > 0.5).length };
  });
  assert.equal(l.gaps, 0);
  assert.ok(Math.abs(l.h - (FILES + 2) * 73) < 2, l.h + ' px');
});

// The top of the window under the sticky toolbar (60 px): the row there
// stays.
test('choosing another keeps the row at the top of the window there', async () => {
  const at = () => b.page.evaluate(() => {
    const y = 61;
    const r = Array.from(document.querySelectorAll('#files-body .row')).find((el) => {
      const box = el.getBoundingClientRect();
      return box.top <= y && box.bottom > y;
    });
    return r && r.querySelector('.name').textContent;
  });
  // file-0150.txt is the list's 153rd row, after the two folders.
  await b.page.evaluate(() => {
    const top = document.getElementById('files-body').getBoundingClientRect().top;
    scrollBy(0, top + 152 * document.querySelector('#files-body .row').getBoundingClientRect().height - 50);
  });
  await b.page.waitForFunction(() => Array.from(document.querySelectorAll('#files-body .row .name')).some((n) => n.textContent === 'file-0150.txt'));
  const before = await at();
  assert.equal(before, 'file-0150.txt');
  await choose('compact');
  await b.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.equal(await at(), 'file-0150.txt');
  await choose('spacious');
  await b.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.equal(await at(), 'file-0150.txt');
});

test('the choice survives a reload, applied before the page is drawn', async () => {
  await choose('compact');
  await b.page.reload({ waitUntil: 'domcontentloaded' });
  assert.equal(await b.page.evaluate(() => document.documentElement.dataset.density), 'compact');
  assert.equal(await checked(), 'compact');
  assert.equal(await rowH(), 41);
  assert.equal(await b.page.evaluate(() => localStorage.getItem('gows-density')), 'compact');
  await choose('comfortable');
  assert.equal(await b.page.evaluate(() => localStorage.getItem('gows-density')), null, 'the usual one isn\'t stored');
  await b.page.reload({ waitUntil: 'domcontentloaded' });
  assert.equal(await rowH(), 57);
});

test('the control is a radio group the keyboard can work', async () => {
  await b.page.locator('#density [aria-checked="true"]').focus();
  await b.page.keyboard.press('ArrowLeft');
  assert.equal(await checked(), 'compact');
  assert.equal(await b.page.evaluate(() => document.activeElement.getAttribute('data-density')), 'compact');
  await b.page.keyboard.press('End');
  assert.equal(await checked(), 'spacious');
  assert.equal(await b.page.locator('#density').getAttribute('role'), 'radiogroup');
  assert.equal(await b.page.locator('#density [tabindex="0"]').count(), 1, 'one stop for Tab');
  await choose('comfortable');
  assert.deepEqual(b.problems, []);
});
