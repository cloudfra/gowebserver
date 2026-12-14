// ===== Dropping files on the folder =====
// Files dragged in from outside the browser join the folder being looked
// at, from here to write_upload.go. The whole page is their drop target,
// and each file goes to ./?upload on its own so that its card can follow
// its own transfer and a Cancel call it off. What arrives waits in the
// server's staging area for write.upload.delay before joining the folder,
// which the card counts down beside a Cancel: none of it is in the folder
// until then, so a mistaken drop costs nothing to take back. When its
// time comes the file joins the listing with a small pop, and the card
// offers Trash for it instead.

// So many files go to the server at a time; while any waits, the page asks
// every UPLOAD_POLL_MS what became of it; a panel of settled cards goes on
// its own this long after the last one.
var UPLOAD_AT_ONCE = 3, UPLOAD_POLL_MS = 2000, UPLOAD_SETTLE_MS = 6000;

// The panel, the cards in it in the order they were dropped, the files
// still waiting their turn at the server and the transfers out now, and
// what the server has answered for: joined the folder, or refused.
var upPanel = null, upCards = [], upSend = [], upSending = 0;
var upAdded = 0, upRefused = 0, upHideAt = 0;
// The page's drop target and how many drag operations are in it (a drag
// crossing into a child leaves the parent), and the timer that counts the
// cards down, asks the server, and clears the panel.
var upDrop = null, upDrag = 0, upTimer = 0;

// Whether a drop here can add a file: upload is on and this folder isn't
// read-only.
function canDrop() {
  var w = CFG.write || {};
  if (!w.ops || !w.ops.upload) return false;
  return !w.readOnly;
}

// Why nothing here can be changed (CFG.write.readOnly says which), said of
// a folder files can't be added to.
var DROP_REFUSAL = {
  archive: 'Read-only: this folder is inside an archive',
  git: 'Read-only: this folder is inside a git repository',
  proxy: 'Read-only: this folder is a proxied site',
  unsupported: "Read-only: this folder can't take files"
};

// The words for a file the server wouldn't take: its own answer, or why the
// request as a whole was refused.
function uploadWords(r) {
  if (r.message) return r.message;
  if (r.error === 'read-only') return DROP_REFUSAL[r.reason] || 'Read-only: nothing here can be added to';
  if (r.error === 'disabled') return 'Adding files is turned off on this server';
  if (r.error === 'network') return "Couldn't reach the server";
  if (r.error === 'stopping') return 'The server is stopping; try again in a moment';
  return "Couldn't add that file";
}

// Why this drop was refused, for the toast that replaces the panel.
function refusalToast() {
  var why = (CFG.write && CFG.write.readOnly) || '';
  return DROP_REFUSAL[why] || 'Read-only: nothing here can be added to';
}

// m:ss, as a card counts its seconds down.
function upClock(secs) {
  var m = Math.floor(secs / 60), s = secs % 60;
  return m + ':' + (s < 10 ? '0' : '') + s;
}

// Whether e's drag brings files from outside the browser: a drag of the
// page's own rows and tiles doesn't.
function dragsFiles(e) {
  var types = e.dataTransfer && e.dataTransfer.types;
  for (var i = 0; types && i < types.length; i++) if (types[i] === 'Files') return true;
  return false;
}

// The files e dropped, and how many of the dropped items were folders,
// which neither this page nor the server takes. An item's entry says which
// it is; without asking, a folder arrives as an empty file named for the
// folder, which is worse than saying so.
function droppedFiles(e) {
  var dt = e.dataTransfer, files = [], folders = 0, items = dt && dt.items;
  if (items && items.length) {
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind !== 'file') continue;
      var entry = typeof items[i].webkitGetAsEntry === 'function' ? items[i].webkitGetAsEntry() : null;
      if (entry && entry.isDirectory) { folders++; continue; }
      var f = items[i].getAsFile();
      if (f) files.push(f);
    }
    if (files.length || folders) return { files: files, folders: folders };
  }
  if (dt && dt.files) for (var j = 0; j < dt.files.length; j++) files.push(dt.files[j]);
  return { files: files, folders: folders };
}

