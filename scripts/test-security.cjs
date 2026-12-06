/* ══════════════════════════════════════════════════════════════════
   ТЕСТЫ КЛИЕНТСКОГО МОДУЛЯ БЕЗОПАСНОСТИ
   Запуск:  node scripts/test-security.cjs
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

/* ── Заглушки браузерного окружения ────────────────────────────── */
function makeStorage() {
  const map = new Map();
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
    clear: () => map.clear()
  };
}

const sandbox = {
  console,
  location: { hostname: 'localhost', protocol: 'https:', host: 'localhost',
              pathname: '/', search: '', hash: '', replace() {} },
  localStorage: makeStorage(),
  sessionStorage: makeStorage(),
  crypto: require('crypto').webcrypto,
  navigator: { sendBeacon: () => true },
  document: {
    querySelector: () => null,
    addEventListener: () => {},
    documentElement: { style: {} },
    referrer: ''
  },
  setTimeout, clearTimeout, setInterval, clearInterval,
  fetch: () => Promise.reject(new Error('offline')),
  Headers: class { constructor() {} has() { return false; } set() {} },
  AbortController: class { constructor() { this.signal = null; } abort() {} },
  Blob: class { constructor() {} }
};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.top = sandbox;
sandbox.globalThis = sandbox;

const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'security.js'), 'utf8');
vm.createContext(sandbox);
vm.runInContext(src + '\n;globalThis.__S = Security;', sandbox);
const S = sandbox.__S;

/* ── Мини-фреймворк ────────────────────────────────────────────── */
let passed = 0, failed = 0;
const fails = [];

function check(name, actual, expected) {
  const ok = actual === expected;
  if (ok) { passed++; }
  else {
    failed++;
    fails.push(`  ✗ ${name}\n      ожидалось: ${JSON.stringify(expected)}\n      получено:  ${JSON.stringify(actual)}`);
  }
}
function group(title) { console.log('\n' + title); }

/* ══════════ 1. САНИТИЗАЦИЯ / XSS ══════════ */
group('1. Санитизация (XSS)');
check('escapeHtml убирает <script>',
  S.escapeHtml('<script>alert(1)</script>'),
  '&lt;script&gt;alert(1)&lt;&#47;script&gt;');
check('escapeHtml экранирует кавычки',
  S.escapeHtml('" onerror="alert(1)'),
  '&quot; onerror&#61;&quot;alert(1)');
check('escapeHtml экранирует апостроф (ломал onclick)',
  S.escapeHtml("Gonzo's Quest"),
  'Gonzo&#39;s Quest');
check('escapeHtml экранирует бэктик',
  S.escapeHtml('`${x}`'),
  '&#96;${x}&#96;');
check('escapeHtml на null', S.escapeHtml(null), '');
check('stripTags убирает разметку', S.stripTags('<b>жирный</b> текст'), 'жирный текст');
check('stripTags убирает таб внутри слова',
  S.stripTags('java\tscript'), 'javascript');

check('safeUrl блокирует javascript:', S.safeUrl('javascript:alert(1)'), '#');
check('safeUrl блокирует JaVaScRiPt:', S.safeUrl('JaVaScRiPt:alert(1)'), '#');
check('safeUrl блокирует обход табом', S.safeUrl('java\tscript:alert(1)'), '#');
check('safeUrl блокирует обход пробелом', S.safeUrl('java script:alert(1)'), '#');
check('safeUrl блокирует data:', S.safeUrl('data:text/html,<script>'), '#');
check('safeUrl пропускает https', S.safeUrl('https://ok.com'), 'https://ok.com');
check('safeUrl пропускает относительный', S.safeUrl('/games'), '/games');

check('safeCssValue пропускает градиент',
  S.safeCssValue('linear-gradient(140deg,#6366f1,#8b5cf6)'),
  'linear-gradient(140deg,#6366f1,#8b5cf6)');
check('safeCssValue режет url()', S.safeCssValue('url(http://evil/x.png)'), '');
check('safeCssValue режет expression()', S.safeCssValue('expression(alert(1))'), '');
check('safeCssValue режет закрытие тега', S.safeCssValue('red"><script>'), '');

