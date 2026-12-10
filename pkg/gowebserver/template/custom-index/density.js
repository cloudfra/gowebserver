// ===== Density =====
// The toolbar's density control: compact, comfortable (the usual) or
// spacious, for how tall the list's rows are and how large the grid's
// tiles (DENSITIES in util.js). The choice is html[data-density], which
// the stylesheet sizes rows, icons and strips by, and is remembered in
// localStorage (gows-density) like the theme; the page's <head> puts it
// back before the first paint, so a page opens at it without a jump.
// It's a radio group: Tab reaches the chosen one, the arrow keys choose
// another. On a phone only the chosen one shows, and a click on it
// chooses the next. A change keeps what's at the top of the window
// there: the list (list.js) is placed by the new row height, its strips
// made again at their new size (folders.js), and the grid laid out
// again.
var densityControl = (function () {
  var group = $('density');
  var saved = store('gows-density');
  if (!root.dataset.density && saved !== 'comfortable' && DENSITIES.hasOwnProperty(saved)) root.dataset.density = saved;
  if (!group) return null;
  var buttons = Array.prototype.slice.call(group.querySelectorAll('[data-density]'));

  function mark() {
    var cur = densityName();
    buttons.forEach(function (b) {
      var on = b.getAttribute('data-density') === cur;
      b.setAttribute('aria-checked', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    });
  }

  function choose(name) {
    if (!DENSITIES.hasOwnProperty(name) || name === densityName()) { mark(); return; }
    // Read before anything changes: what's at the top of the window.
    var at = fileList ? fileList.anchor() : null;
    var gridAt = at === null && grid ? grid.anchor() : null;
    if (name === 'comfortable') delete root.dataset.density; else root.dataset.density = name;
    store('gows-density', name === 'comfortable' ? null : name);
    mark();
    if (fileList) {
      fileList.restyle(at);
      if (folderPreviews) folderPreviews.restrip(fileList.rows());
    }
    if (grid) grid.relayout(at !== null ? false : gridAt);
  }

  // As the stylesheet's: where only the chosen one shows, it's a button
  // that steps through them.
  var narrow = matchMedia('(max-width: 480px)');
  group.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-density]');
    if (!b) return;
    var name = b.getAttribute('data-density');
    if (name === densityName() && narrow.matches) {
      name = DENSITY_ORDER[(DENSITY_ORDER.indexOf(name) + 1) % DENSITY_ORDER.length];
      choose(name);
      buttons.forEach(function (o) { if (o.getAttribute('data-density') === name) o.focus(); });
      return;
    }
    choose(name);
  });
  group.addEventListener('keydown', function (e) {
    var i = DENSITY_ORDER.indexOf(densityName()), n = DENSITY_ORDER.length;
    var to = { ArrowLeft: i - 1, ArrowUp: i - 1, ArrowRight: i + 1, ArrowDown: i + 1, Home: 0, End: n - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    to = Math.max(0, Math.min(n - 1, to));
    choose(DENSITY_ORDER[to]);
    buttons.forEach(function (b) { if (b.getAttribute('data-density') === DENSITY_ORDER[to]) b.focus(); });
  });
  mark();

  return { choose: choose };
})();
