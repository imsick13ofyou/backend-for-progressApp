# Progress backend

Учебный backend на Express и PostgreSQL: регистрация по email и паролю, пользовательские сессии и сохранение JSON-прогресса. Подготовлен к бесплатному запуску на Render. Node.js 24.

## Развёртывание на Render Free

В корне есть `render.yaml`, который описывает **два бесплатных ресурса** в одном регионе: Web Service и Render Postgres 18. Платный диск и платные тарифы не используются. Автодеплой после коммитов выключен; сам деплой из этой рабочей сессии не запускался.

1. Доставьте изменения в Git-репозиторий, подключённый к Render.
2. В Render выберите **New → Blueprint**, подключите репозиторий и выберите этот `render.yaml`.
3. Укажите `CORS_ORIGINS`: origin вашего фронтенда, например `https://your-app.example`, без `/` в конце. Несколько адресов разделяются запятыми. Для проверки с локального фронтенда можно добавить `http://localhost:5173`. Это публичный адрес, не секрет.
4. Убедитесь в форме создания, что и у сервиса, и у БД выбран **Free**, затем запустите создание Blueprint.
5. После запуска откройте `https://<имя-сервиса>.onrender.com/ready`: ожидается `{"status":"ready"}`. Подключите этот backend URL на фронтенде и проверьте регистрацию, вход и сохранение прогресса.

Render подставит приватный `DATABASE_URL` автоматически. Приложение слушает `0.0.0.0` и `PORT` платформы; TLS обеспечивает Render. Таблицы создаются при старте приложения транзакционной миграцией. Healthcheck настроен на `/ready`. Сессии и данные переживают обновление Web Service, потому что находятся в PostgreSQL.

