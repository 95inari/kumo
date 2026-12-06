/**
 * PWA（ホーム画面・デスクトップにアプリとして追加して使う）のための準備。
 * - 本番のビルドでは service worker（src/client/sw.js。vite.config.ts が /sw.js として書き出す）を登録する
 * - スマホの上の帯やアプリのウィンドウの色（theme-color）を、画面のテーマ（ライト・ダーク）に合わせる
 * - 追加のしかたの案内（components/InstallGuide.tsx）のために、この端末で追加できるか・追加したかを覚えておく
 */
import { appPath } from "./workspace";

const THEME_COLOR = { light: "#ffffff", dark: "#191919" }; // styles.css の --bg

/** Chrome・Edge が「この画面はインストールできる」ときにくれるイベント（ボタン 1 つで追加の画面を出せる） */
type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
let installPrompt: InstallPromptEvent | null = null;
let installedNow = false;
const installListeners = new Set<() => void>();
const emitInstall = () => installListeners.forEach((fn) => fn());

export function setupPwa() {
  syncThemeColor();
  // ここで受け取っておくと、あとで案内の「インストール」ボタンから追加の画面を出せる（ブラウザ自身の案内はそのまま出る）
  window.addEventListener("beforeinstallprompt", (e) => {
    installPrompt = e as InstallPromptEvent;
    emitInstall();
  });
  window.addEventListener("appinstalled", () => {
    installPrompt = null;
    installedNow = true;
    emitInstall();
  });
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  const register = () => void navigator.serviceWorker.register("/sw.js", { scope: appPath("/") }).catch((e) => console.warn("service worker", e));
  // 最初の読み込みが終わってから（画面のファイルの読み込みと取り合わないように）
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}

/** <html> の dark クラス（index.html と lib/app.tsx が付け外しする）に合わせて theme-color を変える */
function syncThemeColor() {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) return;
  const root = document.documentElement;
  const apply = () => (meta.content = root.classList.contains("dark") ? THEME_COLOR.dark : THEME_COLOR.light);
  apply();
  new MutationObserver(apply).observe(root, { attributes: true, attributeFilter: ["class"] });
}

/** ホーム画面・デスクトップに追加した Kumo として開いているか */
export const isStandalone = () =>
  matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/**
 * 追加の状態。standalone = いまアプリとして開いている / installed = このブラウザで追加したところ /
 * prompt = ボタン 1 つで追加できる（Chrome・Edge）/ manual = 手順を見て追加する
 */
export type InstallState = "standalone" | "installed" | "prompt" | "manual";
export const installState = (): InstallState =>
  isStandalone() ? "standalone" : installedNow ? "installed" : installPrompt ? "prompt" : "manual";
export function onInstallChange(fn: () => void): () => void {
  installListeners.add(fn);
  return () => void installListeners.delete(fn);
}

/** ブラウザの「インストール」の画面を出す。追加したら true */
export async function promptInstall(): Promise<boolean> {
  const e = installPrompt;
  if (!e) return false;
  installPrompt = null; // 1 回しか使えない
  emitInstall();
  await e.prompt();
  return (await e.userChoice).outcome === "accepted";
}

/** 案内で最初に開く端末の種類（iPad は Mac と同じ名乗りをするので、タッチできるかで見分ける） */
export type DeviceKind = "ios" | "android" | "desktop";
export function deviceKind(): DeviceKind {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  if (/Android/.test(ua)) return "android";
  return "desktop";
}
