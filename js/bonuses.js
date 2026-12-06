/* ══════════════════════════════════════════════════════════════════
   БОНУСЫ И АКЦИИ
   ──────────────────────────────────────────────────────────────────
   Страница открыта и без входа: витрину акций должен видеть каждый,
   иначе она не работает как витрина. Личные бонусы требуют сессии.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

(() => {
  const { el, $, fill, money, dateTime, get, post,
          registerActions, toast, loading, errorState } = Page;

  if (!Page.init()) return;

  let user = null;

  /* ═════════════════════════════════════════════
     МОИ БОНУСЫ
     ═════════════════════════════════════════════ */
  async function loadMyBonuses() {
    const box = $('myBonuses');

    if (!user) {
      fill(box, [
        el('div', { class: 'p-card guest-banner' }, [
          el('div', { class: 'guest-icon', text: '🎁' }),
          el('p', { class: 'guest-text', text: 'Войдите, чтобы увидеть свои бонусы' }),
          el('button', { class: 'p-btn', text: 'На главную',
            data: { action: 'go-home' }, attrs: { type: 'button' } })
        ])
      ]);
      return;
    }

    fill(box, [loading()]);
    const res = await get('/api/bonuses/active');

    if (!res.ok) {
      fill(box, [errorState(res.offline
        ? 'Нет соединения с сервером'
        : 'Не удалось загрузить бонусы')]);
      return;
    }

    const list = (res.data.bonuses || []).filter(b => b.status === 'active');
    if (!list.length) {
      fill(box, [
        el('div', { class: 'p-card' }, [
          el('div', { class: 'p-state' }, [
            el('div', { class: 'empty-icon', text: '🎁' }),
            el('p', { text: 'Активных бонусов нет' }),
            el('p', { class: 'p-muted', text: 'Активируйте акцию ниже или введите промокод' })
          ])
        ])
      ]);
      return;
    }

    fill(box, list.map(renderMyBonus));
  }

  function renderMyBonus(b) {
    const expired = b.expiresAt && new Date(b.expiresAt).getTime() < Date.now();

    return el('div', { class: 'bonus-item' }, [
      el('div', { class: 'bonus-head' }, [
        el('div', { class: 'bonus-name', text: b.name }),
        el('div', { class: 'bonus-amount', text: money(b.amount, 'RUB') })
      ]),

      el('div', { class: 'bonus-progress-row' }, [
        el('span', { text: 'Отыграно' }),
        // Показываем и проценты, и абсолютные суммы: одни проценты
        // не дают понять, сколько ещё осталось поставить
        el('span', { text: `${money(b.wagered, 'RUB')} из ${money(b.required, 'RUB')} · ${b.progress}%` })
      ]),
      el('div', { class: 'pf-bar' }, [
        el('div', { class: 'pf-bar-fill', style: { width: b.progress + '%' } })
      ]),

      el('div', { class: 'bonus-meta' }, [
        el('span', { class: 'p-badge b-' + (expired ? 'rejected' : 'pending'),
          text: expired ? 'Истёк' : 'Отыгрывается' }),
        el('span', { class: 'p-muted', text: b.expiresAt
          ? 'до ' + dateTime(b.expiresAt)
          : 'без срока' })
      ])
    ]);
  }

  /* ═════════════════════════════════════════════
     ДОСТУПНЫЕ АКЦИИ
     ═════════════════════════════════════════════ */

  /* Оформление по типу акции. Сервер отдаёт только данные,
     иконки и подписи — дело интерфейса. */
  const OFFER_STYLE = {
    deposit:   { icon: '🎰', accent: 'bc-p' },
    cashback:  { icon: '💰', accent: 'bc-g' },
    freespins: { icon: '🎡', accent: 'bc-gr' },
    promo:     { icon: '🎟️', accent: 'bc-g' }
  };

  /* Тексты витрины. В таблице бонусов лежат суммы и вейджер, но не
     маркетинговое описание — держим его здесь, а не в базе. */
  const OFFER_COPY = {
    deposit: {
      headline: '+100% до 10 000 ₽',
      text: 'Удваиваем первый депозит. Максимум 10 000 ₽ на бонусный счёт.'
    },
    cashback: {
      headline: '10% каждую пятницу',
      text: 'Возврат части проигрыша за неделю. Начисляется автоматически.'
    },
    freespins: {
      headline: '50 фриспинов',
      text: 'За депозит от 1 000 ₽. Спины доступны в отмеченных слотах.'
    },
    promo: {
      headline: 'По промокоду',
      text: 'Активируется вводом кода в форме ниже.'
    }
  };

  async function loadOffers() {
    const box = $('offers');
    fill(box, [loading()]);

    const res = await get('/api/bonuses');
    if (!res.ok) {
      fill(box, [errorState('Не удалось загрузить акции')]);
      return;
    }

    const list = res.data.bonuses || [];
    if (!list.length) {
      fill(box, [
        el('div', { class: 'p-card' }, [
          el('div', { class: 'p-state' }, [
            el('div', { class: 'empty-icon', text: '📭' }),
            el('p', { text: 'Сейчас акций нет' }),
            el('p', { class: 'p-muted', text: 'Загляните позже' })
          ])
        ])
      ]);
      return;
    }

    fill(box, [el('div', { class: 'offers-grid' }, list.map(renderOffer))]);
  }

  function renderOffer(b) {
    const style = OFFER_STYLE[b.type] || OFFER_STYLE.promo;
    const copy = OFFER_COPY[b.type] || OFFER_COPY.promo;

    const conditions = [];
    if (b.minDeposit > 0) {
      conditions.push('депозит от ' + money(b.minDeposit, 'RUB'));
    }
    if (b.wagering > 0) conditions.push('вейджер ×' + b.wagering);
    if (b.expiresAt) conditions.push('до ' + dateTime(b.expiresAt));

    return el('div', { class: 'offer-card ' + style.accent }, [
      el('div', { class: 'offer-icon', text: style.icon }),
      el('div', { class: 'offer-headline', text: copy.headline }),
      el('div', { class: 'offer-name', text: b.name }),
      el('div', { class: 'offer-text', text: copy.text }),
      conditions.length
        ? el('div', { class: 'offer-terms', text: conditions.join(' · ') })
        : null,
      el('button', {
        class: 'p-btn offer-btn',
        text: user ? 'Получить' : 'Войти и получить',
        data: { action: user ? 'activate-bonus' : 'go-home', id: b.id },
        attrs: { type: 'button' }
      })
    ]);
  }

  /* ═════════════════════════════════════════════
     ПРОМОКОД
     ═════════════════════════════════════════════ */
  function showPromoError(message) {
    const err = $('promoErr');
    const input = $('promoInput');
    if (message) {
      err.textContent = message;
      err.classList.add('show');
      input.classList.add('invalid');
    } else {
      err.textContent = '';
      err.classList.remove('show');
      input.classList.remove('invalid');
    }
  }

  async function applyPromo() {
    showPromoError(null);

    if (!user) {
      showPromoError('Войдите в аккаунт, чтобы применить промокод');
      return;
    }

    const code = $('promoInput').value.trim().toUpperCase();

    /* Проверяем формат до запроса: тратить попытку rate-limit
       на заведомо неподходящий код незачем. */
    if (!/^[A-Z0-9_-]{3,40}$/.test(code)) {
      showPromoError(code
        ? 'Только латинские буквы, цифры и знаки _ −, от 3 до 40 символов'
        : 'Введите промокод');
      return;
    }

    const btn = $('promoBtn');
    btn.disabled = true;
    const res = await post('/api/bonuses/promo', { code });
    btn.disabled = false;

    if (!res.ok) {
      showPromoError((res.data && res.data.message) ||
        (res.offline ? 'Нет соединения с сервером' : 'Не удалось применить код'));
      return;
    }

    $('promoInput').value = '';
    toast('Промокод применён', (res.data.bonus && res.data.bonus.name) || '', 'ok');
    await loadMyBonuses();
  }

  /* ═════════════════════════════════════════════
     ДЕЙСТВИЯ
     ═════════════════════════════════════════════ */
  registerActions({
    'go-back': () => {
      // history.back() увёл бы на чужой сайт при заходе по прямой ссылке
      if (document.referrer && document.referrer.startsWith(location.origin)) history.back();
      else location.href = '/index.html';
    },
    'goto-terms': () => { location.href = '/pages/terms.html'; },
    'goto-responsible': () => { location.href = '/pages/responsible.html'; },
    'apply-promo': () => applyPromo(),

    'toggle-bonus-terms': node => {
      const body = $('bonusTerms');
      const open = body.classList.toggle('open');
      node.setAttribute('aria-expanded', open ? 'true' : 'false');
      $('termsCaret').textContent = open ? '▴' : '▾';
    },

    'activate-bonus': async node => {
      const res = await post('/api/bonuses/activate', { bonusId: Number(node.dataset.id) });
      if (!res.ok) {
        toast('Не получилось', (res.data && res.data.message) || 'Попробуйте позже', 'error');
        return;
      }
      toast('Бонус активирован', res.data.message || '', 'ok');
      await loadMyBonuses();
    }
  });

  /* ═════════════════════════════════════════════
     СТАРТ
     ═════════════════════════════════════════════ */
  (async () => {
    // Витрина открыта всем: без входа просто не показываем личные бонусы
    user = await Page.loadUser({ redirectIfAnon: false });

    // Enter в поле промокода = нажатие кнопки
    $('promoInput').addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); applyPromo(); }
    });
    $('promoInput').addEventListener('input', () => showPromoError(null));

    await Promise.all([loadMyBonuses(), loadOffers()]);
  })();

})();