**Ограничения бесплатного Render:** Web Service засыпает после 15 минут бездействия, первый запрос после сна может занять около минуты. Бесплатная PostgreSQL истекает через **30 дней**; заранее сохраните данные и выберите дальнейшее хранилище. Перезапуск Web Service не продлевает срок БД. [Условия Render Free](https://render.com/docs/free).

Если на аккаунте уже есть бесплатная PostgreSQL, Render не создаст вторую: используйте существующую и задайте её Internal Database URL сервису вручную. Не публикуйте connection string в Git или frontend env.

При ручном создании ресурсов вместо Blueprint:

| Настройка Web Service | Значение |
| --- | --- |
| Runtime | Node |
| Instance / Plan | Free |
| Build Command | `npm ci --include=dev && npm run build && npm prune --omit=dev` |
| Start Command | `npm start` |
| Health Check Path | `/ready` |
| Auto-Deploy | Off |
| `NODE_ENV` | `production` |
| `DATABASE_URL` | Internal Database URL бесплатной PostgreSQL в том же регионе |
| `CORS_ORIGINS` | Точный origin фронтенда |
| `SESSION_TTL_HOURS` | `168` (7 дней) |
| `TRUST_PROXY` | `1`, для одного ближайшего managed ingress hop Render |

`PORT` вручную не задавайте: используйте значение Render. Для первоначального запуска PostgreSQL выберите Free и версию 18. Blueprint запрещает внешние подключения к БД через `ipAllowList: []`, сохраняя внутренний доступ сервиса. [Справочник Blueprint](https://render.com/docs/blueprint-spec).

## CORS для production-фронтенда

Backend: `https://backend-for-progressapp.onrender.com`.
Разрешаемый frontend origin: `https://start-app-hv6h-git-with-backend-tests-projects-48c1af28.vercel.app`.

Существующий middleware уже читает список точных origins из `CORS_ORIGINS`, разделённый запятыми. Для подключения фронтенда достаточно изменить окружение сервиса Render; менять middleware не требуется.

В настройках окружения backend-сервиса найдите `CORS_ORIGINS` и **добавьте к существующему значению через запятую**, сохранив все текущие записи:

```text
https://start-app-hv6h-git-with-backend-tests-projects-48c1af28.vercel.app
```

Если сейчас разрешены только два локальных origin, итоговое значение будет таким:

```dotenv
CORS_ORIGINS=http://localhost:5173,http://localhost:3000,https://start-app-hv6h-git-with-backend-tests-projects-48c1af28.vercel.app
```

Если в Render есть другие origins, оставьте их тоже. Не добавляйте завершающий `/`, wildcard `*` или маску для `vercel.app`. Изменение `.env.example` не меняет окружение Render; `render.yaml` оставляет `CORS_ORIGINS` с `sync: false`, чтобы список задавался в окружении сервиса. Новое значение применяется при следующем запуске процесса; сохранение окружения с перезапуском/деплоем выполняйте отдельно в рамках разрешённого изменения сервиса.

После применения окружения проверьте развёрнутый API (в PowerShell используйте `curl.exe` вместо `curl`):

```sh
curl -i -X OPTIONS 'https://backend-for-progressapp.onrender.com/api/auth/login' -H 'Origin: https://start-app-hv6h-git-with-backend-tests-projects-48c1af28.vercel.app' -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: Authorization,Content-Type'
curl -i -X OPTIONS 'https://backend-for-progressapp.onrender.com/api/progress' -H 'Origin: https://start-app-hv6h-git-with-backend-tests-projects-48c1af28.vercel.app' -H 'Access-Control-Request-Method: PUT' -H 'Access-Control-Request-Headers: Authorization,Content-Type'
curl -i 'https://backend-for-progressapp.onrender.com/api/auth/me' -H 'Origin: https://start-app-hv6h-git-with-backend-tests-projects-48c1af28.vercel.app'
curl -i 'https://backend-for-progressapp.onrender.com/api/progress' -H 'Origin: https://other-app.vercel.app'
```

У разрешённого origin OPTIONS должен вернуть `204`, `Access-Control-Allow-Origin` с точным frontend origin, методы `GET,POST,PUT,DELETE` и заголовки `Content-Type,Authorization`. Ответ `/api/auth/me` без токена должен вернуть `401` с тем же `Access-Control-Allow-Origin`. У постороннего origin этот заголовок должен отсутствовать; сам HTTP-ответ может по-прежнему иметь статус `401`, поскольку CORS ограничивает доступ браузера к ответу и не заменяет авторизацию. Проверяйте также обычные успешные ответы с действующей сессией. Один только статус `204` у preflight не подтверждает корректность CORS.

## Регистрация и вход

Подходит любой корректный email, включая Gmail. Это обычная регистрация с собственным паролем для приложения. Подтверждение адреса, отправка писем, восстановление пароля и OAuth «Войти через Google» не реализованы в этом учебном варианте. Пароль от Google передавать приложению не нужно.

Пароль должен содержать от 8 до 128 символов. Email обрезается по краям и приводится к нижнему регистру; повторный адрес получает `409`. Пароли хешируются с солью через scrypt (`N=32768, r=8, p=3`), в БД хранится только хеш токена сессии. Параметры scrypt выбраны из [рекомендаций OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt). Регистрация и вход ограничены суммарно 20 попытками за 15 минут на IP. Лимит хранится в памяти одного экземпляра и сбрасывается при перезапуске.

| Метод | Путь | Результат |
| --- | --- | --- |
| `POST` | `/api/auth/register` | `{email, password}` → `201`, `{user, token, expiresAt}` |
| `POST` | `/api/auth/login` | `{email, password}` → `200`, `{user, token, expiresAt}` |
| `GET` | `/api/auth/me` | Текущий пользователь `{user}` |
| `POST` | `/api/auth/logout` | Отзыв текущей сессии, `204` |

Для защищённых запросов передавайте `Authorization: Bearer <token>`. Cookie и общий API-ключ не используются. Выход отзывает только текущую сессию; остальные входы сохраняются. Истёкшая/неизвестная сессия получает `401`.

Пример подключения фронтенда:

```js
const API = 'https://your-backend.onrender.com';

const response = await fetch(`${API}/api/auth/register`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email, password }),
});
const session = await response.json();
if (!response.ok) throw new Error(session.message);

// Храните пользовательский токен в состоянии приложения и передавайте запросам.
const saved = await fetch(`${API}/api/progress`, {
  method: 'PUT',
  headers: {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${session.token}`,
  },
  body: JSON.stringify({ step: 1, answers: [] }),
});
if (!saved.ok) throw new Error('Не удалось сохранить прогресс');
```

Для входа существующего пользователя замените `/register` на `/login`. Формы фронтенда находятся вне этого backend-репозитория и здесь не изменялись.

## Прогресс

Все маршруты прогресса требуют пользовательской сессии, в том числе в разработке.

| Метод | Путь | Результат |
| --- | --- | --- |
| `GET` | `/api/progress` | Свой JSON snapshot или `404` |
| `PUT` | `/api/progress` | Сохранение JSON-объекта/массива, `200` |
| `DELETE` | `/api/progress` | Удаление своего прогресса, `204` |
| `GET` | `/health` | `200`, процесс работает, без авторизации |
| `GET` | `/ready` | `200`, PostgreSQL отвечает; иначе `503`, без авторизации |

Старые пути `/api/progress/:userId` также работают, если `userId` совпадает с `user.id` из регистрации/входа. Чужой ID возвращает `403`. При новых интеграциях используйте путь без ID: сервер берёт владельца из сессии. Максимальный JSON прогресса — 5 MiB, auth JSON — 8 KiB. Ошибки возвращаются в JSON без stack trace клиенту; ответы не кешируются.

## Локальный запуск

Нужны Node.js 24 и PostgreSQL 18. При наличии Docker можно поднять весь стек:

```sh
docker compose up --build --wait --wait-timeout 180
```

Backend: `http://localhost:3001`, PostgreSQL: `localhost:5432`. Compose предназначен для локальной разработки: использует известный пароль `progress`, публикует порты только на loopback и хранит PostgreSQL в именованном томе. Не используйте эти реквизиты в облаке. `docker compose down` сохраняет том; `docker compose down --volumes` удаляет локальные данные. В PostgreSQL 18 том подключён к `/var/lib/postgresql`.

