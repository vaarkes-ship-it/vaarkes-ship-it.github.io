/* ══════════════════════════════════════════════════════════════════
   ТЕСТ СТРАНИЦЫ В БРАУЗЕРНОМ ОКРУЖЕНИИ (jsdom)
   Реально исполняет security.js и app.js на настоящем index.html:
   рендер, поиск, XSS-инъекции, валидация форм, капча, лимиты.
   Запуск:  node scripts/test-page.cjs   (нужен devDependency jsdom)
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const path = require('path');
let JSDOM, VirtualConsole;
try {
  ({ JSDOM, VirtualConsole } = require('jsdom'));
} catch (err) {
  console.log('');
  console.log('  jsdom не установлен — тест страницы пропущен.');
  console.log('  Установите:  npm install --save-dev jsdom');
  console.log('');
  process.exit(0);
}

const ROOT = path.join(__dirname, '..');

let passed = 0, failed = 0;
const fails = [];
function check(name, actual, expected) {
  if (actual === expected) passed++;
  else { failed++; fails.push(`  ✗ ${name}\n      ожидалось: ${JSON.stringify(expected)}\n      получено:  ${JSON.stringify(actual)}`); }
}
const group = t => console.log('\n' + t);

const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', e => errors.push(e.message));
vc.on('error', (...a) => errors.push(a.join(' ')));

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

const dom = new JSDOM(html, {
  runScripts: 'dangerously',
  resources: undefined,
  url: 'https://flixgame.example/',
  virtualConsole: vc,
  pretendToBeVisual: true
});

const { window } = dom;
const { document } = window;

// jsdom не реализует эти API — подставляем минимальные заглушки
window.IntersectionObserver = class {
  constructor(cb) { this.cb = cb; }
  observe() {} unobserve() {} disconnect() {}
};
window.scrollTo = () => {};
Object.defineProperty(window, 'scrollY', { value: 0, writable: true });
window.fetch = () => Promise.reject(new Error('offline'));
window.navigator.sendBeacon = () => true;
if (!window.crypto.getRandomValues) {
  window.crypto.getRandomValues = buf => require('crypto').webcrypto.getRandomValues(buf);
}
window.Element.prototype.scrollIntoView = function () {};

// Исполняем скрипты вручную в контексте окна
for (const file of ['js/security.js', 'js/demo-game.js', 'js/app.js']) {
  const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
  try {
    window.eval(code);
  } catch (err) {
    errors.push(`${file}: ${err.message}`);
  }
}

const $ = id => document.getElementById(id);
const click = node => {
  const ev = new window.MouseEvent('click', { bubbles: true, cancelable: true });
  node.dispatchEvent(ev);
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {

/* ══════════ 1. Загрузка без ошибок ══════════ */
group('1. Исполнение скриптов');
check('нет ошибок при загрузке', errors.length ? errors.join(' | ') : 'нет', 'нет');
check('Security определён', typeof window.Security, 'object');

/* ══════════ 2. Рендер ══════════ */
group('2. Рендер контента');
check('игры отрисованы', $('gamesGrid').children.length, 16);
check('краш-игры отрисованы', $('crashGrid').children.length, 4);
check('live отрисованы', $('liveGrid').children.length, 4);
check('тикер отрисован', $('tickerTrack').children.length, 24);
check('частицы созданы', $('particles').children.length, 16);

const firstCard = $('gamesGrid').children[0];
check('у карточки есть data-action', firstCard.getAttribute('data-action'), 'play');
check('имя игры в data-game', firstCard.getAttribute('data-game'), 'Starburst');
check('градиент применён', firstCard.querySelector('.g-thumb').style.background.length > 0, true);

// Апостроф в названии — то, что ломало старый onclick="openGame('Gonzo's Quest')"
const gonzo = [...$('gamesGrid').children].find(c => c.getAttribute('data-game') === "Gonzo's Quest");
check('игра с апострофом отрисована', !!gonzo, true);
check('апостроф не сломал разметку', gonzo.querySelector('.g-name').textContent, "Gonzo's Quest");

/* ══════════ 3. Никакого HTML из данных ══════════ */
group('3. XSS: данные не становятся разметкой');
// Внедряем игру с payload прямо в источник данных и перерисовываем через поиск
const search = $('searchInput');

async function typeSearch(value) {
  search.value = value;
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(300);   // дебаунс поиска — 220 мс
}

await typeSearch('<img src=x onerror=alert(1)>');
check('XSS-запрос помечен ошибкой', $('searchErr').classList.contains('show'), true);
check('в DOM не появился <img>', document.querySelectorAll('#gamesGrid img').length, 0);
check('поле помечено невалидным', search.classList.contains('invalid'), true);

await typeSearch("' UNION SELECT * FROM users--");
check('SQL-запрос отклонён', $('searchErr').classList.contains('show'), true);

