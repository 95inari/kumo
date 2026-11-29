import { useMemo, useRef, useState } from "react";
import clsx from "clsx";
import type { DbProperty } from "../../shared/types";
import { FUNCTION_DOCS, type FunctionDoc } from "./formula";
import { FValueView, ErrorText } from "./PropertyValue";
import { PropIcon } from "./meta";
import { useDb } from "./useDatabase";
import { useAutosize } from "./hooks";
import { t } from "../lib/i18n";

/** 数式エディタ（プロパティ・関数の一覧とプレビュー付き） */
export function FormulaEditor({ prop, onDone, onCancel }: { prop: DbProperty; onDone: (expression: string) => void; onCancel?: () => void }) {
  const db = useDb();
  const [expr, setExpr] = useState(prop.config.expression ?? "");
  const [q, setQ] = useState("");
  const [hover, setHover] = useState<FunctionDoc | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  useAutosize(ta, expr);
  const sample = db.compute.rows[0];
  const result = useMemo(() => db.compute.preview(sample, expr, prop.id), [db.compute, sample, expr, prop.id]);

  const insert = (text: string, caretBack = 0) => {
    const el = ta.current;
    if (!el) {
      setExpr((e) => e + text);
      return;
    }
    const s = el.selectionStart ?? expr.length;
    const e = el.selectionEnd ?? expr.length;
    const next = expr.slice(0, s) + text + expr.slice(e);
    setExpr(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = s + text.length - caretBack;
      el.setSelectionRange(pos, pos);
    });
  };

  const nq = q.trim().toLowerCase();
  const props = db.compute.props.filter((p) => p.id !== prop.id && (!nq || p.name.toLowerCase().includes(nq)));
  const fns = FUNCTION_DOCS.filter((f) => f.name !== "prop" && (!nq || f.name.toLowerCase().includes(nq) || f.description.includes(q.trim())));
  const categories = [...new Set(fns.map((f) => f.category))];

  return (
    <div className="w-[min(560px,calc(100vw-24px))] text-sm">
      <div className="p-2 border-b border-c">
        <textarea
          ref={ta}
          autoFocus
          value={expr}
          onChange={(e) => setExpr(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              onDone(expr);
            }
          }}
          spellCheck={false}
          rows={2}
          placeholder={t('例: if(prop("ステータス") == "完了", "✅", "")')}
          className="w-full resize-none rounded-md bg-[var(--bg-soft)] border border-c px-2 py-1.5 font-mono text-[13px] leading-5 outline-none focus:border-[var(--accent)] min-h-[56px] max-h-[200px]"
        />
        <div className="mt-1.5 flex items-center gap-2 min-h-[22px]">
          <span className="text-[11px] text-faint shrink-0">{sample ? t("プレビュー（{0}）", sample.title || t("無題")) : t("プレビュー")}</span>
          <span className="min-w-0 flex-1 flex items-center overflow-hidden">
            {result.ok ? result.value == null || result.value === "" ? <span className="text-faint text-xs">{t("（空）")}</span> : <FValueView value={result.value} /> : <ErrorText message={result.error} />}
          </span>
          {onCancel && (
            <button type="button" className="btn btn-ghost py-0.5 text-[13px]" onClick={onCancel}>
              {t("キャンセル")}
            </button>
          )}
          <button type="button" className="btn btn-primary py-0.5 text-[13px]" onClick={() => onDone(expr)}>
            {t("完了::ボタン")}
          </button>
        </div>
      </div>
      <div className="flex max-h-[300px] min-h-[200px]">
        <div className="w-1/2 border-r border-c overflow-auto scrollbar-thin p-1">
          <input className="input py-1 text-[13px] mb-1" placeholder={t("検索")} value={q} onChange={(e) => setQ(e.target.value)} />
          {props.length > 0 && <div className="px-2 pt-1 pb-0.5 text-[11px] text-faint">{t("プロパティ")}</div>}
          {props.map((p) => (
            <button
              type="button"
              key={p.id}
              className="menu-item py-1"
              onMouseEnter={() => setHover({ name: p.name, signature: `prop("${p.name}")`, description: t("このプロパティの値"), category: t("その他") })}
              onClick={() => insert(`prop("${p.name}")`)}
            >
              <PropIcon type={p.type} />
              <span className="truncate">{p.name}</span>
            </button>
          ))}
          {categories.map((c) => (
            <div key={c}>
              <div className="px-2 pt-2 pb-0.5 text-[11px] text-faint">{c}</div>
              {fns
                .filter((f) => f.category === c)
                .map((f) => (
                  <button
                    type="button"
                    key={f.name}
                    className={clsx("menu-item py-1 font-mono text-[12.5px]", hover?.name === f.name && "bg-[var(--bg-hover)]")}
                    onMouseEnter={() => setHover(f)}
                    onClick={() => (["and", "or", "not"].includes(f.name) ? insert(` ${f.name} `) : insert(`${f.name}()`, 1))}
                  >
                    {f.name}
                  </button>
                ))}
            </div>
          ))}
        </div>
        <div className="w-1/2 p-3 overflow-auto scrollbar-thin">
          {hover ? (
            <>
              <div className="font-mono text-[13px] mb-1 break-all">{hover.signature}</div>
              <div className="text-soft text-[13px]">{hover.description}</div>
            </>
          ) : (
            <div className="text-faint text-[13px] space-y-2">
              <p>{t("左の一覧からプロパティや関数をクリックすると挿入されます。")}</p>
              <p className="font-mono text-[12px]">
                {t("演算子: + - * / % ^")}
                <br />
                {t("比較: == != > >= < <=")}
                <br />
                {t("論理: and or not")}
              </p>
              <p>{t("⌘/Ctrl + Enter で保存")}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
