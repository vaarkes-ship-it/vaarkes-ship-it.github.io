/* ══════════════════════════════════════════════════════════════════
   ИСТОРИЯ ТРАНЗАКЦИЙ  (ШАГ 6)
   ──────────────────────────────────────────────────────────────────
   Фильтры и пагинация работают без перезагрузки: меняется только
   запрос к API. Вся отрисовка — DOM-билдер, никакого innerHTML.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

(() => {
  const { el, $, fill, money, dateTime, get, registerActions,
          toast, loading, errorState, exportCsv, pager } = Page;

  if (!Page.init()) return;

  const LIMIT = 20;
  let page = 1;
  let rows = [];          // текущая страница — для выгрузки CSV
  let user = null;

  /* Иконка и подпись типа. Держим рядом: в интерфейсе они всегда
     появляются вместе, и расхождение сразу бросается в глаза. */
  const TYPES = {
    deposit:    { icon: '↓', label: 'Депозит',       credit: true },
    withdrawal: { icon: '↑', label: 'Вывод',         credit: false },
    bet:        { icon: '🎲', label: 'Ставка',        credit: false },
    win:        { icon: '🏆', label: 'Выигрыш',       credit: true },
    bonus:      { icon: '🎁', label: 'Бонус',         credit: true },
    adjustment: { icon: '⚙', label: 'Корректировка', credit: null }
  };

  const STATUSES = {
    completed: 'Выполнено',
    pending:   'В обработке',
    rejected:  'Отклонено',
    hold:      'Проверка'
  };

  /** Корректировка может быть и в плюс, и в минус — решает знак суммы. */
  function isCredit(tx) {
    const type = TYPES[tx.type];
    if (!type) return tx.amountMinor >= 0;
    return type.credit === null ? tx.amountMinor >= 0 : type.credit;
  }

  /* ═════════════════════════════════════════════
     ЗАПРОС
     ═════════════════════════════════════════════ */
  function buildUrl() {
    const params = new URLSearchParams();
    params.set('page', String(page));
    params.set('limit', String(LIMIT));

    const type = $('txType').value;
    if (type) params.set('type', type);

    const days = $('txPeriod').value;
    if (days) {
      const from = new Date();
      from.setDate(from.getDate() - Number(days));
      from.setHours(0, 0, 0, 0);
      params.set('from', from.toISOString());
    }
    return '/api/transactions?' + params.toString();
  }

  async function load() {
    const body = $('txBody');
    fill(body, [loading()]);
    fill($('txSummary'), []);

    const res = await get(buildUrl());

    if (!res.ok) {
      fill(body, [errorState(res.offline
        ? 'Нет соединения с сервером'
        : 'Не удалось загрузить операции')]);
      return;
    }

    rows = res.data.transactions || [];

    if (!rows.length) {
      fill(body, [emptyState()]);
      $('csvBtn').disabled = true;
      return;
    }
    $('csvBtn').disabled = false;

    $('txSummary').textContent =
      `Показано ${rows.length} из ${res.data.total} · страница ${res.data.page} из ${res.data.pages}`;

    fill(body, [
      el('div', { class: 'p-table-wrap' }, [
        el('table', { class: 'p-table' }, [
          el('thead', {}, [el('tr', {}, [
            el('th', { text: 'Операция' }),
            el('th', { text: 'Сумма' }),
            el('th', { text: 'Статус' }),
            el('th', { text: 'Дата' })
          ])]),
          el('tbody', {}, rows.map(renderRow))
        ])
      ]),
      pager(res.data.page, res.data.pages, p => { page = p; load(); })
    ]);
  }

  function renderRow(tx) {
    const type = TYPES[tx.type] || { icon: '•', label: tx.type };
    const credit = isCredit(tx);

    return el('tr', {}, [
      el('td', {}, [
        el('span', { class: 'tx-icon', text: type.icon }),
        el('span', { text: ' ' + type.label })
      ]),
      el('td', { class: 'p-num' }, [
        el('span', {
          class: credit ? 'p-pos' : 'p-neg',
          text: (credit ? '+' : '−') + money(Math.abs(tx.amountMinor), tx.currency)
        })
      ]),
      el('td', {}, [
        el('span', {
          class: 'p-badge b-' + tx.status,
          text: STATUSES[tx.status] || tx.status
        })
      ]),
      el('td', { class: 'p-muted p-num', text: dateTime(tx.createdAt) })
    ]);
  }

  function emptyState() {
    const filtered = $('txType').value || $('txPeriod').value;
    return el('div', { class: 'p-state p-empty' }, [
      el('div', { class: 'empty-icon', text: '📭' }),
      el('p', { text: filtered
        ? 'По этим фильтрам операций нет'
        : 'Операций пока нет' }),
      el('p', { class: 'p-muted', text: filtered
        ? 'Попробуйте расширить период или выбрать другой тип'
        : 'Здесь появятся пополнения, ставки и выигрыши' })
    ]);
  }

  /* ═════════════════════════════════════════════
     ДЕЙСТВИЯ
     ═════════════════════════════════════════════ */
  registerActions({
    'go-back': () => {
      /* history.back() увёл бы на внешнюю страницу, если сюда пришли
         по прямой ссылке. Проверяем, что предыдущая — наша. */
      if (document.referrer && document.referrer.startsWith(location.origin)) {
        history.back();
      } else {
        location.href = '/pages/profile.html';
      }
    },

    'export-csv': () => {
      if (!rows.length) {
        toast('Нечего выгружать', 'Список операций пуст', 'info');
        return;
      }
      const stamp = new Date().toISOString().slice(0, 10);
      exportCsv(`flixgame-transactions-${stamp}.csv`,
        ['Дата', 'Операция', 'Сумма', 'Валюта', 'Статус'],
        rows.map(tx => [
          dateTime(tx.createdAt),
          (TYPES[tx.type] || {}).label || tx.type,
          // Знак в самой сумме: так файл читается без пояснений
          (isCredit(tx) ? '' : '-') + (Math.abs(tx.amountMinor) / 100).toFixed(2),
          tx.currency,
          STATUSES[tx.status] || tx.status
        ]));
      toast('Готово', `Выгружено операций: ${rows.length}`, 'ok');
    }
  });

  /* ═════════════════════════════════════════════
     СТАРТ
     ═════════════════════════════════════════════ */
  (async () => {
    user = await Page.loadUser();
    if (!user) return;

    // Смена фильтра всегда возвращает на первую страницу
    for (const id of ['txType', 'txPeriod']) {
      $(id).addEventListener('change', () => { page = 1; load(); });
    }

    await load();
  })();

})();