/* ══════════ 2. ВАЛИДАЦИЯ EMAIL ══════════ */
group('2. Валидация email');
check('обычный email', S.validateEmail('user@example.com').ok, true);
check('email с плюсом', S.validateEmail('user+tag@example.co.uk').ok, true);
check('нормализация регистра', S.validateEmail('  USER@Example.COM  ').value, 'user@example.com');
check('без @', S.validateEmail('userexample.com').ok, false);
check('без домена', S.validateEmail('user@').ok, false);
check('без TLD', S.validateEmail('user@example').ok, false);
check('две точки подряд', S.validateEmail('u..s@example.com').ok, false);
check('пустой', S.validateEmail('').ok, false);
check('одноразовый домен', S.validateEmail('a@mailinator.com').ok, false);
check('слишком длинный', S.validateEmail('a'.repeat(250) + '@ex.com').ok, false);
check('XSS в email', S.validateEmail('<script>@a.com').ok, false);

/* ══════════ 3. ВАЛИДАЦИЯ ТЕЛЕФОНА ══════════ */
group('3. Валидация телефона');
check('РФ через +7', S.validatePhone('+7 900 123-45-67').value, '+79001234567');
check('РФ через 8 → +7', S.validatePhone('8 900 123 45 67').value, '+79001234567');
check('10 цифр → +7', S.validatePhone('9001234567').value, '+79001234567');
check('Украина +380', S.validatePhone('+380 50 123 4567').ok, true);
check('буквы отвергаются', S.validatePhone('+7 900 ABC').ok, false);
check('слишком короткий', S.validatePhone('12345').ok, false);
check('одинаковые цифры', S.validatePhone('1111111111').ok, false);
check('+7 неверной длины', S.validatePhone('+7 900 12').ok, false);
check('пустой', S.validatePhone('').ok, false);

/* ══════════ 4. ВАЛИДАЦИЯ ПАРОЛЯ ══════════ */
group('4. Валидация пароля');
check('надёжный пароль', S.validatePassword('Xk9#mQ2$vL7p').ok, true);
check('короткий отвергнут', S.validatePassword('Ab1!').ok, false);
check('только буквы отвергнуты', S.validatePassword('abcdefghij').ok, false);
check('из списка утечек', S.validatePassword('password123').ok, false);
check('последовательность 1234', S.validatePassword('Abcd1234!x').ok, false);
check('повторы аааа', S.validatePassword('Aaaa1111!x').ok, false);
check('содержит email', S.validatePassword('Ivanov123!', { email: 'ivanov@mail.ru' }).ok, false);
check('содержит телефон', S.validatePassword('Qw!234567890x', { phone: '+79001234567' }).ok, false);
check('score надёжного = 4', S.validatePassword('Xk9#mQ2$vL7pZ').score, 4);
check('пустой', S.validatePassword('').ok, false);
check('слишком длинный', S.validatePassword('Aa1!' + 'x'.repeat(130)).ok, false);

/* ══════════ 5. ВАЛИДАЦИЯ ПОИСКА ══════════ */
group('5. Валидация поиска (пункт 11)');
check('обычный запрос', S.validateSearch('Sweet Bonanza').value, 'Sweet Bonanza');
check('пробелы сохраняются', S.validateSearch('Big Bass Bonanza').value, 'Big Bass Bonanza');
check('апостроф разрешён', S.validateSearch("Gonzo's Quest").ok, true);
check('дефис разрешён', S.validateSearch('Play-n-GO').ok, true);
check('кириллица разрешена', S.validateSearch('Книга Ра').ok, true);
check('пустой = ок', S.validateSearch('').ok, true);
check('XSS блокирован', S.validateSearch('<script>alert(1)</script>').ok, false);
check('img onerror блокирован', S.validateSearch('<img src=x onerror=alert(1)>').ok, false);
check('SQL UNION блокирован', S.validateSearch("' UNION SELECT * FROM users--").ok, false);
check('SQL DROP блокирован', S.validateSearch('x; DROP TABLE users').ok, false);
check("SQL OR 1=1 блокирован", S.validateSearch("admin' OR '1'='1").ok, false);
check('NoSQL $ne блокирован', S.validateSearch('{"$ne": null}').ok, false);
check('path traversal блокирован', S.validateSearch('../../etc/passwd').ok, false);
check('слишком длинный', S.validateSearch('a'.repeat(70)).ok, false);
check('двойные пробелы схлопнуты', S.validateSearch('Sweet    Bonanza').value, 'Sweet Bonanza');

