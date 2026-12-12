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

// Moving a photo to the trash from inside the slideshow, in a real
// browser against the real server with -write.enabled and
// -write.delete.enabled: the i button opens the slide's details, whose
// action bar offers Move to trash (the Delete key does the same without
// them), and it takes the slide's item the way the list's does. The
// slide stays put, its picture dimmed and drained of color under a
// tombstone with the countdown ring and Undo; its filmstrip thumbnail
// goes gray with it, and the tile behind, out of sight under the
// slideshow, gets the same tombstone the list gives it. Undo — the
// slide's own, or Ctrl+Z — brings the picture back and nothing leaves
// the folder. When the window (-write.delete.undo, short here) runs out
// the slide and its thumbnail go, the slideshow steps on to the item
// that was next, and the file is in the trash. The trash is
// XDG_DATA_HOME's, a folder of the test's own.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { serve, open } = require('../../browser.js');

// The server's undo window, short so the tests needn't wait long; the
// page ends it a second early.
const UNDO = 5000;
const WRITE = ['-write.enabled', '-write.delete.enabled', '-write.delete.undo=' + UNDO / 1000 + 's'];
// Long enough for the window to be over, the page to ask what became
// of the delete and the tombstone to crumble.
const COMMITTED = UNDO + 3000;

let srv, b, home;

test.before(async () => {
  b = await open({ viewport: { width: 1280, height: 800 } });
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'gows-ss-trash-'));
  fs.mkdirSync(path.join(home, 'Trash'));
  srv = await serve({ photos: 4, args: WRITE, env: { XDG_DATA_HOME: home } });
});

test.after(async () => {
  if (b) await b.close();
  if (srv) srv.close();
  if (home) fs.rmSync(home, { recursive: true, force: true });
});

