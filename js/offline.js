/* Логика офлайн-страницы. Вынесена в файл, а не в инлайновый <script>:
   CSP страницы — script-src 'self', без unsafe-inline. */
'use strict';

(() => {
  const retry = document.getElementById('retryBtn');
  const hint = document.getElementById('statusHint');

  function setHint(text) {
    if (hint) hint.textContent = text;
  }

  function goBack() {
    // Пробуем вернуться на главную; если сети всё ещё нет,
    // service worker снова отдаст эту же страницу.
    location.replace('/');
  }

  if (retry) retry.addEventListener('click', goBack);

  // Браузер сам сообщит, когда сеть вернётся — опрашивать не нужно
  window.addEventListener('online', () => {
    setHint('Соединение восстановлено, открываем сайт…');
    goBack();
  });

  window.addEventListener('offline', () => setHint('Соединение потеряно.'));

  setHint(navigator.onLine
    ? 'Соединение есть, но сервер не отвечает.'
    : 'Ожидаем подключение…');
})();