await typeSearch('Sweet');
check('нормальный поиск работает', $('gamesGrid').children.length, 1);
check('ошибка снята', $('searchErr').classList.contains('show'), false);

await typeSearch('Bonanza');
check('поиск по подстроке', $('gamesGrid').children.length, 2);

await typeSearch('');
check('пустой поиск возвращает все', $('gamesGrid').children.length, 16);

/* ══════════ 4. Фильтры ══════════ */
group('4. Фильтрация');
const tabs = [...document.querySelectorAll('.tab')];
click(tabs.find(t => t.getAttribute('data-cat') === 'exclusive'));
check('эксклюзив: 3 игры', $('gamesGrid').children.length, 3);
check('таб активен', tabs.find(t => t.getAttribute('data-cat') === 'exclusive').classList.contains('active'), true);
click(tabs[0]);
check('все игры вернулись', $('gamesGrid').children.length, 16);

/* ══════════ 5. Модалка регистрации ══════════ */
group('5. Модалка регистрации');
click(document.querySelector('.btn-rg'));
check('оверлей открыт', $('mOverlay').classList.contains('open'), true);
check('есть поле email', !!$('regEmail'), true);
check('есть поле телефона', !!$('regPhone'), true);
check('есть поле пароля', !!$('regPassword'), true);
check('есть капча', !!$('captchaInput'), true);
check('есть honeypot', !!$('hp_website'), true);
check('honeypot скрыт классом', $('hp_website').closest('.hp-field') !== null, true);
check('вопрос капчи сгенерирован', /\d+ [+−] \d+ = \?/.test($('captchaQ').textContent), true);
/* Страховка от регрессии: поле капчи однажды осталось с текстом-заглушкой,
   и решить пример было невозможно — регистрация не проходила вообще. */
check('капча сгенерирована, а не заглушка',
  $('captchaQ').textContent.indexOf('агрузка') >= 0, false);

/* ══════════ 6. Валидация формы ══════════ */
group('6. Валидация формы регистрации');
// Пустая форма
click($('regSubmit'));
check('email: ошибка показана', $('regEmailErr').classList.contains('show'), true);
check('телефон: ошибка показана', $('regPhoneErr').classList.contains('show'), true);
check('пароль: ошибка показана', $('regPasswordErr').classList.contains('show'), true);
check('модалка не закрылась', $('mOverlay').classList.contains('open'), true);

// Невалидный email
$('regEmail').value = 'не-почта';
$('regEmail').dispatchEvent(new window.Event('blur', { bubbles: true }));
check('невалидный email помечен', $('regEmail').classList.contains('invalid'), true);

// Валидный email
$('regEmail').value = 'player@example.com';
$('regEmail').dispatchEvent(new window.Event('blur', { bubbles: true }));
check('валидный email помечен', $('regEmail').classList.contains('valid'), true);
check('ошибка email снята', $('regEmailErr').classList.contains('show'), false);

// Телефон
$('regPhone').value = '+7 900 123-45-67';
$('regPhone').dispatchEvent(new window.Event('blur', { bubbles: true }));
check('валидный телефон помечен', $('regPhone').classList.contains('valid'), true);

// Дата рождения: форма теперь требует подтверждённого совершеннолетия
const bday = new Date();
bday.setUTCFullYear(bday.getUTCFullYear() - 30);
$('regBirthdate').value = bday.toISOString().slice(0, 10);
check('поле даты рождения есть', !!$('regBirthdate'), true);
check('max не даёт выбрать моложе 18',
  $('regBirthdate').getAttribute('max').length, 10);

// Индикатор силы пароля
$('regPassword').value = '123';
$('regPassword').dispatchEvent(new window.Event('input', { bubbles: true }));
const weakLabel = $('pwLabel').textContent;
check('слабый пароль подписан', weakLabel.length > 0, true);

$('regPassword').value = 'Xk9#mQ2$vL7pZ';
$('regPassword').dispatchEvent(new window.Event('input', { bubbles: true }));
check('надёжный пароль: метка', $('pwLabel').textContent, 'Надёжный');
check('надёжный пароль: 4 сегмента', $('pwSeg4').className.includes('s4'), true);

/* ══════════ 6a. Возрастной гейт в форме ══════════ */
group('6a. Возрастной гейт 18+');
const minorDate = new Date();
minorDate.setUTCFullYear(minorDate.getUTCFullYear() - 16);
$('regBirthdate').value = minorDate.toISOString().slice(0, 10);
click($('regSubmit'));
check('несовершеннолетний отклонён', $('regBirthdateErr').classList.contains('show'), true);
check('модалка не закрылась', $('mOverlay').classList.contains('open'), true);
// Возвращаем корректную дату
$('regBirthdate').value = bday.toISOString().slice(0, 10);
$('regBirthdate').dispatchEvent(new window.Event('input', { bubbles: true }));

