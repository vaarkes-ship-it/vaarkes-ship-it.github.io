/* ══════════════════════════════════════════════════════════════════
   ТЕСТЫ СЕРВЕРНЫХ МОДУЛЕЙ БЕЗОПАСНОСТИ
   Покрывает то, что работает без npm install:
   validators / captcha / csrf / rateLimit.
   Запуск:  node scripts/test-server.cjs
   ══════════════════════════════════════════════════════════════════ */
'use strict';

// Секреты нужны до require — модули падают на старте без них (это намеренно)
process.env.CSRF_SECRET = 'a'.repeat(64);
process.env.CAPTCHA_SECRET_KEY = 'b'.repeat(64);
process.env.IP_HASH_SALT = 'c'.repeat(32);
process.env.CAPTCHA_PROVIDER = 'builtin';

const path = require('path');
const SRC = path.join(__dirname, '..', 'server', 'src', 'security');

const v = require(path.join(SRC, 'validators'));
const captcha = require(path.join(SRC, 'captcha'));
const csrf = require(path.join(SRC, 'csrf'));
const rl = require(path.join(SRC, 'rateLimit'));

let passed = 0, failed = 0;
const fails = [];
function check(name, actual, expected) {
  if (actual === expected) passed++;
  else {
    failed++;
    fails.push(`  ✗ ${name}\n      ожидалось: ${JSON.stringify(expected)}\n      получено:  ${JSON.stringify(actual)}`);
  }
}
const group = t => console.log('\n' + t);

/* ══════════ ВАЛИДАЦИЯ: отказ от не-строк ══════════ */
group('1. Защита от инъекций объектами (NoSQL-стиль)');
// Классическая атака: {"email": {"$ne": null}} вместо строки.
// Если валидатор не проверяет тип, объект уезжает прямо в запрос.
check('email-объект отвергнут', v.validateEmail({ $ne: null }).ok, false);
check('email-массив отвергнут', v.validateEmail(['a@b.com']).ok, false);
check('email-число отвергнуто', v.validateEmail(12345).ok, false);
check('пароль-объект отвергнут', v.validatePassword({ $gt: '' }).ok, false);
check('телефон-объект отвергнут', v.validatePhone({ $ne: null }).ok, false);
check('валюта-объект отвергнута', v.validateCurrency({ $ne: null }).ok, false);
check('поиск-объект отвергнут', v.validateSearch({ $regex: '.*' }).ok, false);

/* ══════════ ВАЛИДАЦИЯ ══════════ */
group('2. Валидация полей');
check('нормальный email', v.validateEmail('user@example.com').ok, true);
check('email с XSS', v.validateEmail('<script>@a.com').ok, false);
check('одноразовый домен', v.validateEmail('x@mailinator.com').ok, false);
check('телефон +7', v.validatePhone('+7 900 123-45-67').value, '+79001234567');
check('телефон 8 → +7', v.validatePhone('89001234567').value, '+79001234567');
check('надёжный пароль', v.validatePassword('Xk9#mQ2$vL7p').ok, true);
check('пароль из утечек', v.validatePassword('password123').ok, false);
check('пароль 10МБ отвергнут (DoS)', v.validatePassword('Aa1!'.repeat(3_000_000)).ok, false);
check('валюта RUB', v.validateCurrency('rub').value, 'RUB');
check('валюта XXX', v.validateCurrency('XXX').ok, false);
check("валюта RUB'--", v.validateCurrency("RUB'--").ok, false);

group('3. Валидация поиска (пункт 11)');
check('обычный запрос', v.validateSearch('Sweet Bonanza').value, 'Sweet Bonanza');
check('SQL UNION', v.validateSearch("' UNION SELECT * FROM users--").ok, false);
check('SQL помечен как подозрительный', v.validateSearch("' OR '1'='1").suspicious, true);
check('XSS', v.validateSearch('<img src=x onerror=alert(1)>').ok, false);
check('path traversal', v.validateSearch('../../../etc/passwd').ok, false);
check('LIKE-маска % проходит валидацию', v.validateSearch('100%').ok, false);
check('длинный запрос', v.validateSearch('x'.repeat(100)).ok, false);

/* ══════════ ДЕНЬГИ: целые минорные единицы ══════════ */
group('4. Суммы в минорных единицах (без float)');
check('100 RUB → 10000 копеек', v.parseAmountToMinor('100', 'RUB'), 10000);
check('100.50 → 10050', v.parseAmountToMinor('100.50', 'RUB'), 10050);
check('100.5 → 10050', v.parseAmountToMinor('100.5', 'RUB'), 10050);
check('запятая как разделитель', v.parseAmountToMinor('100,50', 'RUB'), 10050);
check('0.1+0.2 без ошибки float',
  v.parseAmountToMinor('0.10', 'USD') + v.parseAmountToMinor('0.20', 'USD'), 30);
