# Aftertaste (TypeScript)

Стек: Vite + React 18 + TypeScript + PWA + Cloudflare Workers.

```bash
npm install
npm run typecheck
npm run build
npx wrangler deploy
```

В `media_items` хранится только строковая ссылка `cover_url` (`https://...`), без загрузки картинок в базу.
