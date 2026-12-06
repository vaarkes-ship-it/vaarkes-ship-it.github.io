/* ══════════════════════════════════════════════════════════════════
   ТЕСТЫ FAQ И ВИДЖЕТА ПОДДЕРЖКИ (jsdom)
   ──────────────────────────────────────────────────────────────────
   pages/faq.html — разделы, поиск с дебаунсом, аккордеон, контакты
   из мета-тегов. js/support.js — меню, внешние ссылки, отправка
   статистики и устойчивость к мусору в мета-тегах.

   Запуск:  node scripts/test-support.cjs
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const path = require('path');
let JSDOM, VirtualConsole;
try {
  ({ JSDOM, VirtualConsole } = require('jsdom'));
} catch (err) {
  console.log('');
  console.log('  jsdom не установлен — тесты поддержки пропущены.');
  console.log('');
  process.exit(0);
}

const ROOT = path.join(__dirname, '..');
let pass = 0, fail = 0;
const ck = (n, a, e) => {
  if (a === e) pass++;
  else { fail++; console.log('  ✗ ' + n + ' → ' + JSON.stringify(a) + ' (ждали ' + JSON.stringify(e) + ')'); }
};
const wait = ms => new Promise(r => setTimeout(r, ms));

/* Клик, который видят и обработчик кнопки, и слушатель на document */
function click(node) {
  node.dispatchEvent(new node.ownerDocument.defaultView.MouseEvent('click', {
    bubbles: true, cancelable: true
  }));
}

/* ── Загрузка страницы FAQ ── */
function bootFaq() {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => { if (!/Could not load script/.test(e.message)) errors.push(e.message); });

  const html = fs.readFileSync(path.join(ROOT, 'pages/faq.html'), 'utf8');
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    url: 'https://flixgame.example/pages/faq.html',
    virtualConsole: vc, pretendToBeVisual: true
  });
  const { window } = dom;
  window.scrollTo = () => {};
  window.Element.prototype.scrollIntoView = function () {};

  const calls = [];
  window.fetch = (url, opts) => {
    calls.push({ url: String(url), method: (opts && opts.method) || 'GET' });
    if (String(url).includes('/api/csrf-token')) {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ csrfToken: 'TOK' }) });
    }
    return Promise.reject(new Error('offline'));
  };

  for (const f of ['js/security.js', 'js/page.js', 'js/faq.js']) {
    try { window.eval(fs.readFileSync(path.join(ROOT, f), 'utf8')); }
    catch (e) { errors.push(f + ': ' + e.message); }
  }
  return { dom, window, document: window.document, errors, html, calls };
}

/* ── Загрузка виджета на пустой странице с заданными мета-тегами ──
   Индексную страницу целиком тянуть незачем: виджет самодостаточен,
   а так видно, что он делает именно из мета-тегов. */
async function bootWidget(metaTags) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(e.message));

  const head = (metaTags || []).map(m =>
    '<meta name="' + m[0] + '" content="' + m[1] + '">').join('');
  const dom = new JSDOM(
    '<!doctype html><html><head>' + head + '</head><body></body></html>',
    { runScripts: 'dangerously', url: 'https://flixgame.example/', virtualConsole: vc }
  );
  const { window } = dom;

  const posts = [];
  window.Security = {
    secureFetch: (url, opts) => {
      posts.push({ url: String(url), method: opts.method, body: opts.body });
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
    },
    log: () => {}
  };

  try { window.eval(fs.readFileSync(path.join(ROOT, 'js/support.js'), 'utf8')); }
  catch (e) { errors.push('support.js: ' + e.message); }

  // Виджет строится по DOMContentLoaded — даём событию произойти
  await new Promise(r => setTimeout(r, 30));

  return { dom, window, document: window.document, errors, posts };
}

