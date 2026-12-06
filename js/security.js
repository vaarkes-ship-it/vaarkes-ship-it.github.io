/* ══════════════════════════════════════════════════════════════════
   FLIXGAME — КЛИЕНТСКИЙ МОДУЛЬ БЕЗОПАСНОСТИ
   ──────────────────────────────────────────────────────────────────
   ⚠️  ВАЖНО: всё в этом файле — ПЕРВЫЙ рубеж (UX + отсечение ботов
   и случайного мусора). Любую проверку здесь можно обойти через
   DevTools за 10 секунд. Настоящий контроль — на сервере
   (см. server/src/*). Клиент НИКОГДА не является границей доверия.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const Security = (() => {

  /* ═════════════════════════════════════════════
     0. ПРИНУДИТЕЛЬНЫЙ HTTPS  (пункт 6)
     ═════════════════════════════════════════════
     Клиентский редирект — только подстраховка. Настоящая защита:
     301-редирект на уровне сервера + HSTS-заголовок (deploy/nginx.conf).
     На http:// первый запрос уже ушёл открытым текстом — вот почему
     одного JS недостаточно. */
  function enforceHttps() {
    const h = location.hostname;
    const isLocal = h === 'localhost' || h === '127.0.0.1' || h === '::1' ||
                    h === '' || /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(h);
    if (location.protocol === 'http:' && !isLocal) {
      location.replace('https://' + location.host + location.pathname +
                       location.search + location.hash);
      return false;
    }
    return true;
  }

  /* ═════════════════════════════════════════════
     1. САНИТИЗАЦИЯ / ЗАЩИТА ОТ XSS  (пункт 3)
     ═════════════════════════════════════════════ */
  const HTML_ENTITIES = {
    '&': '&amp;', '<': '&lt;', '>': '&gt;',
    '"': '&quot;', "'": '&#39;', '`': '&#96;',
    '/': '&#47;', '=': '&#61;'
  };

  /** Экранирует строку для безопасной вставки в HTML-текст. */
  function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>"'`/=]/g, ch => HTML_ENTITIES[ch]);
  }

  /** Убирает теги и control-символы. Для логов и сравнений. */
  function stripTags(value) {
    if (value === null || value === undefined) return '';
    const noTags = String(value).replace(/<[^>]*>/g, '');
    return stripControlChars(noTags).trim();
  }

  /**
   * Удаляет управляющие символы (коды 0-31 и 127) — включая табы,
   * переводы строк и DEL, которыми маскируют payload вида "java	script:".
   * Сделано перебором, а не регуляркой: escape-последовательности в
   * исходнике портятся при переносе между инструментами.
   */
  function stripControlChars(str) {
    let out = '';
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code > 31 && code !== 127) out += str.charAt(i);
    }
    return out;
  }

  /** Безопасная установка текста (всегда предпочтительнее innerHTML). */
  function setText(el, value) {
    if (el) el.textContent = value === null || value === undefined ? '' : String(value);
  }

  /** Пропускает только безопасные CSS-значения для background/gradient. */
  const SAFE_CSS = /^[a-zA-Z0-9\s,.()#%°+\-/]*$/;
  function safeCssValue(value) {
    const v = String(value || '');
    if (!SAFE_CSS.test(v)) return '';
    if (/url\s*\(|expression\s*\(|javascript:|@import|<|>/i.test(v)) return '';
    if (v.length > 200) return '';
    return v;
  }

  /** Разрешает только безопасные схемы URL — блокирует javascript:/data:. */
  function safeUrl(value) {
    const v = String(value || '').trim();
    // Убираем control-символы И пробелы: "java	script:" и "java script:"
    // — классические обходы наивной проверки схемы.
    const probe = stripControlChars(v).split(' ').join('');
    if (/^(javascript|data|vbscript|file|blob):/i.test(probe)) {
      return '#';
    }
    return v;
  }

  /* ═════════════════════════════════════════════
     2. ВАЛИДАЦИЯ ФОРМ  (пункт 1)
     ═════════════════════════════════════════════ */

  // Прагматичный RFC 5322: покрывает реальные адреса, отсекает мусор.
  const RE_EMAIL = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

  // Одноразовые почтовые домены — частый признак мультиаккаунтинга и бонус-абьюза.
  const DISPOSABLE_DOMAINS = new Set([
    'mailinator.com', 'guerrillamail.com', '10minutemail.com', 'tempmail.com',
    'throwawaymail.com', 'yopmail.com', 'trashmail.com', 'sharklasers.com',
    'temp-mail.org', 'fakeinbox.com', 'getnada.com', 'dropmail.me'
  ]);

  function validateEmail(raw) {
    const value = String(raw || '').trim().toLowerCase();
    if (!value) return { ok: false, msg: 'Укажите email' };
    if (value.length > 254) return { ok: false, msg: 'Email слишком длинный (максимум 254 символа)' };
    if (value.length < 6) return { ok: false, msg: 'Email слишком короткий' };
    if (!RE_EMAIL.test(value)) return { ok: false, msg: 'Некорректный формат email. Пример: name@example.com' };

    const parts = value.split('@');
    const local = parts[0];
    const domain = parts[1];
    if (local.length > 64) return { ok: false, msg: 'Часть до @ слишком длинная' };
    if (value.indexOf('..') !== -1) return { ok: false, msg: 'Email не может содержать две точки подряд' };
    if (DISPOSABLE_DOMAINS.has(domain)) {
      return { ok: false, msg: 'Одноразовые почтовые ящики не поддерживаются' };
    }
    return { ok: true, value };
  }

  /**
   * Телефон: нормализуем в E.164. Приоритет — РФ/КЗ (+7), Украина (+380),
   * Беларусь (+375), плюс общий международный формат.
   */
  function validatePhone(raw) {
    const input = String(raw || '').trim();
    if (!input) return { ok: false, msg: 'Укажите номер телефона' };
    if (!/^[\d\s()+\-.]+$/.test(input)) {
      return { ok: false, msg: 'Номер может содержать только цифры, пробелы, скобки, + и −' };
    }

    let digits = input.replace(/\D/g, '');
    // 8XXXXXXXXXX → 7XXXXXXXXXX (российская привычка набора)
    if (digits.length === 11 && digits.charAt(0) === '8') digits = '7' + digits.slice(1);
    // 10 цифр без кода страны — считаем РФ/КЗ
    if (digits.length === 10 && /^9/.test(digits)) digits = '7' + digits;

    if (digits.length < 10) return { ok: false, msg: 'Номер слишком короткий — минимум 10 цифр' };
    if (digits.length > 15) return { ok: false, msg: 'Номер слишком длинный — максимум 15 цифр (E.164)' };
    if (/^(\d)\1+$/.test(digits)) return { ok: false, msg: 'Номер выглядит недействительным' };

    if (digits.charAt(0) === '7' && digits.length !== 11) {
      return { ok: false, msg: 'Для +7 нужно 11 цифр. Пример: +7 900 123-45-67' };
    }
    if (digits.slice(0, 3) === '380' && digits.length !== 12) {
      return { ok: false, msg: 'Для +380 нужно 12 цифр' };
    }
    if (digits.slice(0, 3) === '375' && digits.length !== 12) {
      return { ok: false, msg: 'Для +375 нужно 12 цифр' };
    }
    return { ok: true, value: '+' + digits };
  }

  // Топ паролей, которые ломаются брутфорсом мгновенно.
  const WEAK_PASSWORDS = new Set([
    'password', 'password1', 'password123', '12345678', '123456789', '1234567890',
    'qwerty', 'qwerty123', 'qwertyuiop', 'admin123', 'welcome1', 'iloveyou',
    'letmein', 'monkey123', 'football', 'baseball', 'superman', 'trustno1',
    'passw0rd', 'p@ssword', 'casino123', 'jackpot1', 'mellstroy', 'flixgame',
    'йцукенг', 'пароль123', '11111111', '00000000', 'abc12345', 'zaq12wsx'
  ]);

  /**
   * Оценка пароля: 0–4. Требуем не менее 3 из 4 классов символов и длину >= 8.
   * Возвращает score для индикатора силы, даже когда ok=false.
   */
  function validatePassword(raw, context) {
    const ctx = context || {};
    const value = String(raw || '');
    const base = { score: 0, label: '' };

    if (!value) return Object.assign({}, base, { ok: false, msg: 'Придумайте пароль' });
    if (value.length < 8) {
      return Object.assign({}, base, { ok: false, score: 1, label: 'Слишком короткий',
        msg: 'Минимум 8 символов' });
    }
    if (value.length > 128) {
      return Object.assign({}, base, { ok: false, msg: 'Максимум 128 символов' });
    }
    if (/^\s|\s$/.test(value)) {
      return Object.assign({}, base, { ok: false,
        msg: 'Пароль не должен начинаться или заканчиваться пробелом' });
    }

    const lower = value.toLowerCase();
    if (WEAK_PASSWORDS.has(lower)) {
      return Object.assign({}, base, { ok: false, score: 1, label: 'Очень слабый',
        msg: 'Этот пароль есть в списках утечек — придумайте другой' });
    }
    // Пароль не должен содержать email/телефон пользователя
    if (ctx.email) {
      const localPart = String(ctx.email).split('@')[0].toLowerCase();
      if (localPart.length >= 3 && lower.indexOf(localPart) !== -1) {
        return Object.assign({}, base, { ok: false, score: 1, label: 'Небезопасный',
          msg: 'Пароль не должен содержать ваш email' });
      }
    }
    if (ctx.phone) {
      const tail = String(ctx.phone).replace(/\D/g, '').slice(-6);
      if (tail.length === 6 && value.indexOf(tail) !== -1) {
        return Object.assign({}, base, { ok: false, score: 1, label: 'Небезопасный',
          msg: 'Пароль не должен содержать ваш номер телефона' });
      }
    }
    // 4+ одинаковых символа подряд / простые последовательности
    if (/(.)\1{3,}/.test(value)) {
      return Object.assign({}, base, { ok: false, score: 1, label: 'Слабый',
        msg: 'Слишком много одинаковых символов подряд' });
    }
    if (/(?:0123|1234|2345|3456|4567|5678|6789|abcd|qwer|asdf|zxcv)/i.test(value)) {
      return Object.assign({}, base, { ok: false, score: 1, label: 'Слабый',
        msg: 'Избегайте простых последовательностей (1234, qwer)' });
    }

    const classes = [/[a-zа-яё]/, /[A-ZА-ЯЁ]/, /\d/, /[^A-Za-zА-Яа-яЁё0-9]/]
      .filter(re => re.test(value)).length;

    if (classes < 3) {
      return Object.assign({}, base, { ok: false, score: 2, label: 'Слабый',
        msg: 'Нужны минимум 3 типа символов: строчные, ЗАГЛАВНЫЕ, цифры, спецсимволы' });
    }

    let score = 2;
    if (value.length >= 12) score++;
    if (classes === 4 && value.length >= 10) score++;
    score = Math.min(score, 4);

    const labels = { 2: 'Приемлемый', 3: 'Хороший', 4: 'Надёжный' };
    return { ok: true, score, label: labels[score] || 'Хороший', value };
  }

  const ALLOWED_CURRENCIES = new Set(['RUB', 'USD', 'EUR', 'KZT', 'UAH']);
  function validateCurrency(raw) {
    // Без slice: усечение молча превратило бы "RUB'--" в валидный "RUB".
    // Белый список сам ограничивает и длину, и набор символов.
    const value = String(raw || '').trim().toUpperCase();
    if (!ALLOWED_CURRENCIES.has(value)) {
      return { ok: false, msg: 'Выберите валюту из списка' };
    }
    return { ok: true, value };
  }

  /* ═════════════════════════════════════════════
     3. ВАЛИДАЦИЯ ПОИСКА  (пункт 11)
     ═════════════════════════════════════════════
     Поиск — самый частый вход для XSS и SQL/NoSQL-инъекций,
     потому что его значение почти всегда попадает и в DOM, и в запрос. */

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
    const trimmed = stripControlChars(String(raw || '')).trim();

    if (trimmed.length === 0) return { ok: true, value: '', empty: true };
    if (trimmed.length > 64) {
      return { ok: false, value: trimmed.slice(0, 64),
        msg: 'Запрос слишком длинный — максимум 64 символа' };
    }
    for (const pattern of INJECTION_PATTERNS) {
      if (pattern.test(trimmed)) {
        log('security.search_blocked', { reason: 'injection_pattern', len: trimmed.length });
        return { ok: false, value: '', msg: 'Запрос содержит недопустимые символы' };
      }
    }
    if (!RE_SEARCH_ALLOWED.test(trimmed)) {
      return { ok: false, value: '',
        msg: 'Разрешены только буквы, цифры и знаки - . : & ! ( )' };
    }
    // Схлопываем повторяющиеся пробелы — иначе легко раздуть regex-нагрузку
    return { ok: true, value: trimmed.replace(/\s{2,}/g, ' ') };
  }

  /* ═════════════════════════════════════════════
     4. RATE LIMITING  (пункт 2)
     ═════════════════════════════════════════════
     Скользящее окно в localStorage + прогрессивная блокировка.
     Это ТОЛЬКО UX-щит: очистка localStorage снимает лимит.
     Реальный лимит — по IP/аккаунту на сервере
     (server/src/security/rateLimit.js). */

  const RL_PREFIX = 'fg_rl_';
  const RL_RULES = {
    register: { max: 3,  windowMs: 10 * 60 * 1000, lockMs: 15 * 60 * 1000 },
    login:    { max: 5,  windowMs: 5  * 60 * 1000, lockMs: 10 * 60 * 1000 },
    search:   { max: 40, windowMs: 60 * 1000,      lockMs: 30 * 1000 },
    bet:      { max: 30, windowMs: 60 * 1000,      lockMs: 60 * 1000 },
    generic:  { max: 20, windowMs: 60 * 1000,      lockMs: 60 * 1000 }
  };

  function rlRead(action) {
    try {
      const raw = localStorage.getItem(RL_PREFIX + action);
      if (!raw) return { hits: [], lockedUntil: 0 };
      const parsed = JSON.parse(raw);
      return {
        hits: Array.isArray(parsed.hits) ? parsed.hits.filter(n => typeof n === 'number') : [],
        lockedUntil: typeof parsed.lockedUntil === 'number' ? parsed.lockedUntil : 0
      };
    } catch (e) {
      return { hits: [], lockedUntil: 0 };
    }
  }

  function rlWrite(action, state) {
    try {
      localStorage.setItem(RL_PREFIX + action, JSON.stringify(state));
    } catch (e) { /* приватный режим / переполнение — лимит просто не сохранится */ }
  }

  /**
   * @returns {{allowed:boolean, remaining:number, retryAfter:number, msg?:string}}
   */
  function checkRateLimit(action) {
    const rule = RL_RULES[action] || RL_RULES.generic;
    const now = Date.now();
    const state = rlRead(action);

    if (state.lockedUntil > now) {
      const retryAfter = Math.ceil((state.lockedUntil - now) / 1000);
      return {
        allowed: false, remaining: 0, retryAfter,
        msg: 'Слишком много попыток. Повторите через ' + formatDuration(retryAfter) + '.'
      };
    }

    const hits = state.hits.filter(t => now - t < rule.windowMs);

    if (hits.length >= rule.max) {
      const lockedUntil = now + rule.lockMs;
      rlWrite(action, { hits, lockedUntil });
      log('security.rate_limited', { action, hits: hits.length });
      return {
        allowed: false, remaining: 0,
        retryAfter: Math.ceil(rule.lockMs / 1000),
        msg: 'Превышен лимит попыток. Повторите через ' +
             formatDuration(rule.lockMs / 1000) + '.'
      };
    }

    hits.push(now);
    rlWrite(action, { hits, lockedUntil: 0 });
    return { allowed: true, remaining: rule.max - hits.length, retryAfter: 0 };
  }

  /** Откатывает засчитанную попытку — например, когда запрос вообще не ушёл. */
  function releaseRateLimit(action) {
    const state = rlRead(action);
    state.hits.pop();
    rlWrite(action, state);
  }

  function formatDuration(seconds) {
    const s = Math.max(0, Math.ceil(seconds));
    if (s < 60) return s + ' сек.';
    return Math.ceil(s / 60) + ' мин.';
  }

  /* ═════════════════════════════════════════════
     5. CAPTCHA  (пункт 9)
     ═════════════════════════════════════════════
     Арифметическая проверка + honeypot + замер времени заполнения.
     Отсекает простые скрипты. Против целевого брутфорса нужен
     серверный hCaptcha/Turnstile — см. server/src/security/captcha.js. */

  let captchaState = { a: 0, b: 0, op: '+', answer: 0, issuedAt: 0 };

  function rnd(max) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] % max;
  }

  function generateCaptcha() {
    const op = rnd(2) === 0 ? '+' : '−';
    let a, b;
    if (op === '+') {
      a = rnd(9) + 1; b = rnd(9) + 1;
    } else {
      a = rnd(9) + 6; b = rnd(5) + 1;   // всегда положительный результат
    }
    captchaState = {
      a, b, op,
      answer: op === '+' ? a + b : a - b,
      issuedAt: Date.now()
    };
    return { question: a + ' ' + op + ' ' + b + ' = ?' };
  }

  function verifyCaptcha(input) {
    const value = String(input || '').trim();
    if (!value) return { ok: false, msg: 'Решите пример для подтверждения' };
    if (!/^-?\d{1,3}$/.test(value)) return { ok: false, msg: 'Введите число' };
    if (!captchaState.issuedAt) return { ok: false, msg: 'Обновите проверку' };

    const age = Date.now() - captchaState.issuedAt;
    if (age > 5 * 60 * 1000) {
      return { ok: false, msg: 'Проверка устарела — обновите пример', expired: true };
    }
    if (Number(value) !== captchaState.answer) {
      log('security.captcha_failed', {});
      return { ok: false, msg: 'Неверный ответ — попробуйте ещё раз', wrong: true };
    }
    return { ok: true };
  }

  /** Honeypot: боты заполняют скрытые поля, люди их не видят. */
  function checkHoneypot(value) {
    if (String(value || '').trim() !== '') {
      log('security.honeypot_triggered', {});
      return false;
    }
    return true;
  }

  /** Форма, заполненная быстрее 2 секунд, почти наверняка автоматизирована. */
  function checkFormTiming(openedAt, minMs) {
    const threshold = minMs || 2000;
    const elapsed = Date.now() - openedAt;
    if (elapsed < threshold) {
      log('security.form_too_fast', { elapsed });
      return false;
    }
    return true;
  }

  /* ═════════════════════════════════════════════
     6. CSRF  (пункт 7)
     ═════════════════════════════════════════════
     Double-submit + синхронизатор: сервер кладёт секрет в
     httpOnly-cookie и отдаёт парный токен в /api/csrf-token; клиент
     шлёт его в заголовке. Сторонняя страница заголовок подделать
     не может. Валидация — в server/src/security/csrf.js. */

  let csrfToken = null;

  function fetchCsrfToken() {
    return fetch('/api/csrf-token', {
      credentials: 'same-origin',
      headers: { 'Accept': 'application/json' }
    })
      .then(res => (res.ok ? res.json() : null))
      .then(data => {
        csrfToken = data && typeof data.csrfToken === 'string' ? data.csrfToken : null;
        return csrfToken;
      })
      .catch(() => null);   // бэкенда может не быть — страница остаётся рабочей
  }

  function getCsrfToken() {
    if (csrfToken) return csrfToken;
    const meta = document.querySelector('meta[name="csrf-token"]');
    if (meta) csrfToken = meta.getAttribute('content');
    return csrfToken;
  }

  /** fetch с CSRF-токеном, same-origin-cookie и таймаутом. */
  async function secureFetch(url, options) {
    const opts = options || {};
    const method = (opts.method || 'GET').toUpperCase();
    const headers = new Headers(opts.headers || {});
    headers.set('X-Requested-With', 'XMLHttpRequest');
    if (!headers.has('Content-Type') && opts.body) {
      headers.set('Content-Type', 'application/json');
    }
    if (['GET', 'HEAD', 'OPTIONS'].indexOf(method) === -1) {
      const token = getCsrfToken() || await fetchCsrfToken();
      if (token) headers.set('X-CSRF-Token', token);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs || 15000);
    try {
      return await fetch(url, Object.assign({}, opts, {
        method, headers,
        credentials: 'same-origin',
        redirect: 'error',           // не идём вслепую за редиректом
        signal: controller.signal
      }));
    } finally {
      clearTimeout(timer);
    }
  }

  /* ═════════════════════════════════════════════
     7. ЛОГИРОВАНИЕ ДЕЙСТВИЙ  (пункт 8)
     ═════════════════════════════════════════════
     Буферизуем события и отправляем пачкой через sendBeacon.
     PII не логируем: email/телефон/пароль — только длина. */

  const LOG_BUFFER = [];
  const LOG_MAX = 50;

  const sessionId = (function () {
    try {
      let id = sessionStorage.getItem('fg_sid');
      if (!id) {
        const buf = new Uint8Array(16);
        crypto.getRandomValues(buf);
        id = Array.from(buf, b => b.toString(16).padStart(2, '0')).join('');
        sessionStorage.setItem('fg_sid', id);
      }
      return id;
    } catch (e) {
      return 'anon';
    }
  })();

  // Ключи, которые никогда не должны попасть в лог
  const PII_KEYS = /pass|pwd|secret|token|email|phone|card|cvv|iban|otp/i;

  function scrubMeta(meta) {
    const clean = {};
    const entries = Object.entries(meta || {});
    for (const [key, value] of entries) {
      if (PII_KEYS.test(key)) {
        clean[key] = typeof value === 'string' ? '<скрыто:' + value.length + '>' : '<скрыто>';
      } else if (typeof value === 'string') {
        clean[key] = stripTags(value).slice(0, 120);
      } else if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
        clean[key] = value;
      }
    }
    return clean;
  }

  function log(event, meta) {
    const entry = {
      ts: new Date().toISOString(),
      sid: sessionId,
      event: String(event).slice(0, 64),
      meta: scrubMeta(meta),
      path: location.pathname
    };
    LOG_BUFFER.push(entry);
    if (LOG_BUFFER.length >= LOG_MAX) flushLogs();
    if (window.__FG_DEBUG__) console.debug('[audit]', entry.event, entry.meta);
    return entry;
  }

  function flushLogs() {
    if (!LOG_BUFFER.length) return;
    const batch = LOG_BUFFER.splice(0, LOG_BUFFER.length);
    const payload = JSON.stringify({ events: batch });
    try {
      if (navigator.sendBeacon) {
        navigator.sendBeacon('/api/log/client',
          new Blob([payload], { type: 'application/json' }));
      } else {
        fetch('/api/log/client', {
          method: 'POST', body: payload, keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin'
        }).catch(() => {});
      }
    } catch (e) { /* нет бэкенда — теряем батч, страница не ломается */ }
  }

  /* ═════════════════════════════════════════════
     8. ОГРАНИЧЕНИЕ СТАВОК  (пункт 10)
     ═════════════════════════════════════════════
     Лимиты ответственной игры. На клиенте — подсказка и мгновенная
     обратная связь; списание баланса и жёсткий отказ — на сервере
     (server/src/routes/bets.js). */

  const BET_RULES = {
    RUB: { min: 10,  max: 150000, dailyMax: 500000,  step: 1 },
    USD: { min: 0.1, max: 2000,   dailyMax: 6000,    step: 0.01 },
    EUR: { min: 0.1, max: 2000,   dailyMax: 6000,    step: 0.01 },
    KZT: { min: 50,  max: 750000, dailyMax: 2500000, step: 1 },
    UAH: { min: 5,   max: 60000,  dailyMax: 200000,  step: 1 }
  };

  const LIMITS_KEY = 'fg_limits';

  function clamp(n, min, max) { return Math.min(Math.max(n, min), max); }

  function getUserLimits() {
    try {
      const raw = localStorage.getItem(LIMITS_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return {
        currency: ALLOWED_CURRENCIES.has(parsed.currency) ? parsed.currency : 'RUB',
        maxBet: Number(parsed.maxBet) || 0,
        dailyLoss: Number(parsed.dailyLoss) || 0,
        sessionMinutes: Number(parsed.sessionMinutes) || 0
      };
    } catch (e) {
      return null;
    }
  }

  function saveUserLimits(limits) {
    const currency = ALLOWED_CURRENCIES.has(limits.currency) ? limits.currency : 'RUB';
    const rules = BET_RULES[currency];
    const clean = {
      currency,
      maxBet: clamp(Number(limits.maxBet) || 0, 0, rules.max),
      dailyLoss: clamp(Number(limits.dailyLoss) || 0, 0, rules.dailyMax),
      sessionMinutes: clamp(Number(limits.sessionMinutes) || 0, 0, 1440)
    };
    try { localStorage.setItem(LIMITS_KEY, JSON.stringify(clean)); } catch (e) {}
    log('limits.updated', {
      currency: clean.currency, maxBet: clean.maxBet,
      dailyLoss: clean.dailyLoss, sessionMinutes: clean.sessionMinutes
    });
    return clean;
  }

  /**
   * Проверяет ставку против правил платформы И персональных лимитов игрока.
   * Персональный лимит всегда строже — он не может ослабить платформенный.
   */
  function validateBet(amount, currency, context) {
    const ctx = context || {};
    const cur = ALLOWED_CURRENCIES.has(currency) ? currency : 'RUB';
    const rules = BET_RULES[cur];
    const raw = String(amount).replace(/\s/g, '').replace(',', '.');

    if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
      return { ok: false, msg: 'Введите сумму — только цифры, максимум 2 знака после запятой' };
    }
    const value = Number(raw);
    if (!Number.isFinite(value)) return { ok: false, msg: 'Некорректная сумма' };
    if (value <= 0) return { ok: false, msg: 'Ставка должна быть больше нуля' };

    if (value < rules.min) {
      return { ok: false, msg: 'Минимальная ставка — ' + fmt(rules.min, cur) };
    }
    if (value > rules.max) {
      return { ok: false, msg: 'Максимальная ставка — ' + fmt(rules.max, cur) };
    }
    // Проверка шага: избавляемся от ошибок плавающей точки
    const steps = Math.round(value / rules.step);
    if (Math.abs(steps * rules.step - value) > 1e-9) {
      return { ok: false, msg: 'Шаг ставки — ' + fmt(rules.step, cur) };
    }

    const limits = getUserLimits();
    if (limits && limits.currency === cur && limits.maxBet > 0 && value > limits.maxBet) {
      log('limits.bet_blocked', { reason: 'personal_max', currency: cur });
      return {
        ok: false, personalLimit: true,
        msg: 'Превышен ваш личный лимит на ставку — ' + fmt(limits.maxBet, cur)
      };
    }

    const spentToday = Number(ctx.spentToday) || 0;
    if (limits && limits.dailyLoss > 0 && spentToday + value > limits.dailyLoss) {
      log('limits.bet_blocked', { reason: 'daily_loss', currency: cur });
      return {
        ok: false, personalLimit: true,
        msg: 'Дневной лимит ' + fmt(limits.dailyLoss, cur) + ' будет превышен'
      };
    }
    if (spentToday + value > rules.dailyMax) {
      return { ok: false, msg: 'Дневной лимит платформы — ' + fmt(rules.dailyMax, cur) };
    }

    return { ok: true, value, currency: cur };
  }

  const CURRENCY_SIGN = { RUB: '₽', USD: '$', EUR: '€', KZT: '₸', UAH: '₴' };
  function fmt(value, currency) {
    const sign = CURRENCY_SIGN[currency] || '';
    const num = Number(value).toLocaleString('ru-RU', {
      minimumFractionDigits: value % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2
    });
    return sign + num;
  }

  /* ═════════════════════════════════════════════
     ПРОВЕРКА ВОЗРАСТА 18+  (ШАГ 5)
     ═════════════════════════════════════════════
     Считаем полные годы, а не разницу лет: родившийся 31 декабря
     не становится совершеннолетним 1 января. Как и всё остальное
     здесь, это подсказка для пользователя — решает сервер. */

  var MIN_AGE = 18;

  /** Полных лет на дату at. */
  function ageOn(birth, at) {
    var age = at.getUTCFullYear() - birth.getUTCFullYear();
    var monthDiff = at.getUTCMonth() - birth.getUTCMonth();
    if (monthDiff < 0 || (monthDiff === 0 && at.getUTCDate() < birth.getUTCDate())) age--;
    return age;
  }

  /**
   * @param {string} birthdate — ГГГГ-ММ-ДД
   * @returns {{ok:boolean, age?:number, msg?:string}}
   */
  function validateAge(birthdate) {
    var value = String(birthdate || '').trim();
    if (!value) return { ok: false, msg: 'Укажите дату рождения' };
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) {
      return { ok: false, msg: 'Дата в формате ГГГГ-ММ-ДД' };
    }

    var parts = value.split('-');
    var y = Number(parts[0]), m = Number(parts[1]), d = Number(parts[2]);
    var birth = new Date(Date.UTC(y, m - 1, d));

    // Отсекаем несуществующие даты вроде 2000-02-31
    if (birth.getUTCFullYear() !== y || birth.getUTCMonth() !== m - 1 ||
        birth.getUTCDate() !== d) {
      return { ok: false, msg: 'Такой даты не существует' };
    }

    var now = new Date();
    if (birth.getTime() > now.getTime()) return { ok: false, msg: 'Дата в будущем' };

    var age = ageOn(birth, now);
    if (age > 120) return { ok: false, msg: 'Проверьте дату рождения' };
    if (age < MIN_AGE) {
      log('security.underage_attempt', { age: age });
      return { ok: false, age: age, msg: 'Вы должны быть старше 18 лет' };
    }
    return { ok: true, age: age, value: value };
  }

  /** Максимальная дата для input[type=date]: ровно 18 лет назад. */
  function maxBirthdate() {
    var d = new Date();
    d.setUTCFullYear(d.getUTCFullYear() - MIN_AGE);
    return d.toISOString().slice(0, 10);
  }

  /* ═════════════════════════════════════════════
     ИНИЦИАЛИЗАЦИЯ
     ═════════════════════════════════════════════ */
  function init() {
    if (!enforceHttps()) return false;   // идёт редирект — дальше не работаем

    // Кликджекинг: если CSP frame-ancestors не сработал (старый браузер) —
    // ломаем фрейм вручную.
    try {
      if (window.top !== window.self) {
        log('security.framed', { ref: document.referrer.slice(0, 100) });
        window.top.location = window.self.location;
      }
    } catch (e) {
      document.documentElement.style.display = 'none';
    }

    fetchCsrfToken();

    // Отправляем накопленные события, когда вкладка уходит в фон
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushLogs();
    });
    window.addEventListener('pagehide', flushLogs);
    setInterval(flushLogs, 30000);

    log('page.view', { ref: document.referrer.slice(0, 100) });
    return true;
  }

  return {
    init, enforceHttps,
    escapeHtml, stripTags, setText, safeCssValue, safeUrl,
    validateEmail, validatePhone, validatePassword, validateCurrency, validateSearch,
    validateAge, maxBirthdate, MIN_AGE,
    checkRateLimit, releaseRateLimit, formatDuration,
    generateCaptcha, verifyCaptcha, checkHoneypot, checkFormTiming,
    secureFetch, getCsrfToken, fetchCsrfToken,
    log, flushLogs,
    validateBet, getUserLimits, saveUserLimits, BET_RULES, fmt
  };
})();

/* Явный экспорт вместо неявного глобального const.
   В браузере top-level const и так виден другим классическим скриптам,
   но явная привязка делает зависимость app.js от Security очевидной
   и позволяет подключать модуль в тестах. */
if (typeof window !== 'undefined') window.Security = Security;
if (typeof module !== 'undefined' && module.exports) module.exports = Security;
