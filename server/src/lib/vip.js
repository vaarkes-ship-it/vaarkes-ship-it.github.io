/* ══════════════════════════════════════════════════════════════════
   VIP-УРОВНИ И КЕШБЕК  (БЛОК 3)
   ──────────────────────────────────────────────────────────────────
   Уровень определяется оборотом (суммой всех ставок), а не
   депозитами: депозит можно занести и сразу вывести, оборот —
   единственная величина, за которую казино реально получает маржу.

   Все суммы в копейках. Уровень пересчитывается после каждой ставки,
   поэтому функции здесь чистые и без обращений к базе.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const VIP_LEVELS = [
  { level: 0, name: 'Стандарт', icon: '•',  minWagered: 0,         cashbackPct: 0,  weeklyLimit: 50000 },
  { level: 1, name: 'Бронза',   icon: '🥉', minWagered: 1000000,   cashbackPct: 3,  weeklyLimit: 100000 },
  { level: 2, name: 'Серебро',  icon: '🥈', minWagered: 5000000,   cashbackPct: 5,  weeklyLimit: 200000 },
  { level: 3, name: 'Золото',   icon: '🥇', minWagered: 20000000,  cashbackPct: 8,  weeklyLimit: 500000 },
  { level: 4, name: 'Платина',  icon: '💎', minWagered: 100000000, cashbackPct: 12, weeklyLimit: 2000000 }
];

/** Уровень по обороту. Идём с конца — берём первый достигнутый порог. */
function levelForWagered(totalWagered) {
  const wagered = Math.max(Number(totalWagered) || 0, 0);
  for (let i = VIP_LEVELS.length - 1; i >= 0; i--) {
    if (wagered >= VIP_LEVELS[i].minWagered) return VIP_LEVELS[i];
  }
  return VIP_LEVELS[0];
}

/** Уровень по номеру. Неизвестный номер откатывается на нулевой. */
function levelByNumber(level) {
  return VIP_LEVELS.find(l => l.level === Number(level)) || VIP_LEVELS[0];
}

/** Следующий уровень или null, если это уже потолок. */
function nextLevel(level) {
  return VIP_LEVELS.find(l => l.level === Number(level) + 1) || null;
}

/**
 * Прогресс до следующего уровня в процентах (0-100).
 * На максимальном уровне возвращает 100 — прогресс-бар заполнен.
 */
function progressToNext(totalWagered) {
  const wagered = Math.max(Number(totalWagered) || 0, 0);
  const current = levelForWagered(wagered);
  const next = nextLevel(current.level);
  if (!next) return 100;

  const span = next.minWagered - current.minWagered;
  if (span <= 0) return 100;
  return Math.min(100, Math.max(0, Math.round(((wagered - current.minWagered) / span) * 100)));
}

/**
 * Кешбек с проигранной суммы, в копейках.
 * Округляем вниз: лишняя копейка в пользу игрока безобидна, но
 * накопленная по всей базе она уже расходится с бухгалтерией.
 */
function cashbackFor(level, lossMinor) {
  const loss = Math.max(Number(lossMinor) || 0, 0);
  if (loss <= 0) return 0;
  const pct = levelByNumber(level).cashbackPct;
  if (pct <= 0) return 0;
  return Math.floor((loss * pct) / 100);
}

/** Полная сводка для API и профиля. */
function vipSummary(user) {
  const totalWagered = Math.max(Number(user && user.total_wagered) || 0, 0);
  const current = levelForWagered(totalWagered);
  const next = nextLevel(current.level);
  return {
    level: current.level,
    name: current.name,
    icon: current.icon,
    cashbackPct: current.cashbackPct,
    weeklyLimit: current.weeklyLimit,
    totalWagered,
    totalWageredFormatted: (totalWagered / 100).toFixed(2),
    progress: progressToNext(totalWagered),
    nextLevel: next
      ? {
          level: next.level,
          name: next.name,
          icon: next.icon,
          minWagered: next.minWagered,
          cashbackPct: next.cashbackPct,
          remaining: Math.max(0, next.minWagered - totalWagered),
          remainingFormatted: (Math.max(0, next.minWagered - totalWagered) / 100).toFixed(2)
        }
      : null,
    cashbackPending: Math.max(Number(user && user.cashback_pending) || 0, 0),
    cashbackPendingFormatted:
      (Math.max(Number(user && user.cashback_pending) || 0, 0) / 100).toFixed(2)
  };
}

module.exports = {
  VIP_LEVELS, levelForWagered, levelByNumber, nextLevel,
  progressToNext, cashbackFor, vipSummary
};
