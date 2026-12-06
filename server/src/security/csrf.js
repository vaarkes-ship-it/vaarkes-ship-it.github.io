/* ══════════════════════════════════════════════════════════════════
   CSRF-ЗАЩИТА  (пункт 7)
   ──────────────────────────────────────────────────────────────────
   Схема: signed double-submit cookie.

   1. Сервер кладёт случайный секрет в httpOnly-cookie (JS его не видит).
   2. GET /api/csrf-token отдаёт производный токен = HMAC(секрет).
   3. Клиент шлёт токен в заголовке X-CSRF-Token.
   4. Сервер сверяет заголовок с HMAC от cookie.

   Почему это работает: чужой сайт может заставить браузер отправить
   cookie (они уходят автоматически), но НЕ может прочитать её и не
   может выставить произвольный заголовок в cross-origin запросе —
   это запрещает Same-Origin Policy.

   Сравнение — только timingSafeEqual: обычное === утекает информацию
   через время выполнения и позволяет подбирать токен побайтово.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const crypto = require('crypto');

const COOKIE_NAME = 'fg_csrf';
const HEADER_NAME = 'x-csrf-token';
const SECRET = process.env.CSRF_SECRET;

if (!SECRET || SECRET.length < 32) {
  throw new Error(
    'CSRF_SECRET не задан или короче 32 символов. ' +
    'Сгенерируйте: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'
  );
}

/** Токен = HMAC(секрет из cookie). Из токена секрет не восстанавливается. */
function deriveToken(cookieSecret) {
  return crypto.createHmac('sha256', SECRET).update(cookieSecret).digest('base64url');
}

function issueSecret() {
  return crypto.randomBytes(32).toString('base64url');
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  // timingSafeEqual падает на разной длине — сравниваем её отдельно.
  // Длина токена не секрет, так что утечки здесь нет.
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/** Middleware: гарантирует наличие cookie с секретом. */
function ensureSecret(isProduction) {
  return (req, res, next) => {
    let secret = req.cookies && req.cookies[COOKIE_NAME];
    if (!secret || secret.length < 32) {
      secret = issueSecret();
      res.cookie(COOKIE_NAME, secret, {
        httpOnly: true,               // JS не читает — значит, и XSS не украдёт
        secure: isProduction,         // только по HTTPS в проде
        sameSite: 'lax',              // блокирует отправку при cross-site POST
        path: '/',
        maxAge: 12 * 60 * 60 * 1000   // 12 часов
      });
    }
    req.csrfSecret = secret;
    next();
  };
}

/** Обработчик GET /api/csrf-token */
function tokenHandler(req, res) {
  res.set('Cache-Control', 'no-store');
  res.json({ csrfToken: deriveToken(req.csrfSecret) });
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Middleware: проверяет токен на всех изменяющих запросах. */
function verify(options = {}) {
  const skip = new Set(options.skip || []);

  return (req, res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    if (skip.has(req.path)) return next();

    const secret = req.csrfSecret;
    const provided = req.get(HEADER_NAME) ||
                     (req.body && typeof req.body._csrf === 'string' ? req.body._csrf : '');

    if (!secret || !provided || !safeEqual(deriveToken(secret), provided)) {
      req.securityEvent = 'csrf.rejected';
      return res.status(403).json({ error: 'CSRF_INVALID', message: 'Проверка CSRF не пройдена' });
    }

    // Дополнительно сверяем Origin/Referer: перехватывает случаи,
    // когда токен утёк, но запрос идёт с чужого сайта.
    const origin = req.get('origin') || req.get('referer');
    if (origin && options.allowedOrigins && options.allowedOrigins.length) {
      let host;
      try { host = new URL(origin).origin; } catch { host = null; }
      if (!host || !options.allowedOrigins.includes(host)) {
        req.securityEvent = 'csrf.bad_origin';
        return res.status(403).json({ error: 'BAD_ORIGIN', message: 'Недопустимый источник запроса' });
      }
    }

    next();
  };
}

module.exports = { ensureSecret, tokenHandler, verify, COOKIE_NAME, HEADER_NAME };
