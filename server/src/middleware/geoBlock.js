/* ══════════════════════════════════════════════════════════════════
   ГЕО-БЛОКИРОВКА  (ШАГ 4)
   ──────────────────────────────────────────────────────────────────
   Отсекает страны, где онлайн-гемблинг требует местной лицензии.

   ⚠️  ЧЕСТНО О НАДЁЖНОСТИ: страна берётся из заголовка, который
   ставит прокси (Cloudflare или nginx). Это работает только если
   приложение реально стоит за таким прокси И тот перезаписывает
   заголовок. При прямом доступе к Node клиент пришлёт свой
   CF-IPCountry и пройдёт куда угодно.

   Поэтому:
     • без TRUST_PROXY=true заголовкам не верим вовсе;
     • VPN этой проверкой не ловится в принципе.

   Юридически значимая блокировка требует определения страны по IP
   на стороне оператора и проверки при верификации личности.
   Этот middleware — первый барьер, а не доказательство комплаенса.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const { logger } = require('../security/logger');

/* Страны с жёстким регулированием: там нужна местная лицензия,
   и работа без неё — уголовная статья, а не штраф. */
const DEFAULT_BLOCKED = ['US', 'GB', 'AU', 'FR', 'NL', 'IT', 'ES', 'PT'];

function parseBlocked(raw) {
  if (!raw || typeof raw !== 'string') return DEFAULT_BLOCKED;

  const list = raw.split(',')
    .map(code => code.trim().toUpperCase())
    .filter(code => /^[A-Z]{2}$/.test(code));   // только коды ISO 3166-1 alpha-2

  // Пустой или мусорный список — не повод открыть двери всем
  return list.length ? list : DEFAULT_BLOCKED;
}

const BLOCKED = new Set(parseBlocked(process.env.BLOCKED_COUNTRIES));

/* Заголовкам верим только за прокси: иначе их подделает клиент.
   Та же логика, что у trust proxy в server.js. */
const TRUST_PROXY = process.env.TRUST_PROXY === 'true';

/**
 * Достаёт код страны из заголовков прокси.
 * @returns {string|null} код ISO или null, если определить нельзя
 */
function countryOf(req) {
  if (!TRUST_PROXY) return null;

  const raw = req.get('cf-ipcountry') ||      // Cloudflare
              req.get('x-country-code') ||    // nginx с GeoIP
              req.get('x-geo-country');       // часть балансировщиков

  if (!raw) return null;

  const code = String(raw).trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return null;

  // Cloudflare шлёт XX, когда страну определить не удалось
  if (code === 'XX' || code === 'T1') return null;

  return code;
}

function geoBlock(req, res, next) {
  const country = countryOf(req);

  /* Страна неизвестна — пропускаем. Это осознанный выбор:
     локальная разработка и прямые проверки не должны упираться
     в блокировку, а закрывать доступ «на всякий случай» означало бы
     отсекать всех, у кого прокси не проставил заголовок. */
  if (!country) return next();

  req.geoCountry = country;

  if (!BLOCKED.has(country)) return next();

  req.securityEvent = 'geo.blocked';
  logger.security('geo.blocked', {
    meta: { country, path: req.path, method: req.method }
  });

  /* Отдаём JSON и статику одинаково: страница-заглушка на чужом
     языке пользы не принесёт, а короткий ответ понятен и человеку,
     и клиенту API. */
  return res.status(403).json({
    error: 'Service not available in your region',
    country
  });
}

module.exports = geoBlock;
module.exports.BLOCKED = BLOCKED;
module.exports.DEFAULT_BLOCKED = DEFAULT_BLOCKED;
module.exports.parseBlocked = parseBlocked;
module.exports.countryOf = countryOf;