check('3 знака отвергнуты', v.parseAmountToMinor('10.555', 'RUB'), null);
check('экспонента отвергнута', v.parseAmountToMinor('1e5', 'RUB'), null);
check('Infinity отвергнут', v.parseAmountToMinor('Infinity', 'RUB'), null);
check('отрицательная отвергнута', v.parseAmountToMinor('-100', 'RUB'), null);
check('SQL в сумме отвергнут', v.parseAmountToMinor("100'; DROP TABLE bets--", 'RUB'), null);
check('объект отвергнут', v.parseAmountToMinor({ $gt: 0 }, 'RUB'), null);

/* ══════════ ЛИМИТЫ СТАВОК (пункт 10) ══════════ */
group('5. Ограничение ставок');
const bet = (amount, opts = {}) =>
  v.validateBet({ amount, currency: 'RUB', ...opts });

check('нормальная ставка', bet('500').ok, true);
check('ниже минимума', bet('5').ok, false);
check('выше максимума', bet('999999').ok, false);
check('ноль', bet('0').ok, false);
check('код ошибки ABOVE_MAX', bet('999999').code, 'ABOVE_MAX');
check('личный лимит', bet('2000', { userLimits: { max_bet: 100000, daily_loss: 0 } }).ok, false);
check('код PERSONAL_MAX',
  bet('2000', { userLimits: { max_bet: 100000, daily_loss: 0 } }).code, 'PERSONAL_MAX');
check('в пределах личного лимита',
  bet('500', { userLimits: { max_bet: 100000, daily_loss: 0 } }).ok, true);
check('дневной личный лимит',
  bet('500', { userLimits: { max_bet: 0, daily_loss: 100000 }, spentToday: 99000 }).ok, false);
check('дневной лимит платформы', bet('100000', { spentToday: 49999000 }).ok, false);
check('чужая валюта', v.validateBet({ amount: '100', currency: 'BTC' }).ok, false);

group('6. Нормализация лимитов игрока');
const norm = v.normalizeLimits({ currency: 'RUB', maxBet: '1000', dailyLoss: '5000', sessionMinutes: 60 });
check('maxBet в копейках', norm.maxBet, 100000);
check('dailyLoss в копейках', norm.dailyLoss, 500000);
check('sessionMinutes', norm.sessionMinutes, 60);
check('лимит выше платформенного обрезан',
  v.normalizeLimits({ currency: 'RUB', maxBet: '99999999' }).maxBet, 15000000);
check('отрицательный обнулён',
  v.normalizeLimits({ currency: 'RUB', maxBet: '-500' }).maxBet, 0);
check('сессия > 1440 обрезана',
  v.normalizeLimits({ currency: 'RUB', sessionMinutes: 99999 }).sessionMinutes, 1440);
check('чужая валюта → RUB',
  v.normalizeLimits({ currency: 'BTC' }).currency, 'RUB');

/* ══════════ CAPTCHA (пункт 9) ══════════ */
group('7. CAPTCHA');
const challenge = captcha.issueChallenge();
check('вопрос сформирован', /^\d+ [+−] \d+ = \?$/.test(challenge.question), true);
check('токен подписан', challenge.token.includes('.'), true);

const parts = challenge.question.match(/^(\d+) ([+−]) (\d+)/);
const answer = parts[2] === '+' ? Number(parts[1]) + Number(parts[3])
                                : Number(parts[1]) - Number(parts[3]);
check('верный ответ принят', captcha.verifyBuiltin(challenge.token, String(answer)).ok, true);
check('неверный отвергнут', captcha.verifyBuiltin(challenge.token, String(answer + 1)).ok, false);
/* Ответ не должен восстанавливаться из токена.

   Раньше здесь искали цифры ответа подстрокой во всём токене — и
   проверка иногда падала сама по себе: токен это ~100 символов
   base64url, среди которых цифры встречаются, и двузначный ответ
   находился в нём случайно. Совпадение подстроки ничего не говорит
   об утечке, зато ломало прогон примерно раз в десять запусков.

   Проверяем то, что действительно важно: в разобранном payload нет
   поля с ответом, а подпись зависит от nonce — значит, это хеш,
   а не закодированный ответ. */
const payload = JSON.parse(
  Buffer.from(challenge.token.split('.')[0], 'base64url').toString('utf8'));

check('в payload только nonce, срок и хеш',
  Object.keys(payload).sort().join(','), 'e,h,n');
check('ответа в payload нет',
  Object.values(payload).some(v => String(v) === String(answer)), false);
check('срок жизни в будущем', payload.e > Date.now(), true);

/* Тот же ответ с другим nonce даёт другой хеш. Если бы h был
   обратимой функцией только от ответа, значения совпали бы. */
