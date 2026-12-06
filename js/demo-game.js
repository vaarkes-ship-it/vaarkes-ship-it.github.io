/* ══════════════════════════════════════════════════════════════════
   ДЕМО-РЕЖИМ ИГР  (БЛОК 6)
   ──────────────────────────────────────────────────────────────────
   ⚠️  Это симулятор на клиенте, а не игра на деньги. Результат
   вращения считает браузер, фишки виртуальные, ничего не уходит на
   сервер и ничего не начисляется. Настоящая игра требует провайдера
   с сертифицированным ГСЧ на стороне сервера — здесь его нет.

   Отсюда следует правило, которое нельзя нарушать при доработке:
   isReal НЕ должен превращать этот симулятор в игру на реальные
   деньги. Он только меняет надписи и показывает настоящий баланс;
   ставки на реальные средства пойдут через /api/bets, когда появится
   движок.

   Разметка собирается DOM-билдером: на странице действует CSP без
   unsafe-inline, и innerHTML тут неприменим.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

(() => {

  /* ── Правила симулятора ─────────────────────────────────────────
     Символы и выплаты подобраны так, чтобы отдача была заметно ниже
     ста процентов: демо, из которого невозможно проиграть, создаёт
     ложное представление о настоящей игре. */
  const SYMBOLS = ['🍒', '🍋', '🍊', '🍇', '💎', '7️⃣', '⭐'];
  const PAYOUT_THREE = 5;      // три одинаковых
  const PAYOUT_TWO = 1.5;      // два одинаковых
  const SPIN_MS = 1500;
  const DEMO_START_BALANCE = 1000000;   // 10 000 демо-рублей в копейках
  const BET_STEPS = [5000, 10000, 50000];

  let overlay = null;
  let state = null;

  /* ── DOM-билдер ── */
  function el(tag, opts, children) {
    const node = document.createElement(tag);
    const o = opts || {};
    if (o.class) node.className = o.class;
    if (o.text !== undefined) node.textContent = String(o.text);
    if (o.attrs) {
      for (const [k, v] of Object.entries(o.attrs)) {
        if (v === null || v === undefined || v === false) continue;
        node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    if (o.data) for (const [k, v] of Object.entries(o.data)) node.dataset[k] = v;
    if (o.on) for (const [ev, fn] of Object.entries(o.on)) node.addEventListener(ev, fn);
    for (const child of (children || [])) if (child) node.appendChild(child);
    return node;
  }

  const money = minor => (minor / 100).toLocaleString('ru-RU', {
    minimumFractionDigits: 0, maximumFractionDigits: 2
  }) + ' ₽';

  /* Криптографический источник, а не Math.random: даже в демо
     предсказуемая последовательность — плохая привычка, которая
     переезжает в боевой код вместе с файлом. */
  function randomSymbol() {
    const buf = new Uint32Array(1);
    (window.crypto || window.msCrypto).getRandomValues(buf);
    return SYMBOLS[buf[0] % SYMBOLS.length];
  }

  /**
   * Итог вращения по трём символам.
   * @returns {{multiplier:number, kind:string}}
   */
  function evaluate(reels) {
    const [a, b, c] = reels;
    if (a === b && b === c) return { multiplier: PAYOUT_THREE, kind: 'three' };
    if (a === b || b === c || a === c) return { multiplier: PAYOUT_TWO, kind: 'two' };
    return { multiplier: 0, kind: 'none' };
  }

  /* ── Разметка ── */
  function buildOverlay(name, isReal, balance) {
    const reels = SYMBOLS.slice(0, 3).map((symbol, index) =>
      el('div', { class: 'dg-reel', attrs: { id: 'dgReel' + index, 'aria-hidden': 'true' } }, [
        el('div', { class: 'dg-symbol', text: symbol })
      ])
    );

    const betButtons = BET_STEPS.map(value =>
      el('button', {
        class: 'dg-bet' + (value === state.bet ? ' active' : ''),
        text: money(value),
        data: { action: 'dg-bet', value: String(value) },
        attrs: { type: 'button' }
      })
    );
    betButtons.push(el('button', {
      class: 'dg-bet', text: 'MAX',
      data: { action: 'dg-bet', value: 'max' }, attrs: { type: 'button' }
    }));

    return el('div', {
      class: 'dg-overlay',
      attrs: { id: 'dgOverlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': name }
    }, [
      el('div', { class: 'dg-frame' }, [

        el('div', { class: 'dg-head' }, [
          el('div', { class: 'dg-title' }, [
            el('span', { class: 'dg-game-name', text: name }),
            el('span', {
              class: 'dg-mode' + (isReal ? ' real' : ''),
              text: isReal ? 'реальный счёт' : 'демо'
            })
          ]),
          el('button', {
            class: 'dg-close', text: '✕',
            data: { action: 'dg-close' },
            attrs: { type: 'button', 'aria-label': 'Закрыть игру' }
          })
        ]),

        el('div', { class: 'dg-balance-row' }, [
          el('div', { class: 'dg-balance' }, [
            el('span', { class: 'dg-balance-label',
              text: isReal ? 'Баланс' : 'Демо-баланс' }),
            el('span', { class: 'dg-balance-value',
              text: money(balance), attrs: { id: 'dgBalance' } })
          ]),
          el('div', { class: 'dg-last', attrs: { id: 'dgLast' } })
        ]),

        el('div', { class: 'dg-reels', attrs: { id: 'dgReels' } }, reels),

        el('div', { class: 'dg-result', attrs: { id: 'dgResult', role: 'status',
                                                 'aria-live': 'polite' } }),

        el('div', { class: 'dg-bets', attrs: { id: 'dgBets' } }, betButtons),

        el('button', {
          class: 'dg-spin', text: 'ВРАЩАТЬ',
          data: { action: 'dg-spin' },
          attrs: { type: 'button', id: 'dgSpin' }
        }),

        el('div', { class: 'dg-foot' }, [
          isReal
            ? el('p', { class: 'dg-note',
                text: 'Это тренировочный режим: результат считает браузер, ' +
                      'баланс счёта не меняется.' })
            : el('button', {
                class: 'dg-real', text: 'Играть на реальные',
                data: { action: 'dg-real' }, attrs: { type: 'button' }
              }),
          el('p', { class: 'dg-note',
            text: 'Демо-режим. Фишки виртуальные, выигрыш нельзя вывести. ' +
                  'Игра на деньги — только 18+' })
        ])
      ])
    ]);
  }

  /* ── Обновление экрана ── */
  function setBalance(value) {
    state.balance = value;
    const node = document.getElementById('dgBalance');
    if (node) node.textContent = money(value);
  }

  function setBet(raw) {
    if (state.spinning) return;
    const value = raw === 'max'
      ? Math.max(BET_STEPS[0], Math.min(state.balance, BET_STEPS[BET_STEPS.length - 1] * 4))
      : Number(raw);

    state.bet = Math.max(BET_STEPS[0], value);

    for (const btn of document.querySelectorAll('[data-action="dg-bet"]')) {
      const own = btn.dataset.value === 'max'
        ? !BET_STEPS.includes(state.bet)
        : Number(btn.dataset.value) === state.bet;
      btn.classList.toggle('active', own);
    }
    showResult('Ставка: ' + money(state.bet), '');
  }

  function showResult(text, kind) {
    const node = document.getElementById('dgResult');
    if (!node) return;
    node.textContent = text;
    node.className = 'dg-result' + (kind ? ' ' + kind : '');
  }

  /* ── Вращение ── */
  function spin() {
    if (!state || state.spinning) return;

    if (state.balance < state.bet) {
      showResult('Недостаточно фишек — уменьшите ставку', 'lose');
      return;
    }

    state.spinning = true;
    setBalance(state.balance - state.bet);

    const spinBtn = document.getElementById('dgSpin');
    if (spinBtn) { spinBtn.disabled = true; spinBtn.textContent = 'КРУТИМ…'; }
    showResult('', '');

    const reels = [0, 1, 2].map(i => document.getElementById('dgReel' + i));
    for (const reel of reels) if (reel) reel.classList.add('spinning');

    /* Символы мелькают на глазах, но итог фиксируется только в конце:
       иначе быстрый глаз (и отладчик) увидят результат заранее. */
    const ticker = setInterval(() => {
      for (const reel of reels) {
        if (reel && reel.firstChild) reel.firstChild.textContent = randomSymbol();
      }
    }, 80);

    /* Барабаны останавливаются по очереди — так пауза перед третьим
       читается как часть игры, а не как подвисание. */
    const final = [randomSymbol(), randomSymbol(), randomSymbol()];

    setTimeout(() => {
      clearInterval(ticker);
      final.forEach((symbol, i) => {
        setTimeout(() => {
          const reel = reels[i];
          if (!reel) return;
          reel.classList.remove('spinning');
          if (reel.firstChild) reel.firstChild.textContent = symbol;
          if (i === final.length - 1) finishSpin(final);
        }, i * 180);
      });
    }, SPIN_MS);
  }

  function finishSpin(reels) {
    const outcome = evaluate(reels);
    const win = Math.round(state.bet * outcome.multiplier);

    if (win > 0) {
      setBalance(state.balance + win);
      showResult(
        outcome.kind === 'three'
          ? 'Три в ряд! Выигрыш ' + money(win)
          : 'Пара! Выигрыш ' + money(win),
        'win'
      );
      const frame = document.querySelector('.dg-frame');
      if (frame) {
        frame.classList.add('win-flash');
        setTimeout(() => frame.classList.remove('win-flash'), 700);
      }
    } else {
      showResult('Не повезло. Ещё раз?', 'lose');
    }

    const last = document.getElementById('dgLast');
    if (last) last.textContent = win > 0 ? '+' + money(win) : '−' + money(state.bet);

    state.spinning = false;
    const spinBtn = document.getElementById('dgSpin');
    if (spinBtn) { spinBtn.disabled = false; spinBtn.textContent = 'ВРАЩАТЬ'; }

    if (state.balance < BET_STEPS[0]) {
      showResult('Демо-фишки кончились. Обновите страницу, чтобы начать заново', 'lose');
    }
  }

  /* ── Жизненный цикл ── */
  function close() {
    if (!overlay) return;
    document.removeEventListener('keydown', onKeydown);
    overlay.remove();
    overlay = null;
    state = null;
    document.body.style.overflow = '';
  }

  function onKeydown(event) {
    if (event.key === 'Escape') close();
  }

  function onClick(event) {
    const target = event.target.closest('[data-action]');
    if (!target || !overlay || !overlay.contains(target)) return;

    const action = target.dataset.action;
    if (action === 'dg-close') { event.preventDefault(); close(); }
    else if (action === 'dg-spin') { event.preventDefault(); spin(); }
    else if (action === 'dg-bet') { event.preventDefault(); setBet(target.dataset.value); }
    else if (action === 'dg-real') {
      event.preventDefault();
      close();
      /* Модалка регистрации живёт в app.js. Прямой ссылки на неё
         нет намеренно: демо не должно зависеть от загрузки app.js. */
      if (window.FlixGame && typeof window.FlixGame.openRegister === 'function') {
        window.FlixGame.openRegister();
      } else {
        location.href = '/index.html#register';
      }
    }
  }

  /**
   * Открывает демо-игру поверх страницы.
   * @param {string} name название игры для заголовка
   * @param {boolean} isReal игрок авторизован — показываем его баланс
   * @param {number} realBalance баланс в копейках, если isReal
   */
  function openDemoGame(name, isReal, realBalance) {
    close();

    const balance = isReal && Number.isFinite(realBalance)
      ? realBalance
      : DEMO_START_BALANCE;

    state = { balance, bet: BET_STEPS[1], spinning: false, isReal: Boolean(isReal) };

    overlay = buildOverlay(String(name || 'Слот'), Boolean(isReal), balance);
    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKeydown);

    const spinBtn = document.getElementById('dgSpin');
    if (spinBtn) spinBtn.focus();

    showResult('Ставка: ' + money(state.bet), '');
    if (window.Security && window.Security.log) {
      window.Security.log('demo.open', { game: String(name || ''), real: Boolean(isReal) });
    }
  }

  document.addEventListener('click', onClick);

  window.DemoGame = { open: openDemoGame, close, SYMBOLS, evaluate };
})();
