/* ══════════════════════════════════════════════════════════════════
   FLIXGAME ADMIN — ЛОГИКА
   ──────────────────────────────────────────────────────────────────
   Отдельное приложение, не связанное с витриной. Правила те же:
   • только DOM-билдер, никакого innerHTML;
   • data-action + делегирование, никаких inline-обработчиков;
   • изменяющие запросы через Security.secureFetch (CSRF-токен).

   Доступ проверяет сервер: и на отдачу этой страницы, и на каждый
   вызов /api/admin/*. Скрыть кнопку в интерфейсе защитой не является.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

(() => {

  /* ═════════════════════════════════════════════
     DOM-БИЛДЕР
     ═════════════════════════════════════════════ */
  function el(tag, opts, children) {
    const node = document.createElement(tag);
    const o = opts || {};

    if (o.class) node.className = o.class;
    if (o.text !== undefined && o.text !== null) node.textContent = String(o.text);

    if (o.attrs) {
      for (const [key, value] of Object.entries(o.attrs)) {
        if (value === null || value === undefined || value === false) continue;
        node.setAttribute(key, value === true ? '' : String(value));
      }
    }
    if (o.data) {
      for (const [key, value] of Object.entries(o.data)) {
        node.setAttribute('data-' + key, String(value));
      }
    }
    if (o.style) {
      // Через CSSOM: атрибут style запрещён политикой безопасности
      for (const [key, value] of Object.entries(o.style)) node.style[key] = value;
    }
    if (o.on) {
      for (const [event, handler] of Object.entries(o.on)) {
        node.addEventListener(event, handler);
      }
    }

    for (const child of (children || [])) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  }

  const $ = id => document.getElementById(id);

  function fill(node, children) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
    for (const child of children) if (child) node.appendChild(child);
  }

  /* ═════════════════════════════════════════════
     ФОРМАТИРОВАНИЕ
     ═════════════════════════════════════════════ */
  const SIGN = { RUB: '₽', USD: '$', EUR: '€', KZT: '₸', UAH: '₴' };

  /** Суммы приходят в минорных единицах (копейках). */
  function money(minor, currency) {
    const value = Number(minor || 0) / 100;
    return (SIGN[currency] || '') + value.toLocaleString('ru-RU', {
      minimumFractionDigits: 2, maximumFractionDigits: 2
    });
  }

  function moneyShort(minor, currency) {
    const value = Number(minor || 0) / 100;
    return (SIGN[currency] || '₽') + value.toLocaleString('ru-RU', { maximumFractionDigits: 0 });
  }

  function dateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('ru-RU', {
      day: '2-digit', month: '2-digit', year: '2-digit',
      hour: '2-digit', minute: '2-digit'
    });
  }

  function initials(name) {
    const clean = String(name || '?').trim();
    const parts = clean.split(/[\s._-]+/).filter(Boolean);
    if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
    return clean.slice(0, 2).toUpperCase();
  }

  /* ═════════════════════════════════════════════
     ЗАПРОСЫ
     ═════════════════════════════════════════════ */
  async function api(url, options) {
    try {
      const res = await Security.secureFetch(url, options);
      let data = null;
      try { data = await res.json(); } catch (e) { /* пустой ответ */ }

      /* 401 — сессия кончилась, 404 на /api/admin — роль снята.
         И то, и другое означает, что здесь больше делать нечего. */
      if (res.status === 401) {
        location.replace('/index.html');
        return { ok: false, status: 401, data: {} };
      }
      return { ok: res.ok, status: res.status, data: data || {} };
    } catch (err) {
      return { ok: false, status: 0, data: {}, offline: true };
    }
  }

  const get = url => api(url);
  const post = (url, body) => api(url, { method: 'POST', body: JSON.stringify(body || {}) });
  const put = (url, body) => api(url, { method: 'PUT', body: JSON.stringify(body || {}) });
  const del = url => api(url, { method: 'DELETE' });

  /* ═════════════════════════════════════════════
     ОБЩИЕ ЭЛЕМЕНТЫ
     ═════════════════════════════════════════════ */
  const loading = (text = 'Загрузка…') => el('div', { class: 'a-state', text });

  const emptyState = (icon, title, note) => el('div', { class: 'a-state' }, [
    el('div', { class: 'a-state-icon', text: icon }),
    el('div', { text: title }),
    note ? el('div', { class: 'a-muted', text: note }) : null
  ]);

  const errorState = text => el('div', { class: 'a-state error' }, [
    el('div', { class: 'a-state-icon', text: '⚠' }),
    el('div', { text })
  ]);

  const badge = (value, label) =>
    el('span', { class: 'a-badge ' + String(value || '').toLowerCase(), text: label || value });

  function pager(current, pages, onGo) {
    if (!pages || pages <= 1) return null;
    return el('div', { class: 'a-pager' }, [
      el('button', {
        class: 'a-pg-btn', text: '←',
        attrs: { type: 'button', disabled: current <= 1, 'aria-label': 'Назад' },
        on: { click: () => onGo(current - 1) }
      }),
      el('span', { class: 'a-pg-info', text: `${current} из ${pages}` }),
      el('button', {
        class: 'a-pg-btn', text: '→',
        attrs: { type: 'button', disabled: current >= pages, 'aria-label': 'Вперёд' },
        on: { click: () => onGo(current + 1) }
      })
    ]);
  }

  function table(headers, rows) {
    return el('div', { class: 'a-table-wrap' }, [
      el('table', { class: 'a-table' }, [
        el('thead', {}, [el('tr', {}, headers.map(h => el('th', { text: h })))]),
        el('tbody', {}, rows)
      ])
    ]);
  }

  /* ═════════════════════════════════════════════
     УВЕДОМЛЕНИЯ И МОДАЛКА
     ═════════════════════════════════════════════ */
  let toastTimer = null;
  function toast(title, message, kind) {
    const icons = { ok: '✅', error: '⚠️', info: 'ℹ️' };
    $('aToastIcon').textContent = icons[kind] || icons.info;
    $('aToastTitle').textContent = title;
    $('aToastMsg').textContent = message || '';
    const node = $('aToast');
    node.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('show'), 4200);
  }

  function openModal(title, children) {
    $('aModalTitle').textContent = title;
    fill($('aModalBody'), children);
    $('aModalOverlay').classList.add('open');
  }

  function closeModal() {
    $('aModalOverlay').classList.remove('open');
    fill($('aModalBody'), []);
  }

  /* ═════════════════════════════════════════════
     ДАШБОРД
     ═════════════════════════════════════════════ */
  let chart = null;

  async function renderDashboard() {
    const content = $('aContent');
    fill(content, [loading('Загружаем статистику…')]);

    const res = await get('/api/admin/stats');
    if (!res.ok) {
      fill(content, [errorState(res.offline
        ? 'Нет соединения с сервером'
        : 'Не удалось загрузить статистику')]);
      return;
    }
    const s = res.data;

    // Ожидающие заявки — в бейдж меню, чтобы их не пропустили
    const badgeNode = $('navTxBadge');
    if (s.pendingWithdrawals > 0) {
      badgeNode.textContent = String(s.pendingWithdrawals);
      badgeNode.classList.remove('is-hidden');
    } else {
      badgeNode.classList.add('is-hidden');
    }

    const cards = [
      { label: 'Онлайн сейчас', value: String(s.activeUsers), kind: '',
        note: 'активных аккаунтов' },
      { label: 'Депозиты сегодня', value: moneyShort(s.todayDeposits, 'RUB'), kind: 'green' },
      { label: 'Выводы сегодня', value: moneyShort(s.todayWithdrawals, 'RUB'), kind: 'red',
        note: s.pendingWithdrawals ? `на проверке: ${s.pendingWithdrawals}` : null },
      { label: 'Ставок сегодня', value: moneyShort(s.todayBets, 'RUB'), kind: '' },
      { label: 'Новых юзеров', value: String(s.newRegistrations), kind: '', note: 'за сегодня' },
      { label: 'GGR', value: moneyShort(s.todayGGR, 'RUB'), kind: 'gold',
        note: 'ставки минус выплаты' }
    ];

    fill(content, [
      el('div', { class: 'a-stats' }, cards.map(c =>
        el('div', { class: 'a-stat' + (c.kind ? ' ' + c.kind : '') }, [
          el('div', { class: 'a-stat-label', text: c.label }),
          el('div', { class: 'a-stat-value', text: c.value }),
          c.note ? el('div', { class: 'a-stat-note', text: c.note }) : null
        ])
      )),

      el('div', { class: 'a-panel' }, [
        el('div', { class: 'a-panel-head' }, [
          el('div', { class: 'a-panel-title', text: 'GGR за 7 дней' }),
          el('div', { class: 'a-panel-note', text: 'валовой игровой доход по дням' })
        ]),
        el('div', { class: 'a-chart-box' }, [
          el('canvas', { attrs: { id: 'ggrChart', 'aria-label': 'График GGR за 7 дней', role: 'img' } })
        ])
      ]),

      s.pendingKyc > 0
        ? el('div', { class: 'a-panel' }, [
            el('div', { class: 'a-panel-title', text: 'Требует внимания' }),
            el('div', { class: 'a-muted',
              text: `Документов KYC на проверке: ${s.pendingKyc}` })
          ])
        : null
    ]);

    drawChart(s.ggrSeries || []);
  }

  function drawChart(series) {
    const canvas = $('ggrChart');
    if (!canvas) return;

    /* Chart.js грузится с внешнего CDN. Если он недоступен или
       не прошёл проверку целостности — показываем данные текстом,
       а не пустой прямоугольник. */
    if (typeof window.Chart === 'undefined') {
      const box = canvas.parentNode;
      fill(box, [
        el('div', { class: 'a-state' }, [
          el('div', { class: 'a-state-icon', text: '📊' }),
          el('div', { text: 'Библиотека графиков не загрузилась' }),
          el('div', { class: 'a-muted', text: 'Данные за 7 дней:' }),
          el('div', { class: 'a-mono', style: { marginTop: '10px', lineHeight: '1.9' } },
            series.map(d =>
              el('div', { text: `${d.date}   GGR ${(d.ggr / 100).toFixed(2)} ₽` })))
        ])
      ]);
      return;
    }

    if (chart) { chart.destroy(); chart = null; }

    chart = new window.Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels: series.map(d => d.date.slice(5)),   // ММ-ДД: год в подписи лишний
        datasets: [{
          label: 'GGR, ₽',
          data: series.map(d => d.ggr / 100),
          borderColor: '#f5c842',
          backgroundColor: 'rgba(245,200,66,.12)',
          borderWidth: 2,
          fill: true,
          tension: .3,
          pointBackgroundColor: '#f5c842',
          pointBorderColor: '#0d0508',
          pointBorderWidth: 2,
          pointRadius: 4,
          pointHoverRadius: 6
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: '#17080e',
            borderColor: '#2e1020',
            borderWidth: 1,
            titleColor: '#fff8e8',
            bodyColor: '#9a8070',
            padding: 10
          }
        },
        scales: {
          x: {
            grid: { color: 'rgba(139,26,58,.14)' },
            ticks: { color: '#4a3030', font: { size: 11 } }
          },
          y: {
            grid: { color: 'rgba(139,26,58,.14)' },
            ticks: { color: '#4a3030', font: { size: 11 } },
            beginAtZero: true
          }
        }
      }
    });
  }

  /* ═════════════════════════════════════════════
     ПОЛЬЗОВАТЕЛИ
     ═════════════════════════════════════════════ */
  const usersState = { page: 1, search: '', status: '' };

  function renderUsersShell() {
    fill($('aContent'), [
      el('div', { class: 'a-panel' }, [
        el('div', { class: 'a-filters' }, [
          el('input', {
            attrs: { type: 'search', id: 'userSearch', placeholder: 'Поиск по имени или email',
                     maxlength: '64', autocomplete: 'off' },
            on: { input: debounce(() => {
              usersState.search = $('userSearch').value.trim();
              usersState.page = 1;
              loadUsers();
            }, 300) }
          }),
          el('select', {
            attrs: { id: 'userStatus', 'aria-label': 'Статус' },
            on: { change: () => {
              usersState.status = $('userStatus').value;
              usersState.page = 1;
              loadUsers();
            } }
          }, [
            el('option', { text: 'Все статусы', attrs: { value: '' } }),
            el('option', { text: 'Активные', attrs: { value: 'active' } }),
            el('option', { text: 'Заблокированные', attrs: { value: 'blocked' } })
          ])
        ]),
        el('div', { attrs: { id: 'usersBody' } })
      ])
    ]);
    loadUsers();
  }

  async function loadUsers() {
    const body = $('usersBody');
    if (!body) return;
    fill(body, [loading()]);

    const params = new URLSearchParams({ page: String(usersState.page), limit: '20' });
    if (usersState.search) params.set('search', usersState.search);
    if (usersState.status) params.set('status', usersState.status);

    const res = await get('/api/admin/users?' + params.toString());
    if (!res.ok) { fill(body, [errorState('Не удалось загрузить список')]); return; }

    const list = res.data.users || [];
    if (!list.length) {
      fill(body, [emptyState('◍', 'Пользователи не найдены',
        usersState.search ? 'Попробуйте другой запрос' : null)]);
      return;
    }

    const rows = list.map(u => el('tr', {}, [
      el('td', { class: 'a-num a-muted', text: '#' + u.id }),
      el('td', {}, [
        el('div', { class: 'a-ellipsis', text: u.username || '—' }),
        u.role === 'admin' ? badge('admin', 'админ') : null
      ]),
      el('td', {}, [el('div', { class: 'a-ellipsis a-muted', text: u.email })]),
      el('td', { class: 'a-num', text: money(u.balance, u.currency) }),
      /* Сумма пополнений рядом с балансом: она отличает крупного
         игрока от того, кто просто не выводит выигрыш. */
      el('td', { class: 'a-num a-muted', text: money(u.totalDeposited || 0, u.currency) }),
      el('td', {}, [badge(u.kyc_status, kycLabel(u.kyc_status))]),
      el('td', { class: 'a-num a-muted', text: dateTime(u.createdAt) }),
      el('td', {}, [
        el('div', { class: 'a-row-actions' }, [
          u.status === 'blocked'
            ? el('button', { class: 'a-btn-sm ok', text: 'Разблок',
                data: { action: 'unblock-user', id: u.id }, attrs: { type: 'button' } })
            : el('button', { class: 'a-btn-sm danger', text: 'Блок',
                data: { action: 'block-user', id: u.id, name: u.username || u.email },
                attrs: { type: 'button' } }),
          el('button', { class: 'a-btn-sm', text: 'Детали',
            data: { action: 'user-details', id: u.id }, attrs: { type: 'button' } })
        ])
      ])
    ]));

    fill(body, [
      table(['ID', 'Имя', 'Email', 'Баланс', 'Депозиты', 'KYC', 'Регистрация', ''], rows),
      pager(res.data.page, res.data.pages, p => { usersState.page = p; loadUsers(); })
    ]);
  }

  const KYC_LABELS = { verified: 'подтверждён', unverified: 'не пройден', rejected: 'отклонён' };
  const kycLabel = s => KYC_LABELS[s] || s;

  async function showUserDetails(id) {
    openModal('Профиль игрока', [loading()]);

    const res = await get('/api/admin/users/' + encodeURIComponent(id));
    if (!res.ok) {
      fill($('aModalBody'), [errorState('Не удалось загрузить профиль')]);
      return;
    }
    const u = res.data.user;

    const detail = (label, value) => el('div', { class: 'a-detail' }, [
      el('div', { class: 'a-detail-label', text: label }),
      el('div', { class: 'a-detail-value', text: value })
    ]);

    fill($('aModalBody'), [
      el('div', { class: 'a-detail-grid' }, [
        detail('ID', '#' + u.id),
        detail('Имя', u.username || '—'),
        detail('Email', u.email),
        detail('Телефон', u.phone || '—'),
        detail('Баланс', money(u.balance, u.currency)),
        detail('Валюта', u.currency),
        detail('Статус', u.status === 'blocked' ? 'заблокирован' : 'активен'),
        detail('Роль', u.role),
        detail('KYC', kycLabel(u.kyc_status)),
        detail('Email подтверждён', u.email_verified ? 'да' : 'нет'),
        detail('2FA', u.two_factor_enabled ? 'включена' : 'выключена'),
        detail('Сессий', String(res.data.sessions || 0)),
        detail('Регистрация', dateTime(new Date(u.created_at).toISOString())),
        detail('Последний вход', u.last_login_at
          ? dateTime(new Date(u.last_login_at).toISOString()) : '—')
      ]),

      u.blocked_reason
        ? el('div', { class: 'a-panel' }, [
            el('div', { class: 'a-panel-title', text: 'Причина блокировки' }),
            el('div', { class: 'a-muted', text: u.blocked_reason })
          ])
        : null,

      /* ── Финансовые итоги (ЗАДАЧА 2) ── */
      moneyStatsPanel(res.data, u.currency),

      /* ── Устройства (ЗАДАЧА 1) ── */
      devicesPanel(res.data.lastSessions || []),

      el('div', { class: 'a-panel' }, [
        el('div', { class: 'a-panel-title', text: 'Корректировка баланса' }),
        el('div', { class: 'a-field' }, [
          el('label', { text: 'Сумма', attrs: { for: 'adjAmount' } }),
          el('input', {
            attrs: { type: 'text', id: 'adjAmount', inputmode: 'decimal',
                     placeholder: 'например 500 или -250', maxlength: '12', autocomplete: 'off' }
          }),
          el('div', { class: 'a-hint', text: 'Минус в начале — списание. Операция попадёт в журнал.' }),
          el('div', { class: 'a-err', attrs: { id: 'adjAmountErr' } })
        ]),
        el('div', { class: 'a-field' }, [
          el('label', { text: 'Причина', attrs: { for: 'adjReason' } }),
          el('input', {
            attrs: { type: 'text', id: 'adjReason', maxlength: '200',
                     placeholder: 'обязательно', autocomplete: 'off' }
          }),
          el('div', { class: 'a-err', attrs: { id: 'adjReasonErr' } })
        ]),
        el('button', { class: 'a-btn a-full', text: 'Применить',
          data: { action: 'adjust-balance', id: u.id }, attrs: { type: 'button' } })
      ]),

      res.data.kyc
        ? el('div', { class: 'a-panel' }, [
            el('div', { class: 'a-panel-title', text: 'Документ KYC' }),
            el('div', { class: 'a-muted',
              text: `${res.data.kyc.doc_type} · ${res.data.kyc.status} · ${dateTime(new Date(res.data.kyc.created_at).toISOString())}` }),
            res.data.kyc.status === 'pending'
              ? el('div', { class: 'a-modal-actions' }, [
                  el('button', { class: 'a-btn-sm ok', text: 'Одобрить',
                    data: { action: 'kyc-approve', id: u.id }, attrs: { type: 'button' } }),
                  el('button', { class: 'a-btn-sm danger', text: 'Отклонить',
                    data: { action: 'kyc-reject', id: u.id }, attrs: { type: 'button' } })
                ])
              : null
          ])
        : null
    ]);
  }

  /* ── Финансовые итоги игрока (ЗАДАЧА 2) ── */
  function moneyStatsPanel(data, currency) {
    const rows = [
      { icon: '💰', label: 'Всего пополнено', minor: data.totalDeposited, tone: 'pos' },
      { icon: '💸', label: 'Всего выведено',  minor: data.totalWithdrawn, tone: 'neg' },
      { icon: '🎮', label: 'Всего поставлено', minor: data.totalBets,      tone: '' },
      { icon: '📊', label: 'GGR игрока',       minor: data.playerGgr,
        tone: data.playerGgr >= 0 ? 'pos' : 'neg' }
    ];

    return el('div', { class: 'a-panel' }, [
      el('div', { class: 'a-panel-head' }, [
        el('div', { class: 'a-panel-title', text: 'Итоги за всю историю' }),
        el('div', { class: 'a-panel-note', text: 'только подтверждённые операции' })
      ]),
      el('div', { class: 'a-money-stats' }, rows.map(r =>
        el('div', { class: 'a-money-row' }, [
          el('span', { class: 'a-money-icon', text: r.icon }),
          el('span', { class: 'a-money-label', text: r.label }),
          el('span', {
            class: 'a-money-value a-num' + (r.tone ? ' a-' + r.tone : ''),
            text: money(r.minor || 0, currency)
          })
        ])
      )),
      /* GGR здесь — оценка: бонусные средства и незакрытые раунды
         в неё не входят. Говорим об этом прямо, чтобы по цифре
         не принимали решений как по бухгалтерской. */
      el('div', { class: 'a-panel-note', style: { marginTop: '10px' },
        text: 'GGR = ставки минус выплаченные выигрыши. Оценка: бонусы и незавершённые раунды не учтены.' })
    ]);
  }

  /* ── Устройства последних входов (ЗАДАЧА 1) ── */
  const DEVICE_ICONS = { mobile: '📱', tablet: '📱', desktop: '💻' };

  function devicesPanel(sessions) {
    if (!sessions.length) {
      return el('div', { class: 'a-panel' }, [
        el('div', { class: 'a-panel-title', text: 'Устройства' }),
        el('div', { class: 'a-muted', text: 'Входов пока не зафиксировано' })
      ]);
    }

    const rows = sessions.map(s => el('tr', {}, [
      el('td', {}, [
        el('span', { class: 'a-device-icon', text: DEVICE_ICONS[s.device] || '🖥️' }),
        el('span', { class: 'a-muted', text: ' ' + deviceLabel(s.device) })
      ]),
      el('td', { text: s.browser || '—' }),
      el('td', { text: s.os || '—' }),
      el('td', { class: 'a-num a-muted', text: dateTime(new Date(s.created_at).toISOString()) })
    ]));

    return el('div', { class: 'a-panel' }, [
      el('div', { class: 'a-panel-head' }, [
        el('div', { class: 'a-panel-title', text: 'Устройства' }),
        el('div', { class: 'a-panel-note', text: 'последние входы' })
      ]),
      table(['Тип', 'Браузер', 'ОС', 'Вход'], rows),
      /* User-Agent присылает клиент — подделать его тривиально.
         Оговорка нужна, чтобы данные не приняли за доказательство. */
      el('div', { class: 'a-panel-note', style: { marginTop: '10px' },
        text: 'Данные из User-Agent: подделываются клиентом, доказательством не являются.' })
    ]);
  }

  const DEVICE_LABELS = { mobile: 'телефон', tablet: 'планшет', desktop: 'компьютер' };
  const deviceLabel = d => DEVICE_LABELS[d] || d;

  /* ═════════════════════════════════════════════
     ТРАНЗАКЦИИ
     ═════════════════════════════════════════════ */
  const txState = { page: 1, type: '', status: '' };

  const TX_TYPES = {
    deposit: 'Депозит', withdrawal: 'Вывод', bet: 'Ставка',
    win: 'Выигрыш', bonus: 'Бонус', adjustment: 'Корректировка'
  };
  const TX_STATUSES = {
    completed: 'Выполнено', pending: 'В обработке',
    rejected: 'Отклонено', hold: 'Проверка'
  };

  function renderTransactionsShell() {
    fill($('aContent'), [
      el('div', { class: 'a-panel' }, [
        el('div', { class: 'a-filters' }, [
          el('select', {
            attrs: { id: 'txTypeFilter', 'aria-label': 'Тип' },
            on: { change: () => { txState.type = $('txTypeFilter').value; txState.page = 1; loadTransactions(); } }
          }, [
            el('option', { text: 'Все типы', attrs: { value: '' } }),
            ...Object.entries(TX_TYPES).map(([v, l]) =>
              el('option', { text: l, attrs: { value: v } }))
          ]),
          el('select', {
            attrs: { id: 'txStatusFilter', 'aria-label': 'Статус' },
            on: { change: () => { txState.status = $('txStatusFilter').value; txState.page = 1; loadTransactions(); } }
          }, [
            el('option', { text: 'Все статусы', attrs: { value: '' } }),
            ...Object.entries(TX_STATUSES).map(([v, l]) =>
              el('option', { text: l, attrs: { value: v } }))
          ]),
          el('div', { class: 'a-filters-spacer' })
        ]),
        el('div', { attrs: { id: 'txBody' } })
      ])
    ]);
    loadTransactions();
  }

  async function loadTransactions() {
    const body = $('txBody');
    if (!body) return;
    fill(body, [loading()]);

    const params = new URLSearchParams({ page: String(txState.page), limit: '20' });
    if (txState.type) params.set('type', txState.type);
    if (txState.status) params.set('status', txState.status);

    const res = await get('/api/admin/transactions?' + params.toString());
    if (!res.ok) { fill(body, [errorState('Не удалось загрузить операции')]); return; }

    const list = res.data.transactions || [];
    if (!list.length) {
      fill(body, [emptyState('⇅', 'Операций не найдено')]);
      return;
    }

    const credit = t => ['deposit', 'win', 'bonus'].includes(t.type) ||
                        (t.type === 'adjustment' && t.amount > 0);

    const rows = list.map(t => el('tr', {}, [
      el('td', { class: 'a-num a-muted', text: '#' + t.id }),
      el('td', {}, [
        el('div', { class: 'a-ellipsis', text: t.email }),
        el('div', { class: 'a-muted', text: '#' + t.user_id })
      ]),
      el('td', {}, [badge(t.type, TX_TYPES[t.type] || t.type)]),
      el('td', { class: 'a-num' }, [
        el('span', {
          class: credit(t) ? 'a-pos' : 'a-neg',
          text: (credit(t) ? '+' : '−') + money(Math.abs(t.amount), t.currency)
        })
      ]),
      el('td', {}, [badge(t.status, TX_STATUSES[t.status] || t.status)]),
      el('td', { class: 'a-num a-muted', text: dateTime(t.createdAt) }),
      el('td', {}, [
        /* Кнопки только для заявок в ожидании. Approve/Reject на уже
           закрытой операции сервер всё равно отвергнет. */
        ['pending', 'hold'].includes(t.status)
          ? el('div', { class: 'a-row-actions' }, [
              el('button', { class: 'a-btn-sm ok', text: 'Approve',
                data: { action: 'tx-approve', id: t.id }, attrs: { type: 'button' } }),
              el('button', { class: 'a-btn-sm danger', text: 'Reject',
                data: { action: 'tx-reject', id: t.id }, attrs: { type: 'button' } })
            ])
          : el('span', { class: 'a-muted', text: '—' })
      ])
    ]));

    fill(body, [
      table(['ID', 'Игрок', 'Тип', 'Сумма', 'Статус', 'Дата', ''], rows),
      pager(res.data.page, res.data.pages, p => { txState.page = p; loadTransactions(); })
    ]);
  }

  /* ═════════════════════════════════════════════
     АУДИТ ЛОГ
     ═════════════════════════════════════════════ */
  const auditState = { page: 1, action: '' };
  let auditRows = [];

  function renderAuditShell() {
    fill($('aContent'), [
      el('div', { class: 'a-panel' }, [
        el('div', { class: 'a-filters' }, [
          el('select', {
            attrs: { id: 'auditFilter', 'aria-label': 'Событие' },
            on: { change: () => { auditState.action = $('auditFilter').value; auditState.page = 1; loadAudit(); } }
          }, [el('option', { text: 'Все события', attrs: { value: '' } })]),
          el('div', { class: 'a-filters-spacer' }),
          el('button', { class: 'a-btn-ghost', text: 'Экспорт CSV',
            data: { action: 'export-audit' }, attrs: { type: 'button', id: 'auditCsvBtn' } })
        ]),
        el('div', { attrs: { id: 'auditBody' } })
      ])
    ]);
    loadAudit();
  }

  async function loadAudit() {
    const body = $('auditBody');
    if (!body) return;
    fill(body, [loading()]);

    const params = new URLSearchParams({ page: String(auditState.page), limit: '50' });
    if (auditState.action) params.set('action', auditState.action);

    const res = await get('/api/admin/audit-log?' + params.toString());
    if (!res.ok) { fill(body, [errorState('Не удалось загрузить журнал')]); return; }

    auditRows = res.data.entries || [];

    // Заполняем список событий один раз
    const filter = $('auditFilter');
    if (filter && filter.options.length <= 1 && res.data.events) {
      for (const event of res.data.events) {
        filter.appendChild(el('option', { text: event, attrs: { value: event } }));
      }
      if (auditState.action) filter.value = auditState.action;
    }

    if (!auditRows.length) {
      fill(body, [emptyState('▦', 'Записей нет')]);
      return;
    }

    const rows = auditRows.map(e => el('tr', {}, [
      el('td', { class: 'a-num a-muted', text: dateTime(e.time) }),
      el('td', {}, [badge(e.level, e.level)]),
      el('td', { class: 'a-mono', text: e.event }),
      el('td', { class: 'a-num a-muted', text: e.userId ? '#' + e.userId : '—' }),
      el('td', { class: 'a-mono a-muted', text: e.ipHash || '—' }),
      el('td', {}, [
        el('div', { class: 'a-ellipsis a-muted a-mono',
          text: e.meta ? JSON.stringify(e.meta) : '—' })
      ])
    ]));

    fill(body, [
      table(['Время', 'Уровень', 'Событие', 'Игрок', 'IP (хеш)', 'Детали'], rows),
      pager(res.data.page, res.data.pages, p => { auditState.page = p; loadAudit(); })
    ]);
  }

  /** CSV собирается на клиенте через Blob — без обращения к серверу. */
  function exportAuditCsv() {
    if (!auditRows.length) {
      toast('Нечего выгружать', 'Журнал пуст', 'info');
      return;
    }

    const escape = value => {
      const str = String(value === null || value === undefined ? '' : value);
      /* Ячейку, начинающуюся с = + - @, Excel исполнит как формулу.
         Это CSV-инъекция — гасим ведущим апострофом. */
      const safe = /^[=+\-@\t\r]/.test(str) ? "'" + str : str;
      return '"' + safe.replace(/"/g, '""') + '"';
    };

    const headers = ['Время', 'Уровень', 'Событие', 'ID игрока', 'IP (хеш)', 'Детали'];
    const lines = [headers.map(escape).join(';')];
    for (const e of auditRows) {
      lines.push([
        e.time, e.level, e.event,
        e.userId || '', e.ipHash || '',
        e.meta ? JSON.stringify(e.meta) : ''
      ].map(escape).join(';'));
    }

    // BOM обязателен: без него Excel читает кириллицу как мусор
    const blob = new Blob(['﻿' + lines.join('\r\n')],
      { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);

    const link = el('a', {
      attrs: { href: url, download: `flixgame-audit-${new Date().toISOString().slice(0, 10)}.csv` }
    });
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    toast('Готово', `Выгружено записей: ${auditRows.length}`, 'ok');
  }

  /* ═════════════════════════════════════════════
     НАСТРОЙКИ
     ═════════════════════════════════════════════ */

  /* Ключи и их описания. Список совпадает с белым списком на
     сервере — то, чего там нет, изменить всё равно не выйдет. */
  const SETTING_META = {
    max_bet: { label: 'Максимальная ставка',
      desc: 'В минорных единицах (копейках). 15000000 = 150 000 ₽', type: 'number' },
    min_deposit_minor: { label: 'Минимальный депозит',
      desc: 'В копейках. 10000 = 100 ₽', type: 'number' },
    max_deposit_minor: { label: 'Максимальный депозит',
      desc: 'В копейках. 50000000 = 500 000 ₽', type: 'number' },
    min_withdrawal_minor: { label: 'Минимальный вывод',
      desc: 'В копейках. 50000 = 500 ₽', type: 'number' },
    max_withdrawal_per_day: { label: 'Лимит вывода в сутки',
      desc: 'В копейках на одного игрока', type: 'number' },
    withdrawal_requires_kyc: { label: 'Вывод только после KYC',
      desc: 'Выключать нельзя без согласования с комплаенсом', type: 'bool' },
    registration_open: { label: 'Регистрация открыта',
      desc: 'Выключает приём новых игроков', type: 'bool' },
    registration_enabled: { label: 'Регистрация включена',
      desc: 'Синоним registration_open', type: 'bool' },
    email_verification_required: { label: 'Требовать подтверждение email',
      desc: 'Без него недоступны депозит, вывод и ставки', type: 'bool' },
    maintenance_mode: { label: 'Режим обслуживания',
      desc: 'Закрывает сайт для игроков', type: 'bool' },
    max_sessions_per_user: { label: 'Сессий на игрока',
      desc: 'Лишние закрываются, начиная с самых старых', type: 'number' },
    site_name: { label: 'Название площадки', desc: '', type: 'text' }
  };

  async function renderSettings() {
    const content = $('aContent');
    fill(content, [loading()]);

    const res = await get('/api/admin/settings');
    if (!res.ok) { fill(content, [errorState('Не удалось загрузить настройки')]); return; }

    const list = res.data.settings || [];
    if (!list.length) { fill(content, [emptyState('⚙', 'Настроек нет')]); return; }

    fill(content, [
      el('div', { class: 'a-panel' }, [
        el('div', { class: 'a-panel-head' }, [
          el('div', { class: 'a-panel-title', text: 'Параметры платформы' }),
          el('div', { class: 'a-panel-note', text: 'изменения пишутся в журнал аудита' })
        ]),
        el('div', { class: 'a-settings-grid' }, list.map(row => settingRow(row)))
      ])
    ]);
  }

  function settingRow(row) {
    const meta = SETTING_META[row.key] || { label: row.key, desc: '', type: 'text' };
    const inputId = 'set_' + row.key;

    const control = meta.type === 'bool'
      ? el('select', { attrs: { id: inputId } }, [
          el('option', { text: 'Включено', attrs: { value: '1', selected: row.value === '1' } }),
          el('option', { text: 'Выключено', attrs: { value: '0', selected: row.value !== '1' } })
        ])
      : el('input', {
          attrs: {
            type: meta.type === 'number' ? 'text' : 'text',
            inputmode: meta.type === 'number' ? 'numeric' : undefined,
            id: inputId, value: row.value === null ? '' : row.value,
            maxlength: '500', autocomplete: 'off'
          }
        });

    return el('div', { class: 'a-setting-row' }, [
      el('div', {}, [
        el('div', { class: 'a-setting-key', text: meta.label }),
        el('div', { class: 'a-setting-desc', text: meta.desc || row.key })
      ]),
      el('div', { class: 'a-setting-control' }, [
        control,
        el('button', {
          class: 'a-btn-sm', text: 'Сохранить',
          data: { action: 'save-setting', key: row.key, input: inputId },
          attrs: { type: 'button' }
        })
      ])
    ]);
  }


  /* ═════════════════════════════════════════════
     УСТРОЙСТВА  (БЛОК 1)
     ═════════════════════════════════════════════ */
  const devicesState = { page: 1, filter: '' };

  function renderDevicesShell() {
    fill($('aContent'), [
      el('div', { class: 'a-panel' }, [
        el('div', { class: 'a-panel-head' }, [
          el('div', { class: 'a-panel-title', text: 'Отпечатки устройств' }),
          /* Оговорка обязательна: без неё по этой таблице начнут
             банить, приняв подделываемый признак за доказательство. */
          el('div', { class: 'a-panel-note',
            text: 'отпечаток задаёт клиент и подделывается — это подсказка, а не улика' })
        ]),
        el('div', { class: 'a-filters' }, [
          el('select', {
            attrs: { id: 'devFilter', 'aria-label': 'Фильтр устройств' },
            on: { change: () => {
              devicesState.filter = $('devFilter').value;
              devicesState.page = 1;
              loadDevices();
            } }
          }, [
            el('option', { text: 'Все устройства', attrs: { value: '' } }),
            el('option', { text: 'Подозрительные', attrs: { value: 'suspicious' } }),
            el('option', { text: 'Заблокированные', attrs: { value: 'banned' } })
          ])
        ]),
        el('div', { attrs: { id: 'devicesBody' } })
      ])
    ]);
    loadDevices();
  }

  async function loadDevices() {
    const body = $('devicesBody');
    if (!body) return;
    fill(body, [loading()]);

    const params = new URLSearchParams({ page: String(devicesState.page), limit: '20' });
    if (devicesState.filter) params.set('filter', devicesState.filter);

    const res = await get('/api/admin/devices?' + params.toString());
    if (!res.ok) { fill(body, [errorState('Не удалось загрузить устройства')]); return; }

    const list = res.data.devices || [];
    if (!list.length) {
      fill(body, [emptyState('🖥', 'Устройств не найдено')]);
      return;
    }

    const rows = list.map(d => el('tr', {}, [
      el('td', { class: 'a-mono', text: d.short + '…' }),
      el('td', { class: 'a-num' }, [
        el('span', { class: d.accounts > 2 ? 'a-neg' : '', text: String(d.accounts) })
      ]),
      el('td', { class: 'a-num a-muted', text: dateTime(d.lastSeen) }),
      el('td', {}, [deviceStatusBadge(d)]),
      el('td', {}, [
        el('div', { class: 'a-row-actions' }, [
          el('button', { class: 'a-btn-sm', text: 'Аккаунты',
            data: { action: 'device-accounts', hash: d.hash }, attrs: { type: 'button' } }),
          d.banned
            ? el('button', { class: 'a-btn-sm ok', text: 'Разблок',
                data: { action: 'device-unban', hash: d.hash }, attrs: { type: 'button' } })
            : el('button', { class: 'a-btn-sm danger', text: 'Заблокировать',
                data: { action: 'device-ban', hash: d.hash, short: d.short },
                attrs: { type: 'button' } })
        ])
      ])
    ]));

    fill(body, [
      table(['Отпечаток', 'Аккаунтов', 'Активность', 'Статус', ''], rows),
      pager(res.data.page, res.data.pages, p => { devicesState.page = p; loadDevices(); })
    ]);
  }

  function deviceStatusBadge(d) {
    if (d.banned) return badge('blocked', 'заблокировано');
    if (d.suspicious) return badge('pending', 'подозрительное');
    return badge('active', 'чистое');
  }

  async function showDeviceAccounts(hash) {
    openModal('Аккаунты устройства', [loading()]);

    const res = await get('/api/admin/devices/' + encodeURIComponent(hash) + '/accounts');
    if (!res.ok) {
      fill($('aModalBody'), [errorState('Не удалось загрузить список')]);
      return;
    }

    const rows = res.data.accounts.map(a => el('tr', {}, [
      el('td', { class: 'a-num a-muted', text: '#' + a.userId }),
      el('td', {}, [el('div', { class: 'a-ellipsis', text: a.email })]),
      el('td', { class: 'a-num', text: money(a.balance, a.currency) }),
      el('td', {}, [badge(a.status === 'blocked' ? 'blocked' : 'active',
                          a.status === 'blocked' ? 'заблокирован' : 'активен')]),
      el('td', { class: 'a-num a-muted', text: dateTime(a.registeredAt) })
    ]));

    fill($('aModalBody'), [
      el('div', { class: 'a-mono a-muted', text: 'Отпечаток: ' + hash }),
      res.data.banned
        ? el('div', { class: 'a-panel' }, [
            el('div', { class: 'a-panel-title', text: 'Устройство заблокировано' }),
            el('div', { class: 'a-muted', text: res.data.ban.reason || 'причина не указана' })
          ])
        : null,
      table(['ID', 'Email', 'Баланс', 'Статус', 'Регистрация'], rows),
      el('div', { class: 'a-panel-note',
        text: 'Несколько аккаунтов с одного отпечатка ещё не нарушение: общий компьютер в семье выглядит так же.' })
    ]);
  }

  /* ═════════════════════════════════════════════
     БЕЗОПАСНОСТЬ  (БЛОКИ 1-2)
     ═════════════════════════════════════════════ */
  async function renderSecurity() {
    const content = $('aContent');
    fill(content, [loading('Загружаем сводку…')]);

    const [stats, events, banned] = await Promise.all([
      get('/api/admin/security-stats'),
      get('/api/admin/security-events?days=7'),
      get('/api/admin/banned-devices')
    ]);

    if (!stats.ok) {
      fill(content, [errorState('Не удалось загрузить статистику безопасности')]);
      return;
    }
    const s = stats.data;

    const cards = [
      { label: 'Неверных входов', value: String(s.failedLogins), kind: 'red' },
      { label: 'Сработал лимит', value: String(s.rateLimited), kind: 'gold' },
      { label: 'Honeypot', value: String(s.honeypot), kind: 'gold' },
      { label: 'Ботов отсечено', value: String(s.bots), kind: 'red' },
      { label: 'Гео-блокировок', value: String(s.geoBlocked), kind: '' },
      { label: 'Устройств в бане', value: String(s.bannedDevices), kind: 'red' }
    ];

    fill(content, [
      el('div', { class: 'a-stats' }, cards.map(c =>
        el('div', { class: 'a-stat' + (c.kind ? ' ' + c.kind : '') }, [
          el('div', { class: 'a-stat-label', text: c.label }),
          el('div', { class: 'a-stat-value', text: c.value })
        ])
      )),
      el('div', { class: 'a-panel-note',
        text: 'Счётчики за сегодня, с 00:00 по времени сервера.' }),

      securityEventsPanel(events),
      bannedDevicesPanel(banned)
    ]);
  }

  function securityEventsPanel(res) {
    if (!res.ok) {
      return el('div', { class: 'a-panel' }, [
        el('div', { class: 'a-panel-title', text: 'Подозрительные аккаунты' }),
        errorState('Не удалось загрузить события')
      ]);
    }

    const list = res.data.events || [];
    const EVENT_LABELS = {
      multi_account_detected: 'мультиаккаунт',
      fraud_flag: 'антифрод',
      'security.device_banned_login': 'вход с забаненного устройства'
    };

    return el('div', { class: 'a-panel' }, [
      el('div', { class: 'a-panel-head' }, [
        el('div', { class: 'a-panel-title', text: 'Подозрительные аккаунты' }),
        el('div', { class: 'a-panel-note', text: 'за последние 7 дней' })
      ]),
      list.length
        ? table(['Время', 'Игрок', 'Событие', 'Детали', ''], list.map(e => el('tr', {}, [
            el('td', { class: 'a-num a-muted', text: dateTime(e.time) }),
            el('td', {}, [
              el('div', { class: 'a-ellipsis', text: e.email || '—' }),
              e.userId ? el('div', { class: 'a-muted', text: '#' + e.userId }) : null
            ]),
            el('td', {}, [badge(e.event === 'multi_account_detected' ? 'pending' : 'rejected',
                                EVENT_LABELS[e.event] || e.event)]),
            el('td', {}, [
              el('div', { class: 'a-ellipsis a-muted a-mono',
                text: e.meta ? JSON.stringify(e.meta) : '—' })
            ]),
            el('td', {}, [
              e.userId
                ? el('div', { class: 'a-row-actions' }, [
                    e.status === 'blocked'
                      ? badge('blocked', 'уже заблокирован')
                      : el('button', { class: 'a-btn-sm danger', text: 'Блок',
                          data: { action: 'block-user', id: e.userId,
                                  name: e.email || ('#' + e.userId) },
                          attrs: { type: 'button' } }),
                    el('button', { class: 'a-btn-sm', text: 'Игнорировать',
                      data: { action: 'ignore-event', id: e.id }, attrs: { type: 'button' } })
                  ])
                : el('span', { class: 'a-muted', text: '—' })
            ])
          ])))
        : emptyState('✓', 'Подозрительных событий нет')
    ]);
  }

  function bannedDevicesPanel(res) {
    if (!res.ok) {
      return el('div', { class: 'a-panel' }, [
        el('div', { class: 'a-panel-title', text: 'Заблокированные устройства' }),
        errorState('Не удалось загрузить список')
      ]);
    }

    const list = res.data.devices || [];
    return el('div', { class: 'a-panel' }, [
      el('div', { class: 'a-panel-title', text: 'Заблокированные устройства' }),
      list.length
        ? table(['Отпечаток', 'Причина', 'Аккаунтов', 'Кто', 'Когда', ''],
            list.map(d => el('tr', {}, [
              el('td', { class: 'a-mono', text: d.short + '…' }),
              el('td', {}, [el('div', { class: 'a-ellipsis', text: d.reason || '—' })]),
              el('td', { class: 'a-num', text: String(d.accounts) }),
              el('td', {}, [el('div', { class: 'a-ellipsis a-muted', text: d.bannedBy })]),
              el('td', { class: 'a-num a-muted', text: dateTime(d.bannedAt) }),
              el('td', {}, [
                el('button', { class: 'a-btn-sm ok', text: 'Разблокировать',
                  data: { action: 'device-unban', hash: d.hash }, attrs: { type: 'button' } })
              ])
            ])))
        : emptyState('✓', 'Заблокированных устройств нет')
    ]);
  }


  /* ═════════════════════════════════════════════
     БОНУСЫ И ПРОМОКОДЫ  (БЛОК 1-2)
     ═════════════════════════════════════════════ */
  const BONUS_TYPE_LABELS = {
    welcome: 'приветственный',
    deposit: 'на депозит',
    cashback: 'кешбек',
    freebet: 'фрибет',
    freespins: 'фриспины',
    promo: 'промо'
  };

  const PROMO_TYPE_LABELS = {
    bonus_money: 'бонусные деньги',
    freespins: 'фриспины',
    cashback_pct: 'кешбек, %'
  };

  function renderBonusesShell() {
    fill($('aContent'), [
      el('div', { class: 'a-panel' }, [
        el('div', { class: 'a-panel-head' }, [
          el('div', { class: 'a-panel-title', text: 'Бонусы' }),
          el('button', {
            class: 'a-btn', text: 'Создать бонус',
            data: { action: 'bonus-new' }, attrs: { type: 'button' }
          })
        ]),
        el('div', { attrs: { id: 'bonusesBody' } })
      ]),

      el('div', { class: 'a-panel' }, [
        el('div', { class: 'a-panel-head' }, [
          el('div', { class: 'a-panel-title', text: 'Промокоды' }),
          el('button', {
            class: 'a-btn', text: 'Создать',
            data: { action: 'promo-new' }, attrs: { type: 'button' }
          })
        ]),
        el('div', { attrs: { id: 'promoBody' } })
      ])
    ]);
    loadBonuses();
    loadPromo();
  }

  async function loadBonuses() {
    const body = $('bonusesBody');
    if (!body) return;
    fill(body, [loading()]);

    const res = await get('/api/admin/bonuses');
    if (!res.ok) { fill(body, [errorState('Не удалось загрузить бонусы')]); return; }

    const list = res.data.bonuses || [];
    if (!list.length) {
      fill(body, [emptyState('🎁', 'Бонусов пока нет', 'Создайте первый — он появится на витрине')]);
      return;
    }

    const rows = list.map(b => el('tr', {}, [
      el('td', {}, [
        el('div', { class: 'a-ellipsis', text: b.name }),
        b.promoCode ? el('div', { class: 'a-muted a-mono', text: b.promoCode }) : null
      ]),
      el('td', { class: 'a-muted', text: BONUS_TYPE_LABELS[b.type] || b.type }),
      el('td', { class: 'a-num', text: money(b.amount, 'RUB') }),
      el('td', { class: 'a-num', text: b.wagering > 0 ? 'x' + b.wagering : '—' }),
      el('td', { class: 'a-num a-muted', text: String(b.claimedCount) }),
      el('td', {}, [badge(b.status === 'active' ? 'active' : 'blocked',
                          b.status === 'active' ? 'активен' : 'выключен')]),
      el('td', { class: 'a-num a-muted', text: b.validTo ? dateTime(b.validTo) : 'бессрочно' }),
      el('td', {}, [
        el('div', { class: 'a-row-actions' }, [
          el('button', {
            class: 'a-btn-sm', text: 'Изменить',
            data: { action: 'bonus-edit', id: b.id, name: b.name,
                    wagering: String(b.wagering), status: b.status },
            attrs: { type: 'button' }
          }),
          b.status === 'active'
            ? el('button', {
                class: 'a-btn-sm danger', text: 'Выключить',
                data: { action: 'bonus-off', id: b.id, name: b.name },
                attrs: { type: 'button' }
              })
            : null
        ])
      ])
    ]));

    fill(body, [
      table(['Название', 'Тип', 'Сумма', 'Вейджер', 'Выдано', 'Статус', 'Действует до', ''], rows),
      el('div', { class: 'a-panel-note',
        text: 'Выключенный бонус не удаляется: у игроков остаются выданные обязательства по нему.' })
    ]);
  }

  /* Поле формы: подпись, контрол и место под ошибку.
     Собираем одной функцией — иначе четыре формы разъедутся по вёрстке. */
  function field(id, label, control, hint) {
    return el('div', { class: 'a-field' }, [
      el('label', { text: label, attrs: { for: id } }),
      control,
      hint ? el('div', { class: 'a-hint', text: hint }) : null,
      el('div', { class: 'a-err', attrs: { id: id + 'Err' } })
    ]);
  }

  function input(id, attrs) {
    return el('input', {
      attrs: Object.assign({ id, type: 'text', autocomplete: 'off' }, attrs || {})
    });
  }

  function select(id, options, current) {
    return el('select', { attrs: { id } }, options.map(([value, label]) =>
      el('option', {
        text: label,
        attrs: Object.assign({ value }, value === current ? { selected: 'selected' } : {})
      })
    ));
  }

  function showError(id, message) {
    const node = $(id + 'Err');
    if (!node) return;
    node.textContent = message;
    node.classList.add('show');
  }

  function clearErrors(ids) {
    for (const id of ids) {
      const node = $(id + 'Err');
      if (node) { node.textContent = ''; node.classList.remove('show'); }
    }
  }

  /* Даты в форме — обычный <input type="date">. Отдаём серверу ISO,
     иначе разбор строки зависит от локали браузера. */
  function dateToIso(value, endOfDay) {
    if (!value) return null;
    const ts = Date.parse(value + (endOfDay ? 'T23:59:59' : 'T00:00:00'));
    return Number.isFinite(ts) ? new Date(ts).toISOString() : null;
  }

  function bonusForm() {
    openModal('Новый бонус', [
      field('bnType', 'Тип', select('bnType', [
        ['welcome', 'Приветственный'],
        ['deposit', 'На депозит'],
        ['cashback', 'Кешбек'],
        ['freebet', 'Фрибет']
      ], 'welcome')),
      field('bnName', 'Название', input('bnName', { maxlength: '120', placeholder: 'Приветственный 100%' })),
      field('bnAmount', 'Сумма, ₽', input('bnAmount', { type: 'number', min: '0', step: '1' }),
        'Хранится в копейках, вводится в рублях'),
      field('bnWager', 'Вейджер', input('bnWager', { type: 'number', min: '0', max: '99', step: '1', value: '20' }),
        'Множитель отыгрыша, от x1 до x99'),
      field('bnMaxWin', 'Максимальный выигрыш, ₽',
        input('bnMaxWin', { type: 'number', min: '0', step: '1' }), '0 — без потолка'),
      field('bnValidTo', 'Действует до', input('bnValidTo', { type: 'date' })),

      el('div', { class: 'a-modal-actions' }, [
        el('button', { class: 'a-btn-ghost', text: 'Отмена',
          data: { action: 'close-modal' }, attrs: { type: 'button' } }),
        el('button', { class: 'a-btn', text: 'Создать',
          data: { action: 'bonus-create' }, attrs: { type: 'button' } })
      ])
    ]);
  }

  async function createBonus() {
    const ids = ['bnName', 'bnAmount', 'bnWager', 'bnMaxWin', 'bnValidTo'];
    clearErrors(ids);

    const name = $('bnName').value.trim();
    if (name.length < 2) { showError('bnName', 'Укажите название'); return; }

    const amount = Math.round(Number($('bnAmount').value) * 100);
    if (!Number.isFinite(amount) || amount < 0) { showError('bnAmount', 'Некорректная сумма'); return; }

    const wagering = parseInt($('bnWager').value, 10);
    if (!Number.isFinite(wagering) || wagering < 0 || wagering > 99) {
      showError('bnWager', 'Вейджер от x0 до x99'); return;
    }

    const maxWin = Math.round(Number($('bnMaxWin').value || 0) * 100);

    const res = await post('/api/admin/bonuses', {
      type: $('bnType').value,
      name, amount, wagering, maxWin,
      validTo: dateToIso($('bnValidTo').value, true)
    });

    if (!res.ok) {
      toast('Ошибка', (res.data && res.data.message) || 'Не удалось создать бонус', 'error');
      return;
    }
    closeModal();
    toast('Бонус создан', name, 'ok');
    loadBonuses();
  }

  function bonusEditForm(node) {
    const id = node.dataset.id;
    openModal('Правка бонуса', [
      el('p', { class: 'a-muted',
        text: 'Меняются только название, вейджер и статус. Сумму и тип трогать нельзя: ' +
              'по ним уже посчитаны выданные игрокам обязательства.' }),
      field('beName', 'Название', input('beName', { maxlength: '120', value: node.dataset.name })),
      field('beWager', 'Вейджер',
        input('beWager', { type: 'number', min: '0', max: '99', step: '1', value: node.dataset.wagering })),
      field('beStatus', 'Статус', select('beStatus', [
        ['active', 'Активен'],
        ['inactive', 'Выключен']
      ], node.dataset.status)),

      el('div', { class: 'a-modal-actions' }, [
        el('button', { class: 'a-btn-ghost', text: 'Отмена',
          data: { action: 'close-modal' }, attrs: { type: 'button' } }),
        el('button', { class: 'a-btn', text: 'Сохранить',
          data: { action: 'bonus-save', id }, attrs: { type: 'button' } })
      ])
    ]);
  }

  async function saveBonus(node) {
    clearErrors(['beName', 'beWager']);
    const name = $('beName').value.trim();
    if (name.length < 2) { showError('beName', 'Укажите название'); return; }

    const wagering = parseInt($('beWager').value, 10);
    if (!Number.isFinite(wagering) || wagering < 0 || wagering > 99) {
      showError('beWager', 'Вейджер от x0 до x99'); return;
    }

    const res = await put('/api/admin/bonuses/' + encodeURIComponent(node.dataset.id), {
      name, wagering, status: $('beStatus').value
    });
    if (!res.ok) {
      toast('Ошибка', (res.data && res.data.message) || 'Не удалось сохранить', 'error');
      return;
    }
    closeModal();
    toast('Сохранено', name, 'ok');
    loadBonuses();
  }

  async function deactivateBonus(node) {
    const res = await del('/api/admin/bonuses/' + encodeURIComponent(node.dataset.id));
    if (!res.ok) { toast('Ошибка', 'Не удалось выключить бонус', 'error'); return; }
    toast('Бонус выключен', node.dataset.name || '', 'ok');
    loadBonuses();
  }

  /* ── Промокоды ── */
  async function loadPromo() {
    const body = $('promoBody');
    if (!body) return;
    fill(body, [loading()]);

    const res = await get('/api/admin/promo');
    if (!res.ok) { fill(body, [errorState('Не удалось загрузить промокоды')]); return; }

    const list = res.data.promo || [];
    if (!list.length) {
      fill(body, [emptyState('🎟', 'Промокодов нет')]);
      return;
    }

    const now = Date.now();
    const rows = list.map(p => {
      const expired = p.validUntil && p.validUntil <= now;
      const used = p.usedCount >= p.maxUses;
      return el('tr', { class: p.status === 'active' && !expired ? '' : 'a-dimmed' }, [
        el('td', { class: 'a-mono', text: p.code }),
        el('td', { class: 'a-muted', text: PROMO_TYPE_LABELS[p.type] || p.type }),
        el('td', { class: 'a-num', text: p.valueFormatted }),
        el('td', { class: 'a-num' }, [
          el('span', { class: used ? 'a-neg' : '', text: p.usedCount + ' / ' + p.maxUses })
        ]),
        el('td', { class: 'a-num a-muted', text: p.validUntil ? dateTime(p.validUntil) : 'бессрочно' }),
        el('td', {}, [promoBadge(p, expired, used)]),
        el('td', {}, [
          p.status === 'active'
            ? el('button', {
                class: 'a-btn-sm danger', text: 'Выключить',
                data: { action: 'promo-off', id: p.id, code: p.code },
                attrs: { type: 'button' }
              })
            : el('span', { class: 'a-muted', text: '—' })
        ])
      ]);
    });

    fill(body, [table(['Код', 'Тип', 'Значение', 'Использовано', 'Действует до', 'Статус', ''], rows)]);
  }

  /* Три разные причины «не работает» показываем по отдельности:
     оператору важно, исчерпан код или истёк срок. */
  function promoBadge(promo, expired, used) {
    if (promo.status !== 'active') return badge('blocked', 'выключен');
    if (expired) return badge('rejected', 'истёк');
    if (used) return badge('pending', 'исчерпан');
    return badge('active', 'активен');
  }

  /* Случайный код: 4 буквы + 4 цифры. Буквы без похожих на цифры
     (I, O), потому что код диктуют по телефону. */
  function randomPromoCode() {
    const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const digits = '0123456789';
    const values = new Uint32Array(8);
    (window.crypto || window.msCrypto).getRandomValues(values);
    let code = '';
    for (let i = 0; i < 4; i++) code += letters[values[i] % letters.length];
    for (let i = 4; i < 8; i++) code += digits[values[i] % digits.length];
    return code;
  }

  function promoForm() {
    openModal('Новый промокод', [
      field('pmCode', 'Код', el('div', { class: 'a-inline' }, [
        input('pmCode', { maxlength: '24', placeholder: 'SUMMER2026' }),
        el('button', {
          class: 'a-btn-sm', text: 'Сгенерировать',
          data: { action: 'promo-generate' }, attrs: { type: 'button' }
        })
      ]), '4–24 символа: латиница, цифры, дефис, подчёркивание'),

      field('pmType', 'Тип', select('pmType', [
        ['bonus_money', 'Бонусные деньги'],
        ['freespins', 'Фриспины'],
        ['cashback_pct', 'Повышенный кешбек, %']
      ], 'bonus_money')),

      field('pmValue', 'Значение', input('pmValue', { type: 'number', min: '1', step: '1' }),
        'Для бонусных денег — рубли, для фриспинов — количество, для кешбека — проценты'),

      field('pmUses', 'Максимум использований',
        input('pmUses', { type: 'number', min: '1', step: '1', value: '1' })),
      field('pmUntil', 'Действует до', input('pmUntil', { type: 'date' })),

      el('div', { class: 'a-modal-actions' }, [
        el('button', { class: 'a-btn-ghost', text: 'Отмена',
          data: { action: 'close-modal' }, attrs: { type: 'button' } }),
        el('button', { class: 'a-btn', text: 'Создать',
          data: { action: 'promo-create' }, attrs: { type: 'button' } })
      ])
    ]);
  }

  async function createPromo() {
    const ids = ['pmCode', 'pmValue', 'pmUses', 'pmUntil'];
    clearErrors(ids);

    const code = $('pmCode').value.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{4,24}$/.test(code)) {
      showError('pmCode', 'Код: 4–24 символа, латиница, цифры, дефис или подчёркивание');
      return;
    }

    const type = $('pmType').value;
    const rawValue = Number($('pmValue').value);
    if (!Number.isFinite(rawValue) || rawValue <= 0) {
      showError('pmValue', 'Укажите значение больше нуля'); return;
    }
    if (type === 'cashback_pct' && rawValue > 100) {
      showError('pmValue', 'Процент не может быть больше 100'); return;
    }

    /* Бонусные деньги вводятся в рублях, а хранятся в копейках.
       Фриспины и проценты — штуки, их не умножаем. */
    const value = type === 'bonus_money' ? Math.round(rawValue * 100) : Math.round(rawValue);

    const maxUses = parseInt($('pmUses').value, 10);
    if (!Number.isFinite(maxUses) || maxUses < 1) {
      showError('pmUses', 'Минимум одно использование'); return;
    }

    const res = await post('/api/admin/promo', {
      code, type, value, maxUses, validUntil: dateToIso($('pmUntil').value, true)
    });

    if (!res.ok) {
      const message = (res.data && res.data.message) || 'Не удалось создать промокод';
      if (res.status === 409) showError('pmCode', 'Такой код уже существует');
      else toast('Ошибка', message, 'error');
      return;
    }
    closeModal();
    toast('Промокод создан', res.data.code, 'ok');
    loadPromo();
  }

  async function deactivatePromo(node) {
    const res = await del('/api/admin/promo/' + encodeURIComponent(node.dataset.id));
    if (!res.ok) { toast('Ошибка', 'Не удалось выключить промокод', 'error'); return; }
    toast('Промокод выключен', node.dataset.code || '', 'ok');
    loadPromo();
  }

  /* ═════════════════════════════════════════════
     ТУРНИРЫ  (БЛОК 1)
     ═════════════════════════════════════════════ */
  const TOURNAMENT_STATUS_LABELS = {
    draft: 'черновик',
    active: 'идёт',
    finished: 'завершён'
  };

  function renderTournamentsShell() {
    fill($('aContent'), [
      el('div', { class: 'a-panel' }, [
        el('div', { class: 'a-panel-head' }, [
          el('div', { class: 'a-panel-title', text: 'Турниры' }),
          el('button', {
            class: 'a-btn', text: 'Создать турнир',
            data: { action: 'tournament-new' }, attrs: { type: 'button' }
          })
        ]),
        el('div', { attrs: { id: 'tournamentsBody' } })
      ]),
      el('div', { attrs: { id: 'leaderboardPanel' } })
    ]);
    loadTournaments();
  }

  async function loadTournaments() {
    const body = $('tournamentsBody');
    if (!body) return;
    fill(body, [loading()]);

    const res = await get('/api/admin/tournaments');
    if (!res.ok) { fill(body, [errorState('Не удалось загрузить турниры')]); return; }

    const list = res.data.tournaments || [];
    if (!list.length) {
      fill(body, [emptyState('🏆', 'Турниров нет', 'Новый создаётся черновиком и виден только здесь')]);
      return;
    }

    const rows = list.map(t => el('tr', {}, [
      el('td', {}, [
        el('button', {
          class: 'a-link', text: t.name,
          data: { action: 'tournament-leaderboard', id: t.id, name: t.name },
          attrs: { type: 'button' }
        }),
        t.gameTypes.length
          ? el('div', { class: 'a-muted', text: t.gameTypes.join(', ') })
          : null
      ]),
      el('td', { class: 'a-num', text: money(t.prizePool, t.currency) }),
      el('td', { class: 'a-num a-muted', text: dateTime(t.startsAt) }),
      el('td', { class: 'a-num a-muted', text: dateTime(t.endsAt) }),
      el('td', { class: 'a-num', text: String(t.playersCount) }),
      el('td', {}, [tournamentBadge(t.status)]),
      el('td', {}, [
        el('div', { class: 'a-row-actions' }, [
          t.status === 'draft'
            ? el('button', {
                class: 'a-btn-sm ok', text: 'Запустить',
                data: { action: 'tournament-status', id: t.id, status: 'active', name: t.name },
                attrs: { type: 'button' }
              })
            : null,
          t.status === 'active'
            ? el('button', {
                class: 'a-btn-sm danger', text: 'Завершить',
                data: { action: 'tournament-status', id: t.id, status: 'finished', name: t.name },
                attrs: { type: 'button' }
              })
            : null,
          t.status === 'finished'
            ? el('span', { class: 'a-muted', text: 'закрыт' })
            : null
        ])
      ])
    ]));

    fill(body, [
      table(['Название', 'Фонд', 'Начало', 'Конец', 'Игроков', 'Статус', ''], rows),
      el('div', { class: 'a-panel-note',
        text: 'Черновик виден только здесь. Завершённый турнир вернуть в игру нельзя — ' +
              'призы по нему уже посчитаны.' })
    ]);
  }

  function tournamentBadge(status) {
    if (status === 'active') return badge('active', TOURNAMENT_STATUS_LABELS.active);
    if (status === 'draft') return badge('pending', TOURNAMENT_STATUS_LABELS.draft);
    return badge('blocked', TOURNAMENT_STATUS_LABELS.finished);
  }

  function tournamentForm() {
    const today = new Date();
    const inWeek = new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000);
    const iso = d => d.toISOString().slice(0, 10);

    openModal('Новый турнир', [
      field('tnName', 'Название', input('tnName', { maxlength: '120', placeholder: 'Летний марафон' })),
      field('tnPrize', 'Призовой фонд, ₽',
        input('tnPrize', { type: 'number', min: '0', step: '1', value: '100000' })),
      field('tnStart', 'Начало', input('tnStart', { type: 'date', value: iso(today) })),
      field('tnEnd', 'Конец', input('tnEnd', { type: 'date', value: iso(inWeek) })),
      field('tnGames', 'Типы игр', input('tnGames', { maxlength: '120', placeholder: 'slots, crash' }),
        'Через запятую, латиницей. Можно оставить пустым'),

      el('div', { class: 'a-modal-actions' }, [
        el('button', { class: 'a-btn-ghost', text: 'Отмена',
          data: { action: 'close-modal' }, attrs: { type: 'button' } }),
        el('button', { class: 'a-btn', text: 'Создать',
          data: { action: 'tournament-create' }, attrs: { type: 'button' } })
      ])
    ]);
  }

  async function createTournament() {
    clearErrors(['tnName', 'tnPrize', 'tnStart', 'tnEnd']);

    const name = $('tnName').value.trim();
    if (name.length < 2) { showError('tnName', 'Укажите название'); return; }

    const prizePool = Math.round(Number($('tnPrize').value) * 100);
    if (!Number.isFinite(prizePool) || prizePool < 0) {
      showError('tnPrize', 'Некорректный фонд'); return;
    }

    const startsAt = dateToIso($('tnStart').value, false);
    const endsAt = dateToIso($('tnEnd').value, true);
    if (!startsAt) { showError('tnStart', 'Укажите дату начала'); return; }
    if (!endsAt) { showError('tnEnd', 'Укажите дату окончания'); return; }
    if (Date.parse(endsAt) <= Date.parse(startsAt)) {
      showError('tnEnd', 'Окончание должно быть позже начала'); return;
    }

    const res = await post('/api/admin/tournaments', {
      name, prizePool, startsAt, endsAt,
      gameTypes: $('tnGames').value
    });

    if (!res.ok) {
      toast('Ошибка', (res.data && res.data.message) || 'Не удалось создать турнир', 'error');
      return;
    }
    closeModal();
    toast('Турнир создан', name + ' — черновик, нажмите «Запустить»', 'ok');
    loadTournaments();
  }

  async function changeTournamentStatus(node) {
    const status = node.dataset.status;
    const res = await put(
      '/api/admin/tournaments/' + encodeURIComponent(node.dataset.id) + '/status', { status });

    if (!res.ok) {
      toast('Ошибка', (res.data && res.data.message) || 'Не удалось сменить статус', 'error');
      return;
    }
    toast(status === 'active' ? 'Турнир запущен' : 'Турнир завершён',
      node.dataset.name || '', 'ok');
    loadTournaments();
  }

  async function showLeaderboard(node) {
    const panel = $('leaderboardPanel');
    if (!panel) return;
    fill(panel, [el('div', { class: 'a-panel' }, [loading('Загружаем лидерборд…')])]);

    const res = await get('/api/admin/tournaments/' + encodeURIComponent(node.dataset.id) + '/leaderboard');
    if (!res.ok) {
      fill(panel, [el('div', { class: 'a-panel' }, [errorState('Не удалось загрузить лидерборд')])]);
      return;
    }

    const list = res.data.leaderboard || [];
    fill(panel, [
      el('div', { class: 'a-panel' }, [
        el('div', { class: 'a-panel-head' }, [
          el('div', { class: 'a-panel-title', text: 'Лидерборд: ' + node.dataset.name }),
          el('div', { class: 'a-panel-note',
            text: 'Призы считаются от фонда: 50% / 25% / 12,5% за первые три места' })
        ]),
        list.length
          ? table(['Место', 'Игрок', 'Очки', 'Выигрыш'], list.map(row => el('tr', {}, [
              el('td', { class: 'a-num', text: String(row.rank) }),
              el('td', {}, [el('div', { class: 'a-ellipsis', text: row.username })]),
              el('td', { class: 'a-num', text: String(row.score) }),
              el('td', { class: 'a-num', text: row.prize > 0 ? money(row.prize, 'RUB') : '—' })
            ])))
          : emptyState('◍', 'Участников пока нет')
      ])
    ]);
  }

  /* ═════════════════════════════════════════════
     РАЗДЕЛЫ
     ═════════════════════════════════════════════ */
  const SECTIONS = {
    dashboard:    { title: 'Дашборд',      render: renderDashboard },
    users:        { title: 'Пользователи', render: renderUsersShell },
    transactions: { title: 'Транзакции',   render: renderTransactionsShell },
    audit:        { title: 'Аудит лог',    render: renderAuditShell },
    bonuses:      { title: 'Бонусы',        render: renderBonusesShell },
    tournaments:  { title: 'Турниры',       render: renderTournamentsShell },
    devices:      { title: 'Устройства',   render: renderDevicesShell },
    security:     { title: 'Безопасность', render: renderSecurity },
    settings:     { title: 'Настройки',    render: renderSettings }
  };

  let currentSection = 'dashboard';

  function navigate(name) {
    if (!SECTIONS[name]) return;
    currentSection = name;

    for (const item of document.querySelectorAll('.a-nav-item')) {
      item.classList.toggle('active', item.dataset.section === name);
    }
    $('aPageTitle').textContent = SECTIONS[name].title;

    // Раздел в адресе: перезагрузка не сбрасывает выбор
    try { history.replaceState(null, '', '#' + name); } catch (e) { /* игнорируем */ }

    if (window.innerWidth < 1000) toggleSidebar(false);

    // График живёт только на дашборде — при уходе освобождаем canvas
    if (name !== 'dashboard' && chart) { chart.destroy(); chart = null; }

    SECTIONS[name].render();
  }

  function toggleSidebar(force) {
    const open = force === undefined
      ? !$('aSidebar').classList.contains('open')
      : force;
    $('aSidebar').classList.toggle('open', open);
    $('aScrim').classList.toggle('show', open);
  }

  /* ═════════════════════════════════════════════
     ДЕЙСТВИЯ
     ═════════════════════════════════════════════ */
  const ACTIONS = {
    'nav':            node => navigate(node.dataset.section),
    'toggle-sidebar': () => toggleSidebar(),
    'refresh':        () => SECTIONS[currentSection].render(),
    'close-modal':    () => closeModal(),
    'export-audit':   () => exportAuditCsv(),

    'logout': async () => {
      await post('/api/auth/logout');
      location.replace('/index.html');
    },

    'user-details': node => showUserDetails(node.dataset.id),

    'bonus-new': () => bonusForm(),
    'bonus-create': () => createBonus(),
    'bonus-edit': node => bonusEditForm(node),
    'bonus-save': node => saveBonus(node),
    'bonus-off': node => deactivateBonus(node),

    'promo-new': () => promoForm(),
    'promo-create': () => createPromo(),
    'promo-off': node => deactivatePromo(node),
    'promo-generate': () => { $('pmCode').value = randomPromoCode(); },

    'tournament-new': () => tournamentForm(),
    'tournament-create': () => createTournament(),
    'tournament-status': node => changeTournamentStatus(node),
    'tournament-leaderboard': node => showLeaderboard(node),

    'device-accounts': node => showDeviceAccounts(node.dataset.hash),

    'device-ban': node => {
      const hash = node.dataset.hash;
      openModal('Блокировка устройства', [
        el('p', { class: 'a-muted',
          text: 'Отпечаток ' + node.dataset.short + '… перестанет проходить регистрацию и вход. ' +
                'Существующие аккаунты не блокируются — их закрывают отдельно.' }),
        el('div', { class: 'a-field', style: { marginTop: '14px' } }, [
          el('label', { text: 'Причина', attrs: { for: 'devBanReason' } }),
          el('input', { attrs: { type: 'text', id: 'devBanReason', maxlength: '300',
                                 placeholder: 'обязательно', autocomplete: 'off' } }),
          el('div', { class: 'a-err', attrs: { id: 'devBanReasonErr' } })
        ]),
        el('div', { class: 'a-modal-actions' }, [
          el('button', { class: 'a-btn-ghost', text: 'Отмена',
            data: { action: 'close-modal' }, attrs: { type: 'button' } }),
          el('button', { class: 'a-btn', text: 'Заблокировать',
            data: { action: 'confirm-device-ban', hash }, attrs: { type: 'button' } })
        ])
      ]);
    },

    'confirm-device-ban': async node => {
      const reason = $('devBanReason').value.trim();
      const err = $('devBanReasonErr');
      if (reason.length < 3) {
        err.textContent = 'Укажите причину — она попадёт в журнал';
        err.classList.add('show');
        return;
      }
      const res = await post('/api/admin/devices/' + encodeURIComponent(node.dataset.hash) + '/ban', { reason });
      if (!res.ok) {
        toast('Ошибка', (res.data && res.data.message) || 'Не удалось заблокировать', 'error');
        return;
      }
      closeModal();
      toast('Устройство заблокировано', 'Затронуто аккаунтов: ' + res.data.accounts, 'ok');
      if (currentSection === 'devices') loadDevices(); else renderSecurity();
    },

    'device-unban': async node => {
      const res = await api('/api/admin/devices/' + encodeURIComponent(node.dataset.hash) + '/ban',
        { method: 'DELETE' });
      if (!res.ok) {
        toast('Ошибка', 'Не удалось разблокировать', 'error');
        return;
      }
      toast('Готово', 'Устройство разблокировано', 'ok');
      if (currentSection === 'devices') loadDevices(); else renderSecurity();
    },

    /* «Игнорировать» помечает событие просмотренным только в этой
       сессии: отдельного статуса у записей журнала нет, а править
       аудит-лог нельзя — он на то и аудит. */
    'ignore-event': node => {
      const row = node.closest('tr');
      if (row) row.classList.add('a-dimmed');
      toast('Скрыто', 'Событие останется в журнале', 'info');
    },

    'block-user': node => {
      const id = node.dataset.id;
      openModal('Блокировка игрока', [
        el('p', { class: 'a-muted',
          text: `Игрок ${node.dataset.name} потеряет доступ, все его сессии будут закрыты.` }),
        el('div', { class: 'a-field', style: { marginTop: '14px' } }, [
          el('label', { text: 'Причина', attrs: { for: 'blockReason' } }),
          el('input', { attrs: { type: 'text', id: 'blockReason', maxlength: '300',
                                 placeholder: 'обязательно', autocomplete: 'off' } }),
          el('div', { class: 'a-err', attrs: { id: 'blockReasonErr' } })
        ]),
        el('div', { class: 'a-modal-actions' }, [
          el('button', { class: 'a-btn-ghost', text: 'Отмена',
            data: { action: 'close-modal' }, attrs: { type: 'button' } }),
          el('button', { class: 'a-btn', text: 'Заблокировать',
            data: { action: 'confirm-block', id }, attrs: { type: 'button' } })
        ])
      ]);
    },

    'confirm-block': async node => {
      const reason = $('blockReason').value.trim();
      const err = $('blockReasonErr');
      if (reason.length < 3) {
        err.textContent = 'Укажите причину — она попадёт в журнал';
        err.classList.add('show');
        return;
      }
      const res = await post(`/api/admin/users/${encodeURIComponent(node.dataset.id)}/block`, { reason });
      if (!res.ok) {
        toast('Ошибка', (res.data && res.data.message) || 'Не удалось заблокировать', 'error');
        return;
      }
      closeModal();
      toast('Готово', `Игрок заблокирован, сессий закрыто: ${res.data.sessionsClosed || 0}`, 'ok');
      loadUsers();
    },

    'unblock-user': async node => {
      const res = await post(`/api/admin/users/${encodeURIComponent(node.dataset.id)}/unblock`);
      if (!res.ok) { toast('Ошибка', 'Не удалось разблокировать', 'error'); return; }
      toast('Готово', 'Игрок разблокирован', 'ok');
      loadUsers();
    },

    'adjust-balance': async node => {
      const amount = $('adjAmount').value.trim();
      const reason = $('adjReason').value.trim();
      let bad = false;

      const setErr = (id, msg) => {
        const e = $(id);
        e.textContent = msg || '';
        e.classList.toggle('show', Boolean(msg));
        if (msg) bad = true;
      };
      setErr('adjAmountErr', /^-?\d{1,10}([.,]\d{1,2})?$/.test(amount) ? '' : 'Введите сумму');
      setErr('adjReasonErr', reason.length >= 3 ? '' : 'Укажите причину');
      if (bad) return;

      const res = await post(
        `/api/admin/users/${encodeURIComponent(node.dataset.id)}/adjust-balance`,
        { amount: amount.replace(',', '.'), reason });

      if (!res.ok) {
        setErr('adjAmountErr', (res.data && res.data.message) || 'Не удалось применить');
        return;
      }
      toast('Готово', 'Баланс: ' + money(res.data.balance, 'RUB'), 'ok');
      closeModal();
      loadUsers();
    },

    'tx-approve': async node => {
      const res = await put(`/api/admin/transactions/${encodeURIComponent(node.dataset.id)}/approve`);
      if (!res.ok) {
        toast('Ошибка', (res.data && res.data.error) || 'Не удалось подтвердить', 'error');
        return;
      }
      toast('Готово', 'Операция подтверждена', 'ok');
      loadTransactions();
    },

    'tx-reject': node => {
      const id = node.dataset.id;
      openModal('Отклонить операцию', [
        el('p', { class: 'a-muted',
          text: 'Для вывода средства вернутся на баланс игрока.' }),
        el('div', { class: 'a-field', style: { marginTop: '14px' } }, [
          el('label', { text: 'Причина', attrs: { for: 'rejectReason' } }),
          el('input', { attrs: { type: 'text', id: 'rejectReason', maxlength: '300',
                                 placeholder: 'обязательно', autocomplete: 'off' } }),
          el('div', { class: 'a-err', attrs: { id: 'rejectReasonErr' } })
        ]),
        el('div', { class: 'a-modal-actions' }, [
          el('button', { class: 'a-btn-ghost', text: 'Отмена',
            data: { action: 'close-modal' }, attrs: { type: 'button' } }),
          el('button', { class: 'a-btn', text: 'Отклонить',
            data: { action: 'confirm-reject', id }, attrs: { type: 'button' } })
        ])
      ]);
    },

    'confirm-reject': async node => {
      const reason = $('rejectReason').value.trim();
      const err = $('rejectReasonErr');
      if (reason.length < 3) {
        err.textContent = 'Укажите причину';
        err.classList.add('show');
        return;
      }
      const res = await put(
        `/api/admin/transactions/${encodeURIComponent(node.dataset.id)}/reject`, { reason });
      if (!res.ok) {
        toast('Ошибка', (res.data && res.data.error) || 'Не удалось отклонить', 'error');
        return;
      }
      closeModal();
      toast('Готово', res.data.refunded ? 'Отклонено, средства возвращены' : 'Отклонено', 'ok');
      loadTransactions();
    },

    'kyc-approve': async node => {
      const res = await put(`/api/admin/users/${encodeURIComponent(node.dataset.id)}/kyc`,
        { status: 'approved' });
      if (!res.ok) { toast('Ошибка', (res.data && res.data.message) || 'Не удалось', 'error'); return; }
      toast('Готово', 'KYC подтверждён', 'ok');
      closeModal();
      loadUsers();
    },

    'kyc-reject': async node => {
      const reason = window.prompt('Причина отказа:');
      if (!reason || reason.trim().length < 3) return;
      const res = await put(`/api/admin/users/${encodeURIComponent(node.dataset.id)}/kyc`,
        { status: 'rejected', reason: reason.trim() });
      if (!res.ok) { toast('Ошибка', (res.data && res.data.message) || 'Не удалось', 'error'); return; }
      toast('Готово', 'KYC отклонён', 'ok');
      closeModal();
      loadUsers();
    },

    'save-setting': async node => {
      const key = node.dataset.key;
      const input = $(node.dataset.input);
      if (!input) return;

      const res = await put('/api/admin/settings', { key, value: input.value });
      if (!res.ok) {
        toast('Ошибка', (res.data && res.data.message) || 'Не удалось сохранить', 'error');
        return;
      }
      toast('Сохранено', key, 'ok');
    }
  };

  function handleAction(event) {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const handler = ACTIONS[target.dataset.action];
    if (!handler) return;
    event.preventDefault();
    handler(target, event);
  }

  /* ═════════════════════════════════════════════
     ВСПОМОГАТЕЛЬНОЕ
     ═════════════════════════════════════════════ */
  function debounce(fn, ms) {
    let timer = null;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), ms);
    };
  }

  /* ═════════════════════════════════════════════
     СТАРТ
     ═════════════════════════════════════════════ */
  async function init() {
    if (!Security.enforceHttps()) return;
    await Security.fetchCsrfToken();

    document.addEventListener('click', handleAction);

    // Esc закрывает модалку, затем сайдбар
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      if ($('aModalOverlay').classList.contains('open')) closeModal();
      else toggleSidebar(false);
    });

    // Клик по подложке модалки
    $('aModalOverlay').addEventListener('click', event => {
      if (event.target === $('aModalOverlay')) closeModal();
    });

    /* Кто вошёл. Заодно это проверка, что сессия жива и роль на
       месте: без неё сервер вернёт 401 и нас уведёт на главную. */
    const me = await get('/api/user/profile');
    if (me.ok) {
      $('aMeName').textContent = me.data.username || me.data.email;
      $('aMeAvatar').textContent = initials(me.data.username || me.data.email);
    }

    const initial = (location.hash || '').replace('#', '');
    navigate(SECTIONS[initial] ? initial : 'dashboard');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
