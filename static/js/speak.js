// "🔊 Escuchar" (§10.12): buttons `button.speak[data-speak]` read their text with speechSynthesis (voice preference
// es-BO › es-419 › es-US › es-MX › es-ES › any es-*, rate 0.9) or play `data-audio` (a module's pre-recorded .opus).
// Without either the button stays hidden. Playing sets the hidden input named by `data-field` to "1" (comprehension
// evidence `confirmation.ui.audio_played`, §10.12); which language was played is never recorded with the person.
(function () {
  'use strict';
  var PREF = ['es-BO', 'es-419', 'es-US', 'es-MX', 'es-ES'];
  var synth = window.speechSynthesis;
  var pickVoice = function () {
    if (!synth) return null;
    var voices = synth.getVoices() || [];
    for (var i = 0; i < PREF.length; i++) for (var j = 0; j < voices.length; j++) if (voices[j].lang === PREF[i]) return voices[j];
    for (var k = 0; k < voices.length; k++) if (/^es(-|_|$)/i.test(voices[k].lang)) return voices[k];
    return null;
  };
  var mark = function (btn) {
    var name = btn.getAttribute('data-field');
    if (!name || !btn.form) return;
    var f = btn.form.querySelector('input[name="' + name + '"]');
    if (f) f.value = '1';
  };
  var setup = function () {
    var voice = pickVoice();
    var buttons = document.querySelectorAll('button.speak');
    for (var i = 0; i < buttons.length; i++) {
      (function (btn) {
        var audio = btn.getAttribute('data-audio');
        if (!voice && !audio) { btn.hidden = true; return; }
        btn.hidden = false;
        if (btn.getAttribute('data-wired')) return;
        btn.setAttribute('data-wired', '1');
        btn.addEventListener('click', function () {
          mark(btn);
          if (voice) {
            synth.cancel();
            var u = new SpeechSynthesisUtterance(btn.getAttribute('data-speak') || '');
            u.voice = voice; u.lang = voice.lang; u.rate = 0.9;
            synth.speak(u);
          } else if (audio) {
            new Audio(audio).play().catch(function () { btn.hidden = true; });
          }
        });
      })(buttons[i]);
    }
    var jsOnly = document.querySelectorAll('.js-only:not(.speak)');
    for (var j = 0; j < jsOnly.length; j++) jsOnly[j].hidden = false;
  };
  setup();
  if (synth && 'onvoiceschanged' in synth) synth.addEventListener('voiceschanged', setup);
})();
