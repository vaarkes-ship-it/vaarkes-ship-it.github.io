/* ══════════════════════════════════════════════════════════════════
   RATE LIMITING  (пункт 2, ШАГ 2)
   ──────────────────────────────────────────────────────────────────
   Скользящее окно + прогрессивная блокировка.

   Хранилище выбирается автоматически (см. rateLimitStore.js):
     • REDIS_URL задан → Redis, общий для всех инстансов;
     • не задан        → память процесса.

   ⚠️  Без Redis при нескольких инстансах (pm2 cluster, несколько
   подов) каждый процесс ведёт свой счёт, и фактический лимит
   умножается на их число. Для продакшена задайте REDIS_URL.

   Ключ — хеш IP, а не сам IP: журнал лимитов не должен быть
   базой персональных данных.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const crypto = require('crypto');
const { createStore } = require('./rateLimitStore');

const IP_SALT = process.env.IP_HASH_SALT || crypto.randomBytes(16).toString('hex');

/** Хеш IP — для ключей и логов. Сам IP нигде не сохраняем. */
function hashIp(ip) {
  return crypto.createHmac('sha256', IP_SALT).update(String(ip)).digest('hex').slice(0, 32);
}

/**
 * Реальный IP клиента. За прокси берём X-Forwarded-For, но ТОЛЬКО
 * если приложение запущено с trust proxy — иначе заголовок
 * подделывается и лимит обходится одной строкой.
 */
function clientIp(req) {
  return req.ip || (req.connection && req.connection.remoteAddress) || 'unknown';
}

/* Хранилище создаётся один раз на процесс */
const store = createStore(msg => {
  if (process.env.NODE_ENV !== 'test') console.log(msg);
});

const storeName = () => store.name;

/** Собирает ключ лимита. Вынесено, чтобы release/reset строили тот же. */
function buildKey(name, req, keyFn) {
  const ipKey = hashIp(clientIp(req));
  const extra = keyFn ? String(keyFn(req) || '') : '';
  return `${name}:${ipKey}:${extra}`;
}

/**
 * @param {object} opts
 * @param {string} opts.name      — имя лимита (входит в ключ)
 * @param {number} opts.max       — попыток за окно
 * @param {number} opts.windowMs  — размер окна
 * @param {number} opts.lockMs    — блокировка после превышения
 * @param {function} [opts.keyFn] — чем ещё различать клиентов (например, email)
 */
function rateLimit({ name, max, windowMs, lockMs, keyFn }) {
  /* Middleware стал асинхронным: Redis отвечает по сети. Express это
     поддерживает — важно лишь, чтобы next() вызывался ровно один раз. */
  return async (req, res, next) => {
    const key = buildKey(name, req, keyFn);

    let result;
    try {
      result = await store.consume(key, { max, windowMs, lockMs });
    } catch (err) {
      /* Хранилище отказало целиком. Пропускаем запрос: остановить
         весь трафик из-за сбоя счётчика хуже, чем на время
         остаться без лимита. Событие видно в журнале. */
      console.error('[rateLimit] хранилище недоступно:', err.message);
      return next();
    }

    if (!result.allowed) {
      const retryAfter = Math.ceil(result.retryAfterMs / 1000);
      res.set('Retry-After', String(retryAfter));
      req.securityEvent = 'rate_limit.exceeded';
      return res.status(429).json({
        error: 'RATE_LIMITED',
        message: `Слишком много запросов. Повторите через ${retryAfter} с.`,
        retryAfter
      });
    }

    res.set('X-RateLimit-Limit', String(max));
    res.set('X-RateLimit-Remaining', String(Math.max(0, result.remaining)));
    next();
  };
}

/* ── Готовые профили ──────────────────────────────────────────────
   Пороги можно переопределить окружением: это политика, а не логика.
   Значения по умолчанию — рабочие, менять их не обязательно. */

function envInt(name, fallback) {
  const raw = parseInt(process.env[name], 10);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

// Регистрация: 3 попытки за 10 минут, затем блок на 15
const registerLimit = rateLimit({
  name: 'register', max: envInt('RATE_REGISTER_MAX', 3),
  windowMs: 10 * 60 * 1000, lockMs: 15 * 60 * 1000
});

/* Вход: 5 за 5 минут, блок на 10.
   Ключ включает логин — иначе один атакующий из-за NAT заблокирует
   вход всем пользователям того же провайдера. */
const loginLimit = rateLimit({
  name: 'login', max: envInt('RATE_LOGIN_MAX', 5),
  windowMs: 5 * 60 * 1000, lockMs: 10 * 60 * 1000,
  keyFn: req => (req.body && typeof req.body.identifier === 'string'
    ? req.body.identifier.slice(0, 100).toLowerCase() : '')
});


/* Регистрация: не больше 3 аккаунтов с одного IP за сутки.
   Отдельно от registerLimit — тот про частоту попыток, этот про
   общее число созданных аккаунтов. Ключ без email: считаем
   именно адрес, а не конкретную форму. */
const registerDailyLimit = rateLimit({
  name: 'register_daily',
  max: envInt('RATE_REGISTER_DAILY_MAX', 3),
  windowMs: 24 * 60 * 60 * 1000,
  lockMs: 24 * 60 * 60 * 1000
});

/* Запрос капчи: 20 в час. Без лимита форму опрашивают, пока
   не выпадет пример, который умеет решать скрипт. */
const captchaLimit = rateLimit({
  name: 'captcha',
  max: envInt('RATE_CAPTCHA_MAX', 20),
  windowMs: 60 * 60 * 1000,
  lockMs: 15 * 60 * 1000
});
const searchLimit = rateLimit({
  name: 'search', max: 60, windowMs: 60 * 1000, lockMs: 30 * 1000
});

const betLimit = rateLimit({
  name: 'bet', max: 60, windowMs: 60 * 1000, lockMs: 60 * 1000
});

const apiLimit = rateLimit({
  name: 'api', max: 120, windowMs: 60 * 1000, lockMs: 60 * 1000
});

const logLimit = rateLimit({
  name: 'log', max: 30, windowMs: 60 * 1000, lockMs: 60 * 1000
});

module.exports = {
  rateLimit, hashIp, clientIp, buildKey, store, storeName,
  registerLimit, registerDailyLimit, captchaLimit,
  loginLimit, searchLimit, betLimit, apiLimit, logLimit
};
