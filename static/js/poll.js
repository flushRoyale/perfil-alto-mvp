// Status-page polling (§10.8 "async work behind status pages that poll"): an element with `data-poll` (a same-origin
// URL answering JSON `{ done, next?, message? }`) is polled every `data-interval` ms (default 3000) up to `data-max`
// ms (default 60000). `next` ⇒ the browser goes there; `message` ⇒ shown in the element (role="status"); at the max
// the element shows `data-timeout` ("Puedes cerrar. Te avisaremos por WhatsApp."). Without JS the page has a link.
(function () {
  'use strict';
  var els = document.querySelectorAll('[data-poll]');
  for (var i = 0; i < els.length; i++) {
    (function (el) {
      var url = el.getAttribute('data-poll');
      if (!url || url.charAt(0) !== '/' || url.charAt(1) === '/') return;
      var every = Math.max(1000, parseInt(el.getAttribute('data-interval') || '3000', 10));
      var max = parseInt(el.getAttribute('data-max') || '60000', 10);
      var started = Date.now();
      var tick = function () {
        if (Date.now() - started > max) { el.textContent = el.getAttribute('data-timeout') || 'Puedes cerrar. Te avisaremos por WhatsApp.'; return; }
        fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (j) {
            if (j && j.next && j.next.charAt(0) === '/' && j.next.charAt(1) !== '/') { location.assign(j.next); return; }
            if (j && j.message) el.textContent = j.message;
            if (!j || !j.done) setTimeout(tick, every);
          })
          .catch(function () { setTimeout(tick, every * 2); });
      };
      setTimeout(tick, every);
    })(els[i]);
  }
})();
