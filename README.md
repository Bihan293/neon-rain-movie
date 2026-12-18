# 🎬 NEON RAIN — процедурный 3D мини-фильм на Three.js

Готовый к запуску репозиторий для генерации вертикального (9:16) неонового киберпанк-мини-фильма **NEON RAIN**: ночной город, дождь, летающие машины, голограммы, неоновые вывески и три монтажных плана — улица → облёт сверху → крыша с титульной вывеской.

Вся графика процедурная: геометрия, материалы, текстуры (`CanvasTexture`), дождь, пар и шейдерное зерно с виньеткой. Никаких внешних моделей, картинок, шрифтов или CDN — Three.js устанавливается из npm и отдаётся локальным сервером.

Рендер идёт **покадрово**: Three.js рисует кадр в WebGL2, Playwright снимает его как JPEG и передаёт по pipe прямо в stdin FFmpeg (H.264). В GitHub Actions используется CPU-only раннер с Chromium SwiftShader, поэтому видеокарта не нужна. Тысячи временных PNG на диск не сохраняются.

> ✅ Первый рендер уже выполнен: готовый `movie.mp4` лежит в [Releases](https://github.com/Bihan293/neon-rain-movie/releases/latest).

## Параметры по умолчанию

| Параметр | Значение |
|---|---|
| Разрешение | 1080×1920 (9:16) |
| Длительность | 15 секунд |
| FPS | 30 |
| Кадров | 450 |
| Кодек | H.264 (`libx264`), `yuv420p`, `-preset medium`, `-crf 18`, `+faststart` |
| Результат | `output/movie.mp4` |

## Структура репозитория

```text
.
├── .github/
│   └── workflows/
│       └── render.yml        # GitHub Actions: рендер, artifact, Release, Telegram
├── scripts/
│   ├── render.mjs            # локальный сервер + Playwright + FFmpeg (покадровый рендер)
│   └── serve.mjs             # локальный сервер для предпросмотра
├── src/
│   ├── index.html            # страница с canvas, import map на локальный Three.js
│   └── scene.js              # вся процедурная сцена, CONFIG, renderFrame()
├── .gitignore
├── package.json
├── package-lock.json
└── README.md
```

После локального рендера появляется `output/movie.mp4` (папка `output/` в `.gitignore`).

---

## 1. Быстрый старт на компьютере

Нужны Node.js 20+, npm и FFmpeg. Chromium для Playwright ставится отдельной командой.

```bash
npm ci

# предпросмотр в реальном времени (без ?render=1)
npm run preview
# открыть http://localhost:8080/src/index.html

# один раз установить Chromium и системные зависимости (Linux)
npx playwright install chromium --with-deps

# FFmpeg (Debian/Ubuntu)
sudo apt-get install -y ffmpeg

# полный рендер 1080×1920, 30 fps, 15 секунд → output/movie.mp4
npm run render
```

Быстрая проверка пайплайна (540×960, 15 fps, 3 секунды):

```bash
npm run render:quick
```

Переопределить параметры через переменные окружения:

```bash
WIDTH=720 HEIGHT=1280 FPS=24 DURATION=8 npm run render
```

Если переменные окружения не заданы, `scripts/render.mjs` берёт значения из объекта `CONFIG` в `src/scene.js`. Если заданы — они передаются странице как query-параметры, а скрипт проверяет, что `window.CONFIG` и viewport совпали с ожидаемыми.

Предпросмотр тоже понимает query-параметры:

```text
http://localhost:8080/src/index.html?width=540&height=960&fps=15&duration=6
```

Чтобы открыть предпросмотр с другого устройства в локальной сети:

```bash
HOST=0.0.0.0 npm run preview
```

> На Android/Termux Playwright Chromium не запускается. Для финального рендера используйте GitHub Actions (раздел 3), а Termux — для загрузки кода и скачивания готового MP4.

---

## 2. Репозиторий на GitHub и обновление кода с телефона (Termux)

Проект уже опубликован: **[github.com/Bihan293/neon-rain-movie](https://github.com/Bihan293/neon-rain-movie)** (ветка `main`).

Если нужно обновить код или запушить изменения с телефона:

1. Установите git (и, при желании, GitHub CLI):

   ```bash
   pkg update && pkg install -y git
   ```

2. В Termux перейдите в папку проекта:

   ```bash
   termux-setup-storage   # один раз, если проект лежит в /sdcard/Download
   cd /sdcard/Download/neon-rain-movie   # или ~/neon-rain-movie
   ```

3. Если репозиторий ещё не связан с GitHub (папка `.git` отсутствует или нет `origin`):

   ```bash
   git init -b main
   git config user.name "Ваше Имя"
   git config user.email "you@example.com"
   git add .
   git commit -m "NEON RAIN: initial commit"
   git remote add origin https://github.com/Bihan293/neon-rain-movie.git
   git push -u origin main
   ```

   Если локальная копия уже клонирована из GitHub:

   ```bash
   git clone https://github.com/Bihan293/neon-rain-movie.git
   cd neon-rain-movie
   # ... изменения ...
   git add .
   git commit -m "Update scene"
   git push
   ```

   При запросе пароля введите **Personal Access Token** (классический токен со scope `repo` и `workflow`; либо fine-grained токен с правами Contents: Read and write и Workflows: Read and write). Обычный пароль GitHub для HTTPS не подходит.

   Альтернатива через GitHub CLI:

   ```bash
   pkg install -y gh
   gh auth login
   ```

4. Если не хотите использовать Termux, редактируйте файлы в веб-версии GitHub. Файл `.github/workflows/render.yml` создаётся через **Add file → Create new file**, в поле имени введите путь целиком: `.github/workflows/render.yml`.

---

## 3. Запуск рендера в GitHub Actions

1. Откройте репозиторий → вкладка **Actions**.
2. Слева выберите workflow **Render 3D mini movie** → кнопка **Run workflow**.
3. При необходимости измените inputs:
   - `duration` — длительность в секундах (1–120, по умолчанию `15`);
   - `fps` — кадров в секунду (1–60, по умолчанию `30`);
   - `width` — ширина (240–2160, чётная, по умолчанию `1080`);
   - `height` — высота (480–3840, чётная, по умолчанию `1920`).
4. Нажмите **Run workflow** и дождитесь окончания. На публичном CPU-раннере полный запуск занимает около 4–8 минут (из них сам рендер 450 кадров — примерно 3 минуты); в логе каждые 10% печатается прогресс.

Что делает workflow:

- ставит Node.js 20, FFmpeg и Chromium с системными зависимостями (`npx playwright install chromium --with-deps`);
- выполняет `npm ci` и `node scripts/render.mjs` с окружением `WIDTH`, `HEIGHT`, `FPS`, `DURATION` из inputs;
- проверяет результат через `ffprobe`;
- загружает artifact `neon-rain-<номер запуска>` (хранится 14 дней);
- создаёт GitHub Release с тегом **`render-YYYYMMDD-HHMM`** (UTC; если тег уже занят, добавляется `-<номер запуска>`) и прикрепляет `movie.mp4`;
- если настроены секреты `TG_BOT_TOKEN` и `TG_CHAT_ID`, отправляет видео в Telegram.

Где забрать результат:

- **Releases** репозитория (последний релиз помечен как Latest);
- ссылка на скачивание в Summary каждого запуска Actions;
- artifact во вкладке запуска (только 14 дней).

Прямые ссылки:

```text
# всегда последний релиз
https://github.com/Bihan293/neon-rain-movie/releases/latest/download/movie.mp4

# конкретный релиз
https://github.com/Bihan293/neon-rain-movie/releases/download/render-YYYYMMDD-HHMM/movie.mp4
```

Если создание Release падает с ошибкой доступа, включите в репозитории **Settings → Actions → General → Workflow permissions → Read and write permissions** (в workflow уже указано `permissions: contents: write`).

---

## 4. Скачать готовое видео на Android одной строкой (Termux)

Один раз выдайте Termux доступ к памяти:

```bash
termux-setup-storage
```

После каждого рендера скачивайте последний релиз в `/sdcard/Download/`:

```bash
curl -L --fail -o /sdcard/Download/movie.mp4 https://github.com/Bihan293/neon-rain-movie/releases/latest/download/movie.mp4
```

Ссылка уже указывает на репозиторий `Bihan293/neon-rain-movie` (если вы сделали форк — замените `Bihan293/neon-rain-movie` на свой). После скачивания файл можно открыть в галерее или файловом менеджере (либо командой `termux-open /sdcard/Download/movie.mp4`). Без Termux просто откройте ссылку на релиз в браузере телефона или в приложении GitHub → Releases.

---

## 5. Telegram-доставка (опционально)

Нужно 3 шага.

**Шаг 1. Создать бота.** Напишите [@BotFather](https://t.me/BotFather) команду `/newbot`, придумайте имя и username. Он выдаст токен вида `123456789:AA...`.

**Шаг 2. Узнать `chat_id`.**

- Для личного чата: напишите своему боту `/start`, затем откройте в браузере
  `https://api.telegram.org/bot<ТОКЕН>/getUpdates` и найдите `"chat":{"id":...}` — это положительное число.
- Для группы: добавьте бота в группу, отправьте любое сообщение (если бот не видит сообщения — в BotFather выполните `/setprivacy` → выберите бота → `Disable`, либо сделайте бота администратором), затем откройте тот же `getUpdates`. `chat_id` группы начинается с минуса, например `-1001234567890`.

**Шаг 3. Добавить секреты.** В репозитории: **Settings → Secrets and variables → Actions → New repository secret**:

| Имя секрета | Значение |
|---|---|
| `TG_BOT_TOKEN` | токен от BotFather |
| `TG_CHAT_ID` | ваш chat_id (личный или группы) |

После этого каждый запуск workflow будет отправлять в чат:

- `sendVideo` — видео с `supports_streaming=true`, шириной, высотой и длительностью;
- `sendDocument` — тот же `movie.mp4` файлом (без сжатия Telegram).

Если секреты не заданы, шаг доставки просто пропускается. У стандартного Telegram Bot API лимит на отправку файла — **50 МБ**; дефолтный ролик 1080×1920 × 15 c должен помещаться с большим запасом. Если увеличить длительность/разрешение и файл станет больше 50 МБ, Telegram-шаг завершится ошибкой — уменьшите параметры или используйте локальный Bot API сервер.

---

## 6. Настройка `CONFIG` и параметров

Все настройки сцены собраны в одном объекте в начале `src/scene.js`:

```js
const CONFIG = Object.freeze({
  width: even(readNumber('width', 1080, 240, 2160, true)),
  height: even(readNumber('height', 1920, 480, 3840, true)),
  fps: readNumber('fps', 30, 1, 60, true),
  durationSec: readNumber('duration', 15, 1, 120, false),
  title: 'NEON RAIN',
});
```

| Поле | По умолчанию | Диапазон | Query-параметр | Env в `render.mjs` |
|---|---|---|---|---|
| `width` | `1080` | 240–2160, чётное | `width` | `WIDTH` |
| `height` | `1920` | 480–3840, чётное | `height` | `HEIGHT` |
| `fps` | `30` | 1–60 | `fps` | `FPS` |
| `durationSec` | `15` | 1–120 | `duration` | `DURATION` |
| `title` | `'NEON RAIN'` | строка (лучше 2 слова) | — | — |

Как это работает:

- `window.CONFIG` — замороженный объект с итоговыми значениями; его видит `render.mjs`.
- В режиме предпросмотра и рендера query-параметры переопределяют значения по умолчанию из `CONFIG` (с ограничением диапазонов).
- `scripts/render.mjs` передаёт в URL только те параметры, для которых заданы переменные окружения `WIDTH`, `HEIGHT`, `FPS`, `DURATION`. Если переменные не заданы — используются значения из `CONFIG`.
- В GitHub Actions значения приходят из inputs workflow (`duration`, `fps`, `width`, `height`) и передаются как env. Чтобы изменить дефолты для CI, поправьте значения `default` в `.github/workflows/render.yml` (и при желании `CONFIG` в `src/scene.js`, чтобы они совпадали).
- Длительность и FPS влияют на тайминг трёх планов: каждый занимает треть ролика (`cut1 = duration / 3`, `cut2 = 2 * duration / 3`). Субтитр появляется в третьем плане, затемнение — в последнюю секунду.

Что ещё легко поменять в `src/scene.js`:

- `title` — текст титульной вывески (поддерживаются 1–2 слова, размер шрифта подбирается автоматически);
- `signData` в `createSigns()` — тексты и цвета неоновых вывесок;
- `updateCamera(t)` — позиции, FOV, крен и тайминги трёх планов;
- `configs` в `createCars()` — орбиты и скорости летающих машин;
- `makeSkyTexture()`, `makeWindowTexture()`, `makeRoadTexture()` — палитры и процедурные текстуры.

---

## 7. Как устроен рендер

### Страница (`src/index.html`, `src/scene.js`)

- `index.html` подключает `scene.js` как ES-модуль и содержит import map:

  ```html
  <script type="importmap">
    {
      "imports": {
        "three": "../node_modules/three/build/three.module.js"
      }
    }
  </script>
  ```

  Поэтому Three.js берётся из локального `node_modules`, без CDN. Страницу нужно открывать по HTTP (через `serve.mjs` или `render.mjs`), а не через `file://`.

- `scene.js` создаёт `WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, ... })` и рисует сцену в canvas с буфером ровно `CONFIG.width × CONFIG.height` (`devicePixelRatio = 1`).
- Детерминизм: генератор случайных чисел `mulberry32(0x51a7c0de)` с фиксированным seed используется только при построении сцены; каждый кадр зависит только от времени `t = frameIndex / fps`. Нет привязки к `Date.now()` или `requestAnimationFrame` в покадровом режиме.
- `window.renderFrame(frameIndex)` обновляет камеру, дождь, вывески, машины, пар, голограммы, затемнение и рисует основной проход + полноэкранный шейдер виньетки/зерна. При потере WebGL-контекста выбрасывается ошибка — скрипт не запишет чёрные кадры.
- Без `?render=1` страница работает как предпросмотр: canvas вписывается в окно, анимация крутится в цикле через `requestAnimationFrame`.
- С `?render=1` предпросмотр отключается, показывается только canvas, а кадры рисуются по вызову `window.renderFrame(i)`.

### Рендерер (`scripts/render.mjs`)

1. Поднимает локальный HTTP-сервер на `127.0.0.1` (с отдачей файлов репозитория и `node_modules`).
2. Запускает Playwright Chromium в headless-режиме с флагами:

   ```text
   --use-gl=angle
   --use-angle=swiftshader
   --enable-webgl
   --enable-unsafe-swiftshader
   --ignore-gpu-blocklist
   --no-sandbox
   ```

   (плюс `--disable-dev-shm-usage`, `--disable-gpu-sandbox`, `--hide-scrollbars`, `--mute-audio`, `--force-color-profile=srgb` и отключение фонового троттлинга).

3. Создаёт контекст с `viewport = CONFIG.width × CONFIG.height` и `deviceScaleFactor: 1`.
4. Открывает `src/index.html?render=1&...`, ждёт `window.__SCENE_READY__ === true`, проверяет `window.CONFIG`, `window.renderFrame`, размеры canvas, viewport и DPR, выводит версию WebGL и рендерер. При ошибке инициализации или WebGL показывает понятную ошибку и завершается с ненулевым кодом.
5. Запускает FFmpeg:

   ```text
   -f image2pipe -c:v mjpeg -framerate <fps> -i pipe:0
   -an -c:v libx264 -pix_fmt yuv420p -color_range tv
   -preset medium -crf 18 -movflags +faststart -r <fps> output/movie.mp4
   ```

6. Для каждого кадра: `page.evaluate(i => window.renderFrame(i))` → JPEG-скриншот canvas (качество 95) → проверка JPEG и размеров → запись в stdin FFmpeg. Каждые 10% выводится прогресс.
7. После последнего кадра закрывает stdin, ждёт завершения FFmpeg, проверяет размер файла. При любой ошибке удаляет недописанный `output/movie.mp4` и завершается с ошибкой.

Переменная `FFMPEG_PATH` позволяет указать нестандартный путь к FFmpeg.

---

## 8. Частые проблемы

| Симптом | Решение |
|---|---|
| `The Three.js scene did not become ready` / `WebGL/Three.js initialization failed` | Убедитесь, что запущен `npm ci`, установлен Chromium (`npx playwright install chromium --with-deps`) и страница открыта по HTTP, а не `file://`. В логе будет `GL info` и текст ошибки из браузера. |
| Чёрный экран или чёрные кадры | Скрипт специально прерывает рендер при потере WebGL-контекста или ошибке кадра. Проверьте, что в `render.mjs` остались флаги `--use-gl=angle`, `--use-angle=swiftshader`, `--enable-unsafe-swiftshader`, `--enable-webgl`, `--ignore-gpu-blocklist`. |
| `Cannot start "ffmpeg"` | Установите FFmpeg (`sudo apt-get install -y ffmpeg`) или задайте `FFMPEG_PATH=/путь/к/ffmpeg`. |
| `npm ci` падает | В репозитории должен быть `package-lock.json` (он уже в проекте); не удаляйте его. |
| Workflow не создаёт Release (403) | Включите **Settings → Actions → General → Workflow permissions → Read and write permissions**. |
| `git push` отклонён или workflow-файл не появляется на GitHub | Токену не хватает прав: классическому нужен scope `workflow` (и `repo`), fine-grained — Workflows: Read and write. |
| Telegram не получает видео | Проверьте имена секретов `TG_BOT_TOKEN` и `TG_CHAT_ID`, что бот запущен (`/start`), для группы — отрицательный `chat_id` и отключённый privacy mode. Смотрите шаг «Deliver to Telegram» в логе. |
| Ошибка Telegram `file is too big` | Файл больше 50 МБ (лимит Bot API). Уменьшите `duration`/разрешение или используйте локальный Bot API сервер. |
| Предпросмотр открывается, но пустой | Открывайте именно `http://localhost:8080/src/index.html` (корень `/` перенаправляет туда). Проверьте, что `npm run preview` запущен из папки проекта. |
| Кириллица или символы на вывесках выглядят иначе | Текстуры вывесок рисуются системными шрифтами (`Arial Black`/`Arial`/fallback). На Linux-раннере Actions используется один и тот же образ, поэтому в CI результат стабилен; локально шрифт может немного отличаться. |

---

## 9. Кратко о сюжете

1. **0–5 с — улица.** Камера медленно поднимается над мокрой дорогой с разметкой, отражениями и дождём; впереди — здание с титульной вывеской `NEON RAIN`, по бокам — небоскрёбы со светящимися окнами, неоновые вывески (`RAMEN`, `CYBER`, `HOTEL`, `24H`, `OPEN`, `DATA`, `BAR`, `NIGHT`, `TAXI`, `SUSHI`, `VOID`), фонари, гирлянды и пар из вентиляционных шахт.
2. **5–10 с — облёт.** Камера по широкой дуге облетает город сверху: видны крыши, летающие машины с шлейфами, голограммы, дождь и падающая звезда.
3. **10–15 с — крыша.** Крупный план вывески `NEON RAIN` на фоне ночного неба и дождя; в нижней части появляется подпись `A PROCEDURAL THREE.JS FILM`, в конце — плавное затемнение.

Приятного рендера! 🌧️🌆
