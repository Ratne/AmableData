/* Mockup statico: nessuna chiamata di rete, nessun dato reale. */
(function () {
  'use strict';

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  /* Tema chiaro/scuro */
  var temaBtn = $('#tema');
  if (temaBtn) temaBtn.addEventListener('click', function () {
    document.documentElement.classList.toggle('dark');
  });

  /* Cambio schermata */
  function mostra(nome) {
    $('#screen-lista').hidden = nome !== 'lista';
    $('#screen-dettaglio').hidden = nome !== 'dettaglio';
    var sel = $('#nav-mobile');
    if (sel) sel.value = nome;
    window.scrollTo(0, 0);
  }
  $$('[data-goto]').forEach(function (el) {
    var vai = function () { mostra(el.getAttribute('data-goto')); };
    el.addEventListener('click', vai);
    el.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); vai(); } });
  });
  $$('[data-back]').forEach(function (el) {
    el.addEventListener('click', function () { mostra('lista'); });
  });
  var navMobile = $('#nav-mobile');
  if (navMobile) navMobile.addEventListener('change', function () { mostra(this.value); });

  /* Tab del dettaglio */
  var tabs = $$('[role=tab]');
  tabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      tabs.forEach(function (t) { t.setAttribute('aria-pressed', String(t === tab)); });
      $$('[data-pane]').forEach(function (p) {
        p.hidden = p.getAttribute('data-pane') !== tab.getAttribute('data-tab');
      });
    });
  });

  /* Toast */
  var notice = $('#notice');
  var timer = null;
  function toast(msg) {
    notice.textContent = msg;
    clearTimeout(timer);
    timer = setTimeout(function () { notice.textContent = ''; }, 2200);
  }
  $$('[data-toast]').forEach(function (el) {
    el.addEventListener('click', function () { toast(el.getAttribute('data-toast')); });
  });

  /* Selettore tema del player (swatch) */
  $$('.swatch').forEach(function (sw) {
    sw.addEventListener('click', function () {
      $$('.swatch').forEach(function (s) { s.setAttribute('aria-pressed', 'false'); });
      sw.setAttribute('aria-pressed', 'true');
      toast('Tema del player: ' + (sw.getAttribute('aria-label') || ''));
    });
  });

  /* Pulsanti decorativi senza azione */
  $$('button').forEach(function (b) {
    if (b.disabled || b.hasAttribute('data-toast') || b.hasAttribute('data-goto') ||
        b.hasAttribute('data-back') || b.id === 'tema' ||
        b.getAttribute('role') === 'tab' || b.classList.contains('swatch')) return;
    b.addEventListener('click', function (e) {
      e.preventDefault();
      toast('Solo mockup: nel CRM questa azione sarà attiva.');
    });
  });
})();
