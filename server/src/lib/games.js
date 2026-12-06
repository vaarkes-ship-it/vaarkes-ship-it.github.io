/* ══════════════════════════════════════════════════════════════════
   КАТАЛОГ ИГР  (БЛОК 6)
   ──────────────────────────────────────────────────────────────────
   Пока это статический список в коде, а не таблица: игрового движка
   в проекте нет, и заводить схему под данные, которых не существует,
   значит закрепить неверную структуру раньше времени.

   hasDemo здесь честно означает «есть встроенный симулятор» —
   работает только слот. Ставить true всем — обещать игроку то,
   чего он не получит.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const GAMES = [
  { slug: 'fruit-spin',  name: 'Fruit Spin',   category: 'slots',  hasDemo: true,  thumbnail: '🍒', rtp: 96.1 },
  { slug: 'golden-7',    name: 'Golden 7',     category: 'slots',  hasDemo: true,  thumbnail: '7️⃣', rtp: 95.8 },
  { slug: 'diamond-rush', name: 'Diamond Rush', category: 'slots', hasDemo: true,  thumbnail: '💎', rtp: 96.4 },
  { slug: 'star-line',   name: 'Star Line',    category: 'slots',  hasDemo: true,  thumbnail: '⭐', rtp: 95.5 },
  { slug: 'crash',       name: 'Crash',        category: 'crash',  hasDemo: false, thumbnail: '🚀', rtp: 97.0 },
  { slug: 'mines',       name: 'Mines',        category: 'arcade', hasDemo: false, thumbnail: '💣', rtp: 97.0 },
  { slug: 'plinko',      name: 'Plinko',       category: 'arcade', hasDemo: false, thumbnail: '🎯', rtp: 96.5 },
  { slug: 'roulette',    name: 'Рулетка',      category: 'live',   hasDemo: false, thumbnail: '🎡', rtp: 97.3 },
  { slug: 'blackjack',   name: 'Блэкджек',     category: 'live',   hasDemo: false, thumbnail: '🃏', rtp: 99.5 },
  { slug: 'baccarat',    name: 'Баккара',      category: 'live',   hasDemo: false, thumbnail: '👑', rtp: 98.9 }
];

const CATEGORIES = ['slots', 'crash', 'arcade', 'live'];

/** Игра по слагу или null. Слаг из запроса сюда попадает как есть. */
function findGame(slug) {
  const key = String(slug || '').toLowerCase();
  return GAMES.find(g => g.slug === key) || null;
}

/** Список с необязательным фильтром по категории. */
function listGames(category) {
  if (!category) return GAMES;
  const key = String(category).toLowerCase();
  if (!CATEGORIES.includes(key)) return [];
  return GAMES.filter(g => g.category === key);
}

module.exports = { GAMES, CATEGORIES, findGame, listGames };
