/* ══════════════════════════════════════════════════════════════════
   ЛИЧНЫЙ КАБИНЕТ  (ШАГ 17)
   ══════════════════════════════════════════════════════════════════ */
'use strict';

(() => {
  const { el, $, fill, money, dateTime, get, post, put, del,
          registerActions, toast, loading, empty, errorState,
          exportCsv, pager } = Page;

  if (!Page.init()) return;

  let user = null;
  let betsPage = 1;
  let txPage = 1;
  let txCache = [];

  /* ═════════════════════════════════════════════
     ПРОФИЛЬ
     ═════════════════════════════════════════════ */
  function renderProfile(u) {
    Page.renderHeaderUser(u);
    $('pfEmail').textContent = u.email;
    $('pfBalanceBig').textContent = money(u.balance, u.currency);

    $('pfLevelName').textContent = u.level.name;
    $('pfLevelNext').textContent = u.level.next
      ? `до «${u.level.next}» — ${u.level.progress}%`
      : 'максимальный уровень';
    $('pfLevelBar').style.width = u.level.progress + '%';

    $('setUsername').value = u.username || '';
    $('setPhone').value = u.phone || '';
    $('setCurrency').value = u.currency;

    renderVerify(u);
    renderTfa(u);
  }

  /* ═════════════════════════════════════════════
     СТАВКИ
     ═════════════════════════════════════════════ */
  async function loadBets() {
    const body = $('betsBody');
    fill(body, [loading()]);

    const game = $('betGameFilter').value;
    const url = `/api/bets?page=${betsPage}&limit=20` +
                (game ? `&game=${encodeURIComponent(game)}` : '');
    const res = await get(url);

    if (!res.ok) {
      fill(body, [errorState(res.offline ? 'Нет соединения' : 'Не удалось загрузить ставки')]);
      return;
    }
    const data = res.data;

    // Наполняем фильтр один раз — список игр приходит вместе с ответом
    const filter = $('betGameFilter');
    if (filter.options.length <= 1 && data.games && data.games.length) {
      for (const name of data.games) {
        filter.appendChild(el('option', { text: name, attrs: { value: name } }));
      }
    }

    if (!data.bets.length) {
      fill(body, [empty(game ? 'По этой игре ставок нет' : 'Ставок пока нет')]);
      return;
    }

    const rows = data.bets.map(b => el('tr', {}, [
      el('td', {}, [
        el('div', { text: b.game }),
        el('div', { class: 'p-muted', text: dateTime(b.created_at) })
      ]),
      el('td', { class: 'p-num', text: money(b.amountMinor, b.currency) }),
      el('td', { class: 'p-num' }, [
        el('span', {
          class: b.winMinor > 0 ? 'p-pos' : 'p-muted',
          text: b.winMinor > 0 ? '+' + money(b.winMinor, b.currency) : '—'
        })
      ]),
      el('td', {}, [
        el('span', { class: 'p-badge b-' + b.status, text: statusLabel(b.status) })
      ])
    ]));

    fill(body, [
      el('div', { class: 'p-table-wrap' }, [
        el('table', { class: 'p-table' }, [
          el('thead', {}, [el('tr', {}, [
            el('th', { text: 'Игра' }), el('th', { text: 'Ставка' }),
            el('th', { text: 'Выигрыш' }), el('th', { text: 'Статус' })
          ])]),
          el('tbody', {}, rows)
        ])
      ]),
      pager(data.page, data.pages, p => { betsPage = p; loadBets(); })
    ]);
  }

  const STATUS_LABELS = {
    placed: 'В игре', won: 'Выигрыш', lost: 'Проигрыш', cancelled: 'Отменена',
    completed: 'Выполнено', pending: 'В обработке', rejected: 'Отклонено', hold: 'Проверка'
  };
  const statusLabel = s => STATUS_LABELS[s] || s;

  const TYPE_LABELS = {
    deposit: 'Пополнение', withdrawal: 'Вывод', bet: 'Ставка',
    win: 'Выигрыш', bonus: 'Бонус', adjustment: 'Корректировка'
  };

  /* ═════════════════════════════════════════════
     ТРАНЗАКЦИИ
     ═════════════════════════════════════════════ */
  async function loadTransactions() {
    const body = $('txBody');
    fill(body, [loading()]);

    const type = $('txTypeFilter').value;
    const url = `/api/transactions?page=${txPage}&limit=20` +
                (type ? `&type=${encodeURIComponent(type)}` : '');
    const res = await get(url);

    if (!res.ok) {
      fill(body, [errorState(res.offline ? 'Нет соединения' : 'Не удалось загрузить операции')]);
      return;
    }
    txCache = res.data.transactions;

    if (!txCache.length) {
      fill(body, [empty('Операций пока нет')]);
      return;
    }

    // Пополнения и выигрыши увеличивают баланс, остальное — уменьшает
    const isCredit = t => ['deposit', 'win', 'bonus'].includes(t.type) ||
                          (t.type === 'adjustment' && t.amountMinor > 0);

    const rows = txCache.map(t => el('tr', {}, [
      el('td', {}, [
        el('span', { class: 'p-badge b-' + t.type, text: TYPE_LABELS[t.type] || t.type })
      ]),
      el('td', { class: 'p-num' }, [
        el('span', {
          class: isCredit(t) ? 'p-pos' : 'p-neg',
          text: (isCredit(t) ? '+' : '−') + money(Math.abs(t.amountMinor), t.currency)
        })
      ]),
      el('td', {}, [
        el('span', { class: 'p-badge b-' + t.status, text: statusLabel(t.status) })
      ]),
      el('td', { class: 'p-muted p-num', text: dateTime(t.createdAt) })
    ]));

    fill(body, [
      el('div', { class: 'p-table-wrap' }, [
        el('table', { class: 'p-table' }, [
          el('thead', {}, [el('tr', {}, [
            el('th', { text: 'Тип' }), el('th', { text: 'Сумма' }),
            el('th', { text: 'Статус' }), el('th', { text: 'Дата' })
          ])]),
          el('tbody', {}, rows)
        ])
      ]),
      pager(res.data.page, res.data.pages, p => { txPage = p; loadTransactions(); })
    ]);
  }

  /* ═════════════════════════════════════════════
     НАСТРОЙКИ
     ═════════════════════════════════════════════ */
  function showFieldError(id, message) {
    const node = $(id + 'Err');
    const input = $(id);
    if (message) {
      node.textContent = message;
      node.classList.add('show');
      if (input) input.classList.add('invalid');
    } else {
      node.textContent = '';
      node.classList.remove('show');
      if (input) input.classList.remove('invalid');
    }
  }

  async function saveProfile() {
    const btn = $('saveProfileBtn');
    ['setUsername', 'setPhone', 'setCurrency'].forEach(id => showFieldError(id, null));

    const payload = {
      username: $('setUsername').value.trim(),
      phone: $('setPhone').value.trim(),
      currency: $('setCurrency').value
    };

    // Клиентская проверка до запроса — быстрее и понятнее пользователю
    const phone = Security.validatePhone(payload.phone);
    if (!phone.ok) { showFieldError('setPhone', phone.msg); return; }

    btn.disabled = true;
    const res = await put('/api/user/profile', payload);
    btn.disabled = false;

    if (res.ok) {
      toast('Сохранено', 'Данные профиля обновлены', 'ok');
      user = (await get('/api/user/profile')).data;
      renderProfile(user);
      return;
    }
    if (res.data && res.data.errors) {
      const map = { username: 'setUsername', phone: 'setPhone', currency: 'setCurrency' };
      for (const [field, message] of Object.entries(res.data.errors)) {
        if (map[field]) showFieldError(map[field], message);
      }
      return;
    }
    toast('Ошибка', (res.data && res.data.message) || 'Не удалось сохранить', 'error');
  }

  function renderVerify(u) {
    const body = $('verifyBody');
    if (u.emailVerified) {
      fill(body, [
        el('p', { class: 'p-hint', text: 'Адрес ' + u.email + ' подтверждён.' })
      ]);
      return;
    }
    fill(body, [
      el('p', { class: 'p-hint',
        text: 'Пока адрес не подтверждён, пополнение, вывод и ставки недоступны.' }),
      el('button', {
        class: 'p-btn-ghost', text: 'Отправить письмо повторно',
        data: { action: 'resend-verification' }, attrs: { type: 'button' }
      })
    ]);
  }

  /* ═════════════════════════════════════════════
     2FA
     ═════════════════════════════════════════════ */
  function renderTfa(u) {
    const body = $('tfaBody');

    if (u.twoFactorEnabled) {
      fill(body, [
        el('p', { class: 'p-hint', text: 'Двухфакторная аутентификация включена. При входе потребуется код из приложения.' }),
        el('div', { class: 'p-field' }, [
          el('label', { text: 'Пароль', attrs: { for: 'tfaPass' } }),
          el('input', { attrs: { type: 'password', id: 'tfaPass', autocomplete: 'current-password' } })
        ]),
        el('div', { class: 'p-field' }, [
          el('label', { text: 'Код из приложения', attrs: { for: 'tfaCode' } }),
          el('input', { attrs: { type: 'text', id: 'tfaCode', inputmode: 'numeric',
                                 maxlength: '6', autocomplete: 'one-time-code' } })
        ]),
        el('button', { class: 'p-btn-danger', text: 'Отключить 2FA',
          data: { action: 'disable-2fa' }, attrs: { type: 'button' } })
      ]);
      return;
    }

    fill(body, [
      el('p', { class: 'p-hint', text: 'Для счёта с деньгами одного пароля мало. Включите вход по коду из приложения-аутентификатора.' }),
      el('button', { class: 'p-btn', text: 'Настроить 2FA',
        data: { action: 'setup-2fa' }, attrs: { type: 'button' } })
    ]);
  }

  async function setup2fa() {
    const body = $('tfaBody');
    fill(body, [loading('Готовим QR-код…')]);

    const res = await post('/api/auth/2fa/setup');
    if (!res.ok) {
      fill(body, [errorState((res.data && res.data.message) || 'Не удалось начать настройку')]);
      return;
    }

    fill(body, [
      el('p', { class: 'p-hint', text: '1. Отсканируйте код в Google Authenticator, Authy или другом приложении.' }),
      // QR приходит как data:-URI, схема разрешена в img-src
      el('img', { class: 'tfa-qr', attrs: { src: res.data.qr, alt: 'QR-код для настройки 2FA', width: 200, height: 200 } }),
      el('p', { class: 'p-hint', text: 'Или введите ключ вручную:' }),
      el('div', { class: 'tfa-secret', text: res.data.secret }),
      el('div', { class: 'p-field', style: { marginTop: '18px' } }, [
        el('label', { text: '2. Введите код из приложения', attrs: { for: 'tfaEnableCode' } }),
        el('input', { attrs: { type: 'text', id: 'tfaEnableCode', inputmode: 'numeric',
                               maxlength: '6', autocomplete: 'one-time-code', placeholder: '000000' } }),
        el('div', { class: 'p-err', attrs: { id: 'tfaEnableCodeErr' } })
      ]),
      el('button', { class: 'p-btn', text: 'Включить 2FA',
        data: { action: 'enable-2fa' }, attrs: { type: 'button' } })
    ]);
  }

  async function enable2fa() {
    const code = $('tfaEnableCode').value.trim();
    const res = await post('/api/auth/2fa/enable', { code });
    if (!res.ok) {
      showFieldError('tfaEnableCode', (res.data && res.data.message) || 'Неверный код');
      return;
    }
    toast('Готово', 'Двухфакторная аутентификация включена', 'ok');
    user = (await get('/api/user/profile')).data;
    renderTfa(user);
  }

  async function disable2fa() {
    const res = await post('/api/auth/2fa/disable', {
      password: $('tfaPass').value,
      code: $('tfaCode').value.trim()
    });
    if (!res.ok) {
      toast('Ошибка', (res.data && res.data.message) || 'Не удалось отключить', 'error');
      return;
    }
    toast('Готово', 'Двухфакторная аутентификация отключена', 'ok');
    user = (await get('/api/user/profile')).data;
    renderTfa(user);
  }

  /* ═════════════════════════════════════════════
     СЕССИИ
     ═════════════════════════════════════════════ */
  async function loadSessions() {
    const body = $('sessionsBody');
    fill(body, [loading()]);

    const res = await get('/api/user/sessions');
    if (!res.ok) {
      fill(body, [errorState('Не удалось загрузить сессии')]);
      return;
    }
    if (!res.data.sessions.length) {
      fill(body, [empty('Активных сессий нет')]);
      return;
    }

    const rows = res.data.sessions.map(s => el('div', { class: 'sess-row' }, [
      el('div', { class: 'sess-info' }, [
        el('div', { class: 'sess-ua', text: shortUa(s.userAgent) }),
        el('div', { class: 'sess-meta',
          text: 'Вход: ' + dateTime(s.createdAt) + ' · до ' + dateTime(s.expiresAt) })
      ]),
      s.current
        ? el('span', { class: 'sess-current', text: 'Текущая' })
        : el('button', {
            class: 'p-btn-danger', text: 'Завершить',
            data: { action: 'kill-session', sid: s.id }, attrs: { type: 'button' }
          })
    ]));

    fill(body, rows);
  }

  /** Из длинной строки User-Agent достаём понятное человеку. */
  function shortUa(ua) {
    if (!ua) return 'Неизвестное устройство';
    const browser = /Firefox\/[\d.]+/.test(ua) ? 'Firefox'
                  : /Edg\//.test(ua) ? 'Edge'
                  : /Chrome\//.test(ua) ? 'Chrome'
                  : /Safari\//.test(ua) ? 'Safari' : 'Браузер';
    const os = /Windows/.test(ua) ? 'Windows'
             : /Android/.test(ua) ? 'Android'
             : /iPhone|iPad/.test(ua) ? 'iOS'
             : /Mac OS/.test(ua) ? 'macOS'
             : /Linux/.test(ua) ? 'Linux' : '';
    return browser + (os ? ' · ' + os : '');
  }

  /* ═════════════════════════════════════════════
     ДЕЙСТВИЯ
     ═════════════════════════════════════════════ */

  /* ═════════════════════════════════════════════
     VIP-СТАТУС  (БЛОК 3)
     ═════════════════════════════════════════════ */
  async function loadVip() {
    const card = $('vipCard');
    if (!card) return;
    fill(card, [loading()]);

    const res = await get('/api/user/vip');
    if (!res.ok) {
      /* Тихо убираем блок: VIP — приятное дополнение, и сообщение
         об ошибке на месте статуса выглядит хуже, чем его отсутствие. */
      fill(card, []);
      card.classList.add('is-hidden');
      return;
    }

    const v = res.data;
    const next = v.nextLevel;

    fill(card, [
      el('div', { class: 'vip-head' }, [
        el('div', { class: 'vip-icon vip-level-' + v.level, text: v.icon }),
        el('div', { class: 'vip-ident' }, [
          el('div', { class: 'vip-name', text: v.name }),
          el('div', { class: 'vip-sub', text: v.cashbackPct > 0
            ? 'Кешбек ' + v.cashbackPct + '% с каждой ставки'
            : 'Кешбек открывается с первого уровня' })
        ]),
        el('div', { class: 'vip-pending' }, [
          el('div', { class: 'vip-pending-label', text: 'Кешбек к выплате' }),
          el('div', { class: 'vip-pending-value',
            text: money(v.cashbackPending, v.currency) })
        ])
      ]),

      el('div', { class: 'vip-progress' }, [
        el('div', { class: 'vip-progress-row' }, [
          el('span', { class: 'vip-progress-label',
            text: next ? 'До уровня «' + next.name + '»' : 'Максимальный уровень' }),
          el('span', { class: 'vip-progress-value',
            text: next ? money(next.remaining, v.currency) : v.progress + '%' })
        ]),
        el('div', { class: 'pf-bar' }, [
          el('div', { class: 'pf-bar-fill', style: { width: v.progress + '%' } })
        ]),
        el('div', { class: 'vip-turnover',
          text: 'Оборот: ' + money(v.totalWagered, v.currency) })
      ]),

      /* Лестница уровней целиком: игрок должен видеть, ради чего
         играть дальше, а не только текущую ступень. */
      el('div', { class: 'vip-ladder' }, v.levels.map(l =>
        el('div', {
          class: 'vip-step' + (l.level === v.level ? ' current' : '') +
                 (l.level < v.level ? ' passed' : '')
        }, [
          el('span', { class: 'vip-step-icon', text: l.icon }),
          el('span', { class: 'vip-step-name', text: l.name }),
          el('span', { class: 'vip-step-pct',
            text: l.cashbackPct > 0 ? l.cashbackPct + '%' : '—' })
        ])
      )),

      el('p', { class: 'p-hint',
        text: 'Кешбек копится с каждой ставки и выплачивается на баланс раз в неделю. ' +
              'Уровень зависит от оборота — суммы всех ставок, а не депозитов.' }),

      v.history.length
        ? el('div', { class: 'vip-history' }, [
            el('div', { class: 'p-section-title', text: 'Последние выплаты' }),
            el('div', { class: 'vip-history-list' }, v.history.slice(0, 5).map(p =>
              el('div', { class: 'vip-history-row' }, [
                el('span', { class: 'p-muted', text: dateTime(p.paidAt) }),
                el('span', { class: 'vip-history-amount', text: money(p.amountMinor, v.currency) })
              ])
            ))
          ])
        : null
    ]);
  }

  /* ═════════════════════════════════════════════
     РЕФЕРАЛЫ  (БЛОК 4)
     ═════════════════════════════════════════════ */
  let referralLink = '';

  async function loadReferrals() {
    const body = $('referralBody');
    fill(body, [loading()]);

    const res = await get('/api/user/referral');
    if (!res.ok) {
      fill(body, [errorState('Не удалось загрузить реферальные данные')]);
      return;
    }

    const data = res.data;
    referralLink = data.link;

    fill(body, [
      el('div', { class: 'p-card' }, [
        el('div', { class: 'p-section-title', text: 'Ваша ссылка' }),
        el('div', { class: 'ref-link-row' }, [
          /* readonly, а не disabled: значение должно выделяться и
             копироваться вручную, если кнопка не сработала. */
          el('input', {
            class: 'ref-link-input',
            attrs: { type: 'text', id: 'refLink', value: data.link, readonly: 'readonly',
                     'aria-label': 'Реферальная ссылка' }
          }),
          el('button', {
            class: 'p-btn', text: 'Копировать',
            data: { action: 'copy-ref' }, attrs: { type: 'button', id: 'refCopyBtn' }
          })
        ]),
        el('div', { class: 'ref-code-row' }, [
          el('span', { class: 'p-muted', text: 'Код:' }),
          el('span', { class: 'ref-code', text: data.code })
        ]),
        el('p', { class: 'p-hint',
          text: 'Вы получаете ' + data.percent + '% от первого депозита каждого, кто ' +
                'зарегистрируется по этой ссылке. Начисление разовое и приходит ' +
                'сразу на баланс.' })
      ]),

      el('div', { class: 'ref-stats' }, [
        refStat('Приглашено', String(data.total)),
        refStat('С депозитом', String(data.active)),
        refStat('Заработано', money(data.earnings, user.currency))
      ]),

      el('div', { class: 'p-card' }, [
        el('div', { class: 'p-section-title', text: 'Приглашённые' }),
        data.referrals.length
          ? el('div', { class: 'ref-list' }, data.referrals.map(r =>
              el('div', { class: 'ref-row' }, [
                el('div', { class: 'ref-row-main' }, [
                  el('div', { class: 'ref-name', text: r.username }),
                  el('div', { class: 'p-muted', text: dateTime(r.joinedAt) })
                ]),
                el('div', { class: 'ref-row-side' }, [
                  el('span', {
                    class: 'p-badge ' + (r.firstDeposit ? 'b-completed' : 'b-pending'),
                    text: r.firstDeposit ? 'внёс депозит' : 'ждём депозит'
                  }),
                  el('div', { class: 'ref-deposited', text: money(r.deposited, user.currency) })
                ])
              ])
            ))
          : empty('Пока никого нет. Отправьте ссылку — начисление придёт после первого депозита приглашённого')
      ])
    ]);
  }

  function refStat(label, value) {
    return el('div', { class: 'ref-stat' }, [
      el('div', { class: 'ref-stat-label', text: label }),
      el('div', { class: 'ref-stat-value', text: value })
    ]);
  }

  /* Копирование с запасным путём: clipboard API работает только в
     защищённом контексте и по жесту, и молча падает в остальных. */
  async function copyReferralLink() {
    const input = $('refLink');
    const btn = $('refCopyBtn');
    let copied = false;

    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(referralLink);
        copied = true;
      }
    } catch (err) { /* пробуем запасной путь ниже */ }

    if (!copied && input) {
      input.select();
      input.setSelectionRange(0, referralLink.length);
      try { copied = document.execCommand('copy'); } catch (err) { copied = false; }
    }

    if (copied) {
      if (btn) {
        btn.textContent = 'Скопировано';
        setTimeout(() => { btn.textContent = 'Копировать'; }, 1800);
      }
      toast('Ссылка скопирована', 'Отправьте её тому, кого приглашаете', 'ok');
    } else {
      toast('Не получилось', 'Выделите ссылку и скопируйте вручную', 'error');
    }
  }

  registerActions({
    'copy-ref': () => copyReferralLink(),
    'go-deposit': () => { location.href = '/pages/wallet.html#deposit'; },
    'go-withdraw': () => { location.href = '/pages/wallet.html#withdraw'; },
    'save-profile': () => saveProfile(),
    'setup-2fa': () => setup2fa(),
    'enable-2fa': () => enable2fa(),
    'disable-2fa': () => disable2fa(),

    'resend-verification': async () => {
      const res = await post('/api/auth/resend-verification', { email: user.email });
      toast('Отправлено', (res.data && res.data.message) || 'Проверьте почту', 'ok');
    },

    'request-password-reset': async () => {
      await post('/api/auth/forgot-password', { email: user.email });
      toast('Письмо отправлено', 'Ссылка для смены пароля придёт на ' + user.email, 'ok');
    },

    'kill-session': async node => {
      const res = await del('/api/user/sessions/' + encodeURIComponent(node.dataset.sid));
      if (!res.ok) {
        toast('Ошибка', (res.data && res.data.message) || 'Не удалось завершить сессию', 'error');
        return;
      }
      toast('Готово', 'Сессия завершена', 'ok');
      loadSessions();
    },

    'export-tx': () => {
      if (!txCache.length) { toast('Нечего выгружать', 'Список операций пуст', 'info'); return; }
      exportCsv('flixgame-transactions.csv',
        ['Дата', 'Тип', 'Сумма', 'Валюта', 'Статус'],
        txCache.map(t => [
          dateTime(t.createdAt),
          TYPE_LABELS[t.type] || t.type,
          (t.amountMinor / 100).toFixed(2),
          t.currency,
          statusLabel(t.status)
        ]));
      toast('Готово', 'Файл выгружен', 'ok');
    }
  });

  /* ═════════════════════════════════════════════
     СТАРТ
     ═════════════════════════════════════════════ */
  (async () => {
    user = await Page.loadUser();
    if (!user) return;
    renderProfile(user);

    Page.initTabs(name => {
      // Данные грузим при первом открытии вкладки, а не все сразу
      if (name === 'bets') loadBets();
      if (name === 'transactions') loadTransactions();
      if (name === 'security') loadSessions();
      if (name === 'referrals') loadReferrals();
    });

    // VIP-блок виден сразу, без переключения вкладок
    loadVip();

    $('betGameFilter').addEventListener('change', () => { betsPage = 1; loadBets(); });
    $('txTypeFilter').addEventListener('change', () => { txPage = 1; loadTransactions(); });
  })();

})();