/* ══════════ 6b. Успешная отправка после паузы ══════════ */
group('6b. Отправка корректной формы');
// Капча: решаем пример, показанный на экране
const q = $('captchaQ').textContent.match(/^(\d+) ([+−]) (\d+)/);
$('captchaInput').value = String(q[2] === '+' ? Number(q[1]) + Number(q[3])
                                              : Number(q[1]) - Number(q[3]));
click($('regSubmit'));
check('форма за <2с отклонена как бот', $('mOverlay').classList.contains('open'), true);
check('подсказка про скорость', $('captchaInputErr').classList.contains('show'), true);

await sleep(2100);   // ждём порог «человеческого» времени
// капча перевыдана после отказа — решаем заново
const q2 = $('captchaQ').textContent.match(/^(\d+) ([+−]) (\d+)/);
$('captchaInput').value = String(q2[2] === '+' ? Number(q2[1]) + Number(q2[3])
                                               : Number(q2[1]) - Number(q2[3]));
click($('regSubmit'));
await sleep(50);
/* Раньше здесь ожидалось закрытие модалки: sendToServer() при недоступном
   бэкенде вызывал onSuccess() и «регистрировал» без сервера. Эту дыру
   закрыли — теперь отказ сети остаётся отказом, модалка не закрывается,
   а пользователь видит сообщение. Тест проверяет именно это. */
check('форма прошла все проверки (капча не переспрашивает)',
  $('captchaInputErr').classList.contains('show'), false);
check('без бэкенда модалка НЕ закрывается', $('mOverlay').classList.contains('open'), true);
check('показано сообщение об отсутствии связи', $('tTitle').textContent, 'Нет соединения');

/* ══════════ 7. Honeypot ══════════ */
group('7. Отсечение ботов');
click(document.querySelector('.btn-rg'));
check('модалка снова открыта', $('mOverlay').classList.contains('open'), true);
$('hp_website').value = 'http://spam.example';
click($('regSubmit'));
check('бот: модалка закрыта без регистрации', $('mOverlay').classList.contains('open'), false);

/* ══════════ 8. Навигация ══════════ */
group('8. Навигация и меню');
click(document.querySelector('.burger'));
check('меню открыто', $('mobileNav').classList.contains('open'), true);
check('бургер в состоянии open', $('burger').classList.contains('open'), true);
click(document.querySelector('.mobile-nav a[data-target="games"]'));
check('меню закрылось после перехода', $('mobileNav').classList.contains('open'), false);

/* ══════════ 9. Лимиты ставок ══════════ */
group('9. Лимиты ставок');
check('блок лимитов существует', !!$('limits-s'), true);
$('limCurrency').value = 'RUB';
$('betAmount').value = '500';
$('betAmount').dispatchEvent(new window.Event('input', { bubbles: true }));
check('допустимая ставка', $('bpStatus').textContent, 'Ставка допустима');

$('betAmount').value = '5';
$('betAmount').dispatchEvent(new window.Event('input', { bubbles: true }));
check('ниже минимума отклонена', $('bpStatus').className, 'over');

$('betAmount').value = '999999999';
$('betAmount').dispatchEvent(new window.Event('input', { bubbles: true }));
check('выше максимума отклонена', $('bpStatus').className, 'over');

$('betAmount').value = "100'; DROP TABLE bets--";
$('betAmount').dispatchEvent(new window.Event('input', { bubbles: true }));
check('SQL в сумме отклонён', $('bpStatus').className, 'over');

// Сохранение личного лимита
$('limMaxBet').value = '1000';
$('limDaily').value = '5000';
click(document.querySelector('[data-action="save-limits"]'));
check('лимит сохранён в localStorage',
  JSON.parse(window.localStorage.getItem('fg_limits')).maxBet, 1000);

$('betAmount').value = '2000';
$('betAmount').dispatchEvent(new window.Event('input', { bubbles: true }));
check('личный лимит применён', $('bpStatus').className, 'over');

/* ══════════ 10. Таймер ══════════ */
group('10. Таймер турнира');
const days = $('td').textContent;
check('таймер не на нулях', days !== '00' || $('th').textContent !== '00', true);
check('формат таймера', /^\d{2}$/.test($('ts').textContent), true);

/* ══════════ 11. Отсутствие инлайнового кода ══════════ */
group('11. Соответствие CSP');
check('нет onclick в DOM', document.querySelectorAll('[onclick]').length, 0);
check('нет onerror в DOM', document.querySelectorAll('[onerror]').length, 0);
const inlineScripts = [...document.querySelectorAll('script')].filter(s => !s.src && s.textContent.trim());
check('нет инлайновых <script>', inlineScripts.length, 0);
const inlineStyled = [...document.querySelectorAll('[style]')].filter(n => n.getAttribute('style').trim());
// Стили, выставленные из JS (градиенты карточек, частицы), — это CSSOM, CSP их не трогает
const fromMarkup = inlineStyled.filter(n =>
  !n.classList.contains('particle') && !n.className.match(/g-thumb|c-thumb|l-thumb/));
