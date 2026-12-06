/* ══════════════════════════════════════════════════════════════════
   РАЗБОР USER-AGENT  (ЗАДАЧА 1)
   ──────────────────────────────────────────────────────────────────
   ⚠️  User-Agent присылает клиент, и подделать его — одна строка.
   Эти данные годятся, чтобы игрок узнал свой вход в списке устройств
   («это был я с телефона»), и как подсказка при разборе спора.
   Доказательством они не являются и не должны влиять на доступ.

   Отдельный модуль, а не регулярки по месту: порядок проверок здесь
   принципиален, и держать его в одном месте безопаснее.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const MAX_UA_LENGTH = 400;

/* Порядок важен: Edge представляется и как Chrome, и как Safari,
   Chrome — как Safari. Идём от самого специфичного к общему. */
const BROWSERS = [
  { name: 'Edge',    test: ua => /\bEdg[A-Z]?\//.test(ua) },
  { name: 'Opera',   test: ua => /\bOPR\/|\bOpera\//.test(ua) },
  { name: 'Yandex',  test: ua => /\bYaBrowser\//.test(ua) },
  { name: 'Firefox', test: ua => /\bFirefox\/|\bFxiOS\//.test(ua) },
  { name: 'Chrome',  test: ua => /\bChrome\/|\bCriOS\/|\bChromium\//.test(ua) },
  // Safari проверяем последним: строка Safari есть почти у всех
  { name: 'Safari',  test: ua => /\bSafari\//.test(ua) && !/\bChrome\//.test(ua) }
];

const SYSTEMS = [
  // iOS до macOS: iPad/iPhone содержат "like Mac OS X"
  { name: 'iOS',     test: ua => /\biPhone|\biPad|\biPod/.test(ua) },
  { name: 'Android', test: ua => /\bAndroid\b/.test(ua) },
  { name: 'Windows', test: ua => /\bWindows NT\b|\bWin64\b/.test(ua) },
  { name: 'macOS',   test: ua => /\bMac OS X\b|\bMacintosh\b/.test(ua) },
  { name: 'Linux',   test: ua => /\bLinux\b|\bX11\b/.test(ua) }
];

/**
 * @param {string} raw — заголовок User-Agent
 * @returns {{device:'mobile'|'tablet'|'desktop', browser:string, os:string, ua:string}}
 */
function parseUserAgent(raw) {
  const ua = typeof raw === 'string' ? raw.slice(0, MAX_UA_LENGTH) : '';

  if (!ua) {
    return { device: 'desktop', browser: 'Other', os: 'Other', ua: '' };
  }

  /* Планшет определяем ДО телефона: Android-планшеты содержат
     "Android", но не содержат "Mobile" — на этом и ловим. */
  let device = 'desktop';
  if (/\biPad\b/.test(ua) || (/\bAndroid\b/.test(ua) && !/\bMobile\b/.test(ua))) {
    device = 'tablet';
  } else if (/\bMobi|\biPhone|\biPod|\bAndroid\b|\bWindows Phone\b/.test(ua)) {
    device = 'mobile';
  }

  const browser = (BROWSERS.find(b => b.test(ua)) || { name: 'Other' }).name;
  const os = (SYSTEMS.find(s => s.test(ua)) || { name: 'Other' }).name;

  return { device, browser, os, ua };
}

/** Короткая подпись для интерфейса: «Chrome · Windows». */
function describe(info) {
  if (!info) return 'Неизвестное устройство';
  const parts = [];
  if (info.browser && info.browser !== 'Other') parts.push(info.browser);
  if (info.os && info.os !== 'Other') parts.push(info.os);
  return parts.length ? parts.join(' · ') : 'Неизвестное устройство';
}

module.exports = { parseUserAgent, describe, MAX_UA_LENGTH };
