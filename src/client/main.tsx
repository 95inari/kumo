import "./styles.css";
import { loadLocale } from "./lib/i18n";
import { setupPwa } from "./lib/pwa";

setupPwa();

// 画面の言語の訳を読み込んでから画面を組み立てる（モジュールを読み込んだ時点で訳す文言があるため）
void loadLocale().finally(() => import("./boot"));
