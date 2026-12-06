/* ══════════════════════════════════════════════════════════════════
   АНТИФРОД  (ШАГ 13)
   ──────────────────────────────────────────────────────────────────
   Задача — не блокировать, а помечать. Ложное срабатывание, которое
   останавливает честного игрока, стоит дороже пропущенного флага:
   деньги никуда не денутся, а вот ушедший игрок не вернётся.

   Исключение — вывод: там подозрительная операция уходит в hold,
   потому что после выплаты откатывать уже нечего.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const db = require('../db');

/* Пороги. Вынесены наверх, чтобы их было видно и можно было
   подкрутить без чтения логики. */
const RULES = {
  betsPerMinute: 10,        // больше — похоже на скрипт, а не на человека
  spikeMultiplier: 5,       // ставка выше среднего во столько раз
  spikeSampleSize: 30,      // по скольким последним ставкам считаем среднее
  spikeMinSample: 5,        // меньше — среднее ещё не показательно
  withdrawalAfterDepositMs: 5 * 60 * 1000
};

/**
 * Проверка ставки.
 * @returns {{flagged:boolean, reason:string|null, details:object}}
 */
function checkBet(userId, amount) {
  const recent = db.recentBets(userId, RULES.spikeSampleSize);
  const now = Date.now();

  // 1. Скорость: сколько ставок за последнюю минуту
  const lastMinute = recent.filter(b => now - b.created_at < 60 * 1000).length;
  if (lastMinute >= RULES.betsPerMinute) {
    return {
      flagged: true,
      reason: 'velocity',
      details: { betsLastMinute: lastMinute, threshold: RULES.betsPerMinute }
    };
  }

  /* 2. Всплеск суммы. Считаем среднее по прошлым ставкам, текущую
     в выборку не включаем — иначе она сама поднимет среднее и
     правило перестанет срабатывать на крупных суммах. */
  if (recent.length >= RULES.spikeMinSample) {
    const sum = recent.reduce((acc, b) => acc + b.amount, 0);
    const average = sum / recent.length;
    if (average > 0 && amount > average * RULES.spikeMultiplier) {
      return {
        flagged: true,
        reason: 'amount_spike',
        details: {
          amountMinor: amount,
          averageMinor: Math.round(average),
          ratio: Number((amount / average).toFixed(1))
        }
      };
    }
  }

  return { flagged: false, reason: null, details: {} };
}

/**
 * Проверка вывода.
 * @returns {{hold:boolean, reason:string|null, details:object}}
 */
function checkWithdrawal(userId, amount) {
  const lastDeposit = db.lastDepositAt(userId);

  /* Вывод почти сразу после пополнения — классическая схема
     отмывания: занёс, минимально покрутил, вывел на другие реквизиты. */
  if (lastDeposit) {
    const elapsed = Date.now() - lastDeposit;
    if (elapsed < RULES.withdrawalAfterDepositMs) {
      return {
        hold: true,
        reason: 'withdrawal_right_after_deposit',
        details: { secondsSinceDeposit: Math.round(elapsed / 1000) }
      };
    }
  }

  return { hold: false, reason: null, details: {} };
}


/* ══════════════════════════════════════════════
   БОНУСХАНТИНГ  (БЛОК 2)
   ══════════════════════════════════════════════
   Ловим не «плохих людей», а повторную выдачу одного бонуса на
   одно устройство и подозрительно быстрый цикл регистрация→депозит.
   Отпечаток подделывается, поэтому отказ даём только по прямому
   совпадению; остальное — уровень риска для человека. */

const BONUS_RULES = {
  maxClaimsPerIp: 2,                 // больше — флаг, но не отказ
  fastDepositMs: 60 * 1000,          // депозит через минуту после регистрации
  ipWindowMs: 24 * 60 * 60 * 1000
};

/**
 * @returns {{allowed:boolean, reason:string|null, risk:string, details:object}}
 *          risk: 'low' | 'medium' | 'high'
 */
function checkBonusHunting(userId, fingerprintHash, ipHash, bonusType) {
  const details = {};

  /* 1. Этот бонус уже брали с этого устройства — прямое совпадение,
     единственный случай, когда отказываем. */
  if (fingerprintHash) {
    const sameDevice = db.claimsByFingerprint(fingerprintHash, bonusType);
    details.claimsFromDevice = sameDevice;
    if (sameDevice > 0) {
      return {
        allowed: false,
        reason: 'bonus_already_claimed_on_device',
        risk: 'high',
        details
      };
    }
  }

  let risk = 'low';
  let reason = null;

  /* 2. Много заявок с одного IP за сутки. Не отказ: за одним адресом
     сидит целое общежитие или офис. */
  if (ipHash) {
    const sameIp = db.claimsByIp(ipHash, bonusType, BONUS_RULES.ipWindowMs);
    details.claimsFromIp = sameIp;
    if (sameIp > BONUS_RULES.maxClaimsPerIp) {
      risk = 'medium';
      reason = 'many_claims_from_ip';
    }
  }

  /* 3. Депозит почти сразу после регистрации — почерк заготовленного
     сценария, а не человека, который сначала осматривается. */
  const user = db.findUserFull(userId);
  if (user) {
    const sinceRegistration = Date.now() - user.created_at;
    details.msSinceRegistration = sinceRegistration;
    if (sinceRegistration < BONUS_RULES.fastDepositMs) {
      risk = risk === 'medium' ? 'high' : 'medium';
      reason = reason || 'deposit_right_after_registration';
    }
  }

  return { allowed: true, reason, risk, details };
}

module.exports = { checkBet, checkWithdrawal, checkBonusHunting, RULES, BONUS_RULES };