/* ══════════ 5b. ВОЗРАСТ 18+ (ШАГ 5) ══════════ */
group('5b. Проверка возраста 18+');
const today = new Date();
const isoDate = d => d.toISOString().slice(0, 10);
const yearsAgo = n => {
  const d = new Date(today);
  d.setUTCFullYear(d.getUTCFullYear() - n);
  return isoDate(d);
};

check('30 лет принято', S.validateAge(yearsAgo(30)).ok, true);
check('ровно 18 сегодня принято', S.validateAge(yearsAgo(18)).ok, true);
check('17 лет отклонено', S.validateAge(yearsAgo(17)).ok, false);
check('10 лет отклонено', S.validateAge(yearsAgo(10)).ok, false);

// Граница: совершеннолетие наступает завтра
const tomorrow18 = isoDate(new Date(Date.UTC(
  today.getUTCFullYear() - 18, today.getUTCMonth(), today.getUTCDate() + 1)));
check('18 исполнится завтра — отклонено', S.validateAge(tomorrow18).ok, false);

check('несуществующая дата', S.validateAge('2000-02-31').ok, false);
check('дата в будущем', S.validateAge('2050-01-01').ok, false);
check('неверный формат', S.validateAge('01.01.2000').ok, false);
check('пустая строка', S.validateAge('').ok, false);
check('слишком старая', S.validateAge('1850-01-01').ok, false);
check('объект отвергнут', S.validateAge({}).ok, false);
check('SQL в дате', S.validateAge("2000-01-01'--").ok, false);

// max для input[type=date] — ровно 18 лет назад
const maxDate = S.maxBirthdate();
check('maxBirthdate формат', /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(maxDate), true);
check('maxBirthdate = ровно 18 лет', S.validateAge(maxDate).ok, true);

/* ══════════ 6. RATE LIMITING ══════════ */
group('6. Rate limiting (пункт 2)');
sandbox.localStorage.clear();
check('1-я попытка входа', S.checkRateLimit('login').allowed, true);
check('2-я', S.checkRateLimit('login').allowed, true);
check('3-я', S.checkRateLimit('login').allowed, true);
check('4-я', S.checkRateLimit('login').allowed, true);
check('5-я', S.checkRateLimit('login').allowed, true);
check('6-я заблокирована', S.checkRateLimit('login').allowed, false);
check('после блокировки всё ещё блок', S.checkRateLimit('login').allowed, false);
check('есть retryAfter', S.checkRateLimit('login').retryAfter > 0, true);

sandbox.localStorage.clear();
check('регистрация: лимит 3', S.checkRateLimit('register').allowed, true);
S.checkRateLimit('register'); S.checkRateLimit('register');
check('регистрация: 4-я блок', S.checkRateLimit('register').allowed, false);
check('другое действие не задето', S.checkRateLimit('search').allowed, true);

check('formatDuration 30с', S.formatDuration(30), '30 сек.');
check('formatDuration 120с', S.formatDuration(120), '2 мин.');

/* ══════════ 7. CAPTCHA ══════════ */
group('7. CAPTCHA (пункт 9)');
const cap = S.generateCaptcha();
check('вопрос сгенерирован', /^\d+ [+−] \d+ = \?$/.test(cap.question), true);
const m = cap.question.match(/^(\d+) ([+−]) (\d+)/);
const correct = m[2] === '+' ? Number(m[1]) + Number(m[3]) : Number(m[1]) - Number(m[3]);
check('верный ответ принят', S.verifyCaptcha(String(correct)).ok, true);
check('неверный отвергнут', S.verifyCaptcha(String(correct + 1)).ok, false);
check('нечисловой отвергнут', S.verifyCaptcha('abc').ok, false);
check('пустой отвергнут', S.verifyCaptcha('').ok, false);
check('результат вычитания неотрицателен', correct >= 0, true);

