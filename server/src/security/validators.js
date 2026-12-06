/* ══════════════════════════════════════════════════════════════════
   СЕРВЕРНАЯ ВАЛИДАЦИЯ  (пункты 1, 10, 11)
   ──────────────────────────────────────────────────────────────────
   Это НАСТОЯЩАЯ граница доверия. Клиентские проверки в
   js/security.js — только про удобство: их обходят через curl.
   Каждое поле проверяется здесь заново, с нуля, без исключений.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const RE_EMAIL = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com', 'guerrillamail.com', '10minutemail.com', 'tempmail.com',
  'throwawaymail.com', 'yopmail.com', 'trashmail.com', 'sharklasers.com',
  'temp-mail.org', 'fakeinbox.com', 'getnada.com', 'dropmail.me'
]);

const WEAK_PASSWORDS = new Set([
  'password', 'password1', 'password123', '12345678', '123456789', '1234567890',
  'qwerty', 'qwerty123', 'qwertyuiop', 'admin123', 'welcome1', 'iloveyou',
  'letmein', 'monkey123', 'football', 'baseball', 'superman', 'trustno1',
  'passw0rd', 'p@ssword', 'casino123', 'jackpot1', 'mellstroy', 'flixgame'
]);

const ALLOWED_CURRENCIES = new Set(['RUB', 'USD', 'EUR', 'KZT', 'UAH']);

/** Минорные единицы (копейки/центы) — деньги в float хранить нельзя. */
const BET_RULES = {
  RUB: { min: 1000,  max: 15000000, dailyMax: 50000000,  step: 100, minor: 100 },
  USD: { min: 10,    max: 200000,   dailyMax: 600000,    step: 1,   minor: 100 },
  EUR: { min: 10,    max: 200000,   dailyMax: 600000,    step: 1,   minor: 100 },
  KZT: { min: 5000,  max: 75000000, dailyMax: 250000000, step: 100, minor: 100 },
  UAH: { min: 500,   max: 6000000,  dailyMax: 20000000,  step: 100, minor: 100 }
};

/** Удаляет управляющие символы (коды 0-31 и 127). */
function stripControlChars(str) {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code > 31 && code !== 127) out += str.charAt(i);
  }
  return out;
}

/** Отклоняет всё, что не строка — защита от NoSQL-инъекций объектами. */
function asString(value) {
  return typeof value === 'string' ? value : null;
}

function validateEmail(raw) {
  const str = asString(raw);
  if (str === null) return { ok: false, msg: 'Некорректный email' };

  const value = stripControlChars(str).trim().toLowerCase();
  if (!value) return { ok: false, msg: 'Укажите email' };
  if (value.length > 254 || value.length < 6) return { ok: false, msg: 'Некорректная длина email' };
  if (!RE_EMAIL.test(value)) return { ok: false, msg: 'Некорректный формат email' };

  const [local, domain] = value.split('@');
  if (local.length > 64) return { ok: false, msg: 'Некорректный email' };
  if (value.includes('..')) return { ok: false, msg: 'Некорректный email' };
  if (DISPOSABLE_DOMAINS.has(domain)) {
    return { ok: false, msg: 'Одноразовые почтовые ящики не поддерживаются' };
  }
  return { ok: true, value };
}

function validatePhone(raw) {
  const str = asString(raw);
  if (str === null) return { ok: false, msg: 'Некорректный телефон' };

  const input = stripControlChars(str).trim();
  if (!input) return { ok: false, msg: 'Укажите номер телефона' };
  if (!/^[\d\s()+\-.]+$/.test(input)) return { ok: false, msg: 'Некорректный телефон' };

  let digits = input.replace(/\D/g, '');
  if (digits.length === 11 && digits.charAt(0) === '8') digits = '7' + digits.slice(1);
  if (digits.length === 10 && /^9/.test(digits)) digits = '7' + digits;

  if (digits.length < 10 || digits.length > 15) return { ok: false, msg: 'Некорректная длина номера' };
  if (/^(\d)\1+$/.test(digits)) return { ok: false, msg: 'Некорректный номер' };
  if (digits.charAt(0) === '7' && digits.length !== 11) return { ok: false, msg: 'Некорректный номер' };
  if (digits.slice(0, 3) === '380' && digits.length !== 12) return { ok: false, msg: 'Некорректный номер' };
  if (digits.slice(0, 3) === '375' && digits.length !== 12) return { ok: false, msg: 'Некорректный номер' };

  return { ok: true, value: '+' + digits };
}

