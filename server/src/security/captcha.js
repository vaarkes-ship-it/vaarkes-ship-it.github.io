/* ══════════════════════════════════════════════════════════════════
   CAPTCHA — ЗАЩИТА ОТ БОТОВ  (пункт 9)
   ──────────────────────────────────────────────────────────────────
   Два режима:

   1) BUILTIN — встроенная арифметическая задача. Челлендж
      подписывается HMAC и не хранится на сервере: состояние не нужно,
      значит, работает при любом числе инстансов. Ответ в токене лежит
      хешем, поэтому по токену задачу не решить.

   2) EXTERNAL — hCaptcha / Cloudflare Turnstile / reCAPTCHA.
      Включается через CAPTCHA_PROVIDER + CAPTCHA_SECRET.

   ⚠️  Встроенная капча останавливает массовые скрипты, но не целевую
   атаку с OCR/LLM. Для боевого казино нужен внешний провайдер —
   переключение здесь однострочное.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const crypto = require('crypto');

const SECRET = process.env.CAPTCHA_SECRET_KEY || process.env.CSRF_SECRET;
const PROVIDER = (process.env.CAPTCHA_PROVIDER || 'builtin').toLowerCase();
const EXTERNAL_SECRET = process.env.CAPTCHA_SECRET;
const TTL_MS = 5 * 60 * 1000;

if (!SECRET || SECRET.length < 32) {
  throw new Error('CAPTCHA_SECRET_KEY (или CSRF_SECRET) должен быть не короче 32 символов');
}

const VERIFY_URLS = {
  hcaptcha:   'https://api.hcaptcha.com/siteverify',
  turnstile:  'https://challenges.cloudflare.com/turnstile/v0/siteverify',
  recaptcha:  'https://www.google.com/recaptcha/api/siteverify'
};

/* ═════════════════════════════════════════════
   ВСТРОЕННАЯ КАПЧА
   ═════════════════════════════════════════════ */

const sign = payload =>
  crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');

const hashAnswer = (answer, nonce) =>
  crypto.createHmac('sha256', SECRET).update(nonce + ':' + answer).digest('base64url');

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/** Криптостойкое целое в [0, max). Math.random для капчи не годится. */
function randomInt(max) {
  return crypto.randomInt(0, max);
}

/**
 * Выдаёт задачу и подписанный токен.
 * @returns {{question:string, token:string, expiresIn:number}}
 */
function issueChallenge() {
  const op = randomInt(2) === 0 ? '+' : '−';
  let a, b;
  if (op === '+') { a = randomInt(9) + 1; b = randomInt(9) + 1; }
  else            { a = randomInt(9) + 6; b = randomInt(5) + 1; }   // результат >= 0

  const answer = op === '+' ? a + b : a - b;
  const nonce = crypto.randomBytes(12).toString('base64url');
  const exp = Date.now() + TTL_MS;

  const payload = Buffer.from(JSON.stringify({
    n: nonce, e: exp, h: hashAnswer(answer, nonce)
  })).toString('base64url');

  return {
    question: `${a} ${op} ${b} = ?`,
    token: payload + '.' + sign(payload),
    expiresIn: Math.floor(TTL_MS / 1000)
  };
}

/**
 * Проверяет ответ против токена.
 * @returns {{ok:boolean, reason?:string}}
 */
function verifyBuiltin(token, answer) {
  if (typeof token !== 'string' || typeof answer !== 'string') {
    return { ok: false, reason: 'BAD_INPUT' };
  }
  if (!/^-?\d{1,3}$/.test(answer.trim())) return { ok: false, reason: 'BAD_ANSWER_FORMAT' };

  const dot = token.lastIndexOf('.');
  if (dot < 1) return { ok: false, reason: 'BAD_TOKEN' };

  const payload = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  if (!safeEqual(sign(payload), signature)) return { ok: false, reason: 'BAD_SIGNATURE' };

  let data;
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'BAD_PAYLOAD' };
  }

  if (!data || typeof data.e !== 'number' || Date.now() > data.e) {
    return { ok: false, reason: 'EXPIRED' };
  }
  if (!safeEqual(hashAnswer(answer.trim(), data.n), data.h)) {
    return { ok: false, reason: 'WRONG_ANSWER' };
  }
  return { ok: true };
}

/* ═════════════════════════════════════════════
   ВНЕШНИЙ ПРОВАЙДЕР
   ═════════════════════════════════════════════ */

async function verifyExternal(responseToken, remoteIp) {
  const url = VERIFY_URLS[PROVIDER];
  if (!url || !EXTERNAL_SECRET) return { ok: false, reason: 'PROVIDER_NOT_CONFIGURED' };
  if (typeof responseToken !== 'string' || !responseToken) {
    return { ok: false, reason: 'BAD_INPUT' };
  }

  const body = new URLSearchParams({ secret: EXTERNAL_SECRET, response: responseToken });
  if (remoteIp) body.set('remoteip', remoteIp);

  try {
    // Таймаут обязателен: без него зависший провайдер вешает регистрацию
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: controller.signal
    });
    clearTimeout(timer);

    const data = await res.json();
    return data.success
      ? { ok: true }
      : { ok: false, reason: 'PROVIDER_REJECTED', codes: data['error-codes'] };
  } catch (err) {
    // Провайдер недоступен — НЕ пропускаем запрос. Fail-open здесь
    // означал бы, что достаточно задудосить провайдера, чтобы снять капчу.
    return { ok: false, reason: 'PROVIDER_UNAVAILABLE' };
  }
}

/* ═════════════════════════════════════════════
   ЕДИНАЯ ТОЧКА ВХОДА
   ═════════════════════════════════════════════ */

async function verify({ token, answer, providerResponse, remoteIp }) {
  if (PROVIDER === 'builtin') return verifyBuiltin(token, answer);
  return verifyExternal(providerResponse, remoteIp);
}

/* ── Дополнительные сигналы ботов ──────────────────────────────── */

/** Honeypot: скрытое поле, которое заполняют только автозаполнители. */
function checkHoneypot(value) {
  return value === undefined || value === null || String(value).trim() === '';
}

/** Форма, отправленная быстрее порога, — почти наверняка скрипт. */
function checkTiming(startedAt, minMs = 2000) {
  const start = Number(startedAt);
  if (!Number.isFinite(start)) return false;
  const elapsed = Date.now() - start;
  return elapsed >= minMs && elapsed < 60 * 60 * 1000;
}

module.exports = {
  issueChallenge, verify, verifyBuiltin, verifyExternal,
  checkHoneypot, checkTiming, PROVIDER
};
