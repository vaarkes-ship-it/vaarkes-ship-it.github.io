/* ══════════════════════════════════════════════════════════════════
   ОТПЕЧАТОК УСТРОЙСТВА  (БЛОК 1)
   ──────────────────────────────────────────────────────────────────
   Собирает признаки браузера и сводит их в один SHA-256.

   ⚠️  ЧЕСТНО О ТОМ, ЧТО ЭТО ТАКОЕ:
   • Отпечаток вычисляется НА КЛИЕНТЕ и приходит на сервер обычным
     полем запроса. Подменить его — одна строка в консоли. Против
     мотивированного нарушителя он не работает вовсе.
   • Годится, чтобы заметить обычного игрока, который завёл третий
     аккаунт ради приветственного бонуса. Не годится как основание
     для автоматической блокировки.
   • Это трекинг: по GDPR он требует правового основания. Для
     противодействия мошенничеству таким основанием обычно служит
     законный интерес оператора, но упомянуть его в политике
     конфиденциальности обязательно.

   Внешних библиотек нет намеренно: FingerprintJS и аналоги тянут
   сотни килобайт и отправляют данные на свои серверы.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const Fingerprint = (() => {

  /* Кэш на время жизни страницы: сбор занимает десятки миллисекунд
     (особенно аудио), а результат в пределах сессии не меняется. */
  let cached = null;
  let pending = null;

  /* ── Canvas ────────────────────────────────────────────────────
     Одна и та же команда рисования даёт слегка разные пиксели на
     разных связках GPU, драйвера и сглаживания шрифтов. */
  function canvasSignature() {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 240;
      canvas.height = 60;
      const ctx = canvas.getContext('2d');
      if (!ctx) return 'canvas:none';

      ctx.textBaseline = 'top';
      ctx.font = '14px "Arial"';
      ctx.fillStyle = '#f60';
      ctx.fillRect(0, 0, 100, 20);
      ctx.fillStyle = '#069';
      ctx.fillText('FLIXGAME 0123456789', 2, 2);
      ctx.fillStyle = 'rgba(102,204,0,0.7)';
      ctx.fillText('FLIXGAME 0123456789', 4, 14);

      // Кривая добавляет различий в сглаживании
      ctx.globalCompositeOperation = 'multiply';
      ctx.beginPath();
      ctx.arc(50, 40, 18, 0, Math.PI * 2, true);
      ctx.closePath();
      ctx.fill();

      return 'canvas:' + canvas.toDataURL().slice(-96);
    } catch (err) {
      return 'canvas:error';
    }
  }

  /* ── WebGL ─────────────────────────────────────────────────────
     Вендор и модель видеокарты. Расширение WEBGL_debug_renderer_info
     в части браузеров отключено — тогда берём общие GL-параметры. */
  function webglSignature() {
    try {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (!gl) return 'webgl:none';

      const parts = [];
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      if (debug) {
        parts.push(String(gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) || ''));
        parts.push(String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) || ''));
      } else {
        parts.push(String(gl.getParameter(gl.VENDOR) || ''));
        parts.push(String(gl.getParameter(gl.RENDERER) || ''));
      }
      parts.push(String(gl.getParameter(gl.MAX_TEXTURE_SIZE) || ''));
      parts.push(String(gl.getParameter(gl.MAX_VERTEX_ATTRIBS) || ''));

      return 'webgl:' + parts.join('|');
    } catch (err) {
      return 'webgl:error';
    }
  }

  /* ── Аудио ─────────────────────────────────────────────────────
     Обработка одного и того же сигнала различается на уровне
     реализации звукового стека. Считаем офлайн — звук не играет. */
  function audioSignature() {
    return new Promise(resolve => {
      try {
        const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        if (!Ctx) return resolve('audio:none');

        const ctx = new Ctx(1, 5000, 44100);
        const oscillator = ctx.createOscillator();
        oscillator.type = 'triangle';
        oscillator.frequency.value = 10000;

        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -50;
        compressor.knee.value = 40;
        compressor.ratio.value = 12;
        compressor.attack.value = 0;
        compressor.release.value = 0.25;

        oscillator.connect(compressor);
        compressor.connect(ctx.destination);
        oscillator.start(0);

        /* Страховка по времени: на части устройств рендер не
           завершается, и без неё промис повиснет навсегда. */
        const timer = setTimeout(() => resolve('audio:timeout'), 1200);

        ctx.oncomplete = event => {
          clearTimeout(timer);
          try {
            const data = event.renderedBuffer.getChannelData(0);
            let sum = 0;
            for (let i = 4500; i < 5000; i++) sum += Math.abs(data[i]);
            resolve('audio:' + sum.toFixed(6));
          } catch (err) {
            resolve('audio:error');
          }
        };
        ctx.startRendering();
      } catch (err) {
        resolve('audio:error');
      }
    });
  }

  /* ── Системные признаки ────────────────────────────────────────
     По отдельности не уникальны, но вместе заметно сужают круг. */
  function systemSignature() {
    const nav = window.navigator || {};
    const scr = window.screen || {};

    let timezone = '';
    try {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch (err) { timezone = 'tz:error'; }

    return [
      'cores:' + (nav.hardwareConcurrency || '?'),
      // deviceMemory есть не везде — в Firefox и Safari его нет
      'mem:' + (nav.deviceMemory || '?'),
      'screen:' + (scr.width || 0) + 'x' + (scr.height || 0) + 'x' + (scr.colorDepth || 0),
      'avail:' + (scr.availWidth || 0) + 'x' + (scr.availHeight || 0),
      'lang:' + (nav.language || '?'),
      'langs:' + ((nav.languages || []).join(',') || '?'),
      'platform:' + (nav.platform || '?'),
      'tz:' + timezone,
      'tzoffset:' + new Date().getTimezoneOffset(),
      'touch:' + (nav.maxTouchPoints || 0),
      'dpr:' + (window.devicePixelRatio || 1)
    ].join(';');
  }

  /* ── SHA-256 ───────────────────────────────────────────────────
     crypto.subtle доступен только в защищённом контексте (https
     или localhost). На http:// вернём пустую строку, а не мусор:
     лучше отсутствие отпечатка, чем недостоверный. */
  async function sha256(text) {
    if (!window.crypto || !window.crypto.subtle) return '';
    const bytes = new TextEncoder().encode(text);
    const digest = await window.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  }

  /**
   * Возвращает хеш отпечатка устройства.
   * @returns {Promise<string>} 64 символа hex или '' если собрать не удалось
   */
  async function getFingerprint() {
    if (cached !== null) return cached;
    // Параллельные вызовы должны получить один и тот же расчёт
    if (pending) return pending;

    pending = (async () => {
      try {
        const audio = await audioSignature();
        const raw = [
          canvasSignature(),
          webglSignature(),
          audio,
          systemSignature()
        ].join('###');

        cached = await sha256(raw);
        return cached;
      } catch (err) {
        cached = '';
        return cached;
      } finally {
        pending = null;
      }
    })();

    return pending;
  }

  /** Составляющие отпечатка — для отладки. Хеш они не раскрывают. */
  async function describe() {
    return {
      canvas: canvasSignature().slice(0, 40),
      webgl: webglSignature().slice(0, 60),
      audio: await audioSignature(),
      system: systemSignature()
    };
  }

  return { getFingerprint, describe };
})();

if (typeof window !== 'undefined') window.Fingerprint = Fingerprint;
if (typeof module !== 'undefined' && module.exports) module.exports = Fingerprint;
