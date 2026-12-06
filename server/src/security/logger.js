/* ══════════════════════════════════════════════════════════════════
   ЛОГИРОВАНИЕ ДЕЙСТВИЙ  (пункт 8)
   ──────────────────────────────────────────────────────────────────
   Два назначения:
     • расследование инцидентов (кто, что, когда, откуда);
     • регуляторные требования к игорным операторам.

   Принципы:
     • PII в лог не попадает: IP хешируется, email/пароли вырезаются;
     • пишем и в JSONL-файл, и в БД (файл переживёт падение БД);
     • структурированный JSON, а не свободный текст — иначе логи
       невозможно ни искать, ни агрегировать.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const path = require('path');
const { hashIp, clientIp } = require('./rateLimit');

const LOG_DIR = process.env.LOG_DIR || path.join(__dirname, '..', '..', 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, security: 50 };
const MIN_LEVEL = LEVELS[process.env.LOG_LEVEL] || LEVELS.info;

// Ключи, которые никогда не попадают в лог целиком
const PII_KEYS = /pass|pwd|secret|token|email|phone|card|cvv|iban|otp|csrf/i;

function scrub(value, depth = 0) {
  if (depth > 4) return '<глубоко>';
  if (value === null || value === undefined) return null;

  if (Array.isArray(value)) return value.slice(0, 20).map(v => scrub(v, depth + 1));

  if (typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value).slice(0, 30)) {
      out[key] = PII_KEYS.test(key)
        ? (typeof val === 'string' ? `<скрыто:${val.length}>` : '<скрыто>')
        : scrub(val, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') return value.slice(0, 500);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  return String(value).slice(0, 200);
}

let dbRef = null;
/** БД подключается позже, чтобы не было циклической зависимости модулей. */
function attachDb(db) { dbRef = db; }

function currentLogFile() {
  const day = new Date().toISOString().slice(0, 10);
  return path.join(LOG_DIR, `audit-${day}.jsonl`);
}

function write(level, event, data = {}) {
  if ((LEVELS[level] || 0) < MIN_LEVEL) return;

  const entry = {
    ts: Date.now(),
    time: new Date().toISOString(),
    level,
    event: String(event).slice(0, 64),
    userId: data.userId ?? null,
    ipHash: data.ipHash ?? null,
    sessionId: data.sessionId ?? null,
    meta: scrub(data.meta || {})
  };

  // JSONL — по объекту на строку: удобно грепать и скармливать в ELK/Loki
  try {
    fs.appendFileSync(currentLogFile(), JSON.stringify(entry) + '\n');
  } catch (err) {
    console.error('[logger] запись в файл не удалась:', err.message);
  }

  if (dbRef) {
    try {
      dbRef.writeAudit(entry);
    } catch (err) {
      console.error('[logger] запись в БД не удалась:', err.message);
    }
  }

  if (process.env.NODE_ENV !== 'production') {
    console.log(`[${level}] ${entry.event}`, entry.meta);
  }
}

const logger = {
  attachDb,
  debug: (event, data) => write('debug', event, data),
  info: (event, data) => write('info', event, data),
  warn: (event, data) => write('warn', event, data),
  error: (event, data) => write('error', event, data),
  security: (event, data) => write('security', event, data),

  /** Достаёт из запроса безопасный контекст для лога. */
  ctx(req, meta = {}) {
    return {
      userId: req.session?.userId ?? null,
      ipHash: hashIp(clientIp(req)),
      sessionId: req.session?.id ?? null,
      meta: {
        method: req.method,
        path: req.path,
        ua: String(req.get('user-agent') || '').slice(0, 200),
        ...meta
      }
    };
  }
};

/** Middleware: пишет каждый запрос и его исход. */
function requestLogger(req, res, next) {
  const started = Date.now();

  res.on('finish', () => {
    const duration = Date.now() - started;

    // Уровень выбираем по коду ответа: 4xx/5xx интереснее 200
    let level = 'info';
    if (res.statusCode >= 500) level = 'error';
    else if (res.statusCode === 429 || res.statusCode === 403) level = 'security';
    else if (res.statusCode >= 400) level = 'warn';

    // Обычную статику не логируем — иначе журнал утонет в шуме
    if (level === 'info' && !req.path.startsWith('/api/')) return;

    write(level, req.securityEvent || 'http.request', logger.ctx(req, {
      status: res.statusCode,
      durationMs: duration
    }));
  });

  next();
}

module.exports = { logger, requestLogger, scrub };
