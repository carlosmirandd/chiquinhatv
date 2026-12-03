// Applies the saved theme and modes before the first paint (no flash). Kept tiny and dependency-free.
(function () {
  var root = document.documentElement;
  try {
    var p = JSON.parse(localStorage.getItem('chiquinhatv:prefs:v1') || '{}');
    if (p.theme === 'light' || p.theme === 'dark') root.setAttribute('data-theme', p.theme);
    var q = new URLSearchParams(location.search);
    if (p.kids || q.get('modo') === 'kids') root.classList.add('kids');
    if (p.tvMode || q.get('tv') === '1') root.classList.add('tv');
    if (p.lang === 'en') root.lang = 'en-US';
  } catch (e) {}

  // A chosen theme (data-theme, now or later from Settings) also drives the browser chrome: the PWA title/status bar
  // (theme-color metas, one per system scheme) and the browser-drawn controls (color-scheme). Automatic gives the
  // page's own values back. The metas are above this script in <head>.
  try {
    var colors = document.querySelectorAll('meta[name="theme-color"]');
    var scheme = document.querySelector('meta[name="color-scheme"]');
    // The page's own value of a meta, remembered before it is first changed.
    var own = function (meta) {
      if (!meta.hasAttribute('data-auto')) meta.setAttribute('data-auto', meta.getAttribute('content') || '');
      return meta.getAttribute('data-auto');
    };
    var sync = function () {
      var theme = root.getAttribute('data-theme');
      var forced = theme === 'light' || theme === 'dark' ? theme : null;
      var pick = null;
      var i;
      for (i = 0; i < colors.length; i++) {
        var auto = own(colors[i]);
        if (forced && (colors[i].getAttribute('media') || '').indexOf(forced) !== -1) pick = auto;
      }
      for (i = 0; i < colors.length; i++) colors[i].setAttribute('content', pick || own(colors[i]));
      if (scheme) {
        var autoScheme = own(scheme);
        scheme.setAttribute('content', forced || autoScheme);
      }
    };
    sync();
    if (typeof MutationObserver === 'function') {
      new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    }
  } catch (e) {}
})();
