/**
 * PWA（ホーム画面・デスクトップにアプリとして追加して使う）のための準備。
 * - 本番のビルドでは service worker（src/client/sw.js。vite.config.ts が /sw.js として書き出す）を登録する
 * - スマホの上の帯やアプリのウィンドウの色（theme-color）を、画面のテーマ（ライト・ダーク）に合わせる
 */
const THEME_COLOR = { light: "#ffffff", dark: "#191919" }; // styles.css の --bg

export function setupPwa() {
  syncThemeColor();
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  const register = () => void navigator.serviceWorker.register("/sw.js").catch((e) => console.warn("service worker", e));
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
