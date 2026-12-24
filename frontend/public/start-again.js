// Runs after main.js on every page that waits for it. Until main.js has run the page is blank and
// nothing in the build can help it, so a main.js that never arrived is asked for again here.
(function () {
  if (window.flockStarted) return;
  // The prerendered pages start main.js from cloudflare/paint-first.js, which asks again itself.
  var first = document.querySelector('script[defer][src*="/static/js/main."]');
  if (!first) return;
  var waits = [1000, 3000, 6000];

  function giveUp() {
    var root = document.getElementById('root');
    // Nothing has started under an opening that came with the file either (OPENINGS in the build).
    if (!root || (root.firstChild && !root.hasAttribute('data-prerendered'))) return;
    var box = document.createElement('div');
    box.setAttribute('role', 'alert');
    box.style.cssText = 'box-sizing:border-box;max-width:30rem;margin:0 auto;padding:48px 20px;font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
    var title = document.createElement('h1');
    title.style.cssText = 'margin:0 0 12px;font-size:24px;line-height:1.2';
    title.textContent = "This page didn't finish loading";
    var again = document.createElement('button');
    again.type = 'button';
    again.style.cssText = 'min-height:48px;padding:10px 20px;border:0;border-radius:12px;background:#2d5a87;color:#fff;font:inherit;font-weight:600;cursor:pointer';
    again.textContent = 'Reload the page';
    again.onclick = function () { window.location.reload(); };
    box.appendChild(title);
    box.appendChild(again);
    root.textContent = '';
    root.appendChild(box);
  }

  function ask(turn) {
    if (turn === waits.length) { giveUp(); return; }
    setTimeout(function () {
      var script = document.createElement('script');
      script.src = first.src;
      script.onload = function () { if (!window.flockStarted) giveUp(); };
      script.onerror = function () { ask(turn + 1); };
      document.head.appendChild(script);
    }, waits[turn]);
  }
  ask(0);
})();
