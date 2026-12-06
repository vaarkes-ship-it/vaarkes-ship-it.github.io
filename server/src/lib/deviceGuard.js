/* ══════════════════════════════════════════════════════════════════
   ПРОВЕРКА УСТРОЙСТВА  (БЛОК 1)
   ──────────────────────────────────────────────────────────────────
   Отпечаток приходит с клиента и подделывается тривиально. Поэтому:

     • бан устройства ОСТАНАВЛИВАЕТ вход и регистрацию — это ручное
       решение администратора по конкретному нарушителю;
     • мультиаккаунт только ПОМЕЧАЕТСЯ — автоматически блокировать
       по подделываемому признаку нельзя: под одним отпечатком легко
       окажутся муж и жена с одного ноутбука.

   Отсутствие отпечатка не является поводом для отказа: он не
   собирается по http и в браузерах с отключённым canvas.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const db = require('../db');
const { logger } = require('../security/logger');

/* Отпечаток — 64 hex-символа (SHA-256). Всё остальное игнорируем:
   мусор в этом поле не должен попадать в базу и в индексы. */
const FINGERPRINT_RE = /^[a-f0-9]{64}$/;

const MULTI_ACCOUNT_THRESHOLD = 3;   // больше трёх аккаунтов — помечаем

/** @returns {string|null} нормализованный хеш или null */
function parseFingerprint(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  return FINGERPRINT_RE.test(value) ? value : null;
}

/**
 * Проверка перед регистрацией или входом.
 * @returns {{blocked:boolean, hash:string|null, accounts:number}}
 */
function checkDevice(req, rawFingerprint, action) {
  const hash = parseFingerprint(rawFingerprint);

  // Без отпечатка проверять нечего — пропускаем
  if (!hash) return { blocked: false, hash: null, accounts: 0 };

  const ban = db.isDeviceBanned(hash);
  if (ban) {
    logger.security('security.device_banned_' + action, logger.ctx(req, {
      device: hash.slice(0, 12), reason: ban.reason || null
    }));
    return { blocked: true, hash, accounts: 0 };
  }

  const accounts = db.accountsOnDevice(hash);

  /* Устройство уже связано с заблокированным аккаунтом — сигнал,
     что человек создаёт новый после бана. Не блокируем: под общим
     отпечатком может оказаться другой член семьи. */
  if (db.blockedAccountsOnDevice(hash) > 0) {
    logger.security('fraud_flag', logger.ctx(req, {
      kind: 'device_linked_to_blocked', device: hash.slice(0, 12), action
    }));
  }

  return { blocked: false, hash, accounts };
}

/**
 * Отмечает мультиаккаунтинг после успешной регистрации.
 * Вызывать ПОСЛЕ создания пользователя: только тогда счёт верен.
 */
function noteRegistration(req, hash, userId) {
  if (!hash) return { accounts: 0, flagged: false };

  db.touchFingerprint(hash, userId);
  const accounts = db.accountsOnDevice(hash);

  if (accounts > MULTI_ACCOUNT_THRESHOLD) {
    logger.security('multi_account_detected', logger.ctx(req, {
      device: hash.slice(0, 12), accounts, userId
    }));
    return { accounts, flagged: true };
  }
  return { accounts, flagged: false };
}

/** Обновляет время последнего входа с устройства. */
function noteLogin(hash, userId) {
  if (!hash) return;
  db.touchFingerprint(hash, userId);
}

module.exports = {
  parseFingerprint, checkDevice, noteRegistration, noteLogin,
  MULTI_ACCOUNT_THRESHOLD
};