check('нет style= из разметки', fromMarkup.length, 0);

group('12. Демо-режим игр (БЛОК 6)');

check('модуль загружен', typeof window.DemoGame, 'object');

/* Гостю сначала предлагают демо, а не форму регистрации:
   требовать аккаунт до первого показа игры — верный способ
   потерять посетителя. */
const gameCard = document.querySelector('[data-action="play"]');
check('карточка игры есть', Boolean(gameCard), true);
click(gameCard);
await sleep(60);

check('модалка открыта', $('mOverlay').classList.contains('open'), true);
check('предложено демо', $('mContent').textContent.includes('демо-режиме'), true);
check('кнопка играть в демо',
  Boolean(document.querySelector('[data-action="play-demo"]')), true);
check('кнопка регистрации рядом',
  Boolean($('mContent').querySelector('[data-action="open-reg"]')), true);
check('регистрация НЕ навязана', Boolean($('regEmail')), false);
check('предупреждение 18+', $('mContent').textContent.includes('18+'), true);

click(document.querySelector('[data-action="play-demo"]'));
await sleep(80);

check('оверлей игры открыт', Boolean($('dgOverlay')), true);
check('модалка предложения закрыта', $('mOverlay').classList.contains('open'), false);
check('барабанов три', document.querySelectorAll('.dg-reel').length, 3);
check('режим помечен как демо',
  document.querySelector('.dg-mode').textContent, 'демо');
check('баланс демо-фишек', $('dgBalance').textContent.includes('10'), true);
check('кнопок ставки четыре', document.querySelectorAll('[data-action="dg-bet"]').length, 4);
check('есть переход на реальные',
  Boolean(document.querySelector('[data-action="dg-real"]')), true);
check('сказано, что вывести нельзя',
  $('dgOverlay').textContent.includes('нельзя вывести'), true);

// Смена ставки
const bet500 = [...document.querySelectorAll('[data-action="dg-bet"]')]
  .find(b => b.dataset.value === '50000');
click(bet500);
check('ставка выбрана', bet500.classList.contains('active'), true);
check('прежняя ставка снята',
  document.querySelectorAll('.dg-bet.active').length, 1);

/* Полное вращение: анимация 1.5 с плюс остановка барабанов.
   Ждём с запасом — иначе тест поймает середину прокрутки. */
const before = $('dgBalance').textContent;
click($('dgSpin'));
await sleep(120);
check('кнопка заблокирована на время', $('dgSpin').disabled, true);
check('барабаны крутятся', document.querySelectorAll('.dg-reel.spinning').length, 3);

await sleep(2300);
check('кнопка разблокирована', $('dgSpin').disabled, false);
check('барабаны остановлены', document.querySelectorAll('.dg-reel.spinning').length, 0);
check('баланс изменился', $('dgBalance').textContent !== before, true);
check('итог показан', $('dgResult').textContent.length > 0, true);
check('последний ход показан', $('dgLast').textContent.length > 0, true);

// Правила выплат
const ev = window.DemoGame.evaluate;
check('три в ряд', ev(['🍒', '🍒', '🍒']).multiplier, 5);
check('два одинаковых', ev(['🍒', '🍒', '🍋']).multiplier, 1.5);
check('все разные', ev(['🍒', '🍋', '🍊']).multiplier, 0);
check('пара по краям засчитана', ev(['🍒', '🍋', '🍒']).multiplier, 1.5);

// Закрытие
click(document.querySelector('[data-action="dg-close"]'));
await sleep(60);
check('оверлей убран', Boolean($('dgOverlay')), false);
check('прокрутка страницы вернулась', document.body.style.overflow, '');

/* ── Итог ── */
console.log('\n' + '═'.repeat(58));
if (fails.length) { console.log('ПРОВАЛЕНО:\n' + fails.join('\n')); console.log('═'.repeat(58)); }
if (errors.length) { console.log('ОШИБКИ КОНСОЛИ:\n  ' + errors.join('\n  ')); console.log('═'.repeat(58)); }
console.log(`Пройдено: ${passed}   Провалено: ${failed}`);
console.log('═'.repeat(58));
// setInterval из security.js (flushLogs) и таймер турнира держат
// event loop открытым — закрываем окно и выходим явно.
dom.window.close();
process.exit(failed ? 1 : 0);

}

main().catch(err => { console.error('СБОЙ ТЕСТА:', err); process.exit(1); });
