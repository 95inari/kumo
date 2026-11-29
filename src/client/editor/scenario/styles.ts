/**
 * シナリオ用ブロックのスタイル。styles.css は共有ファイルなので、ここから <style> を1つだけ差し込む。
 * - BlockNote の既定のプレースホルダー（::after）はレイアウトが崩れるので消し、ブロックごとの文言を出す
 * - 話者の色は --sp-h（色相）から作る（ライト / ダーク）
 */
import { t } from "../../lib/i18n";

/** CSS の content: に入れる文字列（引用符で囲み、" と \ をエスケープ） */
const cssString = (s: string) => JSON.stringify(s);

const CSS = `
.bn-block-content[data-content-type="dialogue"]::after,
.bn-block-content[data-content-type="direction"]::after,
.bn-block-content[data-content-type="choice"]::after { content: none !important; }

.kumo-dialogue { display: flex; align-items: flex-start; gap: 12px; width: 100%; }
.kumo-dialogue-speaker { flex: none; width: 7rem; display: flex; flex-direction: column; align-items: flex-start; gap: 1px; padding-top: 1px; user-select: none; }
.kumo-sp {
  display: inline-flex; align-items: center; gap: 4px; max-width: 100%; height: 22px; padding: 0 8px; border-radius: 999px;
  font-size: 13px; font-weight: 600; line-height: 22px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  background: hsl(var(--sp-h, 220) 85% 93%); color: hsl(var(--sp-h, 220) 55% 30%);
}
.dark .kumo-sp { background: hsl(var(--sp-h, 220) 30% 24%); color: hsl(var(--sp-h, 220) 75% 82%); }
.kumo-sp[data-empty] { background: transparent; color: var(--fg-faint); font-weight: 500; box-shadow: inset 0 0 0 1px var(--border); }
.dark .kumo-sp[data-empty] { background: transparent; color: var(--fg-faint); }
button.kumo-sp { cursor: pointer; }
button.kumo-sp:hover { filter: brightness(0.96); }
.dark button.kumo-sp:hover { filter: brightness(1.15); }
button.kumo-sp:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.kumo-sp > .kumo-sp-name { overflow: hidden; text-overflow: ellipsis; }
.kumo-dialogue-expr { max-width: 100%; padding-left: 8px; font-size: 11px; line-height: 16px; color: var(--fg-faint); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.kumo-dialogue-text { flex: 1 1 auto; min-width: 0; position: relative; }

.kumo-direction { display: flex; align-items: flex-start; gap: 8px; width: 100%; padding-left: 1.5rem; }
.kumo-direction-label { flex: none; user-select: none; margin-top: 3px; padding: 0 6px; border-radius: 4px; font-size: 11px; line-height: 17px; color: var(--fg-faint); box-shadow: inset 0 0 0 1px var(--border); }
.kumo-direction-text { flex: 1 1 auto; min-width: 0; position: relative; color: var(--fg-soft); font-size: 0.95em; }

.kumo-choice {
  display: flex; align-items: flex-start; gap: 8px; width: 100%; padding: 2px 6px 2px 8px; border-radius: 8px;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 28%, var(--border));
  background: color-mix(in srgb, var(--accent) 5%, transparent);
}
.kumo-choice-icon { flex: none; margin-top: 4px; color: var(--accent); user-select: none; }
.kumo-choice-text { flex: 1 1 auto; min-width: 0; position: relative; font-weight: 500; }
.kumo-choice-meta { flex: none; display: flex; align-items: center; justify-content: flex-end; gap: 4px; flex-wrap: wrap; max-width: 55%; margin-top: 1px; user-select: none; }
.kumo-chip {
  display: inline-flex; align-items: center; gap: 4px; max-width: 16rem; height: 22px; padding: 0 7px; border-radius: 6px;
  font-size: 12.5px; line-height: 22px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.kumo-chip > span { overflow: hidden; text-overflow: ellipsis; }
.kumo-chip-target { color: var(--accent); background: color-mix(in srgb, var(--accent) 11%, transparent); }
.kumo-chip-target:hover { background: color-mix(in srgb, var(--accent) 18%, transparent); }
.kumo-chip-empty { color: var(--fg-faint); box-shadow: inset 0 0 0 1px var(--border); }
.kumo-chip-cond { color: var(--fg-soft); background: var(--bg-hover); }
.kumo-chip-ghost { color: var(--fg-faint); opacity: 0; }
.kumo-choice:hover .kumo-chip-ghost, .kumo-chip-ghost:focus-visible { opacity: 1; }
button.kumo-chip { cursor: pointer; }
button.kumo-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

.bn-editor[contenteditable="true"] .kumo-dialogue-text:has(.ProseMirror-trailingBreak:only-child)::before,
.bn-editor[contenteditable="true"] .kumo-direction-text:has(.ProseMirror-trailingBreak:only-child)::before,
.bn-editor[contenteditable="true"] .kumo-choice-text:has(.ProseMirror-trailingBreak:only-child)::before {
  position: absolute; left: 0; top: 0; pointer-events: none; color: var(--fg-faint); font-weight: 400; white-space: nowrap;
}
.bn-editor[contenteditable="true"] .kumo-dialogue-text:has(.ProseMirror-trailingBreak:only-child)::before { content: ${cssString(t("セリフ"))}; }
.bn-editor[contenteditable="true"] .kumo-direction-text:has(.ProseMirror-trailingBreak:only-child)::before { content: ${cssString(t("ト書き（状況・動作・演出）"))}; }
.bn-editor[contenteditable="true"] .kumo-choice-text:has(.ProseMirror-trailingBreak:only-child)::before { content: ${cssString(t("選択肢のテキスト"))}; }

@media (max-width: 640px) {
  .kumo-dialogue { gap: 8px; }
  .kumo-dialogue-speaker { width: 5rem; }
  .kumo-direction { padding-left: 0.5rem; }
  .kumo-choice { flex-wrap: wrap; }
  .kumo-choice-meta { max-width: 100%; }
}
@media print {
  .kumo-chip-ghost { display: none; }
}
`;

const ID = "kumo-scenario-style";

export function ensureScenarioStyles() {
  if (typeof document === "undefined") return;
  let el = document.getElementById(ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement("style");
    el.id = ID;
    document.head.appendChild(el);
  }
  if (el.textContent !== CSS) el.textContent = CSS;
}
