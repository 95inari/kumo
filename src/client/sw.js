/**
 * Kumo の service worker（ホーム画面・デスクトップにアプリとして追加して使う PWA 用）。
 * ビルド時に vite.config.ts の serviceWorker() が VERSION を埋めて /sw.js として書き出す。
 * 登録は src/client/lib/pwa.ts（本番のビルドだけ）。
 *
 * - 画面の移動（HTML）はいつもネットから取る（デプロイした新しい画面がすぐ出る）。つながらないときだけ /offline.html を出す
 * - /assets/（ファイル名に中身のハッシュ入り）とボードのフォントは、一度取ったら端末のキャッシュから返す（起動を速くする）
 * - API・ログイン・WebSocket・ファイルなど Worker が返すものには触らない
 */
const VERSION = "__KUMO_SW_VERSION__";
const PAGES_CACHE = `kumo-pages-${VERSION}`;
const ASSETS_CACHE = `kumo-assets-${VERSION}`;
const OFFLINE_URL = "/offline.html";
// Worker が返すパス（wrangler.jsonc の run_worker_first と同じ）。ログインの戻り先などを二重に送らないよう、画面の移動でも触らない
const WORKER_PATHS = /^\/(api|auth|parties|files|mcp|oauth|\.well-known)(\/|$)/;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const res = await fetch(OFFLINE_URL, { cache: "reload" });
      if (!res.ok) throw new Error(`offline page: ${res.status}`);
      // 配信側で /offline へリダイレクトされても使えるよう、中身だけで作り直してしまう（リダイレクトを経た応答は画面の移動に返せない）
      const page = new Response(await res.blob(), { headers: { "content-type": "text/html; charset=utf-8" } });
      await (await caches.open(PAGES_CACHE)).put(OFFLINE_URL, page);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // 前の版のキャッシュ（古いデプロイの /assets/ など）を消す
      for (const key of await caches.keys()) {
        if (key.startsWith("kumo-") && key !== PAGES_CACHE && key !== ASSETS_CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || WORKER_PATHS.test(url.pathname)) return;
  if (req.mode === "navigate") {
    event.respondWith(fetch(req).catch(offlinePage));
  } else if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/excalidraw/fonts/")) {
    event.respondWith(cacheFirst(event, req));
  }
});

async function offlinePage() {
  return (await caches.match(OFFLINE_URL, { cacheName: PAGES_CACHE })) ?? Response.error();
}

async function cacheFirst(event, req) {
  const cache = await caches.open(ASSETS_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  // 見つからないときの代わりのページ（HTML）やエラーはキャッシュしない
  if (res.ok && !(res.headers.get("content-type") ?? "").includes("text/html")) {
    event.waitUntil(cache.put(req, res.clone()));
  }
  return res;
}
