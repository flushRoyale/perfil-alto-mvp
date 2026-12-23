// Resumable uploads (§10.8). Enhances `form.upload` (which works without JS: multipart POST to /s/subidas/directa
// with `proposito`, `next` and `archivo`): POST /s/subidas {purpose,size,type} → PATCH /s/subidas/:id chunks of 128 KB
// with `Upload-Offset` (409 ⇒ resume at the server offset) → POST /s/subidas/:id/completar → go to `next?subida=<id>`.
// Retries with backoff 1 s → 30 s, waits for `online`, survives a reload (the session id is kept per file in
// sessionStorage and the offset is read back with GET /s/subidas/:id). The CSRF token travels as X-CSRF-Token.
(function () {
  'use strict';
  var forms = document.querySelectorAll('form.upload');
  if (!forms.length || !window.fetch || !window.File || !window.Blob) return;
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var online = function () {
    if (navigator.onLine !== false) return Promise.resolve();
    return new Promise(function (r) { window.addEventListener('online', function h() { window.removeEventListener('online', h); r(); }); });
  };
  var keyOf = function (purpose, f) { return 'pa-upload:' + purpose + ':' + f.name + ':' + f.size + ':' + f.lastModified; };
  var store = { get: function (k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { sessionStorage.setItem(k, v); } catch (e) { /* private mode */ } },
    del: function (k) { try { sessionStorage.removeItem(k); } catch (e) { /* ignore */ } } };

  var wire = function (form) {
    var input = form.querySelector('input[type="file"]');
    var status = form.querySelector('.upload-status');
    var bar = form.querySelector('progress');
    var csrf = (form.querySelector('input[name="_csrf"]') || {}).value || '';
    var purpose = form.getAttribute('data-purpose') || (form.querySelector('input[name="proposito"]') || {}).value;
    var next = form.getAttribute('data-next') || (form.querySelector('input[name="next"]') || {}).value || '/s/inicio';
    var show = function (t, pct) {
      if (status) status.textContent = t;
      if (bar && typeof pct === 'number') { bar.hidden = false; bar.max = 100; bar.value = pct; }
    };
    var call = function (method, url, body, headers) {
      var h = { 'X-CSRF-Token': csrf, Accept: 'application/json' };
      for (var k in headers || {}) h[k] = headers[k];
      return fetch(url, { method: method, body: body, headers: h, credentials: 'same-origin', cache: 'no-store' });
    };
    var withRetry = function (fn) {
      var delay = 1000;
      var attempt = function () {
        return online().then(fn).catch(function (e) {
          if (e && e.fatal) throw e;
          show('Sin señal. Seguiremos cuando vuelva.');
          return sleep(delay).then(function () { delay = Math.min(delay * 2, 30000); return attempt(); });
        });
      };
      return attempt();
    };
    var fatal = function (msg) { var e = new Error(msg); e.fatal = true; return e; };

    form.addEventListener('submit', function (ev) {
      var file = input && input.files && input.files[0];
      if (!file || !purpose) return;                           // let the no-JS path report the error
      ev.preventDefault();
      var key = keyOf(purpose, file);
      var id = store.get(key);
      var chunk = 131072;
      var start = id
        ? withRetry(function () { return call('GET', '/s/subidas/' + id).then(function (r) { if (r.status === 404 || r.status === 410) { id = null; return 0; } if (!r.ok) throw new Error(); return parseInt(r.headers.get('Upload-Offset') || '0', 10); }); })
        : Promise.resolve(0);
      start.then(function (offset) {
        if (id) return offset;
        return withRetry(function () {
          return call('POST', '/s/subidas', JSON.stringify({ purpose: purpose, size: file.size, type: file.type }), { 'Content-Type': 'application/json' })
            .then(function (r) {
              if (r.status === 400 || r.status === 413 || r.status === 422 || r.status === 429) throw fatal('No pudimos aceptar este archivo. Revisa el tipo y el tamaño.');
              if (!r.ok) throw new Error();
              return r.json();
            }).then(function (j) { id = j.id; chunk = j.chunkSize || chunk; store.set(key, id); return j.offset || 0; });
        });
      }).then(function loop(offset) {
        show('Subiendo… ' + Math.floor((offset / file.size) * 100) + ' %', Math.floor((offset / file.size) * 100));
        if (offset >= file.size) return offset;
        var part = file.slice(offset, Math.min(file.size, offset + chunk));
        return withRetry(function () {
          return call('PATCH', '/s/subidas/' + id, part, { 'Upload-Offset': String(offset), 'Content-Type': 'application/offset+octet-stream' })
            .then(function (r) {
              if (r.status === 204 || r.status === 409) return parseInt(r.headers.get('Upload-Offset') || String(offset), 10);
              if (r.status === 410 || r.status === 404) throw fatal('La subida venció. Elige el archivo otra vez.');
              throw new Error();
            });
        }).then(loop);
      }).then(function () {
        show('Revisando el archivo…', 100);
        return withRetry(function () {
          return call('POST', '/s/subidas/' + id + '/completar').then(function (r) {
            if (r.status === 422 || r.status === 400) throw fatal('El archivo no es válido. Sube un PDF, JPG o PNG.');
            if (!r.ok) throw new Error();
            return r.json();
          });
        });
      }).then(function (j) {
        store.del(key);
        location.assign(next + (next.indexOf('?') < 0 ? '?' : '&') + 'subida=' + encodeURIComponent(j.id));
      }).catch(function (e) {
        store.del(key);
        show(e && e.fatal ? e.message : 'No pudimos subir el archivo. Inténtalo de nuevo.');
      });
    });
  };
  for (var i = 0; i < forms.length; i++) wire(forms[i]);
})();