const other = captcha.issueChallenge();
const otherPayload = JSON.parse(
  Buffer.from(other.token.split('.')[0], 'base64url').toString('utf8'));
check('nonce у каждой капчи свой', payload.n === otherPayload.n, false);

/* Токен от одной капчи не подходит к ответу другой.

   Берём именно ту капчу, у которой ответ ОТЛИЧАЕТСЯ: у двух разных
   примеров ответ совпадает довольно часто (3+4 и 5+2 — оба 7), и
   тогда чужой токен обязан принять ответ. Это верное поведение,
   и путать его с утечкой нельзя. */
function answerOf(q) {
  const p = String(q).match(/^([0-9]+) (.) ([0-9]+)/);
  return p[2] === '+' ? Number(p[1]) + Number(p[3]) : Number(p[1]) - Number(p[3]);
}

let different = null;
for (let i = 0; i < 50 && !different; i++) {
  const candidate = captcha.issueChallenge();
  if (answerOf(candidate.question) !== answer) different = candidate;
}
check('нашлась капча с другим ответом', Boolean(different), true);
check('чужой токен не принимает ответ',
  captcha.verifyBuiltin(different.token, String(answer)).ok, false);

// Подделка подписи
const forged = challenge.token.split('.')[0] + '.' + 'X'.repeat(43);
check('подделанная подпись отвергнута', captcha.verifyBuiltin(forged, String(answer)).ok, false);
check('причина BAD_SIGNATURE', captcha.verifyBuiltin(forged, String(answer)).reason, 'BAD_SIGNATURE');

// Подменённый payload (попытка выдать себе новый ответ)
const evilPayload = Buffer.from(JSON.stringify({
  n: 'x', e: Date.now() + 100000, h: 'anything'
})).toString('base64url');
check('подменённый payload отвергнут',
  captcha.verifyBuiltin(evilPayload + '.sig', '0').ok, false);

// Истёкший токен
const expired = (() => {
  const crypto = require('crypto');
  const payload = Buffer.from(JSON.stringify({ n: 'x', e: Date.now() - 1000, h: 'y' })).toString('base64url');
  const sig = crypto.createHmac('sha256', process.env.CAPTCHA_SECRET_KEY).update(payload).digest('base64url');
  return payload + '.' + sig;
})();
check('истёкший токен отвергнут', captcha.verifyBuiltin(expired, '5').reason, 'EXPIRED');

check('honeypot пустой = человек', captcha.checkHoneypot(''), true);
check('honeypot undefined = человек', captcha.checkHoneypot(undefined), true);
check('honeypot заполнен = бот', captcha.checkHoneypot('spam'), false);
check('форма за 100мс = бот', captcha.checkTiming(Date.now() - 100), false);
check('форма за 5с = человек', captcha.checkTiming(Date.now() - 5000), true);
check('нечисловой startedAt = бот', captcha.checkTiming('abc'), false);
check('startedAt из будущего отвергнут', captcha.checkTiming(Date.now() + 100000), false);

/* ══════════ CSRF (пункт 7) ══════════ */
group('8. CSRF');
const mkRes = () => {
  const r = { statusCode: 200, body: null, headers: {}, cookies: {} };
  r.status = c => { r.statusCode = c; return r; };
  r.json = b => { r.body = b; return r; };
  r.set = (k, val) => { r.headers[k] = val; return r; };
  r.cookie = (n, val) => { r.cookies[n] = val; return r; };
  return r;
};

// Выдаём секрет и токен
const ensure = csrf.ensureSecret(false);
const reqIssue = { cookies: {}, method: 'GET' };
const resIssue = mkRes();
ensure(reqIssue, resIssue, () => {});
check('секрет положен в cookie', typeof resIssue.cookies[csrf.COOKIE_NAME], 'string');
check('секрет достаточной длины', resIssue.cookies[csrf.COOKIE_NAME].length >= 32, true);

csrf.tokenHandler(reqIssue, resIssue);
const token = resIssue.body.csrfToken;
check('токен выдан', typeof token, 'string');
check('токен != секрет', token === reqIssue.csrfSecret, false);

const verify = csrf.verify({});
const mkReq = (method, headers = {}, body = {}) => ({
  method, path: '/api/x', body, csrfSecret: reqIssue.csrfSecret,
  get: name => headers[String(name).toLowerCase()] || undefined
});

let nextCalled = false;
verify(mkReq('GET'), mkRes(), () => { nextCalled = true; });
check('GET проходит без токена', nextCalled, true);

nextCalled = false;
const resNoToken = mkRes();
verify(mkReq('POST'), resNoToken, () => { nextCalled = true; });
check('POST без токена отклонён', nextCalled, false);
check('код 403', resNoToken.statusCode, 403);

