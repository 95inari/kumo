/**
 * 通知（このブラウザ・端末）。
 *   - プッシュ: 本番のビルドの service worker（src/client/sw.js）でプッシュを受け、閉じていても端末の通知を出す
 *   - 開いている間: WorkspaceHub の notice を受けて、裏にあれば端末の通知、ほかの画面ならトーストを出す
 * どちらも、オンにしたブラウザの、オンにした人だけ（localStorage の kumo.notify にその人の id）。送る側は src/worker/notify.ts。
 * 共用のパソコンでほかの人がログインしたら、前の人のプッシュの登録をやめる（前の人の通知を出さない）。
 */
import { api } from "./api";
import { t } from "./i18n";
import { playNoticeSound } from "./sound";
import { toast } from "../components/ui";
import { appBase, appPath, routePath } from "./workspace";

const ON_KEY = `kumo.notify${appBase}`;
/** ログインしている人（refreshNotifications で決まる） */
let owner: string | null = null;

export interface NotifySettings {
  preview: boolean;
  quietStart: number | null;
  quietEnd: number | null;
}

export interface Notice {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export const NotifyApi = {
  get: () => api<{ vapidPublicKey: string; settings: NotifySettings; devices: number }>("/api/notify"),
  saveSettings: (s: NotifySettings) => api("/api/notify/settings", { method: "PUT", json: s }),
  subscribe: (sub: PushSubscriptionJSON) => api("/api/notify/subscriptions", { method: "POST", json: { endpoint: sub.endpoint, keys: sub.keys } }),
  unsubscribe: (endpoint: string) => api("/api/notify/subscriptions", { method: "DELETE", json: { endpoint } }),
  test: () => api<{ ok: true; devices: number }>("/api/notify/test", { method: "POST" }),
};

export const notifySupported = () => typeof window !== "undefined" && "Notification" in window;
export const notifyOn = () => !!owner && localStorage.getItem(ON_KEY) === owner && notifySupported() && Notification.permission === "granted";

/** service worker（本番のビルドだけ。開発中は無いので、開いている間の通知だけになる） */
async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const reg = await navigator.serviceWorker.getRegistration(appPath("/"));
  return reg && new URL(reg.scope).pathname === appPath("/") ? reg : null;
}

function keyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const b = atob(b64url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64url.length + 3) % 4));
  const out = new Uint8Array(new ArrayBuffer(b.length));
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

/** このブラウザで通知をオンにする。push = 閉じていても届く / tab = 開いている間だけ / denied = 許可されなかった */
export async function enableNotifications(vapidPublicKey: string): Promise<"push" | "tab" | "denied"> {
  if (!notifySupported() || !owner) return "denied";
  if ((await Notification.requestPermission()) !== "granted") return "denied";
  localStorage.setItem(ON_KEY, owner);
  return (await registerPush(vapidPublicKey)) ? "push" : "tab";
}

export async function disableNotifications(): Promise<void> {
  localStorage.removeItem(ON_KEY);
  const sub = await (await registration())?.pushManager.getSubscription();
  if (!sub) return;
  await NotifyApi.unsubscribe(sub.endpoint).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

/** プッシュを登録する（鍵が変わっていたら登録し直す）。ログインし直したあとも、起動したときにこのログインへ結びつけ直す */
async function registerPush(vapidPublicKey: string): Promise<boolean> {
  const reg = await registration();
  if (!reg) return false;
  const key = keyBytes(vapidPublicKey);
  let sub = await reg.pushManager.getSubscription();
  const current = sub?.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
  if (sub && current && (current.length !== key.length || current.some((b, i) => b !== key[i]))) {
    await sub.unsubscribe().catch(() => {});
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await NotifyApi.subscribe(sub.toJSON());
  return true;
}

/**
 * 起動したとき: この人がオンにしたブラウザなら、プッシュの登録をこのログインに結びつけ直す。
 * ほかの人がオンにしたブラウザなら、その登録をやめる（届かなくなった登録は、サーバーが次に送ったときに消える）
 */
export async function refreshNotifications(userId: string): Promise<void> {
  owner = userId;
  const stored = localStorage.getItem(ON_KEY);
  if (stored && stored !== userId) {
    localStorage.removeItem(ON_KEY);
    const sub = await (await registration())?.pushManager.getSubscription();
    await sub?.unsubscribe().catch(() => {});
    return;
  }
  if (!notifyOn()) return;
  try {
    const { vapidPublicKey } = await NotifyApi.get();
    await registerPush(vapidPublicKey);
  } catch (e) {
    console.warn("notify refresh", e);
  }
}

/**
 * 開いている画面に届いた通知。
 * 画面が前にあれば、その会話を見ていない（チャット以外の画面にいる）ときだけトースト。裏にあれば端末の通知
 * （プッシュも届いていれば、同じ tag なので 1 つにまとまる）
 * 音: 画面が前にあれば、選んだ通知音（その会話を見ているときは鳴らさない）。裏にあるときは、端末の通知を受け取らないブラウザだけ
 * （受け取るブラウザでは端末の通知の音が鳴るので、重ねない。画面が前にあるときのプッシュは、service worker が音なしで出す）
 */
export function handleNotice(n: Notice, navigate: (url: string) => void): void {
  const target = new URL(n.url, location.origin);
  const viewing = !document.hidden && location.pathname === target.pathname;
  if (!viewing && (!document.hidden || !notifyOn())) void playNoticeSound();
  if (!document.hidden) {
    if (location.pathname !== target.pathname && !routePath(location.pathname).startsWith("/chat")) {
      toast(`${n.title} — ${n.body}`, "info", { actions: [{ label: t("開く"), onClick: () => navigate(routePath(target.pathname) + target.search) }] });
    }
    return;
  }
  if (!notifyOn()) return;
  void (async () => {
    const reg = await registration();
    if (reg) {
      await reg.showNotification(n.title, { body: n.body, tag: n.tag, data: { url: n.url }, icon: "/icons/icon-192.png" });
      return;
    }
    const note = new Notification(n.title, { body: n.body, tag: n.tag, icon: "/favicon.svg" });
    note.onclick = () => {
      window.focus();
      navigate(routePath(target.pathname) + target.search);
      note.close();
    };
  })();
}

/** 端末の通知を押したとき（service worker から「この画面へ」と届く） */
export function listenNotificationClicks(navigate: (url: string) => void): () => void {
  if (!("serviceWorker" in navigator)) return () => {};
  const onMessage = (e: MessageEvent) => {
    const d = e.data as { type?: string; url?: string } | null;
    if (d?.type === "kumo:navigate" && typeof d.url === "string" && d.url.startsWith("/")) navigate(routePath(d.url));
  };
  navigator.serviceWorker.addEventListener("message", onMessage);
  return () => navigator.serviceWorker.removeEventListener("message", onMessage);
}
