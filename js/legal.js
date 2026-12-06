/* Общие действия юридических страниц. Отдельный файл, а не инлайновый
   скрипт: CSP этих страниц — script-src 'self'. */
'use strict';

(() => {
  if (!Page.init()) return;

  Page.registerActions({
    'goto-responsible': () => { location.href = '/pages/responsible.html'; },
    'goto-terms': () => { location.href = '/pages/terms.html'; },
    'goto-privacy': () => { location.href = '/pages/privacy.html'; }
  });
})();
