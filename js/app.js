/* ══════════════════════════════════════════════════════════════════
   FLIXGAME — UI-ЛОГИКА
   ──────────────────────────────────────────────────────────────────
   Правила, которые здесь соблюдаются:
   • Ни одного инлайнового onclick — только data-action + делегирование.
     Это то, что позволяет включить CSP без 'unsafe-inline'.
   • Ни одной вставки данных через innerHTML — только DOM API.
     Данные не могут стать разметкой в принципе.
   • Каждый пользовательский ввод проходит через Security.*
   ══════════════════════════════════════════════════════════════════ */
'use strict';

(() => {

  /* ═════════════════════════════════════════════
     ДАННЫЕ
     ═════════════════════════════════════════════ */
  const ALL_GAMES = [
    { n: 'Starburst', pr: 'NetEnt', cat: 'slots', e: '⭐', g: 'linear-gradient(140deg,#6366f1,#8b5cf6)', hot: true },
    { n: "Gonzo's Quest", pr: 'NetEnt', cat: 'slots', e: '🗿', g: 'linear-gradient(140deg,#10b981,#059669)' },
    { n: 'Sweet Bonanza', pr: 'Pragmatic Play', cat: 'slots', e: '🍭', g: 'linear-gradient(140deg,#ec4899,#be185d)', hot: true },
    { n: 'Book of Flix', pr: 'FLIXGAME', cat: 'exclusive', e: '📖', g: 'linear-gradient(140deg,#f59e0b,#ef4444)', isNew: true, ex: true },
    { n: 'Gates of Olympus', pr: 'Pragmatic Play', cat: 'slots', e: '⚡', g: 'linear-gradient(140deg,#4f46e5,#6366f1)' },
    { n: 'Wolf Gold', pr: 'Pragmatic Play', cat: 'slots', e: '🐺', g: 'linear-gradient(140deg,#92400e,#78350f)' },
    { n: 'Mega Moolah', pr: 'Microgaming', cat: 'jackpot', e: '🦁', g: 'linear-gradient(140deg,#b45309,#92400e)', hot: true },
    { n: 'Divine Fortune', pr: 'NetEnt', cat: 'jackpot', e: '🏛️', g: 'linear-gradient(140deg,#1e40af,#1d4ed8)' },
    { n: 'Plinko FLIXGAME', pr: 'FLIXGAME', cat: 'exclusive', e: '🪙', g: 'linear-gradient(140deg,#0891b2,#0e7490)', isNew: true, ex: true },
    { n: 'Mines FLIXGAME', pr: 'FLIXGAME', cat: 'exclusive', e: '💣', g: 'linear-gradient(140deg,#374151,#111827)', isNew: true, ex: true },
    { n: 'Fruit Party', pr: 'Pragmatic Play', cat: 'slots', e: '🍓', g: 'linear-gradient(140deg,#dc2626,#b91c1c)' },
    { n: 'Big Bass Bonanza', pr: 'Pragmatic Play', cat: 'slots', e: '🐟', g: 'linear-gradient(140deg,#0e7490,#155e75)' },
    { n: 'Dead or Alive 2', pr: 'NetEnt', cat: 'slots', e: '💀', g: 'linear-gradient(140deg,#374151,#1f2937)' },
    { n: 'Wanted Dead or Wild', pr: 'Hacksaw', cat: 'new', e: '🤠', g: 'linear-gradient(140deg,#78350f,#92400e)', isNew: true },
    { n: 'Money Train 4', pr: 'Relax Gaming', cat: 'new', e: '🚂', g: 'linear-gradient(140deg,#1f2937,#374151)', isNew: true },
    { n: 'Book of Ra', pr: 'Novomatic', cat: 'slots', e: '☥', g: 'linear-gradient(140deg,#d97706,#b45309)' }
  ];

  const CRASH = [
    { n: 'Lucky Jet', pr: 'Smartsoft', e: '🚀', g: 'linear-gradient(140deg,#7c3aed,#4f46e5)', multi: '×247.3', desc: 'Эксклюзивная краш-игра. Чем дольше летит ракета — тем выше множитель' },
    { n: 'Aviator', pr: 'Spribe', e: '✈️', g: 'linear-gradient(140deg,#ef4444,#dc2626)', multi: '×12.5', desc: 'Самая популярная краш-игра в мире. Забирай выигрыш до крушения' },
    { n: 'Space XY', pr: 'BGaming', e: '🛸', g: 'linear-gradient(140deg,#0f172a,#1e1b4b)', multi: '×88.0', desc: 'Ракета летит в космос. Угадай траекторию и забери множитель' },
    { n: 'Zeppelin', pr: 'Smartsoft', e: '🎈', g: 'linear-gradient(140deg,#4f46e5,#7c3aed)', multi: '×31.2', desc: 'Дирижабль набирает высоту. Успей выйти с прибылью' }
  ];

  const LIVE = [
    { n: 'Live Blackjack', pr: 'Evolution', e: '🃏', g: 'linear-gradient(140deg,#1e3a5f,#1e40af)', players: '4 821', desc: 'Классический блэкджек с живым дилером в HD' },
    { n: 'Live Roulette', pr: 'Evolution', e: '🎡', g: 'linear-gradient(140deg,#7f1d1d,#991b1b)', players: '3 204', desc: 'Европейская рулетка. Живой стол, реальное колесо' },
    { n: 'Crazy Time', pr: 'Evolution', e: '🎠', g: 'linear-gradient(140deg,#f59e0b,#d97706)', players: '12 441', hot: true, desc: 'Игровое шоу с огромными множителями и бонусными раундами' },
    { n: 'Live Baccarat', pr: 'Evolution', e: '🀄', g: 'linear-gradient(140deg,#064e3b,#065f46)', players: '2 190', desc: 'Баккара с живым дилером. Простые правила, большие выплаты' }
  ];

  const WINS = [
    { e: '🎰', n: 'Alex_K', a: '₽12 450', g: 'Gates of Olympus' },
    { e: '🚀', n: 'DarkHorse', a: '₽58 300', g: 'Lucky Jet ×247' },
    { e: '🃏', n: 'Marina_Pro', a: '₽4 200', g: 'Crazy Time' },
    { e: '✈️', n: 'Sanya_RU', a: '₽7 800', g: 'Aviator ×12.5' },
    { e: '🎰', n: 'Killer_Slots', a: '₽23 400', g: 'Sweet Bonanza' },
    { e: '💣', n: 'ProGamer', a: '₽890', g: 'Mines' },
    { e: '🎡', n: 'NastenaV', a: '₽3 100', g: 'Live Roulette' },
    { e: '📖', n: 'FlixFan_88', a: '₽15 600', g: 'Book of Flix' },
    { e: '🛸', n: 'Cosmos_88', a: '₽44 200', g: 'Space XY ×88' },
    { e: '🦁', n: 'BigWin_Misha', a: '₽8 900', g: 'Mega Moolah' },
    { e: '⚡', n: 'Olymp_God', a: '₽31 000', g: 'Gates of Olympus' },
    { e: '🎈', n: 'Vozduh_K', a: '₽2 650', g: 'Zeppelin ×31' }
  ];

  /* ═════════════════════════════════════════════
     БЕЗОПАСНЫЙ DOM-БИЛДЕР
     ═════════════════════════════════════════════
     Заменяет innerHTML целиком. Текст всегда идёт через textContent,
     поэтому данные физически не могут стать разметкой — даже если
     в них попадёт <script> из внешнего API. */

  function el(tag, opts, children) {
    const node = document.createElement(tag);
    const o = opts || {};

    if (o.class) node.className = o.class;
    if (o.text !== undefined && o.text !== null) node.textContent = String(o.text);

    if (o.bg) {
      const safe = Security.safeCssValue(o.bg);
      if (safe) node.style.background = safe;
    }
    if (o.data) {
      for (const [key, value] of Object.entries(o.data)) {
        node.setAttribute('data-' + key, String(value));
      }
    }
    if (o.attrs) {
      for (const [key, value] of Object.entries(o.attrs)) {
        node.setAttribute(key, String(value));
      }
    }

    for (const child of (children || [])) {
      if (child) node.appendChild(child);
    }
    return node;
  }

  const $ = id => document.getElementById(id);

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  /* Оверлей «Играть», общий для всех карточек */
  function playOverlay() {
    return el('div', { class: 'g-ov' }, [
      el('button', { class: 'g-play', text: '▶ Играть' })
    ]);
  }

  /* ═════════════════════════════════════════════
     ТИКЕР ПОБЕД
     ═════════════════════════════════════════════ */
  function renderTicker() {
    const track = $('tickerTrack');
    clear(track);
    // Дублируем список — бесшовная прокрутка на -50%
    for (const w of [...WINS, ...WINS]) {
      track.appendChild(el('span', { class: 'ticker-item' }, [
        el('span', { text: w.e + ' ' }),
        el('b', { text: w.n }),
        el('span', { text: ' выиграл ' }),
        el('span', { class: 'tw', text: w.a }),
        el('span', { text: ' на ' + w.g })
      ]));
    }
  }

  /* ═════════════════════════════════════════════
     СЕТКИ ИГР
     ═════════════════════════════════════════════ */
  function gameTag(g) {
    if (g.hot) return el('div', { class: 'g-tag t-hot', text: '🔥 Hot' });
    if (g.isNew) return el('div', { class: 'g-tag t-new', text: 'New' });
    if (g.ex) return el('div', { class: 'g-tag t-ex', text: '★ Exclusive' });
    return null;
  }

  function renderGames(list) {
    const grid = $('gamesGrid');
    clear(grid);

    if (!list.length) {
      grid.appendChild(el('div', {
        class: 'g-prov',
        text: 'Ничего не найдено. Попробуйте изменить запрос.'
      }));
      return;
    }

    for (const g of list) {
      grid.appendChild(el('div', {
        class: 'game-card',
        data: { action: 'play', game: g.n },
        attrs: { role: 'button', tabindex: '0' }
      }, [
        el('div', { class: 'g-thumb', bg: g.g }, [
          el('span', { text: g.e }),
          playOverlay()
        ]),
        gameTag(g),
        el('div', { class: 'g-info' }, [
          el('div', { class: 'g-name', text: g.n }),
          el('div', { class: 'g-prov', text: g.pr })
        ])
      ]));
    }
  }

  function renderCrash() {
    const grid = $('crashGrid');
    clear(grid);
    for (const g of CRASH) {
      grid.appendChild(el('div', {
        class: 'crash-card',
        data: { action: 'play', game: g.n },
        attrs: { role: 'button', tabindex: '0' }
      }, [
        el('div', { class: 'c-thumb', bg: g.g }, [
          el('span', { text: g.e }),
          el('div', { class: 'c-multi', text: g.multi }),
          playOverlay()
        ]),
        el('div', { class: 'c-info' }, [
          el('div', { class: 'c-name', text: g.n }),
          el('div', { class: 'c-desc', text: g.desc }),
          el('div', { class: 'c-prov', text: g.pr })
        ])
      ]));
    }
  }

  function renderLive() {
    const grid = $('liveGrid');
    clear(grid);
    for (const g of LIVE) {
      grid.appendChild(el('div', {
        class: 'live-card',
        data: { action: 'play', game: g.n },
        attrs: { role: 'button', tabindex: '0' }
      }, [
        el('div', { class: 'l-thumb', bg: g.g }, [
          el('span', { text: g.e }),
          el('div', { class: 'l-badge' }, [
            el('span', { class: 'dot' }),
            el('span', { text: 'LIVE' })
          ]),
          el('div', { class: 'l-players', text: '👥 ' + g.players }),
          playOverlay()
        ]),
        el('div', { class: 'l-info' }, [
          el('div', { class: 'l-name', text: g.n }),
          el('div', { class: 'l-desc', text: g.desc })
        ])
      ]));
    }
  }

  /* ═════════════════════════════════════════════
     ПОИСК  (пункт 11)
     ═════════════════════════════════════════════ */
  let searchTimer = null;
  let lastQuery = '';

  function handleSearchInput(rawValue) {
    clearTimeout(searchTimer);
    // Дебаунс: без него каждый символ — отдельный вызов фильтра
    // и отдельный тик rate-limit.
    searchTimer = setTimeout(() => runSearch(rawValue), 220);
  }

  function runSearch(rawValue) {
    const errEl = $('searchErr');
    const inputEl = $('searchInput');
    const result = Security.validateSearch(rawValue);

    if (!result.ok) {
      showFieldError(errEl, result.msg);
      inputEl.classList.add('invalid');
      renderGames([]);
      return;
    }

    hideFieldError(errEl);
    inputEl.classList.remove('invalid');

    const query = result.value;
    if (query === lastQuery) return;
    lastQuery = query;

    if (!query) {
      renderGames(ALL_GAMES);
      return;
    }

    const limit = Security.checkRateLimit('search');
    if (!limit.allowed) {
      showFieldError(errEl, limit.msg);
      return;
    }

    const needle = query.toLowerCase();
    const found = ALL_GAMES.filter(g =>
      g.n.toLowerCase().includes(needle) || g.pr.toLowerCase().includes(needle));

    Security.log('search.query', { len: query.length, results: found.length });
    renderGames(found);
  }

  function filterGames(cat, btn) {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    if (btn) btn.classList.add('active');
    $('searchInput').value = '';
    lastQuery = '';
    hideFieldError($('searchErr'));
    Security.log('games.filter', { cat });
    renderGames(cat === 'all' ? ALL_GAMES : ALL_GAMES.filter(g => g.cat === cat));
  }

  /* ═════════════════════════════════════════════
     ХЕЛПЕРЫ ФОРМ
     ═════════════════════════════════════════════ */
  function showFieldError(errEl, msg) {
    if (!errEl) return;
    errEl.textContent = msg;
    errEl.classList.add('show');
  }
  function hideFieldError(errEl) {
    if (!errEl) return;
    errEl.textContent = '';
    errEl.classList.remove('show');
  }
  function markField(input, ok) {
    if (!input) return;
    input.classList.toggle('invalid', ok === false);
    input.classList.toggle('valid', ok === true);
  }

  /* ═════════════════════════════════════════════
     МОДАЛКА: РЕГИСТРАЦИЯ / ВХОД
     ═════════════════════════════════════════════ */
  let modalOpenedAt = 0;
  let currentModal = null;
  let _srvCaptchaToken = null;

  async function fetchSrvCaptcha() {
    try {
      const r = await fetch('/api/auth/captcha');
      if (!r.ok) return;
      const data = await r.json();
      _srvCaptchaToken = data.token;
      const qEl = $('captchaQ');
      if (qEl) Security.setText(qEl, data.question);
      const inp = $('captchaInput');
      if (inp) { inp.value = ''; markField(inp, null); }
      hideFieldError($('captchaInputErr'));
    } catch { /* сеть недоступна — оставляем старый вопрос */ }
  }

  function fieldGroup(labelText, inputId, type, placeholder, hint) {
    const children = [
      el('label', { text: labelText, attrs: { for: inputId } }),
      el('input', {
        attrs: {
          type, id: inputId, placeholder,
          autocomplete: type === 'password' ? 'new-password' : 'on',
          maxlength: type === 'password' ? '128' : '254',
          spellcheck: 'false'
        }
      })
    ];
    if (hint) children.push(el('div', { class: 'f-hint', text: hint }));
    children.push(el('div', { class: 'f-err', attrs: { id: inputId + 'Err' } }));
    return el('div', { class: 'fgroup' }, children);
  }

  function passwordMeter() {
    const segs = [1, 2, 3, 4].map(i =>
      el('div', { class: 'pw-seg', attrs: { id: 'pwSeg' + i } }));
    return el('div', {}, [
      el('div', { class: 'pw-meter' }, segs),
      el('div', { class: 'pw-label', attrs: { id: 'pwLabel' } })
    ]);
  }

  function captchaBox() {
    /* Пример генерируем здесь же, а не подставляем позже: иначе поле
       остаётся с текстом-заглушкой, решить капчу невозможно и
       регистрация не проходит вообще. */
    const challenge = Security.generateCaptcha();

    return el('div', { class: 'captcha-box' }, [
      el('div', { class: 'captcha-head' }, [
        el('div', { class: 'captcha-q', text: challenge.question, attrs: { id: 'captchaQ' } }),
        el('button', {
          class: 'captcha-reload', text: '↻',
          data: { action: 'captcha-reload' },
          attrs: { type: 'button', title: 'Обновить пример', 'aria-label': 'Обновить пример' }
        })
      ]),
      el('input', {
        attrs: {
          type: 'text', id: 'captchaInput', inputmode: 'numeric',
          placeholder: 'Ответ на пример', maxlength: '4', autocomplete: 'off'
        }
      }),
      el('div', { class: 'f-err', attrs: { id: 'captchaInputErr' } })
    ]);
  }

  function honeypot() {
    // Поле-приманка. Имя выбрано «аппетитным» для ботов-автозаполнителей.
    return el('div', { class: 'hp-field', attrs: { 'aria-hidden': 'true' } }, [
      el('label', { text: 'Website', attrs: { for: 'hp_website' } }),
      el('input', {
        attrs: { type: 'text', id: 'hp_website', name: 'website',
                 tabindex: '-1', autocomplete: 'off' }
      })
    ]);
  }

  function rateLimitWarning() {
    return el('div', { class: 'rl-warn', attrs: { id: 'rlWarn' } }, [
      el('div', { class: 'rl-ico', text: '🛑' }),
      el('div', {}, [
        el('strong', { text: 'Слишком много попыток', attrs: { id: 'rlTitle' } }),
        el('span', { text: '', attrs: { id: 'rlMsg' } })
      ])
    ]);
  }

  function buildRegisterForm() {
    const currencySelect = el('select', { attrs: { id: 'regCurrency' } });
    const currencies = [
      ['RUB', 'RUB — Российский рубль'], ['USD', 'USD — Доллар США'],
      ['EUR', 'EUR — Евро'], ['KZT', 'KZT — Казахстанский тенге'],
      ['UAH', 'UAH — Украинская гривна']
    ];
    for (const [code, label] of currencies) {
      currencySelect.appendChild(el('option', { text: label, attrs: { value: code } }));
    }

    return [
      el('div', { class: 'm-title', text: 'Регистрация 🎮' }),
      el('div', { class: 'm-sub', text: 'Создайте аккаунт и получите бонус +550%' }),
      rateLimitWarning(),
      el('div', { class: 'bonus-pill' }, [
        el('span', { class: 'u-ico-lg', text: '🎁' }),
        el('div', { class: 'bp-text' }, [
          el('strong', { text: '+550% бонус активирован' }),
          el('span', { text: 'На первые 4 депозита + 400 фриспинов' })
        ]),
        el('span', { class: 'u-check', text: '✓' })
      ]),
      honeypot(),
      fieldGroup('Email', 'regEmail', 'email', 'your@email.com'),
      fieldGroup('Телефон', 'regPhone', 'tel', '+7 (900) 123-45-67'),
      el('div', { class: 'fgroup' }, [
        el('label', { text: 'Дата рождения', attrs: { for: 'regBirthdate' } }),
        el('input', {
          attrs: {
            type: 'date', id: 'regBirthdate', autocomplete: 'bday',
            // Календарь сам не даст выбрать дату моложе 18 лет
            max: Security.maxBirthdate(),
            min: '1900-01-01'
          }
        }),
        el('div', { class: 'f-hint', text: 'Регистрация доступна только с 18 лет' }),
        el('div', { class: 'f-err', attrs: { id: 'regBirthdateErr' } })
      ]),
      el('div', { class: 'fgroup' }, [
        el('label', { text: 'Пароль', attrs: { for: 'regPassword' } }),
        el('input', {
          attrs: { type: 'password', id: 'regPassword', maxlength: '128',
                   placeholder: 'Минимум 8 символов', autocomplete: 'new-password' }
        }),
        passwordMeter(),
        el('div', { class: 'f-hint',
                    text: 'Минимум 8 символов и 3 типа: строчные, ЗАГЛАВНЫЕ, цифры, спецсимволы' }),
        el('div', { class: 'f-err', attrs: { id: 'regPasswordErr' } })
      ]),
      el('div', { class: 'fgroup' }, [
        el('label', { text: 'Валюта', attrs: { for: 'regCurrency' } }),
        currencySelect,
        el('div', { class: 'f-err', attrs: { id: 'regCurrencyErr' } })
      ]),
      captchaBox(),
      el('button', {
        class: 'btn-sub', text: 'Создать аккаунт →',
        data: { action: 'submit-reg' }, attrs: { type: 'button', id: 'regSubmit' }
      }),
      el('div', { class: 'm-switch' }, [
        el('span', { text: 'Уже есть аккаунт? ' }),
        el('a', { text: 'Войти', data: { action: 'open-login' }, attrs: { role: 'button', tabindex: '0' } })
      ])
    ];
  }

  function buildLoginForm() {
    return [
      el('div', { class: 'm-title', text: 'Добро пожаловать! 👋' }),
      el('div', { class: 'm-sub', text: 'Введите данные для входа в аккаунт' }),
      rateLimitWarning(),
      honeypot(),
      fieldGroup('Email или телефон', 'loginId', 'text', 'your@email.com'),
      el('div', { class: 'fgroup' }, [
        el('label', { text: 'Пароль', attrs: { for: 'loginPassword' } }),
        el('input', {
          attrs: { type: 'password', id: 'loginPassword', maxlength: '128',
                   placeholder: 'Ваш пароль', autocomplete: 'current-password' }
        }),
        el('div', { class: 'f-err', attrs: { id: 'loginPasswordErr' } })
      ]),
      el('button', {
        class: 'btn-sub', text: 'Войти →',
        data: { action: 'submit-login' }, attrs: { type: 'button', id: 'loginSubmit' }
      }),
      el('div', { class: 'm-switch' }, [
        el('span', { text: 'Нет аккаунта? ' }),
        el('a', { text: 'Зарегистрироваться', data: { action: 'open-reg' }, attrs: { role: 'button', tabindex: '0' } })
      ])
    ];
  }

  function openModal(type) {
    const content = $('mContent');
    clear(content);
    currentModal = type;
    modalOpenedAt = Date.now();

    const nodes = type === 'reg' ? buildRegisterForm() : buildLoginForm();
    for (const node of nodes) content.appendChild(node);

    $('mOverlay').classList.add('open');
    Security.log('modal.open', { type });

    // Живая валидация по blur — не дёргаем пользователя на каждой букве
    if (type === 'reg') {
      bindLive('regEmail', v => Security.validateEmail(v));
      bindLive('regPhone', v => Security.validatePhone(v));
      bindPasswordMeter();
    }
    // Блокируем кнопку заранее, если лимит уже исчерпан
    refreshRateLimitState(type === 'reg' ? 'register' : 'login');

    // Получаем серверный токен капчи
    if (type === 'reg') fetchSrvCaptcha();

    setTimeout(() => {
      const first = content.querySelector('input:not([tabindex="-1"])');
      if (first) first.focus();
    }, 60);
  }

  function bindLive(inputId, validator) {
    const input = $(inputId);
    const errEl = $(inputId + 'Err');
    if (!input) return;
    input.addEventListener('blur', () => {
      if (!input.value.trim()) { markField(input, null); hideFieldError(errEl); return; }
      const res = validator(input.value);
      markField(input, res.ok);
      if (res.ok) hideFieldError(errEl); else showFieldError(errEl, res.msg);
    });
    input.addEventListener('input', () => {
      if (input.classList.contains('invalid')) {
        const res = validator(input.value);
        if (res.ok) { markField(input, true); hideFieldError(errEl); }
      }
    });
  }

  function bindPasswordMeter() {
    const input = $('regPassword');
    if (!input) return;
    input.addEventListener('input', () => {
      const res = Security.validatePassword(input.value, {
        email: ($('regEmail') || {}).value,
        phone: ($('regPhone') || {}).value
      });
      const score = input.value ? Math.max(res.score, res.ok ? 2 : 1) : 0;

      for (let i = 1; i <= 4; i++) {
        const seg = $('pwSeg' + i);
        if (!seg) continue;
        seg.className = 'pw-seg' + (i <= score ? ' s' + score : '');
      }
      const label = $('pwLabel');
      if (label) {
        label.textContent = input.value ? (res.label || '') : '';
        label.className = 'pw-label' + (score ? ' s' + score : '');
      }
      if (res.ok) { markField(input, true); hideFieldError($('regPasswordErr')); }
    });
    input.addEventListener('blur', () => {
      if (!input.value) { markField(input, null); return; }
      const res = Security.validatePassword(input.value, {
        email: ($('regEmail') || {}).value,
        phone: ($('regPhone') || {}).value
      });
      markField(input, res.ok);
      if (res.ok) hideFieldError($('regPasswordErr'));
      else showFieldError($('regPasswordErr'), res.msg);
    });
  }

  function refreshRateLimitState(action) {
    const warn = $('rlWarn');
    const submit = $(action === 'register' ? 'regSubmit' : 'loginSubmit');
    if (!warn || !submit) return false;

    // Проба «вхолостую»: смотрим состояние, не тратя попытку
    const probe = Security.checkRateLimit(action);
    if (probe.allowed) {
      Security.releaseRateLimit(action);
      warn.classList.remove('show');
      submit.disabled = false;
      return true;
    }

    Security.setText($('rlMsg'), probe.msg);
    warn.classList.add('show');
    submit.disabled = true;

    // Разблокируем автоматически по истечении срока
    setTimeout(() => refreshRateLimitState(action), Math.min(probe.retryAfter * 1000, 60000) + 500);
    return false;
  }

  function reloadCaptcha() {
    fetchSrvCaptcha();
  }

  /* ── Отправка регистрации ── */
  function submitRegistration() {
    if (!refreshRateLimitState('register')) return;

    // 1. Honeypot — молча, ничего не подсказывая боту
    if (!Security.checkHoneypot(($('hp_website') || {}).value)) {
      fakeSuccess();   // боту показываем «успех», аккаунт не создаём
      return;
    }

    // 2. Поля
    const emailEl = $('regEmail'), phoneEl = $('regPhone');
    const passEl = $('regPassword'), curEl = $('regCurrency');
    const bdEl = $('regBirthdate');

    const email = Security.validateEmail(emailEl.value);
    const phone = Security.validatePhone(phoneEl.value);
    const pass = Security.validatePassword(passEl.value,
      { email: emailEl.value, phone: phoneEl.value });
    const currency = Security.validateCurrency(curEl.value);
    const birthdate = Security.validateAge(bdEl.value);

    const checks = [
      [emailEl, $('regEmailErr'), email],
      [phoneEl, $('regPhoneErr'), phone],
      [passEl, $('regPasswordErr'), pass],
      [bdEl, $('regBirthdateErr'), birthdate],
      [curEl, $('regCurrencyErr'), currency]
    ];

    let firstBad = null;
    for (const [input, errEl, res] of checks) {
      markField(input, res.ok);
      if (res.ok) hideFieldError(errEl);
      else { showFieldError(errEl, res.msg); if (!firstBad) firstBad = input; }
    }

    // 3. CAPTCHA — проверяем формат на клиенте, токен проверит сервер
    const captchaEl = $('captchaInput');
    const captchaVal = String(captchaEl.value || '').trim();
    const captchaFmtOk = /^-?\d{1,3}$/.test(captchaVal);
    markField(captchaEl, captchaFmtOk);
    if (!captchaFmtOk) {
      showFieldError($('captchaInputErr'), captchaVal ? 'Введите число' : 'Решите пример для подтверждения');
      if (!firstBad) firstBad = captchaEl;
    } else {
      hideFieldError($('captchaInputErr'));
    }

    if (firstBad) {
      firstBad.focus();
      Security.log('register.validation_failed', {});
      return;
    }

    /* 4. Скорость заполнения — проверяем ТОЛЬКО когда форма уже
       корректна. Раньше эта проверка стояла первой и человек,
       нажавший «Создать» на пустой форме, вместо «укажите email»
       видел «слишком быстро». Как сигнал бота она не ослабла:
       полностью валидная форма за < 2 секунд — это скрипт. */
    if (!Security.checkFormTiming(modalOpenedAt)) {
      reloadCaptcha();
      showFieldError($('captchaInputErr'),
        'Слишком быстро. Проверьте данные и попробуйте ещё раз.');
      return;
    }

    // 5. Всё чисто — тратим попытку и уходим на сервер
    const limit = Security.checkRateLimit('register');
    if (!limit.allowed) { refreshRateLimitState('register'); return; }

    Security.log('register.submit', { currency: currency.value });
    sendToServer('/api/auth/register', {
      email: email.value, phone: phone.value,
      password: passEl.value, currency: currency.value,
      birthdate: birthdate.value,
      captchaToken: _srvCaptchaToken,
      captchaAnswer: captchaVal,
      formStartedAt: modalOpenedAt
    }, () => {
      closeModal();
      refreshAuthState();   // /register тоже открывает сессию на сервере
      toast('🎉 Добро пожаловать!', 'Аккаунт создан. Бонус +550% зачислен!');
    });
  }

  /* ── Отправка входа ── */
  function submitLogin() {
    if (!refreshRateLimitState('login')) return;

    if (!Security.checkHoneypot(($('hp_website') || {}).value)) { fakeSuccess(); return; }

    const idEl = $('loginId'), passEl = $('loginPassword');
    const idValue = String(idEl.value || '').trim();
    let idOk = idValue.length > 0;
    let idMsg = 'Укажите email или телефон';

    if (idOk) {
      // Пользователь мог ввести и почту, и номер — принимаем любой валидный
      const asEmail = Security.validateEmail(idValue);
      const asPhone = Security.validatePhone(idValue);
      idOk = asEmail.ok || asPhone.ok;
      idMsg = 'Введите корректный email или номер телефона';
    }

    markField(idEl, idOk);
    if (idOk) hideFieldError($('loginIdErr'));
    else showFieldError($('loginIdErr'), idMsg);

    const passOk = String(passEl.value || '').length > 0;
    markField(passEl, passOk);
    if (passOk) hideFieldError($('loginPasswordErr'));
    else showFieldError($('loginPasswordErr'), 'Введите пароль');

    if (!idOk) { idEl.focus(); return; }
    if (!passOk) { passEl.focus(); return; }

    const limit = Security.checkRateLimit('login');
    if (!limit.allowed) { refreshRateLimitState('login'); return; }

    Security.log('login.submit', {});
    sendToServer('/api/auth/login', { identifier: idValue, password: passEl.value }, () => {
      closeModal();
      refreshAuthState();
      toast('👋 Вы вошли!', 'Приятной игры в FLIXGAME!');
    });
  }

  /**
   * Отправка на бэкенд через secureFetch (CSRF + same-origin + таймаут).
   * Бэкенда в статической сборке нет — тогда отрабатывает демо-ветка,
   * но код запроса остаётся боевым.
   */
  /* Добавляет отпечаток устройства к данным формы.
     Сбор не должен ломать отправку: если он упал или недоступен
     (страница открыта по http, где нет crypto.subtle), уходим без
     отпечатка — сервер это допускает. */
  async function withFingerprint(payload) {
    try {
      if (window.Fingerprint) {
        const hash = await window.Fingerprint.getFingerprint();
        if (hash) return Object.assign({}, payload, { deviceFingerprint: hash });
      }
    } catch (err) { /* отпечаток не обязателен */ }
    return payload;
  }

  /* Отпечаток добавляется здесь, а не в каждом вызове: так его
     невозможно забыть при добавлении новой формы. */
  function sendToServer(url, payload, onSuccess) {
    withFingerprint(payload)
      .then(body => Security.secureFetch(url, {
        method: 'POST', body: JSON.stringify(body)
      }))
      .then(res => {
        if (!res.ok) {
          if (res.status === 429) {
            toast('🛑 Слишком часто', 'Сервер временно ограничил запросы. Подождите немного.');
          } else {
            toast('⚠️ Ошибка', 'Не удалось выполнить запрос. Попробуйте позже.');
          }
          Security.log('api.error', { url, status: res.status });
          return;
        }
        onSuccess();
      })
      .catch(() => {
        /* Никакого демо-успеха: раньше здесь вызывался onSuccess(), и при
           недоступном бэкенде любой «входил» без проверки пароля. Отказ
           сети — это отказ, а не вход. */
        Security.log('api.offline', { url });
        toast('⚠️ Нет соединения', 'Сервер недоступен. Попробуйте позже.');
      });
  }

  /** Боту показываем тот же экран успеха — чтобы он не подбирал обход. */
  function fakeSuccess() {
    closeModal();
    toast('🎉 Готово!', 'Заявка принята.');
  }

  function closeModal() {
    $('mOverlay').classList.remove('open');
    if (currentModal) Security.log('modal.close', { type: currentModal });
    currentModal = null;
  }

  /* ═════════════════════════════════════════════
     СОСТОЯНИЕ ВХОДА
     ═════════════════════════════════════════════
     Источник правды — только сервер (GET /api/auth/me).
     Ничего про вход в localStorage не храним: подделать такую
     запись может кто угодно, а хедер не должен врать о сессии. */

  let currentUser = null;

  function applyAuthState(user) {
    currentUser = user;
    const authed = !!user;

    document.querySelectorAll('[data-auth="guest"]')
      .forEach(node => node.classList.toggle('is-hidden', authed));
    document.querySelectorAll('[data-auth="user"]')
      .forEach(node => node.classList.toggle('is-hidden', !authed));

    if (!authed) return;

    // Отдельного поля с именем в профиле нет — берём часть email до @
    const name = String(user.email || '').split('@')[0];
    // Баланс приходит в минорных единицах (копейках) — переводим в рубли
    const balance = Security.fmt((Number(user.balance) || 0) / 100,
                                user.currency || 'RUB');

    Security.setText($('hUserName'), name);
    Security.setText($('hUserBalance'), balance);
    Security.setText($('mnUserName'), name);
    Security.setText($('mnUserBalance'), balance);
  }

  function refreshAuthState() {
    return Security.secureFetch('/api/auth/me')
      .then(res => (res.ok ? res.json() : null))
      .then(data => applyAuthState(data && data.user ? data.user : null))
      .catch(() => applyAuthState(null));   // бэкенд недоступен — считаем гостем
  }

  function logout() {
    Security.secureFetch('/api/auth/logout', { method: 'POST' })
      .catch(() => {})
      .then(() => {
        // Локально разлогиниваем в любом случае; если запрос не дошёл,
        // следующий refreshAuthState() вернёт состояние обратно.
        applyAuthState(null);
        toggleMenu(false);
        Security.log('logout.click', {});
        toast('👋 Вы вышли', 'До скорого!');
      });
  }

  /* ═════════════════════════════════════════════
     ЛИМИТЫ ОТВЕТСТВЕННОЙ ИГРЫ  (пункт 10)
     ═════════════════════════════════════════════ */
  function initLimits() {
    const saved = Security.getUserLimits();
    if (saved) {
      $('limMaxBet').value = saved.maxBet || '';
      $('limDaily').value = saved.dailyLoss || '';
      $('limSession').value = saved.sessionMinutes || '';
      $('limCurrency').value = saved.currency;
    }
    updateBetPreview();

    ['limMaxBet', 'limDaily', 'limSession', 'limCurrency', 'betAmount'].forEach(id => {
      const node = $(id);
      if (node) node.addEventListener('input', updateBetPreview);
    });
  }

  function updateBetPreview() {
    const currency = ($('limCurrency') || {}).value || 'RUB';
    const rules = Security.BET_RULES[currency] || Security.BET_RULES.RUB;

    Security.setText($('bpMin'), Security.fmt(rules.min, currency));
    Security.setText($('bpMax'), Security.fmt(rules.max, currency));
    Security.setText($('bpDaily'), Security.fmt(rules.dailyMax, currency));

    const amountEl = $('betAmount');
    const statusEl = $('bpStatus');
    if (!amountEl || !statusEl) return;

    if (!amountEl.value.trim()) {
      statusEl.textContent = '—';
      statusEl.className = '';
      amountEl.classList.remove('invalid');
      return;
    }

    const res = Security.validateBet(amountEl.value, currency);
    if (res.ok) {
      statusEl.textContent = 'Ставка допустима';
      statusEl.className = 'ok';
      amountEl.classList.remove('invalid');
    } else {
      statusEl.textContent = res.msg;
      statusEl.className = 'over';
      amountEl.classList.add('invalid');
    }
  }

  function saveLimits() {
    const currency = $('limCurrency').value;
    const cur = Security.validateCurrency(currency);
    if (!cur.ok) { toast('⚠️ Валюта', cur.msg); return; }

    const saved = Security.saveUserLimits({
      currency: cur.value,
      maxBet: $('limMaxBet').value,
      dailyLoss: $('limDaily').value,
      sessionMinutes: $('limSession').value
    });

    // Показываем то, что реально сохранилось: значения могли быть урезаны
    $('limMaxBet').value = saved.maxBet || '';
    $('limDaily').value = saved.dailyLoss || '';
    $('limSession').value = saved.sessionMinutes || '';

    updateBetPreview();
    toast('✅ Лимиты сохранены',
      'Максимум ' + Security.fmt(saved.maxBet || Security.BET_RULES[saved.currency].max, saved.currency) +
      ' за ставку');

    Security.secureFetch('/api/limits', {
      method: 'POST', body: JSON.stringify(saved)
    }).catch(() => {});
  }

  /* ═════════════════════════════════════════════
     ТОСТ
     ═════════════════════════════════════════════ */
  let toastTimer = null;
  function toast(title, msg) {
    const parts = String(title).split(' ');
    Security.setText($('tIco'), parts[0]);
    Security.setText($('tTitle'), parts.slice(1).join(' ') || title);
    Security.setText($('tMsg'), msg);
    const node = $('toastEl');
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 3800);
  }

  /* ═════════════════════════════════════════════
     НАВИГАЦИЯ / ПРОЧИЙ UI
     ═════════════════════════════════════════════ */
  const SECTIONS = new Set(['top', 'games', 'crash-s', 'live-s', 'bonus-s', 'tourn-s', 'limits-s']);

  function goto(id) {
    if (!SECTIONS.has(id)) return;    // белый список — никакой навигации по произвольному id
    const node = $(id);
    if (node) node.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  let menuOpen = false;
  function toggleMenu(force) {
    menuOpen = force === undefined ? !menuOpen : force;
    $('burger').classList.toggle('open', menuOpen);
    $('mobileNav').classList.toggle('open', menuOpen);
    document.body.style.overflow = menuOpen ? 'hidden' : '';
  }

  /* ═════════════════════════════════════════════
     ЗАПУСК ИГРЫ  (БЛОК 6)
     ═════════════════════════════════════════════ */

  /**
   * Гостю сначала предлагаем демо, а не форму регистрации.
   * Требовать аккаунт до того, как человек хоть что-то увидел, —
   * верный способ его потерять: демо и есть тот довод, ради
   * которого регистрируются.
   */
  function openGame(name) {
    Security.log('game.open', { game: name });

    if (!window.DemoGame) {
      toast('🎮 ' + name, 'Игра недоступна: не загрузился модуль демо-режима');
      return;
    }

    if (currentUser) {
      /* isReal только меняет надписи и показывает настоящий баланс.
         Ставки на реальные деньги пойдут через сервер, когда появится
         игровой движок, — симулятор в браузере для этого не годится. */
      window.DemoGame.open(name, true, currentUser.balance);
      return;
    }

    openDemoOffer(name);
  }

  function openDemoOffer(name) {
    const content = $('mContent');
    if (!content) { window.DemoGame.open(name, false); return; }

    clear(content);
    currentModal = 'demo';

    const nodes = [
      el('h2', { class: 'm-title', text: '🎮 ' + name }),
      el('p', { class: 'demo-offer-text',
        text: 'Играете в демо-режиме — без регистрации, на виртуальные фишки. ' +
              'Выигрыш в демо нельзя вывести.' }),
      el('div', { class: 'demo-offer-actions' }, [
        el('button', {
          class: 'btn-sub', text: 'Играть в демо',
          data: { action: 'play-demo', game: name }, attrs: { type: 'button' }
        }),
        el('button', {
          class: 'btn-ln', text: 'Зарегистрироваться',
          data: { action: 'open-reg' }, attrs: { type: 'button' }
        })
      ]),
      el('p', { class: 'demo-offer-note', text: 'Игра на деньги — только 18+' })
    ];
    for (const node of nodes) content.appendChild(node);

    $('mOverlay').classList.add('open');
    Security.log('modal.open', { type: 'demo' });
  }

  /* ═════════════════════════════════════════════
     ДЕЛЕГИРОВАНИЕ СОБЫТИЙ
     ═════════════════════════════════════════════
     Один слушатель на документ вместо 40 инлайновых onclick.
     Именно это позволяет включить CSP без 'unsafe-inline'. */

  const ACTIONS = {
    'goto':           (el2) => { goto(el2.dataset.target); toggleMenu(false); },
    'open-reg':       () => openModal('reg'),
    'open-login':     () => openModal('login'),
    'close-modal':    () => closeModal(),
    'toggle-menu':    () => toggleMenu(),
    'play':           (el2) => openGame(el2.dataset.game),
    /* Гость выбрал демо в модалке предложения (БЛОК 6) */
    'play-demo':      (el2) => { closeModal(); window.DemoGame.open(el2.dataset.game, false); },
    'filter':         (el2) => filterGames(el2.dataset.cat, el2),
    'captcha-reload': () => reloadCaptcha(),
    'submit-reg':     () => submitRegistration(),
    'submit-login':   () => submitLogin(),
    'save-limits':    () => saveLimits(),
    /* Переход на отдельную страницу. Адрес берётся из data-href и
       проверяется по белому списку: произвольный href из разметки
       мог бы увести на чужой домен. */
    'goto-page':      (el2) => {
      const allowed = new Set([
        '/pages/profile.html', '/pages/wallet.html', '/pages/terms.html',
        '/pages/privacy.html', '/pages/responsible.html', '/pages/transactions.html',
        '/pages/bonuses.html', '/pages/tournaments.html',
        '/pages/faq.html'
      ]);
      const href = el2.dataset.href;
      if (allowed.has(href)) location.href = href;
    },
    'logout':         () => logout(),
    'scroll-top':     () => window.scrollTo({ top: 0, behavior: 'smooth' }),
    'toast':          (el2) => toast(el2.dataset.title || '', el2.dataset.msg || '')
  };

  function handleAction(event) {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const handler = ACTIONS[target.dataset.action];
    if (!handler) return;
    event.preventDefault();
    handler(target, event);
  }

  document.addEventListener('click', handleAction);

  // Клавиатурная доступность: Enter/Space на элементах с role="button"
  document.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target.closest('[data-action]');
    if (!target || target.tagName === 'BUTTON' || target.tagName === 'INPUT') return;
    event.preventDefault();
    handleAction(event);
  });

  // Esc закрывает модалку и меню
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if ($('mOverlay').classList.contains('open')) closeModal();
    if (menuOpen) toggleMenu(false);
  });

  // Клик по подложке модалки
  $('mOverlay').addEventListener('click', event => {
    if (event.target === $('mOverlay')) closeModal();
  });

  // Enter в форме = отправка
  $('mContent').addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.target.tagName !== 'INPUT') return;
    event.preventDefault();
    if (currentModal === 'reg') submitRegistration();
    else if (currentModal === 'login') submitLogin();
  });

  $('searchInput').addEventListener('input', event => handleSearchInput(event.target.value));

  /* ═════════════════════════════════════════════
     ЭФФЕКТЫ: скролл, счётчики, таймер, частицы
     ═════════════════════════════════════════════ */
  const hdr = $('hdr');
  let lastY = 0;
  window.addEventListener('scroll', () => {
    const y = window.scrollY;
    hdr.classList.toggle('solid', y > 60);
    hdr.classList.toggle('hide', y > lastY && y > 100);
    lastY = y;
    $('scrollTop').classList.toggle('vis', y > 600);
  }, { passive: true });

  const io = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add('vis');
        io.unobserve(entry.target);
      }
    }
  }, { threshold: 0.1 });
  setTimeout(() => {
    document.querySelectorAll('.fade-up,.stagger').forEach(node => io.observe(node));
  }, 80);

  function animCount(elId, target) {
    const node = $(elId);
    if (!node) return;
    let cur = 0;
    const step = Math.ceil(target / 55);
    const timer = setInterval(() => {
      cur = Math.min(cur + step, target);
      node.textContent = cur >= 1000 ? (cur / 1000).toFixed(1) + 'K' : String(cur);
      if (cur >= target) clearInterval(timer);
    }, 22);
  }
  setTimeout(() => { animCount('sc1', 12934); animCount('sc2', 8247); }, 500);

  /* Таймер турнира. Отсчёт — неделя от момента загрузки страницы.
     ⚠️ Дата не фиксированная: при каждой перезагрузке отсчёт начинается
     заново с 7 дней, поэтому у разных посетителей на экране разное время.
     Для настоящего турнира дату нужно брать с сервера. */
  const TOURNAMENT_ANCHOR = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

  function tournamentEnd() {
    let end = TOURNAMENT_ANCHOR.getTime();
    const now = Date.now();
    if (end <= now) end += Math.ceil((now - end) / WEEK_MS) * WEEK_MS;
    return end;
  }

  let endAt = tournamentEnd();
  function updateTimer() {
    let diff = endAt - Date.now();
    if (diff <= 0) { endAt = tournamentEnd(); diff = endAt - Date.now(); }
    const pad = n => String(n).padStart(2, '0');
    Security.setText($('td'), pad(Math.floor(diff / 86400000)));
    Security.setText($('th'), pad(Math.floor((diff % 86400000) / 3600000)));
    Security.setText($('tm'), pad(Math.floor((diff % 3600000) / 60000)));
    Security.setText($('ts'), pad(Math.floor((diff % 60000) / 1000)));
  }
  updateTimer();
  setInterval(updateTimer, 1000);

  function initParticles() {
    const box = $('particles');
    const rand = () => {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return buf[0] / 4294967296;
    };
    for (let i = 0; i < 16; i++) {
      const p = document.createElement('div');
      p.className = 'particle';
      const size = rand() * 3.5 + 2;
      // Задаём через style-свойства, а не строкой cssText:
      // так значение не может «вырваться» в разметку.
      p.style.width = size + 'px';
      p.style.height = size + 'px';
      p.style.left = (rand() * 100) + '%';
      p.style.background = rand() > 0.5 ? 'var(--gold)' : 'var(--purple)';
      p.style.animationDuration = (rand() * 9 + 7) + 's';
      p.style.animationDelay = (rand() * 7) + 's';
      if (rand() > 0.6) p.style.filter = 'blur(1px)';
      box.appendChild(p);
    }
  }

  /* ═════════════════════════════════════════════
     СТАРТ
     ═════════════════════════════════════════════ */
  if (!Security.init()) return;   // идёт редирект на HTTPS

  renderTicker();
  renderGames(ALL_GAMES);
  renderCrash();
  renderLive();
  initParticles();
  initLimits();
  refreshAuthState();   // после перезагрузки хедер должен помнить сессию

})();
