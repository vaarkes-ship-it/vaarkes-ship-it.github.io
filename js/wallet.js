/* ══════════════════════════════════════════════════════════════════
   КОШЕЛЁК  (ШАГ 18)
   ══════════════════════════════════════════════════════════════════ */
'use strict';

(() => {
  const { el, $, fill, money, dateTime, get, post,
          registerActions, toast, loading, empty, errorState } = Page;

  if (!Page.init()) return;

  let user = null;
  let depositMethod = 'card';
  let withdrawMethod = 'card';

  /* Способы оплаты. Список обязан совпадать с белым списком на
     сервере (routes/payments.js): расхождение даст 400 после
     заполнения формы, что выглядит как поломка. */
  const METHODS = [
    { id: 'card',     icon: '💳', name: 'Карта',    note: 'Visa · MC · МИР' },
    { id: 'sbp',      icon: '⚡', name: 'СБП',      note: 'по телефону' },
    { id: 'usdt',     icon: '₮',  name: 'USDT',     note: 'TRC-20' },
    { id: 'btc',      icon: '₿',  name: 'Bitcoin',  note: 'BTC' },
    { id: 'eth',      icon: 'Ξ',  name: 'Ethereum', note: 'ERC-20' },
    { id: 'qiwi',     icon: '🥝', name: 'QIWI',     note: 'кошелёк' },
    { id: 'yoomoney', icon: '🟣', name: 'ЮMoney',   note: 'кошелёк' }
  ];

  function renderMethods(containerId, groupName, selected, onPick) {
    const container = $(containerId);
    fill(container, METHODS.map(m => {
      const input = el('input', {
        attrs: { type: 'radio', name: groupName, value: m.id, checked: m.id === selected }
      });
      const label = el('label', {
        class: 'pay-method' + (m.id === selected ? ' selected' : ''),
        on: {
          change: () => {
            onPick(m.id);
            [...container.querySelectorAll('.pay-method')]
              .forEach(n => n.classList.toggle('selected', n === label));
          }
        }
      }, [
        input,
        el('span', { class: 'pay-icon', text: m.icon }),
        el('span', { class: 'pay-name', text: m.name }),
        el('span', { class: 'pay-note', text: m.note })
      ]);
      return label;
    }));
  }

  /* ═════════════════════════════════════════════
     ВАЛИДАЦИЯ СУММ
     ═════════════════════════════════════════════ */
  function showError(id, message) {
    const err = $(id + 'Err');
    const input = $(id);
    if (message) {
      err.textContent = message;
      err.classList.add('show');
      if (input) input.classList.add('invalid');
    } else {
      err.textContent = '';
      err.classList.remove('show');
      if (input) input.classList.remove('invalid');
    }
  }

  /* Границы совпадают с настройками платформы по умолчанию.
     Сервер всё равно проверяет заново — это только подсказка. */
  const LIMITS = {
    depositMin: 10000, depositMax: 50000000,
    withdrawMin: 50000
  };

  /** Возвращает сумму в минорных единицах или null. */
  function parseAmount(raw) {
    const cleaned = String(raw || '').replace(/\s/g, '').replace(',', '.');
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(cleaned)) return null;
    const [whole, frac = ''] = cleaned.split('.');
    return Number(whole) * 100 + Number((frac + '00').slice(0, 2));
  }

  function validateDeposit() {
    const minor = parseAmount($('depAmount').value);
    if (minor === null || minor <= 0) return { ok: false, msg: 'Введите сумму' };
    if (minor < LIMITS.depositMin) {
      return { ok: false, msg: 'Минимум ' + money(LIMITS.depositMin, user.currency) };
    }
    if (minor > LIMITS.depositMax) {
      return { ok: false, msg: 'Максимум ' + money(LIMITS.depositMax, user.currency) };
    }
    return { ok: true, minor };
  }

  function validateWithdraw() {
    const minor = parseAmount($('wdAmount').value);
    if (minor === null || minor <= 0) return { ok: false, msg: 'Введите сумму' };
    if (minor < LIMITS.withdrawMin) {
      return { ok: false, msg: 'Минимум ' + money(LIMITS.withdrawMin, user.currency) };
    }
    if (minor > user.balance) {
      return { ok: false, msg: 'Недостаточно средств: доступно ' + money(user.balance, user.currency) };
    }
    return { ok: true, minor };
  }

  /* ═════════════════════════════════════════════
     ОТПРАВКА
     ═════════════════════════════════════════════ */
  async function submitDeposit() {
    showError('depAmount', null);
    const check = validateDeposit();
    if (!check.ok) { showError('depAmount', check.msg); return; }

    const btn = $('depBtn');
    btn.disabled = true;

    /* Ключ идемпотентности: при обрыве связи повтор не начислит
       деньги дважды. Привязан к сумме и методу, живёт минуту. */
    const reference = 'dep-' + check.minor + '-' + depositMethod + '-' +
                      Math.floor(Date.now() / 60000);

    const res = await post('/api/deposit', {
      amount: (check.minor / 100).toFixed(2),
      method: depositMethod,
      reference
    });
    btn.disabled = false;

    if (!res.ok) {
      showError('depAmount', (res.data && res.data.message) ||
        (res.offline ? 'Нет соединения с сервером' : 'Не удалось пополнить'));
      return;
    }
    if (res.data.duplicate) {
      toast('Уже зачислено', 'Это пополнение уже прошло', 'info');
    } else {
      toast('Счёт пополнен', 'Зачислено ' + money(check.minor, user.currency), 'ok');
    }
    $('depAmount').value = '';
    await refresh();
  }

  async function submitWithdraw() {
    showError('wdAmount', null);
    showError('wdDetails', null);

    const check = validateWithdraw();
    if (!check.ok) { showError('wdAmount', check.msg); return; }

    const details = $('wdDetails').value.trim();
    if (details.length < 4) { showError('wdDetails', 'Укажите реквизиты'); return; }

    const btn = $('wdBtn');
    btn.disabled = true;
    const res = await post('/api/withdraw', {
      amount: (check.minor / 100).toFixed(2),
      method: withdrawMethod,
      details
    });
    btn.disabled = false;

    if (!res.ok) {
      const message = (res.data && res.data.message) ||
        (res.offline ? 'Нет соединения с сервером' : 'Не удалось создать заявку');
      if (res.data && res.data.error === 'KYC_REQUIRED') {
        renderWithdrawGate({ kycStatus: 'unverified' });
        toast('Нужна верификация', message, 'error');
        return;
      }
      showError('wdAmount', message);
      return;
    }
    toast('Заявка создана', res.data.message || 'Ожидает обработки', 'ok');
    $('wdAmount').value = '';
    $('wdDetails').value = '';
    await refresh();
  }

  /* ═════════════════════════════════════════════
     ГЕЙТ ВЫВОДА
     ═════════════════════════════════════════════ */
  function renderWithdrawGate(u) {
    const gate = $('withdrawGate');
    const form = $('withdrawForm');

    if (u.kycStatus === 'verified') {
      fill(gate, []);
      form.classList.remove('is-hidden');
      return;
    }

    form.classList.add('is-hidden');
    fill(gate, [
      el('div', { class: 'p-state' }, [
        el('div', { text: '🔒', class: 'pay-icon' }),
        el('p', { text: u.kycStatus === 'rejected'
          ? 'Верификация не пройдена. Загрузите документ повторно.'
          : 'Для вывода средств нужно подтвердить личность.' }),
        el('p', { class: 'p-muted',
          text: 'Это требование законодательства о противодействии отмыванию средств.' })
      ])
    ]);
  }

  /* ═════════════════════════════════════════════
     ПОСЛЕДНИЕ ОПЕРАЦИИ
     ═════════════════════════════════════════════ */
  const TYPE_LABELS = {
    deposit: 'Пополнение', withdrawal: 'Вывод', bet: 'Ставка',
    win: 'Выигрыш', bonus: 'Бонус', adjustment: 'Корректировка'
  };
  const STATUS_LABELS = {
    completed: 'Выполнено', pending: 'В обработке',
    rejected: 'Отклонено', hold: 'Проверка'
  };

  async function loadRecent() {
    const body = $('recentTx');
    fill(body, [loading()]);

    const res = await get('/api/transactions?limit=10');
    if (!res.ok) { fill(body, [errorState('Не удалось загрузить операции')]); return; }
    if (!res.data.transactions.length) { fill(body, [empty('Операций пока нет')]); return; }

    const isCredit = t => ['deposit', 'win', 'bonus'].includes(t.type) ||
                          (t.type === 'adjustment' && t.amountMinor > 0);

    fill(body, [
      el('div', { class: 'p-table-wrap' }, [
        el('table', { class: 'p-table' }, [
          el('tbody', {}, res.data.transactions.map(t => el('tr', {}, [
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
              el('span', { class: 'p-badge b-' + t.status, text: STATUS_LABELS[t.status] || t.status })
            ]),
            el('td', { class: 'p-muted p-num', text: dateTime(t.createdAt) })
          ])))
        ])
      ])
    ]);
  }

  /* ═════════════════════════════════════════════
     ОБНОВЛЕНИЕ
     ═════════════════════════════════════════════ */
  async function refresh() {
    const res = await get('/api/user/profile');
    if (!res.ok) return;
    user = res.data;
    Page.renderHeaderUser(user);
    $('walletBalance').textContent = money(user.balance, user.currency);
    renderWithdrawGate(user);
    updateHints();
    await loadRecent();
  }

  function updateHints() {
    $('depHint').textContent =
      `От ${money(LIMITS.depositMin, user.currency)} до ${money(LIMITS.depositMax, user.currency)}`;
    $('wdHint').textContent =
      `Минимум ${money(LIMITS.withdrawMin, user.currency)} · доступно ${money(user.balance, user.currency)}`;
  }

  /* ═════════════════════════════════════════════
     ПРОМОКОД  (БЛОК 2)
     ═════════════════════════════════════════════ */
  async function applyPromo() {
    const input = $('promoCode');
    const code = input.value.trim().toUpperCase();
    showError('promoCode', null);

    /* Проверяем формат на клиенте, чтобы очевидная опечатка не
       расходовала попытку из часового лимита на сервере. */
    if (!/^[A-Z0-9_-]{4,24}$/.test(code)) {
      showError('promoCode', 'Код: 4–24 символа, латиница, цифры, дефис или подчёркивание');
      return;
    }

    const btn = $('promoBtn');
    btn.disabled = true;
    btn.textContent = 'Проверяем…';

    const res = await post('/api/promo/apply', { code });

    btn.disabled = false;
    btn.textContent = 'Применить';

    if (!res.ok) {
      const message = (res.data && res.data.message) || 'Промокод недействителен';
      showError('promoCode', message);
      return;
    }

    input.value = '';
    toast('Промокод применён', res.data.message || '', 'ok');
    /* Баланс промокод не меняет — бонус лежит обязательством до
       отыгрыша. Обновляем всё равно: в истории появилась запись. */
    refresh();
  }

  registerActions({
    'go-profile': () => { location.href = '/pages/profile.html'; },
    'submit-deposit': () => submitDeposit(),
    'submit-withdraw': () => submitWithdraw(),
    'apply-promo': () => applyPromo(),
    'quick-amount': node => {
      $('depAmount').value = node.dataset.value;
      showError('depAmount', null);
    }
  });

  /* ═════════════════════════════════════════════
     СТАРТ
     ═════════════════════════════════════════════ */
  (async () => {
    user = await Page.loadUser();
    if (!user) return;

    Page.initTabs();
    renderMethods('depositMethods', 'depMethod', depositMethod, id => { depositMethod = id; });
    renderMethods('withdrawMethods', 'wdMethod', withdrawMethod, id => { withdrawMethod = id; });

    fill($('depQuick'), [500, 1000, 5000, 10000].map(value =>
      el('button', {
        class: 'quick-amount', text: money(value * 100, user.currency),
        data: { action: 'quick-amount', value: String(value) },
        attrs: { type: 'button' }
      })));

    $('walletBalance').textContent = money(user.balance, user.currency);
    renderWithdrawGate(user);
    updateHints();
    await loadRecent();
  })();

})();