Для запуска Node с горячей перезагрузкой:

1. `docker compose up -d --wait db` (или запустите свою PostgreSQL).
2. Скопируйте `.env.example` в `.env`, при необходимости измените `DATABASE_URL` и порт.
3. Выполните:

   ```sh
   npm ci
   node --env-file=.env --import tsx --watch src/index.ts
   ```

`npm run dev` тоже работает, если переменные уже установлены в окружении. Для production-сборки: `npm run build`, затем `node --env-file=.env dist/index.js`. В PowerShell при блокировке `npm.ps1` используйте `npm.cmd`.

## Проверки

Тестам нужна отдельная PostgreSQL, указанная в `TEST_DATABASE_URL`. Каждый тест создаёт изолированную схему и удаляет её после выполнения. Пользователь тестовой БД должен иметь право создавать схемы. Не используйте production URL.

Например, для локальной Compose-БД:

```sh
docker compose exec db createdb -U progress progress_test
```

PowerShell:

```powershell
$env:TEST_DATABASE_URL = 'postgresql://progress:progress@localhost:5432/progress_test'
npm.cmd run typecheck
npm.cmd test
npm.cmd audit --omit=dev --audit-level=high
```

В Bash задайте URL как `export TEST_DATABASE_URL=...`. `npm run db:view` показывает размеры и даты записей прогресса; он читает `DATABASE_URL` из окружения.

CI запускает PostgreSQL 18, typecheck, интеграционные тесты и аудит зависимостей. Дополнительно собирает Docker-образ и проверяет регистрацию, сохранность сессии/прогресса при пересоздании контейнера и выход. Он ничего не публикует и не разворачивает на Render. Docker на машине подготовки отсутствует; локально выполнены проверки на настоящей временной PostgreSQL 18, а контейнерная проверка ожидает запуска CI.

## Данные и резервные копии

Локальная SQLite больше не используется. Если у вас сохранился старый `onboarding.db`, сохраните его отдельно: он не импортируется автоматически. Старые произвольные `userId` необходимо явно сопоставить зарегистрированным пользователям; API не позволяет присвоить себе чужой старый ID.

Перед истечением бесплатной Render-БД выгрузите её стандартным `pg_dump` (клиент PostgreSQL 18 или новее). Для локального подключения возьмите External Database URL из Render и временно разрешите только свой IP в настройках сетевого доступа БД.

Установите `PGDATABASE` в окружении равным этому URL и выполните:

```sh
pg_dump --format=custom --file=progress.dump
```

Для восстановления в новую **пустую** PostgreSQL установите `PGDATABASE` равным URL целевой БД и выполните:

```sh
pg_restore --no-owner --no-acl --dbname="$PGDATABASE" progress.dump
```

В PowerShell используйте `--dbname="$env:PGDATABASE"`. На время восстановления остановите backend. Затем замените `DATABASE_URL`, запустите backend и проверьте вход и прогресс. Храните dump и URL в защищённом месте; автоматические backup/restore в облаке из этой сессии не выполнялись.
