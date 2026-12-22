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

// The footer (page-theme's .site-footer), on the file browser and the
// text viewer: centered, at the window's bottom when the page is short
// and after the content when it is long.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, open } = require('../../browser.js');

const files = { 'short/a.txt': 'a\n', 'short/b.go': 'package main\n', 'long/big.go': 'package main\n' + '// line\n'.repeat(300) };
for (let i = 0; i < 80; i++) files['long/file-' + String(i).padStart(3, '0') + '.txt'] = 'x\n';

const PAGES = [
  ['file browser, short', 'short/', true],
  ['file browser, long', 'long/', false],
  ['text viewer, short', 'short/b.go?view=rich', true],
  ['text viewer, long', 'long/big.go?view=rich', false],
];
const VIEWPORTS = [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]];

let srv;
const browsers = [];

test.before(async () => {
  srv = await serve({ files });
});

test.after(async () => {
  for (const b of browsers) await b.close();
  if (srv) srv.close();
});

// Where the footer is: its text's middle against main's, and its box
// against the window and the document.
function measure() {
  const f = document.querySelector('.site-footer');
  const box = f.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(f);
  const text = range.getBoundingClientRect();
  const main = document.querySelector('main').getBoundingClientRect();
  const doc = document.documentElement;
  return {
    textMiddle: text.left + text.width / 2,
    mainMiddle: main.left + main.width / 2,
    bottom: box.bottom + scrollY,
    top: box.top + scrollY,
    mainBottom: main.bottom + scrollY,
    docHeight: doc.scrollHeight,
    windowHeight: innerHeight,
  };
}

for (const [vpName, viewport] of VIEWPORTS) {
  for (const [name, url, short] of PAGES) {
    test(vpName + ', ' + name + ': the footer is centered at the bottom', async () => {
      let b = browsers.find((x) => x.vp === vpName);
      if (!b) {
        b = await open({ viewport });
        b.vp = vpName;
        browsers.push(b);
      }
      await b.page.goto(srv.url + url);
      const m = await b.page.evaluate(measure);
      assert.ok(Math.abs(m.textMiddle - m.mainMiddle) <= 2, 'centered: text at ' + m.textMiddle + ', page at ' + m.mainMiddle);
      assert.ok(m.top >= m.mainBottom - 1, 'after the content');
      assert.ok(Math.abs(m.bottom - m.docHeight) <= 1, 'last on the page');
      if (short) assert.ok(Math.abs(m.bottom - m.windowHeight) <= 1, 'at the window\'s bottom: ' + m.bottom + ' of ' + m.windowHeight);
      else assert.ok(m.docHeight > m.windowHeight, 'the long page scrolls');
      assert.deepEqual(b.problems, []);
    });
  }
}
