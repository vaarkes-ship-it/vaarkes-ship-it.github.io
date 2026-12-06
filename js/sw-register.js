/* Регистрация service worker. Отдельный файл, а не инлайновый <script>:
   CSP проекта — script-src 'self', без unsafe-inline. */
'use strict';

(() => {
  if (!('serviceWorker' in navigator)) return;

  /* Service worker работает только по HTTPS или на localhost.
     На file:// и http:// регистрация упадёт с ошибкой в консоли —
     проверяем заранее, чтобы не шуметь. */
  const host = location.hostname;
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (location.protocol !== 'https:' && !isLocal) return;

  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' })
      .then(registration => {
        // Следим за появлением новой версии
        registration.addEventListener('updatefound', () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              // Новая версия готова и есть контролирующий worker —
              // значит, это обновление, а не первая установка.
              if (window.Security) {
                window.Security.log('sw.update_available', {});
              }
            }
          });
        });
      })
      .catch(err => {
        console.warn('[sw] регистрация не удалась:', err.message);
      });
  });
})();