check('honeypot пустой = человек', S.checkHoneypot(''), true);
check('honeypot заполнен = бот', S.checkHoneypot('http://spam'), false);
check('форма за 100мс = бот', S.checkFormTiming(Date.now() - 100), false);
check('форма за 5с = человек', S.checkFormTiming(Date.now() - 5000), true);

/* ══════════ 8. ОГРАНИЧЕНИЕ СТАВОК ══════════ */
group('8. Ограничение ставок (пункт 10)');
sandbox.localStorage.clear();
check('корректная ставка RUB', S.validateBet('500', 'RUB').ok, true);
check('ниже минимума', S.validateBet('5', 'RUB').ok, false);
check('выше максимума', S.validateBet('999999', 'RUB').ok, false);
check('ноль', S.validateBet('0', 'RUB').ok, false);
check('отрицательная', S.validateBet('-100', 'RUB').ok, false);
check('текст', S.validateBet('abc', 'RUB').ok, false);
check('инъекция в сумме', S.validateBet("100'; DROP--", 'RUB').ok, false);
check('3 знака после запятой', S.validateBet('10.555', 'USD').ok, false);
check('2 знака в USD ок', S.validateBet('10.55', 'USD').ok, true);
check('дробная в RUB (шаг 1)', S.validateBet('10.5', 'RUB').ok, false);
check('запятая как разделитель', S.validateBet('10,55', 'USD').ok, true);
check('Infinity', S.validateBet('Infinity', 'RUB').ok, false);
check('NaN', S.validateBet('NaN', 'RUB').ok, false);
check('экспонента', S.validateBet('1e10', 'RUB').ok, false);
check('дневной лимит платформы', S.validateBet('100000', 'RUB', { spentToday: 450000 }).ok, false);

S.saveUserLimits({ currency: 'RUB', maxBet: 1000, dailyLoss: 5000, sessionMinutes: 60 });
check('личный лимит соблюдён', S.validateBet('500', 'RUB').ok, true);
check('личный лимит превышен', S.validateBet('2000', 'RUB').ok, false);
check('личный лимит помечен', S.validateBet('2000', 'RUB').personalLimit, true);
check('дневной личный лимит', S.validateBet('1000', 'RUB', { spentToday: 4500 }).ok, false);
check('лимит не выше платформенного',
  S.saveUserLimits({ currency: 'RUB', maxBet: 9999999 }).maxBet, 150000);
check('отрицательный лимит обнуляется',
  S.saveUserLimits({ currency: 'RUB', maxBet: -50 }).maxBet, 0);

check('валюта из белого списка', S.validateCurrency('RUB').ok, true);
check('чужая валюта отвергнута', S.validateCurrency('XXX').ok, false);
check('инъекция в валюте', S.validateCurrency("RUB'--").ok, false);

/* ══════════ 9. ЛОГИРОВАНИЕ ══════════ */
group('9. Логирование (пункт 8)');
const e1 = S.log('test.event', { action: 'click', count: 3 });
check('событие записано', e1.event, 'test.event');
check('обычное поле сохранено', e1.meta.action, 'click');
check('число сохранено', e1.meta.count, 3);
const e2 = S.log('test.pii', { email: 'user@mail.ru', password: 'secret123' });
check('email скрыт', e2.meta.email, '<скрыто:12>');
check('пароль скрыт', e2.meta.password, '<скрыто:9>');
const e3 = S.log('test.xss', { note: '<script>alert(1)</script>' });
check('теги вырезаны из лога', e3.meta.note, 'alert(1)');
check('есть таймстемп', typeof e1.ts, 'string');
check('есть session id', typeof e1.sid, 'string');

/* ── Итог ──────────────────────────────────────────────────────── */
console.log('\n' + '═'.repeat(58));
if (fails.length) {
  console.log('ПРОВАЛЕНО:\n' + fails.join('\n'));
  console.log('═'.repeat(58));
}
console.log(`Пройдено: ${passed}   Провалено: ${failed}`);
console.log('═'.repeat(58));
process.exit(failed ? 1 : 0);