function validatePassword(raw, context = {}) {
  const value = asString(raw);
  if (value === null) return { ok: false, msg: 'Некорректный пароль' };

  if (value.length < 8) return { ok: false, msg: 'Минимум 8 символов' };
  // Верхняя граница обязательна: без неё Argon2/bcrypt на строке в 10 МБ
  // становится готовым DoS-вектором.
  if (value.length > 128) return { ok: false, msg: 'Максимум 128 символов' };
  if (/^\s|\s$/.test(value)) return { ok: false, msg: 'Пароль не должен начинаться или заканчиваться пробелом' };

  const lower = value.toLowerCase();
  if (WEAK_PASSWORDS.has(lower)) return { ok: false, msg: 'Слишком простой пароль' };

  if (context.email) {
    const localPart = String(context.email).split('@')[0].toLowerCase();
    if (localPart.length >= 3 && lower.includes(localPart)) {
      return { ok: false, msg: 'Пароль не должен содержать email' };
    }
  }
  if (context.phone) {
    const tail = String(context.phone).replace(/\D/g, '').slice(-6);
    if (tail.length === 6 && value.includes(tail)) {
      return { ok: false, msg: 'Пароль не должен содержать номер телефона' };
    }
  }
  if (/(.)\1{3,}/.test(value)) return { ok: false, msg: 'Слишком много повторов' };
  if (/(?:0123|1234|2345|3456|4567|5678|6789|abcd|qwer|asdf|zxcv)/i.test(value)) {
    return { ok: false, msg: 'Избегайте простых последовательностей' };
  }

  const classes = [/[a-zа-яё]/, /[A-ZА-ЯЁ]/, /\d/, /[^A-Za-zА-Яа-яЁё0-9]/]
    .filter(re => re.test(value)).length;
  if (classes < 3) return { ok: false, msg: 'Нужны минимум 3 типа символов' };

  return { ok: true, value };
}

/* Отображаемое имя. Запрещаем всё, что может выдать себя за
   служебную подпись в интерфейсе: пробелы по краям, управляющие
   символы, спецсимволы разметки. */
const RE_USERNAME = /^[\p{L}\p{N}_.-]+$/u;
const RESERVED_NAMES = new Set([
  'admin', 'administrator', 'root', 'support', 'moderator', 'system',
  'flixgame', 'official', 'админ', 'поддержка', 'модератор', 'система'
]);

function validateUsername(raw) {
  const str = asString(raw);
  if (str === null) return { ok: false, msg: 'Некорректное имя' };

  const value = stripControlChars(str).trim();
  if (value.length < 3) return { ok: false, msg: 'Минимум 3 символа' };
  if (value.length > 24) return { ok: false, msg: 'Максимум 24 символа' };
  if (!RE_USERNAME.test(value)) {
    return { ok: false, msg: 'Разрешены буквы, цифры и знаки _ . -' };
  }
  if (RESERVED_NAMES.has(value.toLowerCase())) {
    return { ok: false, msg: 'Это имя занято' };
  }
  return { ok: true, value };
}

/* ══════════ ВОЗРАСТ 18+ (ШАГ 5) ══════════
   Считаем полные годы, а не разницу лет: человек, родившийся
   31 декабря, совершеннолетним 1 января не становится. */
const MIN_AGE = 18;
const MAX_AGE = 120;

function ageOn(birth, at) {
  let age = at.getUTCFullYear() - birth.getUTCFullYear();
  const monthDiff = at.getUTCMonth() - birth.getUTCMonth();
  if (monthDiff < 0 || (monthDiff === 0 && at.getUTCDate() < birth.getUTCDate())) age--;
  return age;
}

function validateBirthdate(raw) {
  const str = asString(raw);
  if (str === null) return { ok: false, msg: 'Укажите дату рождения' };

  const value = stripControlChars(str).trim();
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) {
    return { ok: false, msg: 'Дата в формате ГГГГ-ММ-ДД' };
  }

  /* Разбираем как UTC-полночь: Date.parse без времени уже даёт UTC,
     но явная сборка исключает сюрпризы с часовым поясом сервера. */
  const [y, m, d] = value.split('-').map(Number);
  const birth = new Date(Date.UTC(y, m - 1, d));

  // Отсекаем несуществующие даты вроде 2000-02-31
  if (birth.getUTCFullYear() !== y || birth.getUTCMonth() !== m - 1 || birth.getUTCDate() !== d) {
    return { ok: false, msg: 'Такой даты не существует' };
  }

  const now = new Date();
  if (birth.getTime() > now.getTime()) return { ok: false, msg: 'Дата в будущем' };

  const age = ageOn(birth, now);
  if (age > MAX_AGE) return { ok: false, msg: 'Проверьте дату рождения' };
  if (age < MIN_AGE) {
    return { ok: false, msg: 'Вы должны быть старше 18 лет', underage: true };
  }

  return { ok: true, value, age };
}

function validateCurrency(raw) {
  const str = asString(raw);
  if (str === null) return { ok: false, msg: 'Некорректная валюта' };
  const value = str.trim().toUpperCase();
  if (!ALLOWED_CURRENCIES.has(value)) return { ok: false, msg: 'Валюта не поддерживается' };
  return { ok: true, value };
}

/* ══════════ ПОИСК (пункт 11) ══════════ */

