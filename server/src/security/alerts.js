/* ══════════════════════════════════════════════════════════════════
   АЛЕРТЫ В TELEGRAM  (ШАГ 16)
   ──────────────────────────────────────────────────────────────────
   Оповещения смене о событиях, требующих человека: крупный выигрыш,
   крупный вывод, всплеск неудачных входов, новый KYC-документ.

   Правила, заложенные в модуль:
     • отправка никогда не роняет запрос — только логирует неудачу;
     • без токена в .env модуль молча выключен, а не падает;
     • персональные данные не уходят: только id, суммы и счётчики.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const { logger } = require('./logger');

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const CHAT_ID = process.env.TELEGRAM_CHAT_ID || '';
const ENABLED = Boolean(BOT_TOKEN && CHAT_ID);

/* Пороги срабатывания, в минорных единицах (копейках).

   Вывод описан двумя порогами намеренно. bigWithdrawal — сведение
   для смены: «прошла крупная заявка». suspiciousWithdrawal — уже
   требование посмотреть глазами до выплаты. Один порог не закрывает
   оба случая: опустишь — чат зальёт, поднимешь — пропустишь. */
const THRESHOLDS = {
  bigWinMinor: 5000000,               // 50 000 руб — крупный выигрыш
  bigWithdrawalMinor: 5000000,        // 50 000 руб — крупный вывод
  suspiciousWithdrawalMinor: 10000000, // 100 000 руб — вывод под ручную проверку
  failedLoginsPerHour: 50             // подбор паролей по всей платформе
};

/* Антиспам: одинаковые алерты не чаще раза в интервал.
   Без этого всплеск неудачных входов зальёт чат сотней сообщений. */
const COOLDOWN_MS = 60 * 1000;
const lastSent = new Map();

function onCooldown(key) {
  const now = Date.now();
  const prev = lastSent.get(key) || 0;
  if (now - prev < COOLDOWN_MS) return true;
  lastSent.set(key, now);
  return false;
}

// Периодическая уборка, иначе Map растёт бесконечно
setInterval(() => {
  const now = Date.now();
  for (const [key, ts] of lastSent) {
    if (now - ts > 10 * COOLDOWN_MS) lastSent.delete(key);
  }
}, 5 * 60 * 1000).unref();

/** Экранирование для parse_mode=HTML: сообщение содержит суммы и id. */
function esc(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const TEMPLATES = {
  big_win: d =>
    `🎰 <b>Крупный выигрыш</b>\nИгрок #${esc(d.userId)}\nИгра: ${esc(d.game)}\n` +
    `Сумма: <b>${esc(d.amount)} ${esc(d.currency)}</b>`,

  big_withdrawal: d =>
    `💸 <b>Крупный вывод</b>\nИгрок #${esc(d.userId)}\n` +
    `Сумма: <b>${esc(d.amount)} ${esc(d.currency)}</b>\nТребует подтверждения`,

  failed_logins: d =>
    `🛑 <b>Всплеск неудачных входов</b>\n` +
    `${esc(d.count)} попыток за ${esc(d.windowMinutes)} мин.\n` +
    `Возможен подбор паролей`,

  kyc_submitted: d =>
    `📄 <b>Новый документ KYC</b>\nИгрок #${esc(d.userId)}\n` +
    `Тип: ${esc(d.docType)}\nОжидает проверки`,

  fraud: d =>
    `⚠️ <b>Антифрод</b>\nИгрок #${esc(d.userId)}\nПричина: ${esc(d.reason)}\n` +
    `Сумма: ${esc(d.amount)} ${esc(d.currency)}`,

  suspicious_withdrawal: d =>
    `🚨 <b>Вывод под проверку</b>\nИгрок #${esc(d.userId)}\n` +
    `Сумма: <b>${esc(d.amount)} ${esc(d.currency)}</b>\n` +
    `Выше порога ручного контроля — не выплачивать без разбора`,

  server_error: d =>
    `💥 <b>Ошибка сервера</b>\nМаршрут: <code>${esc(d.path)}</code>\n` +
    `${esc(d.message)}`
};

/**
 * Отправляет алерт. Никогда не бросает исключение.
 * @param {string} type — ключ из TEMPLATES
 */
async function sendAlert(type, data = {}) {
  const template = TEMPLATES[type];
  if (!template) return { sent: false, reason: 'UNKNOWN_TYPE' };

  // Событие пишем в журнал всегда, даже когда Telegram не настроен
  logger.security('alert.' + type, { meta: data });

  if (!ENABLED) return { sent: false, reason: 'NOT_CONFIGURED' };
  if (onCooldown(type + ':' + (data.userId || ''))) {
    return { sent: false, reason: 'COOLDOWN' };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);

    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: CHAT_ID,
        text: template(data),
        parse_mode: 'HTML',
        disable_web_page_preview: true
      }),
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!res.ok) {
      logger.warn('alert.send_failed', { meta: { type, status: res.status } });
      return { sent: false, reason: 'HTTP_' + res.status };
    }
    return { sent: true };

  } catch (err) {
    // Недоступность Telegram не должна ломать бизнес-операцию
    logger.warn('alert.send_error', { meta: { type, message: err.message } });
    return { sent: false, reason: 'NETWORK' };
  }
}

