import { Check } from "lucide-react";
import { Api } from "../lib/api";
import { LOCALES, locale, setLocale, t, type Locale } from "../lib/i18n";
import { Modal } from "./ui";

/** いまの言語の名前（その言語で） */
export const currentLanguageName = LOCALES.find((l) => l.code === locale)?.name ?? locale;

/** 言語を選ぶダイアログ（ログイン中。選んだ言語はアカウントにも保存して、ほかの端末でも使う） */
export function LanguageDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const pick = (code: Locale) => {
    if (code === locale) return onClose();
    void setLocale(code, () => Api.updateMe({ locale: code }));
  };
  return (
    <Modal open={open} onClose={onClose} title={t("言語")} width={360}>
      <div className="p-2 grid gap-0.5">
        {LOCALES.map((l) => (
          <button key={l.code} className="flex items-center gap-2 rounded px-3 py-2 text-left hover-bg" onClick={() => pick(l.code)} lang={l.code}>
            <span className="flex-1">{l.name}</span>
            {l.code === locale && <Check size={16} className="text-[var(--accent,#2383e2)]" />}
          </button>
        ))}
      </div>
    </Modal>
  );
}

/** ログイン前の画面に置く、小さな言語の切り替え（この端末にだけ保存） */
export function LanguageSelect({ className }: { className?: string }) {
  return (
    <select
      className={className ?? "text-xs text-soft bg-transparent border border-[var(--border)] rounded px-2 py-1"}
      value={locale}
      aria-label={t("言語")}
      onChange={(e) => void setLocale(e.target.value as Locale)}
    >
      {LOCALES.map((l) => (
        <option key={l.code} value={l.code} lang={l.code}>
          {l.name}
        </option>
      ))}
    </select>
  );
}