nextCalled = false;
verify(mkReq('POST', { 'x-csrf-token': token }), mkRes(), () => { nextCalled = true; });
check('POST с верным токеном проходит', nextCalled, true);

nextCalled = false;
const resBad = mkRes();
verify(mkReq('POST', { 'x-csrf-token': 'подделка' }), resBad, () => { nextCalled = true; });
check('неверный токен отклонён', nextCalled, false);
check('код 403 для неверного', resBad.statusCode, 403);

// Токен от другого секрета не подходит
const reqOther = { cookies: {}, method: 'GET' };
const resOther = mkRes();
ensure(reqOther, resOther, () => {});
csrf.tokenHandler(reqOther, resOther);
nextCalled = false;
verify(mkReq('POST', { 'x-csrf-token': resOther.body.csrfToken }), mkRes(),
  () => { nextCalled = true; });
check('токен чужой сессии отклонён', nextCalled, false);

// Проверка Origin
nextCalled = false;
const verifyOrigin = csrf.verify({ allowedOrigins: ['https://flixgame.example'] });
verifyOrigin(mkReq('POST', { 'x-csrf-token': token, origin: 'https://evil.example' }),
  mkRes(), () => { nextCalled = true; });
check('чужой Origin отклонён', nextCalled, false);

nextCalled = false;
verifyOrigin(mkReq('POST', { 'x-csrf-token': token, origin: 'https://flixgame.example' }),
  mkRes(), () => { nextCalled = true; });
check('свой Origin проходит', nextCalled, true);

/* ══════════ RATE LIMITING (пункт 2) ══════════ */
group('9. Rate limiting');
check('IP хешируется', rl.hashIp('1.2.3.4').includes('1.2.3.4'), false);
check('хеш стабилен', rl.hashIp('1.2.3.4'), rl.hashIp('1.2.3.4'));
check('разные IP → разные хеши', rl.hashIp('1.2.3.4') === rl.hashIp('5.6.7.8'), false);

/* Middleware стал асинхронным: хранилище может быть Redis, а он
   отвечает по сети. Тесты ниже соответственно ждут результата. */
const limiter = rl.rateLimit({ name: 'test', max: 3, windowMs: 60000, lockMs: 60000 });
const mkLimitReq = ip => ({ ip, body: {}, connection: {} });

async function runRateLimitTests() {
  check('без REDIS_URL используется память', rl.storeName(), 'memory');

  let allowedCount = 0;
  for (let i = 0; i < 5; i++) {
    const res = mkRes();
    await limiter(mkLimitReq('9.9.9.9'), res, () => { allowedCount++; });
  }
  check('пропущено ровно max=3', allowedCount, 3);

  const resLimited = mkRes();
  await limiter(mkLimitReq('9.9.9.9'), resLimited, () => {});
  check('после лимита → 429', resLimited.statusCode, 429);
  check('есть Retry-After', typeof resLimited.headers['Retry-After'], 'string');
  check('код ошибки', resLimited.body.error, 'RATE_LIMITED');

  let otherAllowed = 0;
  await limiter(mkLimitReq('8.8.8.8'), mkRes(), () => { otherAllowed++; });
  check('другой IP не задет', otherAllowed, 1);

  // Ключ строится из хеша IP, сырой адрес в него не попадает
  const keyed = rl.buildKey('login', { ip: '1.1.1.1', body: {} }, () => 'user@example.com');
  check('ключ содержит имя лимита', keyed.startsWith('login:'), true);
  check('ключ не содержит сырой IP', keyed.includes('1.1.1.1'), false);
  check('ключ содержит доп. признак', keyed.endsWith(':user@example.com'), true);

  /* Хранилище напрямую: интерфейс одинаков у памяти и у Redis. */
  const store = rl.store;
  await store.reset('direct-test');
  const first = await store.consume('direct-test', { max: 2, windowMs: 60000, lockMs: 60000 });
  check('store.consume пропускает', first.allowed, true);
  check('store.consume считает остаток', first.remaining, 1);
  await store.consume('direct-test', { max: 2, windowMs: 60000, lockMs: 60000 });
  const blocked = await store.consume('direct-test', { max: 2, windowMs: 60000, lockMs: 60000 });
  check('store.consume блокирует', blocked.allowed, false);
  check('store.consume даёт retryAfterMs', blocked.retryAfterMs > 0, true);
}

/* ── Итог ── */
runRateLimitTests().then(() => {
console.log('\n' + '═'.repeat(58));
if (fails.length) {
  console.log('ПРОВАЛЕНО:\n' + fails.join('\n'));
  console.log('═'.repeat(58));
}
console.log(`Пройдено: ${passed}   Провалено: ${failed}`);
console.log('═'.repeat(58));
process.exit(failed ? 1 : 0);
}).catch(err => { console.error('СБОЙ:', err); process.exit(1); });
