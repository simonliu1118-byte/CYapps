// Applies the saved appearance (系統／淺色／深色) before the first paint, so the page never flashes the wrong theme.
// Plain blocking <script> in <head>. The switch itself, which writes this cookie, is the shared CYID <cy-theme-switch>.
(function applyStoredTheme() {
  try {
    var match = /(?:^|; )cyprice-ui-theme=(light|dark)(?:;|$)/.exec(document.cookie);
    if (match) document.documentElement.setAttribute('data-cy-theme', match[1]);
  } catch (error) { /* Cookies may be disabled; the system theme applies. */ }
})();