// The full-page target shown while files are over the page. It says how
// long a dropped file waits, since nothing is in the folder before then.
function dropTarget() {
  if (upDrop) return upDrop;
  upDrop = doc.createElement('div');
  upDrop.className = 'drop-target';
  var wait = (CFG.write && CFG.write.uploadDelay) || 0;
  upDrop.innerHTML = '<span class="drop-words">' + svgUse('ui-up', 'drop-icon') +
    'Drop files to add them here' +
    (wait > 0 ? '<em>they join in ' + upClock(Math.round(wait / 1000)) + '</em>' : '') + '</span>';
  doc.body.appendChild(upDrop);
  return upDrop;
}

// The panel the cards stand in, in a corner of the page.
function uploadsPanel() {
  if (upPanel) return upPanel;
  upPanel = doc.createElement('div');
  upPanel.className = 'up-panel';
  upPanel.setAttribute('role', 'region');
  upPanel.setAttribute('aria-label', 'Files being added');
  upPanel.innerHTML = '<div class="up-head">' +
    '<button type="button" class="up-fold" aria-expanded="true" aria-label="Hide uploads"></button>' +
    '<span class="up-title"></span>' +
    '<button type="button" class="up-close close-x" aria-label="Close">' +
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path class="i-x1" d="M6 6l12 12"/>' +
    '<path class="i-x2" d="M18 6L6 18"/></svg></button></div><div class="up-cards"></div>';
  doc.body.appendChild(upPanel);
  upPanel.querySelector('.up-fold').addEventListener('click', function () {
    upHideAt = 0; // a panel folded or opened by hand stays until it's closed
    var shut = upPanel.classList.toggle('up-shut');
    this.setAttribute('aria-expanded', shut ? 'false' : 'true');
  });
  upPanel.querySelector('.up-close').addEventListener('click', closeUploads);
  return upPanel;
}

// The panel's line of words: what's still on its way, or what came of the
// whole batch once it's over, which is also when the panel folds to that
// one line and starts its time to go.
function panelWords() {
  if (!upPanel) return;
  var live = upCards.some(function (c) { return c.state === 'sending' || c.state === 'waiting'; });
  if (live) {
    upPanel.querySelector('.up-title').textContent = 'Adding ' + plural(upCards.length, 'file', 'files');
    return;
  }
  upPanel.querySelector('.up-title').textContent = plural(upAdded, 'file', 'files') + ' added' +
    (upRefused ? ' · ' + plural(upRefused, 'file', 'files') + ' refused' : '');
  upPanel.classList.add('up-done');
  if (!upHideAt) upHideAt = performance.now() + UPLOAD_SETTLE_MS;
}

