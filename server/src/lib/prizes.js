/* ══════════════════════════════════════════════════════════════════
   РАСПРЕДЕЛЕНИЕ ПРИЗОВОГО ФОНДА
   ──────────────────────────────────────────────────────────────────
   Вынесено из маршрутов, потому что лидерборд показывают двое:
   игрок на странице турниров и оператор в админке. Две копии
   долей разойдутся при первой же правке, и игрок увидит одну
   сумму, а оператор — другую.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

/** Доли фонда для топ-3. Остальные места — без денежного приза. */
const PRIZE_SHARES = [0.5, 0.25, 0.125];

/** Приз за место (в копейках). Места вне топ-3 дают 0. */
function prizeForRank(prizePool, rank) {
  const index = rank - 1;
  if (index < 0 || index >= PRIZE_SHARES.length) return 0;
  return Math.round((prizePool || 0) * PRIZE_SHARES[index]);
}

/**
 * Строки лидерборда с местом и призом.
 * @param {Array} rows строки из db.leaderboard (user_id, username, points)
 * @param {Object} tournament запись турнира (нужен prize_pool)
 */
function withPrizes(rows, tournament) {
  const pool = tournament ? tournament.prize_pool : 0;
  return rows.map((row, index) => {
    const prize = prizeForRank(pool, index + 1);
    return {
      rank: index + 1,
      userId: row.user_id,
      username: row.username,
      score: row.points,
      prize,
      prizeFormatted: prize > 0 ? (prize / 100).toFixed(0) : null
    };
  });
}

module.exports = { PRIZE_SHARES, prizeForRank, withPrizes };
