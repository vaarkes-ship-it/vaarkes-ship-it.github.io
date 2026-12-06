/* ══════════════════════════════════════════════════════════════════
   ДВУХФАКТОРНАЯ АУТЕНТИФИКАЦИЯ (TOTP)  (ШАГ 10)
   ──────────────────────────────────────────────────────────────────
   Секрет TOTP хранится в БД ЗАШИФРОВАННЫМ (AES-256-GCM). Дамп базы
   без ключа шифрования не даёт возможности генерировать коды —
   иначе 2FA защищает ровно до первой утечки таблицы users.

   Промежуточный токен между вводом пароля и вводом кода —
   подписанный HMAC и короткоживущий, состояния на сервере не держит.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const crypto = require('crypto');
const otplib = require('otplib');

const ISSUER = 'FLIXGAME';
const TEMP_TOKEN_TTL_MS = 5 * 60 * 1000;

/* Ключ шифрования секретов. Отдельный от SESSION_SECRET: у них разный
   срок жизни — сессионный секрет можно ротировать в любой момент,
   а смена этого ключа сломает 2FA у всех сразу. */
const RAW_KEY = process.env.TOTP_ENCRYPTION_KEY || process.env.CSRF_SECRET || '';
if (!RAW_KEY || RAW_KEY.length < 32) {
  throw new Error('TOTP_ENCRYPTION_KEY (или CSRF_SECRET) должен быть не короче 32 символов');
}
const KEY = crypto.createHash('sha256').update(RAW_KEY).digest();

/* Допускаем один шаг (30 с) в обе стороны: часы на телефоне почти
   всегда немного расходятся с сервером. Шире окно делать нельзя —
   оно прямо увеличивает шанс подбора. */
const TOTP_OPTIONS = { strategy: 'totp', period: 30, digits: 6, algorithm: 'sha1' };
const TOLERANCE = { afterTimeSteps: 1, beforeTimeSteps: 1 };

/* ── Шифрование секрета ────────────────────────────────────────── */
function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  // iv.tag.ciphertext — всё, что нужно для расшифровки, в одной строке
  return [iv.toString('base64url'), tag.toString('base64url'), enc.toString('base64url')].join('.');
}

function decryptSecret(stored) {
  if (!stored || typeof stored !== 'string') return null;
  const parts = stored.split('.');
  if (parts.length !== 3) return null;
  try {
    const [iv, tag, data] = parts.map(p => Buffer.from(p, 'base64url'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch (err) {
    // Неверный тег означает подмену или смену ключа
    return null;
  }
}

/* ── Секрет и otpauth-ссылка ─────────────────────────────────────
   API otplib 13 отличается от 12: вместо объекта authenticator —
   отдельные функции, а verifySync возвращает { valid, delta }. */
const generateSecret = () => otplib.generateSecret({ length: 20 });

const buildUri = (secret, accountLabel) =>
  otplib.generateURI({ ...TOTP_OPTIONS, issuer: ISSUER, label: accountLabel, secret });

/** Проверка кода. Отклоняет всё, что не 6 цифр, до обращения к otplib. */
function verifyCode(secret, code) {
  if (!secret) return false;
  const value = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(value)) return false;
  try {
    const result = otplib.verifySync({ ...TOTP_OPTIONS, ...TOLERANCE, secret, token: value });
    return Boolean(result && result.valid);
  } catch (err) {
    return false;
  }
}

/** Текущий код — нужен тестам и отладке, в маршрутах не используется. */
function currentCode(secret) {
  return otplib.generateSync({ ...TOTP_OPTIONS, secret });
}

/* ── Промежуточный токен (пароль введён, код — ещё нет) ────────── */
function sign(payload) {
  return crypto.createHmac('sha256', RAW_KEY).update(payload).digest('base64url');
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function issueTempToken(userId) {
  const payload = Buffer.from(JSON.stringify({
    uid: userId,
    exp: Date.now() + TEMP_TOKEN_TTL_MS,
    n: crypto.randomBytes(9).toString('base64url')
  })).toString('base64url');
  return payload + '.' + sign(payload);
}

/** @returns {{ok:boolean, userId?:number, reason?:string}} */
function verifyTempToken(token) {
  if (typeof token !== 'string') return { ok: false, reason: 'BAD_TOKEN' };
  const dot = token.lastIndexOf('.');
  if (dot < 1) return { ok: false, reason: 'BAD_TOKEN' };

  const payload = token.slice(0, dot);
  if (!safeEqual(sign(payload), token.slice(dot + 1))) {
    return { ok: false, reason: 'BAD_SIGNATURE' };
  }
  let data;
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch (err) {
    return { ok: false, reason: 'BAD_PAYLOAD' };
  }
  if (!data || typeof data.uid !== 'number') return { ok: false, reason: 'BAD_PAYLOAD' };
  if (Date.now() > data.exp) return { ok: false, reason: 'EXPIRED' };
  return { ok: true, userId: data.uid };
}

module.exports = {
  generateSecret, buildUri, verifyCode, currentCode,
  encryptSecret, decryptSecret,
  issueTempToken, verifyTempToken,
  TEMP_TOKEN_TTL_MS
};
