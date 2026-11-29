import clsx from "clsx";
import { Check, Plus, RotateCcw } from "lucide-react";
import type { DbProperty, DbView } from "../../../shared/types";
import { Toggle } from "../../components/ui";
import { PropIcon } from "../meta";
import { useDb } from "../useDatabase";
import { t } from "../../lib/i18n";

/** フロー用の「次のシーン」リレーション名（重ならないように） */
export function nextSceneName(props: DbProperty[]): string {
  const base = t("次のシーン");
  const names = new Set(props.map((p) => p.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

/** 「次のシーン」リレーション（自分自身のデータベースへ）を作って、このビューの矢印に使う */
export function useCreateEdgeRelation(view: DbView) {
  const db = useDb();
  return async () => {
    const p = await db.actions.createProperty({ name: nextSceneName(db.data.properties), type: "relation", config: { relationDatabaseId: db.databaseId } });
    if (p) await db.actions.updateView(view.id, { config: { flowEdgeProperty: p.id } });
    return p;
  };
}

export function FlowSettings({
  view,
  edgeProp,
  selfRelations,
  cardProps,
  showLinks,
  onShowLinks,
  hasManual,
  onResetLayout,
}: {
  view: DbView;
  edgeProp: DbProperty | undefined;
  selfRelations: DbProperty[];
  cardProps: DbProperty[];
  showLinks: boolean;
  onShowLinks: (v: boolean) => void;
  hasManual: boolean;
  onResetLayout: () => void;
}) {
  const db = useDb();
  const readOnly = !db.canEdit;
  const createRelation = useCreateEdgeRelation(view);
  const cardIds = new Set(cardProps.map((p) => p.id));
  const toggleCard = (id: string, on: boolean) => {
    const order = db.data.properties.map((p) => p.id);
    const next = (on ? [...cardIds, id] : [...cardIds].filter((x) => x !== id)).sort((a, b) => order.indexOf(a) - order.indexOf(b));
    void db.actions.updateView(view.id, { config: { flowCardProperties: next } });
  };
  return (
    <div className="w-[300px] p-2 text-sm space-y-3" data-flow-ui>
      <section>
        <div className="px-1 pb-1 text-[11px] text-faint">{t("矢印に使うリレーション（このデータベース自身へのリレーション）")}</div>
        {selfRelations.map((p) => (
          <button
            type="button"
            key={p.id}
            disabled={readOnly}
            className={clsx("menu-item", readOnly && "pointer-events-none")}
            onClick={() => p.id !== edgeProp?.id && void db.actions.updateView(view.id, { config: { flowEdgeProperty: p.id } })}
          >
            <PropIcon type="relation" />
            <span className="flex-1 truncate">{p.name}</span>
            {p.id === edgeProp?.id && <Check size={14} className="text-[var(--accent)]" />}
          </button>
        ))}
        {!selfRelations.length && <div className="px-1 py-1 text-[12px] text-soft">{t("まだありません。行どうしをつなぐリレーションを作ると、矢印でつなげます。")}</div>}
        {db.canEdit && (
          <button type="button" className="menu-item text-soft" onClick={() => void createRelation()}>
            <Plus size={14} />
            <span>{t("「{0}」リレーションを作成", nextSceneName(db.data.properties))}</span>
          </button>
        )}
      </section>
      <section>
        <div className="px-1 pb-1 text-[11px] text-faint">{t("カードに表示するプロパティ")}</div>
        <div className="max-h-[220px] overflow-auto scrollbar-thin">
          {db.data.properties
            .filter((p) => p.type !== "title")
            .map((p) => (
              <label key={p.id} className={clsx("menu-item", readOnly && "pointer-events-none opacity-80")}>
                <input type="checkbox" className="accent-[var(--accent)]" checked={cardIds.has(p.id)} disabled={readOnly} onChange={(e) => toggleCard(p.id, e.target.checked)} />
                <PropIcon type={p.type} />
                <span className="flex-1 truncate">{p.name}</span>
              </label>
            ))}
        </div>
      </section>
      {!db.publicMode && (
        <label className="flex items-center justify-between gap-2 px-1">
          <span className="text-[13px]">{t("本文の選択肢・ページリンクも点線で表示")}</span>
          <Toggle checked={showLinks} onChange={onShowLinks} />
        </label>
      )}
      {db.canEdit && hasManual && (
        <button type="button" className="btn w-full justify-center text-[13px]" onClick={onResetLayout}>
          <RotateCcw size={14} /> {t("手動の配置をリセット（自動レイアウト）")}
        </button>
      )}
    </div>
  );
}
