# Мандарин MAX

Тактильное ASMR мини-приложение для мессенджера **MAX** (и веб-демо):

> *Потискать и сорвать веточку → Снять кожуру спиралью с брызгами масла → Ощипать белые ниточки альбедо до 100% глянца → Раскрыть Золотую дольку → Угостить дольками друзей и пшикнуть корочкой в MAX.*

## Быстрый старт

```bash
npm install
npm run dev
```

Сборка для продакшена (GitHub Pages `/manda/`, локальное превью или MAX Mini App):

```bash
npm run build
npm run preview
```

## Переменные окружения (опционально)

- `VITE_API_BASE` — базовый URL бэкенда (например, `https://api.example.com`). Если не задан, клиент автоматически работает в детерминированном **LocalDemoApi** режиме поверх `DeviceStorage` / `localStorage`.
- `VITE_BOT_USERNAME` — имя бота в MAX для формирования диплинков `https://max.ru/<bot>?startapp=...` (по умолчанию `mandarin_max_bot`).

## Маршруты `startapp`

Разрешены только символы `[A-Za-z0-9]`:
- `m26` (или без параметра) — основной сценарий чистки мандарина (`IDLE_STEM`);
- `d<code8>` — входящая долька от друга (`INBOUND_SLICE`);
- `p<code8>` — входящий пранк пшиком корочки (`INBOUND_PRANK`).

## Бэкенд и деплой

- Zero-PII бэкенд расположен в директории [`server/`](./server/README.md).
- Автодеплой статики на GitHub Pages настроен в [`.github/workflows/pages.yml`](./.github/workflows/pages.yml).