// The icon a dropped file stands behind until it is in the folder, by what
// the browser says it is.
function uploadKind(file) {
  if (/^image\//.test(file.type)) return 'icon-image';
  if (/^video\//.test(file.type)) return 'icon-video';
  if (/^audio\//.test(file.type)) return 'icon-audio';
  return 'icon-unknown';
}

// The panel's card for one upload: its name, and the one button it always
// has. What stands behind the name, and what the card's state is, is the
// caller's business.
function newUploadCard(name) {
  var el = doc.createElement('div');
  el.className = 'up-card';
  el.innerHTML = '<span class="up-thumb"></span>' +
    '<span class="up-info"><span class="up-name"></span><span class="up-words"></span></span>' +
    '<button type="button" class="up-act"></button><span class="up-bar"><i></i></span>';
  var c = { file: null, name: name, state: 'sending', sent: false, id: '', due: 0, percent: 0, el: el };
  el.querySelector('.up-name').textContent = name;
  el.querySelector('.up-act').addEventListener('click', function () {
    // The one button the card has: call the file off, or, once it's in the
    // folder, take it out again.
    if (c.state === 'added') {
      trashItems([c.name]);
      dropCard(c);
    } else uploadCancel(c);
  });
  uploadsPanel().querySelector('.up-cards').appendChild(el);
  if (el.animate) el.animate(
    reducedMotion.matches ? [{ opacity: 0 }, { opacity: 1 }] :
      [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }],
    { duration: reducedMotion.matches ? FADE_MS : 280, easing: LAND_EASE, fill: 'backwards' });
  upCards.push(c);
  return c;
}

// A card for one dropped file: a picture of it, its name and size, and, as
// it goes on, what the server says of it and the one thing to do about it.
function uploadCard(file) {
  var c = newUploadCard(file.name);
  c.file = file;
  c.el.querySelector('.up-words').textContent = fmtBytes(file.size);
  uploadThumb(c);
  cardWords(c);
  return c;
}

// The file itself, or a stand-in icon for one the page never had in hand.
function uploadThumb(c) {
  var thumb = c.el.querySelector('.up-thumb');
  if (c.file && /^(image|video)\//.test(c.file.type)) {
    c.url = URL.createObjectURL(c.file);
    var pic = doc.createElement('img');
    pic.src = c.url;
    pic.alt = '';
    thumb.appendChild(pic);
  } else thumb.innerHTML = svgUse(uploadKind(c.file || {}), 'up-icon');
}

// The card's words, bar and button, as its state is now.
function cardWords(c) {
  var el = c.el;
  if (!el.parentNode) return;
  var words = el.querySelector('.up-words'), act = el.querySelector('.up-act'), bar = el.querySelector('.up-bar i');
  if (c.state === 'sending') {
    words.textContent = !c.sent ? 'Waiting to send' : c.percent >= 100 ? 'The server is taking it' : 'Sending ' + c.percent + '%';
    bar.parentNode.hidden = false;
    bar.style.width = c.percent + '%';
    act.textContent = 'Cancel';
    act.hidden = false;
  } else if (c.state === 'waiting') {
    var left = c.due - performance.now();
    words.textContent = left > 1000 ? 'Adds in ' + upClock(Math.ceil(left / 1000)) : 'Adding';
    bar.parentNode.hidden = false;
    bar.style.width = '100%';
    act.textContent = 'Cancel';
    act.hidden = false;
  } else if (c.state === 'added') {
    words.textContent = 'Added to this folder';
    bar.parentNode.hidden = true;
    act.textContent = 'Trash';
    act.hidden = !(CFG.write && CFG.write.ops && CFG.write.ops.delete);
  } else {
    words.textContent = c.words || "Couldn't add that file";
    bar.parentNode.hidden = true;
    act.hidden = true;
    el.classList.add('up-bad');
  }
}

// The files a drop brought: a card each, and the sending starts.
function uploadFiles(files) {
  files.forEach(function (f) { upSend.push(uploadCard(f)); });
  panelWords();
  sendNext();
  keepTicks();
}

// Starts the next transfers while so many are out. A file whose card went
// while it waited its turn isn't sent.
function sendNext() {
  while (upSending < UPLOAD_AT_ONCE && upSend.length) {
    var c = upSend.shift();
    if (upCards.indexOf(c) < 0) continue;
    c.sent = true;
    cardWords(c);
    sendUpload(c);
  }
}

// One file's own request, so that its progress is its own and a Cancel can
// stop it; its answer is one file's too (uploadRequest).
function sendUpload(c) {
  upSending++;
  var form = new FormData();
  form.append('file', c.file, c.file.name);
  var xhr = new XMLHttpRequest();
  c.xhr = xhr;
  xhr.open('POST', './?upload', true);
  if (xhr.upload) xhr.upload.onprogress = function (e) {
    if (e.lengthComputable && e.total) c.percent = Math.min(100, Math.round(e.loaded * 100 / e.total));
    cardWords(c);
  };
  xhr.onload = function () {
    var body = {};
    try { body = JSON.parse(xhr.responseText) || {}; } catch (err) { body = {}; }
    var r = (body.uploads || [])[0];
    if (xhr.status < 200 || xhr.status >= 300) uploadRefused(c, r || { error: 'http', status: xhr.status });
    else if (!r || !r.ok) uploadRefused(c, r || {});
    else uploadStaged(c, r);
  };
  xhr.onerror = function () { uploadRefused(c, { error: 'network' }); };
  // Called off by hand, so its card goes with it; onloadend does the rest.
  xhr.onabort = function () { c.gone = true; };
  xhr.onloadend = function () {
    upSending--;
    if (c.gone) dropCard(c);
    sendNext();
  };
  xhr.send(form);
}

// The server has the file in its staging area: it joins the folder when its
// time comes, and the card counts that time down. No time means it joined
// at once, which the page learns with one status ask.
function uploadStaged(c, r) {
  c.id = r.id;
  c.name = r.path || c.name;
  c.state = 'waiting';
  c.due = performance.now() + Math.max(0, r.remaining || 0);
  cardWords(c);
  if (!r.remaining) uploadPoll([c.id]);
}

// The file isn't coming: the card says why and stays until the panel goes.
function uploadRefused(c, r) {
  if (c.state === 'failed') return;
  c.state = 'failed';
  c.words = uploadWords(r || {});
  upRefused++;
  cardWords(c);
  panelWords();
}

// Calls a file off: a transfer going out is stopped, and a file already in
// the staging area is asked back from it, which is the server's undo. What
// joined the folder is only in the folder, so its card offers Trash.
function uploadCancel(c) {
  if (c.state === 'sending') {
    if (c.xhr) c.xhr.abort();
    else dropCard(c);
    return;
  }
  if (c.state !== 'waiting') return;
  cardAct(c, true);
  writePost({ op: 'undo', ids: [c.id] }).then(function (body) {
    var r = (Array.isArray(body.results) ? body.results : [])[0] || {};
    quietly(function () { cancelAnswer(c, r); });
  }, function () { cardAct(c, false); });
}

// What came of asking the server for a staged file back. Its window may
// have closed while the ask was on its way: then the file joined, and the
// way back from that is the trash.
function cancelAnswer(c, r) {
  if (r.state === 'committed') {
    uploadCommitted(c, r);
    toast('It joined the folder already \u00b7 use Trash to take it out', 'info');
  } else if (r.state === 'pending') {
    cardAct(c, false);
    cardWords(c);
  } else dropCard(c); // canceled, or nothing of it was left to cancel
}

// The card for the upload id, or null when this page isn't showing one.
function cardById(id) {
  for (var i = 0; i < upCards.length; i++) if (upCards[i].id === id) return upCards[i];
  return null;
}

// What became of the uploads ids: a file joined the folder, and the server
// sent the entry to put in the listing with it; a file is still waiting; a
// file isn't coming.
function uploadPoll(ids) {
  var live = ids.filter(function (id) { return !!cardById(id); });
  if (!live.length) return;
  writeAnswer(fetch('./?write&ids=' + live.map(encodeURIComponent).join(','), { credentials: 'same-origin' })).then(function (body) {
    quietly(function () {
      (Array.isArray(body.results) ? body.results : []).forEach(function (r) {
        var c = cardById(r.id);
        if (!c || c.state !== 'waiting') return;
        if (r.state === 'pending') c.due = performance.now() + Math.max(1000, r.remaining || UPLOAD_POLL_MS);
        else if (r.state === 'committed') uploadCommitted(c, r);
        else if (r.state === 'canceled') dropCard(c);
        else uploadRefused(c, r); // failed, or this server doesn't know the id
      });
      panelWords();
    });
  }, function () { /* asked again on the next tick */ });
}

// The file is in the folder: it joins the listing with a small pop, and its
// card offers Trash for it.
function uploadCommitted(c, r) {
  if (c.state === 'added') return;
  c.state = 'added';
  c.name = r.name || c.name;
  c.el.classList.add('up-ok');
  upAdded++;
  quietly(function () { uploadInsert(r); });
  cardWords(c);
  panelWords();
}

// The file the server named joins the page's own lists: a photo or a video
// to the grid's media array, the rest to the file list, since the server's
// listing keeps media out of it and the two are shown apart. Then the row
// or tile built for it is the one that pops.
function uploadInsert(r) {
  var e = null;
  if (Array.isArray(r.media) && r.media.length >= 5) {
    e = {
      video: !!r.media[0], url: r.media[1], name: r.media[2], size: r.media[3], t: r.media[4],
      side: r.media[5] || 0, lower: r.media[2].toLowerCase(), pos: 0, row: -1
    };
    mediaPlace(e);
  } else if (Array.isArray(r.entry) && r.entry.length >= 6) {
    e = {
      kind: r.entry[0], dir: r.entry[0] >= 2, url: r.entry[1], name: r.entry[2],
      icon: r.entry[3], size: r.entry[4], date: r.entry[5], lower: r.entry[2].toLowerCase()
    };
    listPlace(e);
  } else return;
  if (entriesByName) entriesByName.set(e.name, e);
  // The filter and the rows are worked out again, as for a new folder.
  lastQuery = null;
  applyFilter($('filter') ? $('filter').value : '');
  var el = elementsFor(e.name)[0];
  if (!el || !el.animate) return;
  el.animate(reducedMotion.matches ? [{ opacity: 0 }, { opacity: 1 }] : [
    { transform: 'scale(.94)', opacity: 0 },
    { transform: 'scale(1.03)', opacity: 1, offset: .6 },
    { transform: 'scale(1)', opacity: 1 }
  ], { duration: reducedMotion.matches ? FADE_MS : 360, easing: LAND_EASE, fill: 'backwards' });
}

// Where a new file joins the list: after the folders, then where the
// folder's own order puts it. A file that just arrived is the newest else.
function listPlace(e) {
  var i = 0;
  while (i < listEntries.length && listEntries[i].dir) i++;
  while (i < listEntries.length && !listEntries[i].dir && listBefore(listEntries[i], e)) i++;
  listEntries.splice(i, 0, e);
}

function listBefore(a, b) {
  var by = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  switch (CFG.sort) {
    case 'size': return a.size <= b.size;
    case 'size-desc': return a.size >= b.size;
    case 'date': return true;
    case 'date-desc': return false;
    case 'name-desc': return by >= 0;
    default: return by <= 0;
  }
}

// The same for the grid's media array, which has no folders in it and keeps
// its dates as the number the grid sorts by.
function mediaPlace(e) {
  var i = 0;
  while (i < all.length && mediaBefore(all[i], e)) i++;
  all.splice(i, 0, e);
}

function mediaBefore(a, b) {
  var by = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  switch (CFG.sort) {
    case 'size': return a.size <= b.size;
    case 'size-desc': return a.size >= b.size;
    case 'date': return a.t <= b.t;
    case 'date-desc': return a.t >= b.t;
    case 'name-desc': return by >= 0;
    default: return by <= 0;
  }
}

// Enables or disables a card's button while its request is out.
function cardAct(c, off) {
  var act = c.el.querySelector('.up-act');
  act.disabled = !!off;
  act.textContent = off ? 'Calling off' : 'Cancel';
}

// One card out of the panel.
function dropCard(c) {
  var i = upCards.indexOf(c);
  if (i >= 0) upCards.splice(i, 1);
  if (c.url) URL.revokeObjectURL(c.url);
  if (c.el.parentNode) playThenRemove(c.el, [{ opacity: 1 }, { opacity: 0, transform: 'translateX(16px)' }],
    { duration: FADE_MS, fill: 'forwards' });
  panelWords();
}

// The panel goes. What is already on its way to a folder goes on all the
// same: the timer of a staged file is the server's, not this page's.
function closeUploads() {
  clearTimeout(upTimer);
  upTimer = 0;
  upCards.forEach(function (c) {
    if (c.url) URL.revokeObjectURL(c.url);
    if (c.el.parentNode) c.el.remove();
  });
  upCards = [];
  upSend = [];
  upAdded = 0;
  upRefused = 0;
  upHideAt = 0;
  if (upPanel && upPanel.parentNode) upPanel.remove();
  upPanel = null;
}

// Once a second while a card is live: the seconds of the ones that wait,
// the server asked when their time is up, the panel gone a while after the
// last one of them is settled. The page's own undo timer has this pace.
function keepTicks() {
  if (upTimer) return;
  upTimer = setTimeout(uploadTick, 1000);
}

function uploadTick() {
  upTimer = 0;
  var now = performance.now(), ask = [];
  upCards.forEach(function (c) {
    if (c.state !== 'waiting') return;
    if (now >= c.due + STATUS_LAG_MS) {
      c.due = now + UPLOAD_POLL_MS;
      ask.push(c.id);
    } else cardWords(c);
  });
  if (ask.length) uploadPoll(ask);
  panelWords();
  if (upHideAt && now >= upHideAt) {
    closeUploads();
    return;
  }
  if (upCards.length || upSend.length || upSending) keepTicks();
}

// ===== The drop =====
(function () {
  doc.addEventListener('dragenter', function (e) {
    if (!dragsFiles(e)) return;
    e.preventDefault();
    upDrag++;
    if (canDrop()) dropTarget().classList.add('show');
  });

  // Files are allowed to drop even in a read-only folder so that the drop
  // can say why it isn't wanted, rather than the browser opening what was
  // dropped in its place.
  doc.addEventListener('dragover', function (e) {
    if (!dragsFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });

  doc.addEventListener('dragleave', function (e) {
    if (!dragsFiles(e)) return;
    if (--upDrag <= 0) {
      upDrag = 0;
      if (upDrop) upDrop.classList.remove('show');
    }
  });

  doc.addEventListener('drop', function (e) {
    if (!dragsFiles(e)) return;
    e.preventDefault();
    upDrag = 0;
    if (upDrop) upDrop.classList.remove('show');
    if (!canDrop()) {
      toast(refusalToast(), 'error');
      return;
    }
    var dropped = droppedFiles(e);
    if (dropped.folders) {
      toast((dropped.folders === 1 ? 'A folder' : plural(dropped.folders, 'folder', 'folders')) +
        " can't be added here · drop files instead", 'error');
    }
    if (dropped.files.length) uploadFiles(dropped.files);
    else if (!dropped.folders) toast('There was nothing to add there', 'info');
  });
})();

// ===== Files already waiting when the page was drawn =====
// A folder drawn while files wait in staging shows their cards again, so
// that a refresh doesn't take away the way to call one off.

// The card for one of them. Its remaining was counted while the server drew
// the page, which is after the page's load began: counted from here, the
// card's window ends no later than the server's, however late this runs.
function stagedCard(p) {
  var c = newUploadCard(p.name);
  c.id = p.id;
  c.state = 'waiting';
  c.sent = true;
  c.percent = 100;
  c.due = performance.now() + Math.max(0, p.remaining || 0);
  uploadThumb(c);
  cardWords(c);
  return c;
}

(function () {
  var staged = (CFG.write && CFG.write.staged) || [];
  if (!staged.length) return;
  // (Not quietly: mode.js hasn't run yet.)
  holdChecks(function () {
    staged.forEach(stagedCard);
    panelWords();
    keepTicks();
  });
})();
