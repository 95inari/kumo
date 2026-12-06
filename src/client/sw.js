/**
 * Kumo の service worker（ホーム画面・デスクトップにアプリとして追加して使う PWA 用）。
 * ビルド時に vite.config.ts の serviceWorker() が VERSION を埋めて /sw.js として書き出す。
 * 登録は src/client/lib/pwa.ts（本番のビルドだけ）。
 *
 * - 画面の移動（HTML）はいつもネットから取る（デプロイした新しい画面がすぐ出る）。つながらないときだけ /offline.html を出す
 * - /assets/（ファイル名に中身のハッシュ入り）とボードのフォントは、一度取ったら端末のキャッシュから返す（起動を速くする）
 * - API・ログイン・WebSocket・ファイルなど Worker が返すものには触らない
 * - 通知（Web Push）を受けて端末の通知を出し、押したらその会話を開く
 */
const VERSION = "__KUMO_SW_VERSION__";
const PAGES_CACHE = `kumo-pages-${VERSION}`;
const ASSETS_CACHE = `kumo-assets-${VERSION}`;
const OFFLINE_URL = "/offline.html";
// Worker が返すパス（wrangler.jsonc の run_worker_first と同じ）。ログインの戻り先などを二重に送らないよう、画面の移動でも触らない
const WORKER_PATHS = /^\/(api|auth|parties|files|mcp|oauth|\.well-known)(\/|$)/;
const WORKSPACE_PATH = /^\/w\/[a-z0-9]{17}(?=\/|$)/;
const scopeWorkspace = new URL(self.registration.scope).pathname.match(WORKSPACE_PATH)?.[0] ?? "";
const inWorkspace = (url) => url.origin === self.location.origin && (url.pathname.match(WORKSPACE_PATH)?.[0] ?? "") === scopeWorkspace;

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
  if (url.origin !== self.location.origin || WORKER_PATHS.test(url.pathname.replace(WORKSPACE_PATH, ""))) return;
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

// ---- 通知（Web Push。送る側は Worker の src/worker/notify.ts） ----
// 中身は端末の鍵で暗号化されて届き、ブラウザが復号してから渡される
self.addEventListener("push", (event) => {
  let n = {};
  try {
    n = event.data ? event.data.json() : {};
  } catch {
    n = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    (async () => {
      // Kumo の画面が前に出ているときは、画面のほうが選んだ通知音を鳴らすので、端末の通知は音を出さない（src/client/lib/sound.ts）
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const visible = windows.some((w) => w.visibilityState === "visible" && inWorkspace(new URL(w.url)));
      await self.registration.showNotification(n.title || "Kumo", {
        body: n.body || "",
        // 同じ会話の通知は置き換える（開いている画面が出した通知とも重ならない）
        tag: n.tag || "kumo",
        data: { url: typeof n.url === "string" && n.url.startsWith("/") ? n.url : scopeWorkspace + "/chat" },
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        silent: visible,
      });
    })(),
  );
});

// 通知を押したら、開いている Kumo をその会話へ（無ければ新しく開く）。同じサイトの中の URL だけ
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || scopeWorkspace + "/chat", self.location.origin);
  if (!inWorkspace(url)) return;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const win = windows.find((w) => inWorkspace(new URL(w.url)));
      if (win) {
        await win.focus();
        win.postMessage({ type: "kumo:navigate", url: url.pathname + url.search });
        return;
      }
      await self.clients.openWindow(url.href);
    })(),
  );
});
