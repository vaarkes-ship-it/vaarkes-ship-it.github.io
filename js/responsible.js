/* ══════════════════════════════════════════════════════════════════
   ОТВЕТСТВЕННАЯ ИГРА  (ШАГ 22)
   ══════════════════════════════════════════════════════════════════ */
'use strict';

(() => {
  const { el, $, fill, money, get, post, registerActions,
          toast, loading, errorState } = Page;

  if (!Page.init()) return;

  let user = null;

  /* ═════════════════════════════════════════════
     ЛИМИТЫ
     ═════════════════════════════════════════════ */
  async function loadLimits() {
    const body = $('limitsBody');
    fill(body, [loading()]);

    const res = await get('/api/limits');
    if (!res.ok) {
      if (res.unauthenticated) {
        fill(body, [
          el('p', { class: 'p-hint', text: 'Войдите в аккаунт, чтобы настроить лимиты.' }),
          el('button', { class: 'p-btn', text: 'На главную',
            data: { action: 'go-home' }, attrs: { type: 'button' } })
        ]);
        return;
      }
      fill(body, [errorState('Не удалось загрузить лимиты')]);
      return;
    }

    const limits = res.data.limits || {};
    const currency = (user && user.currency) || 'RUB';

    fill(body, [
      el('p', { class: 'p-hint',
        text: 'Снижение лимита действует сразу. Повышение вступит в силу через 24 часа — ' +
              'чтобы решение принималось не в момент азарта.' }),

      field('limMaxBet', 'Максимальная ставка', limits.max_bet, currency),
      field('limDaily', 'Дневной лимит проигрыша', limits.daily_loss, currency),

      el('div', { class: 'p-field' }, [
        el('label', { text: 'Длительность сессии, минут', attrs: { for: 'limSession' } }),
        el('input', {
          attrs: { type: 'text', id: 'limSession', inputmode: 'numeric', maxlength: '4',
                   value: limits.session_minutes || '', placeholder: 'например 60' }
        }),
        el('div', { class: 'p-hint', text: 'От 0 до 1440. Ноль — без ограничения.' })
      ]),

      el('button', { class: 'p-btn', text: 'Сохранить лимиты',
        data: { action: 'save-limits' }, attrs: { type: 'button', id: 'saveLimitsBtn' } })
    ]);
  }

  /** Поле суммы: значение приходит в копейках, показываем в рублях. */
  function field(id, label, minorValue, currency) {
    return el('div', { class: 'p-field' }, [
      el('label', { text: label, attrs: { for: id } }),
      el('input', {
        attrs: {
          type: 'text', id, inputmode: 'decimal', maxlength: '12',
          value: minorValue ? (minorValue / 100).toFixed(0) : '',
          placeholder: '0 — без ограничения'
        }
      }),
      el('div', { class: 'p-hint', text: 'Валюта счёта: ' + currency }),
      el('div', { class: 'p-err', attrs: { id: id + 'Err' } })
    ]);
  }

  async function saveLimits() {
    const btn = $('saveLimitsBtn');
    btn.disabled = true;

    const res = await post('/api/limits', {
      currency: (user && user.currency) || 'RUB',
      maxBet: $('limMaxBet').value.trim() || '0',
      dailyLoss: $('limDaily').value.trim() || '0',
      sessionMinutes: $('limSession').value.trim() || '0'
    });
    btn.disabled = false;

    if (!res.ok) {
      toast('Ошибка', (res.data && res.data.message) || 'Не удалось сохранить', 'error');
      return;
    }
    if (res.data.pending) {
      toast('Отложено', res.data.message || 'Повышение вступит в силу через 24 часа', 'info');
    } else {
      toast('Сохранено', 'Лимиты обновлены', 'ok');
    }
    loadLimits();
  }

  /* ═════════════════════════════════════════════
     САМОИСКЛЮЧЕНИЕ
     ═════════════════════════════════════════════ */
  const PERIODS = [
    { id: '24h', label: '24 часа', hours: 24 },
    { id: '7d', label: '7 дней', hours: 24 * 7 },
    { id: '30d', label: '30 дней', hours: 24 * 30 },
    { id: 'forever', label: 'Навсегда', hours: null }
  ];

  function renderExclusion() {
    fill($('exclusionBody'), [
      el('div', { class: 'p-filters' }, PERIODS.map(p =>
        el('button', {
          class: 'quick-amount', text: p.label,
          data: { action: 'self-exclude', period: p.id },
          attrs: { type: 'button' }
        })
      )),
      el('div', { class: 'p-err', attrs: { id: 'exclusionErr' } })
    ]);
  }

  async function selfExclude(periodId) {
    const period = PERIODS.find(p => p.id === periodId);
    if (!period) return;

    /* Подтверждение обязательно: действие необратимо, а «Навсегда»
       закрывает аккаунт окончательно. */
    const confirmed = window.confirm(
      period.hours === null
        ? 'Закрыть доступ к играм НАВСЕГДА? Это решение нельзя отменить.'
        : `Закрыть доступ к играм на ${period.label}? Отменить досрочно нельзя.`
    );
    if (!confirmed) return;

    const res = await post('/api/user/self-exclude', { period: periodId });

    if (res.status === 404) {
      /* Серверная часть самоисключения ещё не реализована —
         честно говорим об этом, а не делаем вид, что сработало. */
      const err = $('exclusionErr');
      err.textContent = 'Самоисключение пока не подключено на сервере. ' +
                        'Напишите в поддержку — аккаунт закроют вручную.';
      err.classList.add('show');
      return;
    }
    if (!res.ok) {
      toast('Ошибка', (res.data && res.data.message) || 'Не удалось применить', 'error');
      return;
    }
    toast('Применено', 'Доступ к играм закрыт', 'ok');
    setTimeout(() => location.replace('/index.html'), 1500);
  }

  registerActions({
    'save-limits': () => saveLimits(),
    'self-exclude': node => selfExclude(node.dataset.period)
  });

  (async () => {
    // Страница доступна и без входа: тексты о зависимости должен
    // видеть каждый, а не только авторизованный игрок
    user = await Page.loadUser({ redirectIfAnon: false });
    renderExclusion();
    await loadLimits();
  })();

})();
