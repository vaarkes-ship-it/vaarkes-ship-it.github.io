/* ══════════════════════════════════════════════════════════════════
   АВТОПРОВЕРКА БЕЗОПАСНОСТИ  (пункт 13)
   ──────────────────────────────────────────────────────────────────
   Статический аудит фронтенда и конфигов. Запуск:
       node scripts/security-check.cjs
   Код возврата 1 при любой критичной находке — годится для CI.
   ══════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = f => {
  const p = path.join(ROOT, f);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
};

const findings = [];
const add = (level, area, msg, hint) => findings.push({ level, area, msg, hint });
const CRIT = 'КРИТИЧНО', WARN = 'ВАЖНО', INFO = 'ЗАМЕТКА';

/* ══════════ 1. HTML: инлайновый код ══════════ */
const html = read('index.html');
if (!html) {
  add(CRIT, 'файлы', 'index.html не найден');
} else {
  const inlineHandlers = html.match(/\son[a-z]+\s*=\s*["']/gi) || [];
  if (inlineHandlers.length) {
    add(CRIT, 'CSP/XSS',
      `Найдено инлайновых обработчиков: ${inlineHandlers.length} (${[...new Set(inlineHandlers.map(s => s.trim()))].join(', ')})`,
      'Они требуют script-src unsafe-inline, что снимает главную защиту от XSS. Замените на data-action + делегирование.');
  }

  const inlineStyles = html.match(/\sstyle\s*=\s*["']/gi) || [];
  if (inlineStyles.length) {
    add(WARN, 'CSP',
      `Найдено инлайновых style-атрибутов: ${inlineStyles.length}`,
      "Требуют style-src 'unsafe-inline'. Вынесите в классы.");
  }

  const inlineScripts = html.match(/<script(?![^>]*\ssrc=)[^>]*>[\s\S]*?<\/script>/gi) || [];
  const nonEmpty = inlineScripts.filter(s => s.replace(/<\/?script[^>]*>/gi, '').trim().length);
  if (nonEmpty.length) {
    add(CRIT, 'CSP', `Найдено инлайновых <script>: ${nonEmpty.length}`,
      'Вынесите код в отдельные .js-файлы.');
  }

  if (/javascript\s*:/i.test(html)) {
    add(CRIT, 'XSS', 'В разметке встречается javascript: URL');
  }

  /* ══════════ 2. CSP ══════════ */
  const cspMatch = html.match(/<meta\s+http-equiv=["']Content-Security-Policy["']\s+content=["']([\s\S]*?)["']\s*>/i);
  if (!cspMatch) {
    add(CRIT, 'CSP', 'Нет meta Content-Security-Policy',
      'Добавьте CSP (и продублируйте HTTP-заголовком).');
  } else {
    const csp = cspMatch[1].replace(/\s+/g, ' ');
    const required = {
      "default-src 'self'": /default-src[^;]*'self'/,
      "object-src 'none'":  /object-src[^;]*'none'/,
      "base-uri 'self'":    /base-uri[^;]*'self'/,
      "form-action 'self'": /form-action[^;]*'self'/,
      "script-src":         /script-src/,
      "upgrade-insecure-requests": /upgrade-insecure-requests/
    };
    for (const [name, re] of Object.entries(required)) {
      if (!re.test(csp)) add(WARN, 'CSP', `В CSP отсутствует ${name}`);
    }
    if (/script-src[^;]*'unsafe-inline'/.test(csp)) {
      add(CRIT, 'CSP', "script-src содержит 'unsafe-inline' — защита от XSS практически отключена");
    }
    if (/script-src[^;]*'unsafe-eval'/.test(csp)) {
      add(CRIT, 'CSP', "script-src содержит 'unsafe-eval'");
    }
    if (/frame-ancestors/.test(csp)) {
      add(INFO, 'CSP', 'frame-ancestors в <meta> игнорируется браузером',
        'Задайте его HTTP-заголовком (deploy/nginx.conf) — там он уже есть.');
    }
  }

  if (!/<meta\s+name=["']referrer["']/i.test(html)) {
    add(WARN, 'приватность', 'Не задана политика Referrer',
      'Добавьте <meta name="referrer" content="strict-origin-when-cross-origin">');
  }

  /* ══════════ 3. Внешние ресурсы ══════════ */
  const externals = [...html.matchAll(/(?:src|href)=["'](https?:\/\/[^"']+)["']/gi)].map(m => m[1]);

  /* Собственный домен площадки. Абсолютные ссылки на него неизбежны:
     og:image, canonical и sitemap по спецификации требуют полного URL,
     относительный там просто не работает. Это не сторонний ресурс,
     и SRI к нему неприменим. */
  const SELF_HOSTS = ['flixgame.com', 'www.flixgame.com'];
  const ALLOWED_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com', ...SELF_HOSTS];

  for (const url of externals) {
    const host = new URL(url).hostname;
    if (!ALLOWED_HOSTS.includes(host)) {
      /* SRI — ровно та мера, которую мы сами и рекомендуем: подменённый
         на CDN файл браузер не выполнит. С ней внешний ресурс — это
         осознанный выбор, а не недосмотр, поэтому уровень ниже.

         Тег ищем строковым срезом, без регулярки: URL содержит слэши
         и точки, и экранировать его в шаблоне — лишний риск. */
      const at = html.indexOf(url);
      const open = at < 0 ? -1 : html.lastIndexOf('<', at);
      const close = at < 0 ? -1 : html.indexOf('>', at);
      const tag = (open >= 0 && close > open) ? html.slice(open, close + 1) : '';
      const hasSri = tag.includes('integrity="sha');

      add(hasSri ? INFO : WARN, 'сторонние ресурсы',
        `Внешний ресурс с ${host}` + (hasSri ? ' (с проверкой integrity)' : ''),
        hasSri ? null : 'Добавьте SRI (integrity) или разместите файл локально.');
    }
    if (url.startsWith('http://')) {
      add(CRIT, 'HTTPS', `Ресурс загружается по http://: ${url}`);
    }
  }

  /* ══════════ 3b. Локальные ресурсы существуют ══════════
     Битая ссылка на шрифт или иконку даёт 404 и молчаливый откат
     на системный шрифт — в браузере это заметно не сразу. */
  const localRefs = [
    ...[...html.matchAll(/(?:src|href)=["'](?!https?:|data:|#|mailto:)([^"']+)["']/gi)]
        .map(m => ({ from: 'index.html', ref: m[1] }))
  ];

  const cssSrc = read('css/style.css');
  if (cssSrc) {
    // Пути в CSS относительны самого CSS (css/), а не корня
    for (const m of cssSrc.matchAll(/url\(['"]?(?!https?:|data:)([^'")]+)['"]?\)/g)) {
      localRefs.push({ from: 'css/style.css', ref: m[1].replace(/^\.\.\//, '') });
    }
  }

  const missing = [];
  for (const { from, ref } of localRefs) {
    const clean = ref.split('?')[0].split('#')[0];
    if (!clean || clean.startsWith('/')) continue;   // абсолютные пути — на совести сервера
    if (!fs.existsSync(path.join(ROOT, clean))) missing.push(`${from} → ${clean}`);
  }
  if (missing.length) {
    add(CRIT, 'целостность', `Ссылки на несуществующие файлы: ${missing.join('; ')}`,
      'Проверьте пути — 404 на шрифт даёт молчаливый откат на системный.');
  }

  /* ══════════ 4. Формы ══════════ */
  if (/<input[^>]+type=["']password["'][^>]*>/i.test(html) &&
      !/autocomplete=/i.test(html)) {
    add(INFO, 'формы', 'У полей пароля стоит указать autocomplete');
  }
}

/* ══════════ 4b. Остальные HTML-страницы ══════════
   index.html разобран выше подробно. Здесь — те же базовые правила
   для каждой добавленной страницы: без них новая страница легко
   приезжает с инлайновым onclick и молча ломает CSP всего проекта. */
function findHtmlFiles(dir, found = []) {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return found;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) findHtmlFiles(rel, found);
    else if (entry.name.endsWith('.html')) found.push(rel);
  }
  return found;
}

for (const file of findHtmlFiles('')) {
  if (file === 'index.html') continue;   // уже проверен выше
  const src = read(file);
  if (!src) continue;

  const handlers = src.match(/\son[a-z]+\s*=\s*["']/gi) || [];
  if (handlers.length) {
    add(CRIT, 'CSP/XSS', `${file}: инлайновых обработчиков — ${handlers.length}`,
      'Замените на data-action + делегирование, иначе странице нужен unsafe-inline.');
  }

  const scripts = (src.match(/<script(?![^>]*\ssrc=)[^>]*>[\s\S]*?<\/script>/gi) || [])
    .filter(s => s.replace(/<\/?script[^>]*>/gi, '').trim().length);
  if (scripts.length) {
    add(CRIT, 'CSP', `${file}: инлайновых <script> — ${scripts.length}`,
      'Вынесите код в отдельный .js.');
  }

  const styles = src.match(/\sstyle\s*=\s*["']/gi) || [];
  if (styles.length) {
    add(WARN, 'CSP', `${file}: инлайновых style-атрибутов — ${styles.length}`);
  }

  if (/javascript\s*:/i.test(src)) {
    add(CRIT, 'XSS', `${file}: встречается javascript: URL`);
  }

  // Внешние ресурсы — то же правило, что и на главной: без SRI это находка
  for (const m of src.matchAll(/(?:src|href)=["'](https?:\/\/[^"']+)["']/gi)) {
    const url = m[1];
    const at = src.indexOf(url);
    const open = at < 0 ? -1 : src.lastIndexOf('<', at);
    const close = at < 0 ? -1 : src.indexOf('>', at);
    const tag = (open >= 0 && close > open) ? src.slice(open, close + 1) : '';
    const hasSri = tag.includes('integrity="sha');

    add(hasSri ? INFO : WARN, 'сторонние ресурсы',
      `${file}: внешний ресурс ${new URL(url).hostname}` +
        (hasSri ? ' (с проверкой integrity)' : ''),
      hasSri ? null : 'Разместите файл локально — CSP проекта разрешает только self.');
  }
}

/* ══════════ 5. JS-исходники ══════════ */
// Все клиентские скрипты проекта, а не только два основных
const jsFiles = ['js/security.js', 'js/app.js', 'js/sw-register.js',
                 'js/offline.js', 'sw.js'].filter(f => read(f) !== null);
for (const file of jsFiles) {
  const src = read(file);
  if (!src) { add(CRIT, 'файлы', `Не найден ${file}`); continue; }

  const DANGEROUS = [
    [/\beval\s*\(/,                      CRIT, 'eval()'],
    [/new\s+Function\s*\(/,              CRIT, 'new Function()'],
    [/\.innerHTML\s*=/,                  WARN, 'присваивание innerHTML'],
    [/\.outerHTML\s*=/,                  WARN, 'присваивание outerHTML'],
    [/insertAdjacentHTML\s*\(/,          WARN, 'insertAdjacentHTML'],
    [/document\.write\s*\(/,             CRIT, 'document.write()'],
    [/setTimeout\s*\(\s*["'`]/,          CRIT, 'setTimeout со строкой'],
    [/setInterval\s*\(\s*["'`]/,         CRIT, 'setInterval со строкой'],
    [/\.style\.cssText\s*=/,             WARN, 'style.cssText'],
    [/localStorage\.setItem\s*\(\s*["'][^"']*(?:token|password|secret)/i, CRIT,
                                         'секрет в localStorage']
  ];
  for (const [re, level, what] of DANGEROUS) {
    if (re.test(src)) {
      const line = src.split('\n').findIndex(l => re.test(l)) + 1;
      add(level, 'опасный API', `${file}:${line} — ${what}`);
    }
  }

  // Math.random для чего-либо, похожего на безопасность
  if (/Math\.random/.test(src)) {
    add(WARN, 'криптография', `${file} использует Math.random`,
      'Для токенов/CAPTCHA нужен crypto.getRandomValues.');
  }

  // Буквальные control-символы ломают регулярки при переносе кода
  const ctl = [...src].filter(c => {
    const n = c.codePointAt(0);
    return (n < 9) || (n > 10 && n < 32) || n === 127;
  }).length;
  if (ctl) {
    add(WARN, 'исходники', `${file} содержит ${ctl} буквальных control-символов`,
      'Замените на явные проверки charCodeAt — escape-последовательности портятся при копировании.');
  }
}

/* ══════════ 6. Согласованность HTML ↔ JS ══════════ */
if (html) {
  const app = read('js/app.js') || '';
  const htmlIds = new Set([...html.matchAll(/\sid=["']([^"']+)["']/g)].map(m => m[1]));
  const usedIds = new Set([...app.matchAll(/\$\(['"]([^'"]+)['"]\)/g)].map(m => m[1]));
  // ID, которые app.js создаёт сам (в модалке) — их нет в статичном HTML
  const RUNTIME_IDS = new Set([
    'regEmail', 'regPhone', 'regPassword', 'regCurrency', 'regSubmit',
    'regBirthdate', 'regBirthdateErr',
    'regEmailErr', 'regPhoneErr', 'regPasswordErr', 'regCurrencyErr',
    'loginId', 'loginPassword', 'loginSubmit', 'loginIdErr', 'loginPasswordErr',
    'captchaQ', 'captchaInput', 'captchaInputErr',
    'pwSeg1', 'pwSeg2', 'pwSeg3', 'pwSeg4', 'pwLabel',
    'rlWarn', 'rlMsg', 'rlTitle', 'hp_website'
  ]);
  const missing = [...usedIds].filter(id => !htmlIds.has(id) && !RUNTIME_IDS.has(id));
  if (missing.length) {
    add(CRIT, 'целостность', `app.js обращается к несуществующим id: ${missing.join(', ')}`);
  }

  /* Каждому data-action должен соответствовать обработчик.
     Обработчики живут не только в app.js: cookie-consent.js и
     страничные скрипты регистрируют свои. Собираем из всех. */
  const htmlActions = new Set([...html.matchAll(/data-action=["']([^"']+)["']/g)].map(m => m[1]));
  const jsActions = new Set();
  for (const file of fs.readdirSync(path.join(ROOT, 'js')).filter(f => f.endsWith('.js'))) {
    const src = read('js/' + file) || '';
    for (const m of src.matchAll(/^\s*'([a-z0-9-]+)':\s/gm)) jsActions.add(m[1]);
  }
  const unhandled = [...htmlActions].filter(a => !jsActions.has(a));
  if (unhandled.length) {
    add(CRIT, 'целостность', `data-action без обработчика: ${unhandled.join(', ')}`);
  }
}

/* ══════════ 7. Серверные конфиги ══════════ */
const nginx = read('deploy/nginx.conf');
if (!nginx) {
  add(WARN, 'деплой', 'Нет deploy/nginx.conf с заголовками безопасности');
} else {
  const HEADERS = {
    'Strict-Transport-Security': CRIT,
    'X-Content-Type-Options': WARN,
    'X-Frame-Options': WARN,
    'Content-Security-Policy': CRIT,
    'Referrer-Policy': WARN,
    'Permissions-Policy': INFO
  };
  for (const [header, level] of Object.entries(HEADERS)) {
    if (!nginx.includes(header)) add(level, 'деплой', `nginx.conf: нет заголовка ${header}`);
  }
  if (!/return\s+301\s+https/.test(nginx)) {
    add(CRIT, 'HTTPS', 'nginx.conf: нет 301-редиректа с http на https');
  }
  if (!/location\s+~[^\n]*\\\.(?:env|git)/.test(nginx)) {
    add(WARN, 'защита файлов', 'nginx.conf: не закрыт доступ к .env / .git');
  }
}

/* ══════════ 8. Утечка секретов ══════════ */
const SECRET_PATTERNS = [
  [/(?:api[_-]?key|apikey)\s*[:=]\s*["'][A-Za-z0-9_\-]{16,}["']/i, 'API-ключ'],
  [/(?:secret|password)\s*[:=]\s*["'][^"'\s]{8,}["']/i, 'пароль/секрет'],
  [/sk_live_[A-Za-z0-9]{10,}/, 'боевой ключ Stripe'],
  [/-----BEGIN\s+(?:RSA\s+)?PRIVATE KEY-----/, 'приватный ключ']
];
const scanForSecrets = (file) => {
  const src = read(file);
  if (!src) return;
  for (const [re, what] of SECRET_PATTERNS) {
    if (re.test(src)) add(CRIT, 'секреты', `${file} содержит ${what}`);
  }
};
['index.html', 'js/app.js', 'js/security.js'].forEach(scanForSecrets);

/* Локальный .env нужен для запуска — сам по себе он не проблема.
   Проблема, если он не закрыт от коммита. Проверяем именно это. */
const envPath = path.join(ROOT, 'server', '.env');
if (fs.existsSync(envPath)) {
  const ignore = read('server/.gitignore') || '';
  // Разбиваем по коду символа: escape-последовательности в исходнике
  // портятся при переносе между инструментами
  const covered = ignore.split(String.fromCharCode(10)).map(l => l.trim())
    .some(l => l === '.env' || l === '*.env' || l === 'server/.env');
  if (!covered) {
    add(CRIT, 'секреты', 'server/.env не закрыт в .gitignore — попадёт в коммит',
      'Добавьте строку .env в server/.gitignore');
  } else {
    add(INFO, 'секреты', 'server/.env существует локально и закрыт в .gitignore');
  }
}

/* ══════════ ОТЧЁТ ══════════ */
const ICON = { [CRIT]: '🔴', [WARN]: '🟡', [INFO]: '🟢' };
const counts = { [CRIT]: 0, [WARN]: 0, [INFO]: 0 };
findings.forEach(f => counts[f.level]++);

console.log('\n' + '═'.repeat(64));
console.log('  АУДИТ БЕЗОПАСНОСТИ FLIXGAME');
console.log('═'.repeat(64));

if (!findings.length) {
  console.log('\n  ✅ Замечаний нет — все проверки пройдены.\n');
} else {
  for (const level of [CRIT, WARN, INFO]) {
    const group = findings.filter(f => f.level === level);
    if (!group.length) continue;
    console.log(`\n${ICON[level]} ${level} (${group.length})`);
    console.log('─'.repeat(64));
    group.forEach((f, i) => {
      console.log(`  ${i + 1}. [${f.area}] ${f.msg}`);
      if (f.hint) console.log(`     → ${f.hint}`);
    });
  }
}

console.log('\n' + '═'.repeat(64));
console.log(`  Итого: 🔴 ${counts[CRIT]}   🟡 ${counts[WARN]}   🟢 ${counts[INFO]}`);
console.log('═'.repeat(64) + '\n');

process.exit(counts[CRIT] > 0 ? 1 : 0);