const trashed = (name) => fs.existsSync(path.join(home, 'Trash', 'files', name));
const served = (name) => fs.existsSync(path.join(srv.dir, name));
// What's in the trash now, its files and their info, by name.
const trashNow = () => ['files', 'info'].map((d) => {
  const dir = path.join(home, 'Trash', d);
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Opens the slideshow on the photo named, by its tile, as a person does.
async function openSlide(p, name) {
  await p.locator('.tile[aria-label="' + name + '"]').click();
  await p.waitForSelector('dialog#ss[open]');
  await p.waitForTimeout(400);
}

// Opens the slide's details with the i button, and waits for the action
// bar at their foot to be up with its Move to trash in it.
async function openDetails(p) {
  await p.keyboard.press('i');
  await p.waitForSelector('.ss.info-on .ssi-acts #ss-del', { state: 'visible' });
}

async function closeSlideshow(p) {
  // With the details open, an Escape closes them; the slideshow is the
  // Escape after that.
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);
  if (await p.evaluate(() => document.getElementById('ss').open)) await p.keyboard.press('Escape');
  await p.waitForFunction(() => !document.getElementById('ss').open);
  await p.waitForTimeout(300);
}

// Waits until the slide of the photo named has a tombstone, or (want
// false) is the picture again.
function slideTombed(p, name, want) {
  return p.waitForFunction(([name, want]) => {
    const s = Array.from(document.querySelectorAll('#ss-stage .slide'))
      .find((d) => d.firstChild && d.firstChild.alt === name);
    return !!s && s.classList.contains('tombed') === want && !!s.querySelector('.tomb:not(.sinking)') === want;
  }, [name, want], { timeout: 2000 });
}

// The filmstrip's thumbnail button of the photo named.
const thumb = (p, name) => p.locator('.ss-strip button[aria-label="' + name + '"]');

// The slideshow's, and the page's, answer to nothing having been
// trashed: the file is still served, the trash is as it was, and the
// slide is a picture again.
async function neverTrashed(p, name, before) {
  await sleep(UNDO + 500);
  assert.ok(served(name), name + ' never left');
  assert.ok(!trashed(name), name + ' is not in the trash');
  assert.deepEqual(trashNow(), before, 'nothing went to the trash');
  await slideTombed(p, name, false);
}

test('the details\' Move to trash: the slide grays out under a tombstone with its ring', async () => {
  const p = b.page;
  await p.goto(srv.url);
  await openSlide(p, 'photo-00001.png');
  assert.equal(await p.locator('.ss-top #ss-del').count(), 0, 'the top bar has nothing to delete');
  assert.equal(await p.locator('#ss-del').isVisible(), false, 'nor is it offered before the details');
  await openDetails(p);
  // The bar is there for its action: take the action away and the bar
  // goes with it, rather than leaving a hairline across an empty panel.
  const bar = await p.evaluate(() => {
    const btn = document.getElementById('ss-del'), acts = document.querySelector('.ssi-acts');
    const shown = getComputedStyle(acts).display;
    btn.hidden = true;
    const gone = getComputedStyle(acts).display;
    btn.hidden = false;
    return [shown, gone];
  });
  assert.deepEqual(bar, ['flex', 'none'], 'the bar goes when its action does');
  await p.click('#ss-del');
  await slideTombed(p, 'photo-00001.png', true);

  const tomb = p.locator('#ss-stage .slide.tombed .tomb');
  assert.equal(await tomb.locator('.tomb-name').textContent(), 'photo-00001.png');
  assert.equal(await tomb.locator('.tomb-undo').textContent(), 'Undo');
  assert.equal(await tomb.locator('.tomb-undo').isDisabled(), false);
  assert.equal(await tomb.locator('.tomb-arc').evaluate((a) => a.getAnimations().length), 1, 'the ring runs down the window');
  // The headstone the list draws too: its outline and the ground it
  // stands on, with nothing drawn on it.
  assert.equal(await p.evaluate(() => document.querySelector('symbol#ui-tomb').querySelectorAll('path').length), 2, 'no cross on the tombstone');

  // The picture is still there, behind it, dimmed and drained of color.
  const look = await p.evaluate(() => {
    const i = document.querySelector('#ss-stage .slide.tombed img');
    const c = getComputedStyle(i), s = getComputedStyle(document.querySelector('#ss-stage .slide.tombed .tomb'));
    return { visible: c.visibility, opacity: parseFloat(c.opacity), filter: c.filter, over: parseFloat(s.backgroundColor.split(',')[3]), wide: s.flexDirection };
  });
  assert.equal(look.visible, 'visible', 'the picture is not hidden');
  assert.ok(look.opacity < 0.5, 'dimmed: ' + look.opacity);
  assert.match(look.filter, /grayscale\(1\)/, 'and drained of color');
  assert.ok(look.over > 0.3 && look.over < 1, 'the tombstone is over it: ' + look.over);
  assert.equal(look.wide, 'column', 'its name, ring and Undo stacked for a wide slide');

  // The filmstrip thumbnail goes gray with it, but carries no
  // tombstone of its own.
  assert.equal(await thumb(p, 'photo-00001.png').evaluate((el) => el.classList.contains('trashing')), true);
  assert.equal(await thumb(p, 'photo-00001.png').locator('.tomb').count(), 0);
  assert.match(await thumb(p, 'photo-00001.png').evaluate((el) => getComputedStyle(el).filter), /grayscale/);

  // It is the list's Trash: the tile out of sight under the slideshow
  // has the same tombstone, from the same request.
  await p.waitForFunction(([n]) => Array.from(document.querySelectorAll('#media .tile')).some((el) =>
    el._item && el._item.name === n && el.classList.contains('tombed') && !!el.querySelector('.tomb')), ['photo-00001.png'], { timeout: 2000 });
  assert.ok(served('photo-00001.png'), 'the file is still there while it can be undone');
  assert.ok(!trashed('photo-00001.png'));
  // Undo it again: the tests that follow want a whole folder.
  await p.click('#ss-stage .slide.tombed .tomb-undo');
  await slideTombed(p, 'photo-00001.png', false);
  await closeSlideshow(p);
});

test('the slide\'s Undo brings the picture back, and the keys still work', async () => {
  const p = b.page;
  await p.goto(srv.url);
  const before = trashNow();
  await openSlide(p, 'photo-00001.png');
  await openDetails(p);
  await p.click('#ss-del');
  await slideTombed(p, 'photo-00001.png', true);
  await p.click('#ss-stage .slide.tombed .tomb-undo');
  await slideTombed(p, 'photo-00001.png', false);
  assert.equal(await p.evaluate(() => !!document.querySelector('#ss-stage .slide.tombed')), false, 'no tombstone left in the slideshow');
  assert.equal(await thumb(p, 'photo-00001.png').evaluate((el) => el.classList.contains('trashing')), false, 'and its thumbnail is itself again');
  // The slideshow still answers: the Undo took the focus, and gave it
  // back to the dialog.
  await p.keyboard.press('ArrowRight');
  assert.equal(await p.textContent('#ss-name'), 'photo-00002.png');
  await p.keyboard.press('ArrowLeft');
  assert.equal(await p.textContent('#ss-name'), 'photo-00001.png');
  await neverTrashed(p, 'photo-00001.png', before);
  await closeSlideshow(p);
});

test('the Delete key trashes, and Ctrl+Z in the slideshow undoes it', async () => {
  const p = b.page;
  await p.goto(srv.url);
  const before = trashNow();
  await openSlide(p, 'photo-00000.png');
  await p.keyboard.press('Delete');
  await slideTombed(p, 'photo-00000.png', true);
  assert.equal(await thumb(p, 'photo-00000.png').evaluate((el) => el.classList.contains('trashing')), true);
  await p.keyboard.press('Control+z');
  await slideTombed(p, 'photo-00000.png', false);
  assert.equal(await thumb(p, 'photo-00000.png').evaluate((el) => el.classList.contains('trashing')), false);
  await neverTrashed(p, 'photo-00000.png', before);
  await closeSlideshow(p);
});

test('when the window runs out the slide goes and the slideshow steps on', async () => {
  const p = b.page;
  await p.goto(srv.url);
  await openSlide(p, 'photo-00001.png');
  await openDetails(p);
  await p.click('#ss-del');
  await slideTombed(p, 'photo-00001.png', true);
  // The window ends, the tombstone crumbles, and the slideshow closes
  // up over the item: the one that was next takes the slide.
  await p.waitForFunction((n) => !Array.from(document.querySelectorAll('#ss-stage .slide'))
    .some((d) => d.firstChild && d.firstChild.alt === n), 'photo-00001.png', { timeout: COMMITTED });
  assert.equal(await p.textContent('#ss-name'), 'photo-00002.png');
  assert.match(await p.textContent('#ss-sub'), /2 of 3/, 'and the count goes down');
  assert.equal(await thumb(p, 'photo-00001.png').count(), 0, 'and its thumbnail went');
  assert.ok(trashed('photo-00001.png'), 'in the trash');
  assert.ok(!served('photo-00001.png'), 'and no longer served');
  // The rest of the folder is still there to step through.
  await p.keyboard.press('ArrowLeft');
  assert.equal(await p.textContent('#ss-name'), 'photo-00000.png');
  await closeSlideshow(p);
  assert.deepEqual(await b.page.evaluate(() => Array.from(document.querySelectorAll('#media .tile')).map((t) => t._item.name)),
    ['photo-00000.png', 'photo-00002.png', 'photo-00003.png'], 'the grid closed up too');
});

test('nothing went wrong along the way', () => {
  assert.deepEqual(b.problems, []);
});