/* ── Обёртки с порогами: вызывающему коду не надо помнить цифры ── */

function maybeBigWin(userId, winMinor, currency, game) {
  if (winMinor < THRESHOLDS.bigWinMinor) return;
  sendAlert('big_win', {
    userId, game: game || 'н/д',
    amount: (winMinor / 100).toFixed(2), currency
  });
}

function maybeLargeWithdrawal(userId, amountMinor, currency) {
  if (amountMinor < THRESHOLDS.bigWithdrawalMinor) return;
  sendAlert('big_withdrawal', {
    userId, amount: (amountMinor / 100).toFixed(2), currency
  });
}

/* ── Счётчик неудачных входов по всей платформе ───────────────── */
const FAILED_WINDOW_MS = 5 * 60 * 1000;
const FAILED_THRESHOLD = 100;
let failedLogins = [];

function noteFailedLogin() {
  const now = Date.now();
  failedLogins.push(now);
  failedLogins = failedLogins.filter(t => now - t < FAILED_WINDOW_MS);

  if (failedLogins.length >= FAILED_THRESHOLD) {
    sendAlert('failed_logins', {
      count: failedLogins.length,
      windowMinutes: FAILED_WINDOW_MS / 60000
    });
    failedLogins = [];   // сбрасываем, чтобы не слать на каждой следующей попытке
  }
}

/* ══════════════════════════════════════════════
   ИМЕНОВАННЫЕ АЛЕРТЫ  (БЛОК 8)
   ══════════════════════════════════════════════ */

/** Крупный выигрыш. Возвращает промис — вызывающему ждать не нужно. */
function alertLargeWin(userId, winMinor, game, currency) {
  if (winMinor < THRESHOLDS.bigWinMinor) return Promise.resolve({ sent: false, reason: 'BELOW' });
  return sendAlert('big_win', {
    userId, game: game || 'н/д',
    amount: (winMinor / 100).toFixed(2), currency: currency || 'RUB'
  });
}

/** Вывод выше порога ручного контроля. */
function alertSuspiciousWithdrawal(userId, amountMinor, currency) {
  if (amountMinor < THRESHOLDS.suspiciousWithdrawalMinor) {
    return Promise.resolve({ sent: false, reason: 'BELOW' });
  }
  return sendAlert('suspicious_withdrawal', {
    userId, amount: (amountMinor / 100).toFixed(2), currency: currency || 'RUB'
  });
}

/** Всплеск неудачных входов за час — считает вызывающий (job в server.js). */
function alertHighFailedLogins(count, windowMinutes = 60) {
  if (count <= THRESHOLDS.failedLoginsPerHour) {
    return Promise.resolve({ sent: false, reason: 'BELOW' });
  }
  return sendAlert('failed_logins', { count, windowMinutes });
}

/**
 * Ошибка 500.
 * В Telegram уходит только текст ошибки и путь — без стека: стек
 * раскрывает структуру проекта, а чат оператора не то место, где
 * такому стоит лежать. Полный стек остаётся в журнале сервера.
 */
function alertServerError(err, path) {
  const message = String((err && err.message) || err || 'неизвестная ошибка').slice(0, 200);
  return sendAlert('server_error', { path: String(path || '').slice(0, 120), message });
}

module.exports = {
  sendAlert, maybeBigWin, maybeLargeWithdrawal, noteFailedLogin,
  alertLargeWin, alertSuspiciousWithdrawal, alertHighFailedLogins, alertServerError,
  THRESHOLDS, ENABLED
};
