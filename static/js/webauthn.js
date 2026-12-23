// Passkeys in the browser (§6.1 borrowers "Entrar con huella", §6.2 org users). Forms with class `webauthn-login`
// (navigator.credentials.get) or `webauthn-register` (navigator.credentials.create) carry the server's
// PublicKeyCredential*OptionsJSON in `data-options`. On submit the script runs the ceremony, writes the JSON response
// (base64url fields) into the hidden `credential` input and submits the form. Without WebAuthn the form shows its
// `data-unsupported` message (or a default Spanish one).
(function () {
  'use strict';
  var b64urlToBuf = function (s) {
    var b = atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='));
    var a = new Uint8Array(b.length);
    for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);
    return a.buffer;
  };
  var bufToB64url = function (buf) {
    var a = new Uint8Array(buf); var s = '';
    for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  var say = function (form, text) {
    var p = form.querySelector('.webauthn-status');
    if (!p) { p = document.createElement('p'); p.className = 'webauthn-status error'; p.setAttribute('role', 'alert'); form.appendChild(p); }
    p.textContent = text;
  };
  var creation = function (o) {
    var x = Object.assign({}, o, { challenge: b64urlToBuf(o.challenge), user: Object.assign({}, o.user, { id: b64urlToBuf(o.user.id) }) });
    if (o.excludeCredentials) x.excludeCredentials = o.excludeCredentials.map(function (c) { return Object.assign({}, c, { id: b64urlToBuf(c.id) }); });
    return { publicKey: x };
  };
  var request = function (o) {
    var x = Object.assign({}, o, { challenge: b64urlToBuf(o.challenge) });
    if (o.allowCredentials) x.allowCredentials = o.allowCredentials.map(function (c) { return Object.assign({}, c, { id: b64urlToBuf(c.id) }); });
    return { publicKey: x };
  };
  var toJSON = function (cred) {
    var r = cred.response; var out = { id: cred.id, rawId: bufToB64url(cred.rawId), type: cred.type, clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {}, response: {} };
    if (cred.authenticatorAttachment) out.authenticatorAttachment = cred.authenticatorAttachment;
    out.response.clientDataJSON = bufToB64url(r.clientDataJSON);
    if (r.attestationObject) {
      out.response.attestationObject = bufToB64url(r.attestationObject);
      if (r.getTransports) out.response.transports = r.getTransports();
    } else {
      out.response.authenticatorData = bufToB64url(r.authenticatorData);
      out.response.signature = bufToB64url(r.signature);
      if (r.userHandle) out.response.userHandle = bufToB64url(r.userHandle);
    }
    return JSON.stringify(out);
  };
  var wire = function (form, register) {
    form.addEventListener('submit', function (ev) {
      var field = form.querySelector('input[name="credential"]');
      if (!field || field.value) return;                       // already filled: let it submit
      ev.preventDefault();
      if (!window.PublicKeyCredential || !navigator.credentials) { say(form, form.getAttribute('data-unsupported') || 'Este navegador no puede usar llaves de acceso.'); return; }
      var opts;
      try { opts = JSON.parse(form.getAttribute('data-options') || '{}'); } catch (e) { say(form, 'Recarga la página e inténtalo de nuevo.'); return; }
      var p = register ? navigator.credentials.create(creation(opts)) : navigator.credentials.get(request(opts));
      p.then(function (cred) {
        if (!cred) throw new Error('none');
        field.value = toJSON(cred);
        form.submit();
      }).catch(function () { say(form, form.getAttribute('data-cancelled') || 'No se completó. Inténtalo de nuevo.'); });
    });
  };
  var forms = document.querySelectorAll('form.webauthn-login, form.webauthn-register');
  for (var i = 0; i < forms.length; i++) wire(forms[i], forms[i].classList.contains('webauthn-register'));
})();