const RE_SEARCH_ALLOWED = /^[\p{L}\p{N}\s'’\-.:&!()]*$/u;
const INJECTION_PATTERNS = [
  /<\s*script/i, /<\s*iframe/i, /<\s*img/i, /<\s*svg/i,
  /javascript\s*:/i, /\bon\w+\s*=/i,
  /\bunion\b[\s\S]*\bselect\b/i, /\bselect\b[\s\S]*\bfrom\b/i,
  /\bdrop\s+table\b/i, /\binsert\s+into\b/i, /\bdelete\s+from\b/i,
  /--\s|\/\*|\*\//, /\bor\b\s+['"]?\d+['"]?\s*=\s*['"]?\d+/i,
  /\$where|\$ne\b|\$gt\b|\$regex/i,
  /\.\.[/\\]/
];

function validateSearch(raw) {
  const str = asString(raw);
  if (str === null) return { ok: false, msg: 'Некорректный запрос' };

  const trimmed = stripControlChars(str).trim();
  if (!trimmed) return { ok: true, value: '', empty: true };
  if (trimmed.length > 64) return { ok: false, msg: 'Запрос слишком длинный' };

  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { ok: false, msg: 'Недопустимые символы в запросе', suspicious: true };
    }
  }
  if (!RE_SEARCH_ALLOWED.test(trimmed)) {
    return { ok: false, msg: 'Недопустимые символы в запросе' };
  }
  return { ok: true, value: trimmed.replace(/\s{2,}/g, ' ') };
}

/* ══════════ СТАВКИ (пункт 10) ══════════ */

/**
 * Принимает сумму в основных единицах ("100.50"), возвращает минорные (10050).
 * Деньги считаем только целыми: 0.1 + 0.2 !== 0.3 в float.
 */
function parseAmountToMinor(raw, currency) {
  const rules = BET_RULES[currency];
  const str = asString(raw) ?? (typeof raw === 'number' ? String(raw) : null);
  if (str === null) return null;

  const cleaned = str.replace(/\s/g, '').replace(',', '.');
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(cleaned)) return null;

  const [whole, frac = ''] = cleaned.split('.');
  const padded = (frac + '00').slice(0, 2);
  const minor = Number(whole) * rules.minor + Number(padded);
  return Number.isSafeInteger(minor) ? minor : null;
}

/**
 * Полная проверка ставки. userLimits — строка из user_limits (может быть undefined).
 * @returns {{ok:boolean, amount?:number, msg?:string, code?:string}}
 */
function validateBet({ amount, currency, userLimits, spentToday = 0 }) {
  const cur = validateCurrency(currency);
  if (!cur.ok) return { ok: false, msg: cur.msg, code: 'BAD_CURRENCY' };

  const rules = BET_RULES[cur.value];
  const minor = parseAmountToMinor(amount, cur.value);

  if (minor === null) return { ok: false, msg: 'Некорректная сумма', code: 'BAD_AMOUNT' };
  if (minor <= 0) return { ok: false, msg: 'Ставка должна быть больше нуля', code: 'BAD_AMOUNT' };
  if (minor < rules.min) return { ok: false, msg: 'Ставка ниже минимальной', code: 'BELOW_MIN' };
  if (minor > rules.max) return { ok: false, msg: 'Ставка выше максимальной', code: 'ABOVE_MAX' };
  if (minor % rules.step !== 0) return { ok: false, msg: 'Некорректный шаг ставки', code: 'BAD_STEP' };

  // Персональные лимиты игрока — строже платформенных, никогда не слабее
  if (userLimits) {
    if (userLimits.max_bet > 0 && minor > userLimits.max_bet) {
      return { ok: false, msg: 'Превышен ваш личный лимит на ставку', code: 'PERSONAL_MAX' };
    }
    if (userLimits.daily_loss > 0 && spentToday + minor > userLimits.daily_loss) {
      return { ok: false, msg: 'Превышен ваш дневной лимит', code: 'PERSONAL_DAILY' };
    }
  }
  if (spentToday + minor > rules.dailyMax) {
    return { ok: false, msg: 'Превышен дневной лимит платформы', code: 'PLATFORM_DAILY' };
  }

  return { ok: true, amount: minor, currency: cur.value };
}

/** Нормализует лимиты, присланные игроком: обрезает в допустимый диапазон. */
function normalizeLimits(raw) {
  const cur = validateCurrency(raw && raw.currency);
  const currency = cur.ok ? cur.value : 'RUB';
  const rules = BET_RULES[currency];

  const toMinor = (value, max) => {
    const minor = parseAmountToMinor(value, currency);
    if (minor === null || minor < 0) return 0;
    return Math.min(minor, max);
  };

  const sessionRaw = Number(raw && raw.sessionMinutes);
  const sessionMinutes = Number.isFinite(sessionRaw)
    ? Math.min(Math.max(Math.floor(sessionRaw), 0), 1440) : 0;

  return {
    currency,
    maxBet: toMinor(raw && raw.maxBet, rules.max),
    dailyLoss: toMinor(raw && raw.dailyLoss, rules.dailyMax),
    sessionMinutes
  };
}

module.exports = {
  stripControlChars, asString,
  validateEmail, validatePhone, validatePassword, validateCurrency, validateUsername,
  validateBirthdate, ageOn, MIN_AGE,
  validateSearch, validateBet, normalizeLimits, parseAmountToMinor,
  BET_RULES, ALLOWED_CURRENCIES
};