(async () => {
  /* ══════════ FAQ ══════════ */
  console.log('── FAQ: разметка и разделы ──');
  const faq = bootFaq();
  const d = faq.document;
  await wait(120);

  ck('без ошибок исполнения', faq.errors.length, 0);
  ck('разделы отрисованы', d.querySelectorAll('#faqBody .p-section').length > 0, true);
  ck('вопросы отрисованы', d.querySelectorAll('.faq-item').length > 0, true);

  const totalItems = d.querySelectorAll('.faq-item').length;
  const countText = d.getElementById('faqCount').textContent;
  ck('счётчик показывает общее число',
    countText.indexOf('Всего вопросов: ' + totalItems) >= 0, true);
  ck('вопросов достаточно для раздела помощи', totalItems >= 12, true);

  ck('все ответы свёрнуты', d.querySelectorAll('.faq-item.open').length, 0);
  ck('aria-expanded=false у свёрнутого',
    d.querySelector('.faq-q').getAttribute('aria-expanded'), 'false');

  console.log('── FAQ: аккордеон ──');
  const firstQ = d.querySelector('.faq-q');
  const firstText = firstQ.querySelector('.faq-q-text').textContent;
  click(firstQ);
  await wait(40);
  ck('ответ раскрылся', d.querySelectorAll('.faq-item.open').length, 1);
  ck('раскрыт именно нажатый',
    d.querySelector('.faq-item.open .faq-q-text').textContent, firstText);
  ck('aria-expanded=true у раскрытого',
    d.querySelector('.faq-item.open .faq-q').getAttribute('aria-expanded'), 'true');
  ck('текст ответа непустой',
    d.querySelector('.faq-item.open .faq-a').textContent.length > 10, true);

  // Второй вопрос закрывает первый: открыт всегда ровно один
  const questions = [...d.querySelectorAll('.faq-q')];
  const otherQ = questions.find(q =>
    q.querySelector('.faq-q-text').textContent !== firstText);
  click(otherQ);
  await wait(40);
  ck('открыт по-прежнему один', d.querySelectorAll('.faq-item.open').length, 1);
  ck('открыт второй, не первый',
    d.querySelector('.faq-item.open .faq-q-text').textContent !== firstText, true);

  // Повторный клик по открытому — сворачивает
  click(d.querySelector('.faq-item.open .faq-q'));
  await wait(40);
  ck('повторный клик свернул', d.querySelectorAll('.faq-item.open').length, 0);

  console.log('── FAQ: поиск ──');
  const search = d.getElementById('faqSearch');
  const setSearch = value => {
    search.value = value;
    search.dispatchEvent(new faq.window.Event('input', { bubbles: true }));
  };

  setSearch('вывод');
  await wait(60);
  ck('до дебаунса список не перерисован',
    d.querySelectorAll('.faq-item').length, totalItems);
  await wait(220);
  const found = d.querySelectorAll('.faq-item').length;
  ck('поиск сузил список', found > 0 && found < totalItems, true);
  ck('счётчик показывает найденное',
    d.getElementById('faqCount').textContent.indexOf('Найдено вопросов: ' + found) >= 0, true);

  setSearch('щщщщщ');
  await wait(220);
  ck('пустой результат: вопросов нет', d.querySelectorAll('.faq-item').length, 0);
  ck('пустой результат: показано состояние',
    d.querySelector('#faqBody .p-state') !== null, true);
  ck('пустой результат: предложена поддержка',
    d.getElementById('faqBody').textContent.indexOf('поддержку') >= 0, true);

  setSearch('');
  await wait(220);
  ck('сброс поиска вернул все вопросы',
    d.querySelectorAll('.faq-item').length, totalItems);

  console.log('── FAQ: контакты и правила ──');
  const tg = d.getElementById('faqTelegram');
  const em = d.getElementById('faqEmail');
  ck('Telegram ведёт на t.me', tg.href.indexOf('https://t.me/') === 0, true);
  ck('Telegram открывается в новой вкладке', tg.getAttribute('target'), '_blank');
  ck('Telegram с noopener', tg.getAttribute('rel').indexOf('noopener') >= 0, true);
  ck('Email — mailto', em.href.indexOf('mailto:') === 0, true);

  ck('нет inline onclick', d.querySelectorAll('[onclick]').length, 0);
  const inlineScripts = [...d.querySelectorAll('script')].filter(s => !s.src && s.textContent.trim());
  ck('нет инлайновых script', inlineScripts.length, 0);
  const faqCsp = (faq.html.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/) || ['', ''])[1];
  ck('CSP на странице есть', faqCsp.length > 0, true);
  ck('в CSP нет unsafe-inline', faqCsp.includes('unsafe-inline'), false);
  faq.dom.window.close();

  /* ══════════ ВИДЖЕТ ══════════ */
  console.log('── Виджет: сборка ──');
  const w = await bootWidget([
    ['support-telegram', '@FlixGameHelp'],
    ['support-email', 'help@flixgame.com']
  ]);
  const wd = w.document;

  ck('без ошибок исполнения', w.errors.length, 0);
  ck('виджет добавлен в body', wd.getElementById('supRoot') !== null, true);
  ck('кнопка есть', wd.getElementById('supBtn') !== null, true);
  ck('меню есть', wd.getElementById('supMenu') !== null, true);
  ck('три варианта связи', wd.querySelectorAll('.sup-item').length, 3);
  ck('меню свёрнуто', wd.getElementById('supMenu').classList.contains('open'), false);
  ck('aria-expanded=false',
    wd.getElementById('supBtn').getAttribute('aria-expanded'), 'false');
  ck('кнопка связана с меню',
    wd.getElementById('supBtn').getAttribute('aria-controls'), 'supMenu');
  ck('у меню роль menu', wd.getElementById('supMenu').getAttribute('role'), 'menu');

  const items = [...wd.querySelectorAll('.sup-item')];
  const byLabel = t => items.find(i => i.querySelector('.sup-item-label').textContent === t);
  ck('Telegram из мета-тега',
    byLabel('Telegram').getAttribute('href'), 'https://t.me/FlixGameHelp');
  ck('Telegram в новой вкладке', byLabel('Telegram').getAttribute('target'), '_blank');
  ck('Telegram с noopener',
    byLabel('Telegram').getAttribute('rel').indexOf('noopener') >= 0, true);
  ck('Email из мета-тега',
    byLabel('Email').getAttribute('href'), 'mailto:help@flixgame.com');
  ck('Email без target', byLabel('Email').getAttribute('target'), null);
  ck('FAQ ведёт на страницу',
    byLabel('Частые вопросы').getAttribute('href'), '/pages/faq.html');

  console.log('── Виджет: открытие и закрытие ──');
  click(wd.getElementById('supBtn'));
  ck('меню открылось', wd.getElementById('supMenu').classList.contains('open'), true);
  ck('aria-expanded=true',
    wd.getElementById('supBtn').getAttribute('aria-expanded'), 'true');

  click(wd.getElementById('supBtn'));
  ck('повторный клик закрыл', wd.getElementById('supMenu').classList.contains('open'), false);

  click(wd.getElementById('supBtn'));
  wd.dispatchEvent(new w.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  ck('Escape закрывает', wd.getElementById('supMenu').classList.contains('open'), false);

  click(wd.getElementById('supBtn'));
  click(wd.body);
  ck('клик мимо закрывает', wd.getElementById('supMenu').classList.contains('open'), false);

  console.log('── Виджет: статистика обращений ──');
  click(wd.getElementById('supBtn'));
  click(byLabel('Telegram'));
  await wait(20);
  ck('отправлено одно событие', w.posts.length, 1);
  ck('адрес /api/log/support', w.posts[0].url, '/api/log/support');
  ck('метод POST', w.posts[0].method, 'POST');
  ck('в теле только тип', w.posts[0].body, JSON.stringify({ type: 'telegram' }));
  ck('меню закрылось после выбора',
    wd.getElementById('supMenu').classList.contains('open'), false);

  click(wd.getElementById('supBtn'));
  click(byLabel('Частые вопросы'));
  await wait(20);
  ck('второе событие записано', w.posts.length, 2);
  ck('тип faq', JSON.parse(w.posts[1].body).type, 'faq');
  w.dom.window.close();

  console.log('── Виджет: мусор в мета-тегах ──');
  const bad = await bootWidget([
    ['support-telegram', 'https://evil.example/steal'],
    ['support-email', 'javascript:alert(1)']
  ]);
  const bd = bad.document;
  const badItems = [...bd.querySelectorAll('.sup-item')];
  const badBy = t => badItems.find(i => i.querySelector('.sup-item-label').textContent === t);
  ck('чужая ссылка не подставлена',
    badBy('Telegram').getAttribute('href'), 'https://t.me/FlixGameSupport');
  ck('javascript: в почте отброшен',
    badBy('Email').getAttribute('href'), 'mailto:support@flixgame.com');
  bad.dom.window.close();

  const noMeta = await bootWidget([]);
  ck('без мета-тегов виджет всё равно собран',
    noMeta.document.getElementById('supRoot') !== null, true);
  ck('без мета-тегов запасной Telegram',
    noMeta.document.querySelector('.sup-item').getAttribute('href'),
    'https://t.me/FlixGameSupport');
  noMeta.dom.window.close();

  console.log('');
  console.log('═'.repeat(58));
  console.log('Пройдено: ' + pass + '   Провалено: ' + fail);
  console.log('═'.repeat(58));
  process.exit(fail ? 1 : 0);
})();
