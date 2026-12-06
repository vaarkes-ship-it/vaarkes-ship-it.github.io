/* ══════════════════════════════════════════════════════════════════
   ЕЖЕНЕДЕЛЬНАЯ ВЫПЛАТА КЕШБЕКА  (БЛОК 3)
   ──────────────────────────────────────────────────────────────────
   Кешбек копится в users.cashback_pending при каждой ставке, а сюда
   приходит раз в неделю и разом уходит на баланс.

   ⚠️  Это НЕ планировщик. setInterval живёт в памяти процесса:
   перезапуск сервера обнуляет отсчёт, а при нескольких инстансах
   выплата уйдёт столько раз, сколько инстансов запущено. Для одного
   процесса этого достаточно, для продакшена нужен внешний cron
   (см. runOnce — она и есть точка входа для него).
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const db = require('../db');
const { logger } = require('../security/logger');

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Выплачивает накопленный кешбек всем, у кого он есть.
 * Каждый игрок в своей транзакции: сбой на одном не должен
 * оставить остальных без выплаты.
 *
 * @returns {{paid:number, totalMinor:number, skipped:number, failed:number}}
 */
function runOnce() {
  const periodEnd = Date.now();
  const due = db.cashbackDue();

  let paid = 0, totalMinor = 0, skipped = 0, failed = 0;

  for (const row of due) {
    const amount = row.cashback_pending;
    if (amount <= 0) { skipped++; continue; }

    try {
      const result = db.payCashbackTx(row.id, amount, periodEnd, row.currency);
      if (result.ok) {
        paid++;
        totalMinor += amount;
        /* Пишем отдельным событием на игрока: при разборе «почему
           пришли деньги» нужна конкретная строка, а не итог пачки. */
        logger.info('cashback.paid', {
          userId: row.id,
          meta: { amountMinor: amount, periodEnd }
        });
      } else {
        // Сумма изменилась между чтением и выплатой — заплатим на следующей неделе
        skipped++;
      }
    } catch (err) {
      failed++;
      logger.error('cashback.failed', {
        userId: row.id,
        meta: { message: err.message, amountMinor: amount }
      });
    }
  }

  logger.info('cashback.run', {
    meta: { candidates: due.length, paid, skipped, failed, totalMinor, periodEnd }
  });

  return { paid, totalMinor, skipped, failed };
}

let timer = null;

/**
 * Запускает еженедельный цикл.
 * Первый прогон НЕ делаем сразу при старте: иначе частые
 * перезапуски сервера превратятся в частые выплаты.
 */
function start(intervalMs = WEEK_MS) {
  if (timer) return timer;
  timer = setInterval(() => {
    try { runOnce(); } catch (err) {
      logger.error('cashback.run_failed', { meta: { message: err.message } });
    }
  }, intervalMs);
  // Таймер не должен держать процесс живым при завершении
  if (timer.unref) timer.unref();
  return timer;
}

function stop() {
  if (timer) { clearInterval(timer); timer = null; }
}

module.exports = { runOnce, start, stop, WEEK_MS };
