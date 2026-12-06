/* ══════════════════════════════════════════════════════════════════
   СОГЛАСИЕ НА COOKIE  (ШАГ 22)
   ──────────────────────────────────────────────────────────────────
   Баннер показывается один раз и запоминает решение в localStorage.

   ⚠️ Важное ограничение текущей реализации: сайт использует только
   технически необходимые cookie (сессия и CSRF-токен), а для них
   согласие по GDPR не требуется. Как только появится аналитика или
   реклама, баннер обязан не просто информировать, а РЕАЛЬНО
   блокировать загрузку этих скриптов до нажатия «Принять» —
   сейчас блокировать нечего.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

(() => {
  const KEY = 'fg_cookie_consent';
  const VERSION = '1';

  function stored() {
    try { return localStorage.getItem(KEY); } catch (e) { return null; }
  }

  function save(value) {
    try { localStorage.setItem(KEY, value + ':' + VERSION); } catch (e) { /* приватный режим */ }
  }

  // Уже решено для текущей версии политики — баннер не показываем
  const previous = stored();
  if (previous && previous.endsWith(':' + VERSION)) return;

  document.addEventListener('DOMContentLoaded', () => {
    const bar = document.getElementById('cookieBar');
    if (!bar) return;

    bar.classList.add('show');

    /* Обработчики в виде карты — как в app.js и page.js. Единый вид
       позволяет автопроверке видеть, что каждому data-action в разметке
       соответствует обработчик. */
    const HANDLERS = {
      'cookie-accept': () => decide('accepted'),
      'cookie-reject': () => decide('rejected')
    };

    function decide(value) {
      save(value);
      bar.classList.remove('show');
      if (window.Security) {
        window.Security.log('cookie.consent', { decision: value });
      }
    }

    bar.addEventListener('click', event => {
      const target = event.target.closest('[data-action]');
      if (!target) return;
      const handler = HANDLERS[target.dataset.action];
      if (handler) handler();
    });
  });
})();
