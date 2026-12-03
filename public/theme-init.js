// Applies the saved theme and modes before the first paint (no flash). Kept tiny and dependency-free.
(function () {
  try {
    var p = JSON.parse(localStorage.getItem('chiquinhatv:prefs:v1') || '{}');
    var root = document.documentElement;
    if (p.theme === 'light' || p.theme === 'dark') root.setAttribute('data-theme', p.theme);
    var q = new URLSearchParams(location.search);
    if (p.kids || q.get('modo') === 'kids') root.classList.add('kids');
    if (p.tvMode || q.get('tv') === '1') root.classList.add('tv');
    if (p.lang === 'en') root.lang = 'en-US';
  } catch (e) {}
})();
