# Запуск FLIXGAME в проде через pm2

`node src/server.js` не подходит для боевого сервера: процесс упал —
сайт лёг, сервер перезагрузился — сайт не поднялся. pm2 решает и то, и другое.

## Установка

```bash
npm install -g pm2
pm2 --version
```

Если глобальная установка запрещена политикой хостинга, `npm run start:prod`
всё равно сработает — он вызывает pm2 через `npx`, который скачает пакет
во временный кэш. Для постоянной работы лучше поставить глобально.

## Запуск

```bash
cd server
npm ci --omit=dev          # ci вместо install: ставит ровно то, что в lock-файле
npm run start:prod         # = npx pm2 start src/server.js --name flixgame
```

Перед первым запуском убедитесь, что заполнен `.env` — без `SESSION_SECRET`
и `CSRF_SECRET` сервер намеренно падает на старте:

```bash
npm run gen-secrets        # печатает готовые значения
cp .env.example .env       # вставить их туда
```

## Автозапуск после перезагрузки сервера

Одного `pm2 start` мало — список процессов надо сохранить:

```bash
pm2 save                   # запомнить текущий список
pm2 startup                # печатает команду для systemd — выполнить её от root
```

Без `pm2 save` после перезагрузки список окажется пустым.

## Повседневные команды

```bash
pm2 status                 # что запущено
pm2 logs flixgame          # живой лог
pm2 logs flixgame --lines 200
pm2 restart flixgame       # перезапуск
pm2 reload flixgame        # перезапуск без обрыва соединений
pm2 stop flixgame
pm2 delete flixgame        # убрать из списка
pm2 monit                  # CPU и память
```

## Обновление кода

```bash
git pull                   # или как код попадает на сервер
npm ci --omit=dev
pm2 reload flixgame        # reload, а не restart: без падения запросов
```

## Ограничение памяти

Перезапуск при утечке — страховка, а не решение:

```bash
npx pm2 start src/server.js --name flixgame --max-memory-restart 500M
```

## Кластер: осторожно

`pm2 start -i max` поднимет процесс на каждом ядре, но **в текущем состоянии
проекта так делать нельзя**:

- rate limiting хранит счётчики в `Map()` внутри процесса — каждый инстанс
  начнёт считать свой лимит, и фактический порог умножится на число процессов;
- сессии лежат в SQLite-файле, а он рассчитан на одну машину.

Кластер имеет смысл только после переноса счётчиков и сессий в Redis.
До тех пор — один инстанс.

## Логи

pm2 пишет свои логи в `~/.pm2/logs/`, приложение — свои в `server/logs/`.
Ротацию первых включает плагин, вторых — `logrotate` (см. `logrotate.conf`):

```bash
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 14
```
