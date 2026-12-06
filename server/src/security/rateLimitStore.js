/* ══════════════════════════════════════════════════════════════════
   ХРАНИЛИЩА ДЛЯ RATE LIMITING  (ШАГ 2)
   ──────────────────────────────────────────────────────────────────
   Два взаимозаменяемых хранилища за одним интерфейсом:

     consume(key, {max, windowMs, lockMs})
       → { allowed, remaining, retryAfterMs }

   MemoryStore — по умолчанию, живёт в памяти процесса.
   RedisStore  — включается наличием REDIS_URL, общий для всех инстансов.

   Почему в Redis всё делается Lua-скриптом: между «посчитать попытки»
   и «добавить свою» проходит время, и два параллельных запроса
   успевают увидеть одно и то же число. Скрипт выполняется целиком
   и атомарно, поэтому гонки нет.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const crypto = require('crypto');

/* ═════════════════════════════════════════════
   ПАМЯТЬ ПРОЦЕССА
   ═════════════════════════════════════════════ */
class MemoryStore {
  constructor() {
    this.map = new Map();   // key -> { hits: number[], lockedUntil: number }

    // Без уборки Map растёт бесконечно и становится утечкой памяти
    this.timer = setInterval(() => this.cleanup(), 5 * 60 * 1000);
    if (this.timer.unref) this.timer.unref();
  }

  cleanup() {
    const now = Date.now();
    for (const [key, entry] of this.map) {
      const fresh = entry.hits.filter(t => now - t < 60 * 60 * 1000);
      if (!fresh.length && entry.lockedUntil < now) this.map.delete(key);
      else entry.hits = fresh;
    }
  }

  async consume(key, { max, windowMs, lockMs }) {
    const now = Date.now();
    let entry = this.map.get(key);
    if (!entry) { entry = { hits: [], lockedUntil: 0 }; this.map.set(key, entry); }

    if (entry.lockedUntil > now) {
      return { allowed: false, remaining: 0, retryAfterMs: entry.lockedUntil - now };
    }

    entry.hits = entry.hits.filter(t => now - t < windowMs);

    if (entry.hits.length >= max) {
      entry.lockedUntil = now + lockMs;
      entry.hits = [];
      return { allowed: false, remaining: 0, retryAfterMs: lockMs };
    }

    entry.hits.push(now);
    return { allowed: true, remaining: max - entry.hits.length, retryAfterMs: 0 };
  }

  /** Возвращает попытку обратно — например, при «холостой» проверке. */
  async release(key) {
    const entry = this.map.get(key);
    if (entry && entry.hits.length) entry.hits.pop();
  }

  async reset(key) { this.map.delete(key); }

  get name() { return 'memory'; }
}

/* ═════════════════════════════════════════════
   REDIS
   ═════════════════════════════════════════════ */

/* Скользящее окно на ZSET + отдельный ключ блокировки.
   Возвращает { allowed, remaining, retryAfterMs }. */
const CONSUME_SCRIPT = `
local zkey    = KEYS[1]
local lockkey = KEYS[2]
local now     = tonumber(ARGV[1])
local window  = tonumber(ARGV[2])
local max     = tonumber(ARGV[3])
local lockMs  = tonumber(ARGV[4])
local member  = ARGV[5]

local lockTtl = redis.call('PTTL', lockkey)
if lockTtl > 0 then
  return {0, 0, lockTtl}
end

redis.call('ZREMRANGEBYSCORE', zkey, 0, now - window)
local count = redis.call('ZCARD', zkey)

if count >= max then
  redis.call('SET', lockkey, 1, 'PX', lockMs)
  redis.call('DEL', zkey)
  return {0, 0, lockMs}
end

redis.call('ZADD', zkey, now, member)
redis.call('PEXPIRE', zkey, window)
return {1, max - count - 1, 0}
`;

class RedisStore {
  constructor(url, fallback, log) {
    const Redis = require('ioredis');
    this.fallback = fallback;
    this.log = log || (() => {});
    this.healthy = false;

    this.client = new Redis(url, {
      // Не копим запросы в очереди, пока соединения нет: при недоступном
      // Redis они должны сразу уходить в fallback, а не висеть
      enableOfflineQueue: false,
      maxRetriesPerRequest: 2,
      lazyConnect: false,
      retryStrategy: attempt => Math.min(attempt * 500, 5000)
    });

    this.client.on('ready', () => {
      this.healthy = true;
      this.log('[rateLimit] Redis подключён');
    });
    this.client.on('error', err => {
      if (this.healthy) this.log('[rateLimit] Redis отвалился: ' + err.message);
      this.healthy = false;
    });

    this.client.defineCommand('rlConsume', { numberOfKeys: 2, lua: CONSUME_SCRIPT });
  }

  async consume(key, opts) {
    /* Redis недоступен — считаем в памяти. Отказ в обслуживании всем
       подряд хуже, чем временно менее точный лимит; полное отключение
       лимита было бы хуже обоих. */
    if (!this.healthy) return this.fallback.consume(key, opts);

    try {
      const member = Date.now() + ':' + crypto.randomBytes(6).toString('hex');
      const [allowed, remaining, retryAfterMs] = await this.client.rlConsume(
        'rl:' + key, 'rl:lock:' + key,
        Date.now(), opts.windowMs, opts.max, opts.lockMs, member
      );
      return {
        allowed: allowed === 1,
        remaining: Number(remaining),
        retryAfterMs: Number(retryAfterMs)
      };
    } catch (err) {
      this.log('[rateLimit] ошибка Redis, считаем в памяти: ' + err.message);
      return this.fallback.consume(key, opts);
    }
  }

  async release(key) {
    if (!this.healthy) return this.fallback.release(key);
    try {
      // Убираем последнюю по времени запись окна
      await this.client.zremrangebyrank('rl:' + key, -1, -1);
    } catch (err) {
      return this.fallback.release(key);
    }
  }

  async reset(key) {
    if (!this.healthy) return this.fallback.reset(key);
    try {
      await this.client.del('rl:' + key, 'rl:lock:' + key);
    } catch (err) { /* не критично */ }
  }

  get name() { return this.healthy ? 'redis' : 'redis(fallback:memory)'; }

  async close() {
    try { await this.client.quit(); } catch (e) { /* уже закрыт */ }
  }
}

/* ═════════════════════════════════════════════
   ВЫБОР ХРАНИЛИЩА
   ═════════════════════════════════════════════ */
function createStore(log) {
  const memory = new MemoryStore();
  const url = process.env.REDIS_URL;

  if (!url) return memory;

  try {
    return new RedisStore(url, memory, log);
  } catch (err) {
    (log || console.warn)('[rateLimit] не удалось поднять Redis: ' + err.message);
    return memory;
  }
}

module.exports = { createStore, MemoryStore, RedisStore };
