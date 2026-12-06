/* ══════════════════════════════════════════════════════════════════
   ОБЩЕЕ ДЛЯ E2E
   ──────────────────────────────────────────────────────────────────
   Регистрация и вход требуют CSRF-токена и решённой капчи. Держим
   это в одном месте: иначе каждый тест обрастает одинаковыми
   двадцатью строками подготовки.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const path = require('path');

/** Уникальный email на прогон: база живёт дольше одного теста. */
let seq = 0;
function uniqueEmail(prefix) {
  seq += 1;
  return (prefix || 'e2e') + '-' + seq + '-' + process.pid + '@example.com';
}

function uniquePhone() {
  seq += 1;
  return '+7900' + String(1000000 + (seq * 37 + process.pid) % 8999999);
}

/** Пароль, проходящий все правила validatePassword. */
const PASSWORD = 'Str0ng!Passw0rd#2026';

/** Совершеннолетний по умолчанию: регистрация требует 18+. */
const BIRTHDATE = '1990-05-05';

/**
 * Токен CSRF из cookie-контекста запроса.
 * Возвращает строку — все изменяющие запросы обязаны её слать.
 */
async function csrfToken(request) {
  const res = await request.get('/api/csrf-token');
  const body = await res.json();
  return body.csrfToken;
}

/**
 * Решает встроенную капчу.
 * ⚠️ Минус в вопросе — типографский U+2212, а не дефис: сравнивать
 * с '-' бесполезно, поэтому всё, что не плюс, считаем вычитанием.
 */
async function solveCaptcha(request) {
  const res = await request.get('/api/auth/captcha');
  const body = await res.json();
  const match = String(body.question).match(/([0-9]+) (.) ([0-9]+)/);
  if (!match) throw new Error('Капча не разобрана: ' + body.question);

  const a = Number(match[1]);
  const b = Number(match[3]);
  const answer = match[2] === '+' ? a + b : a - b;

  return { token: body.token, answer: String(answer) };
}

/** Регистрирует игрока. Возвращает { response, email, password, body }. */
async function register(request, overrides) {
  const token = await csrfToken(request);
  const captcha = await solveCaptcha(request);
  const email = (overrides && overrides.email) || uniqueEmail();

  const data = Object.assign({
    email,
    phone: uniquePhone(),
    password: PASSWORD,
    currency: 'RUB',
    birthdate: BIRTHDATE,
    captchaToken: captcha.token,
    captchaAnswer: captcha.answer,
    // Пауза, которую сервер ждёт от живого человека
    formStartedAt: Date.now() - 5000
  }, overrides || {});

  const response = await request.post('/api/auth/register', {
    headers: { 'X-CSRF-Token': token },
    data
  });

  let body = null;
  try { body = await response.json(); } catch (err) { body = null; }

  return { response, body, email, password: data.password };
}

/** Вход. identifier — email или телефон. */
async function login(request, identifier, password) {
  const token = await csrfToken(request);
  const response = await request.post('/api/auth/login', {
    headers: { 'X-CSRF-Token': token },
    data: { identifier, password: password || PASSWORD }
  });

  let body = null;
  try { body = await response.json(); } catch (err) { body = null; }
  return { response, body };
}

/** Прямой доступ к тестовой базе — для выдачи роли и проверки записей. */
function openDb() {
  const Database = require('better-sqlite3');
  return new Database(path.join(__dirname, '..', '..', 'data', 'e2e.db'));
}

/* Адрес сервера повторяет playwright.config.js. Брать его из
   фикстуры request нельзя: baseURL там приватное поле, и опираться
   на него — значит сломаться на следующем обновлении Playwright. */
const BASE_URL = 'http://127.0.0.1:' + (Number(process.env.E2E_PORT) || 3210);

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
                   '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Отдельный контекст со своим хранилищем cookie.
 * Нужен там, где тест должен зайти «с чистого браузера»: сессия
 * из основной фикстуры иначе протекает между проверками.
 */
async function newContext() {
  const { request: apiRequest } = require('@playwright/test');
  return apiRequest.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { 'User-Agent': USER_AGENT }
  });
}

module.exports = {
  PASSWORD, BIRTHDATE, BASE_URL, USER_AGENT,
  uniqueEmail, uniquePhone,
  csrfToken, solveCaptcha, register, login, openDb, newContext
};
