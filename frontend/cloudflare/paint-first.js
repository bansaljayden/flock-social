// The prerendered marketing pages' only script.
(function () {
  var me = document.currentScript;
  if (!me) return;
  var main = me.getAttribute('data-main');
  var chunks = (me.getAttribute('data-chunks') || '').split(' ');
  var started = false;

  function start() {
    if (started) return;
    started = true;
    // The chunks as preloads, so they come down beside main.js instead of
    // waiting for it to run and ask.
    for (var i = 0; i < chunks.length; i++) {
      if (!chunks[i]) continue;
      var hint = document.createElement('link');
      hint.setAttribute('rel', 'preload');
      hint.setAttribute('as', 'script');
      hint.setAttribute('href', chunks[i]);
      document.head.appendChild(hint);
    }
    addMain(0);
  }

  // Asked for again when it does not arrive, or the page's buttons would never work.
  function addMain(turn) {
    var app = document.createElement('script');
    app.src = main;
    app.onerror = function () {
      if (turn < 3) setTimeout(function () { addMain(turn + 1); }, [1000, 3000, 6000][turn]);
    };
    document.head.appendChild(app);
  }

  var types = window.PerformanceObserver && window.PerformanceObserver.supportedEntryTypes;
  if (!types || types.indexOf('paint') === -1) {
    start();
    return;
  }
  new window.PerformanceObserver(function (list, observer) {
    if (list.getEntriesByName('first-contentful-paint').length) {
      observer.disconnect();
      start();
    }
  }).observe({ type: 'paint', buffered: true });
  window.addEventListener('load', function () { setTimeout(start, 1000); });
})();
