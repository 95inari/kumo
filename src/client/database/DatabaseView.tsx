import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import clsx from "clsx";
import { Lock, Maximize2 } from "lucide-react";
import type { DbView } from "../../shared/types";
import { ApiError } from "../lib/api";
import { Spinner } from "../components/ui";
import { applyView, defaultsFromFilters } from "./filters";
import { toISODate } from "./compute";
import { readLocal, writeLocal } from "./hooks";
import { ActiveChips, Toolbar, type PanelName } from "./Toolbar";
import { TableView } from "./TableView";
import { BoardView } from "./BoardView";
import { ListView } from "./ListView";
import { GalleryView } from "./GalleryView";
import { CalendarView } from "./CalendarView";
import { TimelineView } from "./TimelineView";
import { FlowView } from "./FlowView";
import { DbContext, DbUiContext, useDb, useDbModel, type DbUi, type DbModel } from "./useDatabase";
import { setPeekOrder } from "./peek";
import { t } from "../lib/i18n";

const viewKey = (dbId: string) => `kumo-db-view:${dbId}`;

/**
 * データベースの表示（ビューのタブ・ツールバー・各ビュー）。
 * - embedded: ドキュメント内に埋め込むとき（タイトル付きのコンパクト表示、高さ制限あり）
 * - readOnly: 編集UIを出さない
 * - publicToken: Web公開ページ（/api/public/databases/:token から取得、閲覧のみ）
 */
export function DatabaseView({ databaseId, embedded = false, readOnly, publicToken }: { databaseId: string; embedded?: boolean; readOnly?: boolean; publicToken?: string }) {
  const { model, query } = useDbModel(databaseId, { readOnly, publicToken });
  const [activeId, setActiveId] = useState<string | null>(() => readLocal(viewKey(databaseId)));
  const [search, setSearch] = useState("");
  const [panel, setPanel] = useState<PanelName | null>(null);
  const [editTitleOf, setEditTitleOf] = useState<string | null>(null);

  useEffect(() => {
    setActiveId(readLocal(viewKey(databaseId)));
    setSearch("");
    setPanel(null);
  }, [databaseId]);

  const views = model?.data.views ?? [];
  const view: DbView | undefined = views.find((v) => v.id === activeId) ?? views[0];

  const rows = useMemo(() => {
    if (!model || !view) return [];
    return applyView(model.data.rows, view, model.compute, { search, meId: model.meId });
  }, [model, view, search]);

  // 行を開くときに今のビューの並び順を覚える（パネルの「前の行／次の行」用）。
  // ボードやギャラリーは画面に並んでいるカードの順（列ごと）、それ以外はビューの並び順
  const boxRef = useRef<HTMLDivElement>(null);
  const ctxModel: DbModel | null = useMemo(
    () =>
      model && {
        ...model,
        openRow: (rowId: string) => {
          const cards = [...new Set([...(boxRef.current?.querySelectorAll<HTMLElement>("[data-card]") ?? [])].map((el) => el.dataset.card!))];
          setPeekOrder(cards.includes(rowId) ? cards : rows.map((r) => r.id));
          model.openRow(rowId);
        },
      },
    [model, rows],
  );

  const activate = useCallback(
    (id: string) => {
      setActiveId(id);
      writeLocal(viewKey(databaseId), id);
      setPanel(null);
    },
    [databaseId],
  );

  const ui: DbUi = useMemo(
    () => ({ openPanel: (p) => setPanel(p), editTitleOf, setEditTitleOf, embedded }),
    [editTitleOf, embedded],
  );

  const onNew = useCallback(async () => {
    if (!model || !view) return;
    const init = defaultsFromFilters(view, model.compute, model.meId);
    if (view.type === "calendar" || view.type === "timeline") {
      const dp =
        model.compute.propById.get((view.type === "timeline" ? view.config.timelineBy : view.config.calendarBy) ?? "") ??
        model.data.properties.find((p) => p.type === "date");
      if (dp?.type === "date" && !init.properties[dp.id]) init.properties[dp.id] = { start: toISODate(new Date()), end: null };
    }
    const row = await model.actions.createRow({ title: init.title, properties: init.properties });
    if (!row) return;
    // フィルターで隠れてしまう場合はページを開く
    const visible = applyView([row], view, model.compute, { meId: model.meId }).length > 0;
    if (!visible || (view.type === "calendar" && !model.data.properties.some((p) => p.type === "date"))) model.openRow(row.id);
    else setEditTitleOf(row.id);
  }, [model, view]);

  const onNewRow = useCallback(() => void onNew(), [onNew]);
  // 本体は view / rows が変わったときだけ描き直す（プレゼンス更新などで全行を再描画しない）
  const body = useMemo(() => {
    if (!view) return null;
    switch (view.type) {
      case "table":
        return <TableView view={view} rows={rows} onNewRow={onNewRow} />;
      case "board":
        return <BoardView view={view} rows={rows} />;
      case "list":
        return <ListView view={view} rows={rows} onNewRow={onNewRow} />;
      case "gallery":
        return <GalleryView view={view} rows={rows} onNewRow={onNewRow} />;
      case "calendar":
        return <CalendarView view={view} rows={rows} />;
      case "timeline":
        return <TimelineView view={view} rows={rows} onNewRow={onNewRow} />;
      case "flow":
        return <FlowView view={view} rows={rows} onNewRow={onNewRow} />;
    }
    return null;
  }, [view, rows, onNewRow]);

  if (query.isLoading || (!model && !query.isError)) {
    return (
      <div className={clsx("flex items-center gap-2 text-sm text-faint", embedded ? "py-6 justify-center" : "py-10")}>
        <Spinner /> {t("読み込み中…")}
      </div>
    );
  }
  if (query.isError || !model) {
    const status = query.error instanceof ApiError ? query.error.status : 0;
    return (
      <div className={clsx("flex items-center gap-2 text-sm text-soft rounded-lg border border-c px-4", embedded ? "py-4 my-1" : "py-6 mt-2")}>
        <Lock size={15} className="text-faint" />
        {status === 403 ? t("このデータベースを表示する権限がありません") : status === 404 ? t("データベースが見つかりません（削除された可能性があります）") : t("データベースを読み込めませんでした")}
      </div>
    );
  }

  const db = model.data.database;

  return (
    <DbContext.Provider value={ctxModel}>
      <DbUiContext.Provider value={ui}>
        <div ref={boxRef} className={clsx("kumo-database min-w-0", embedded ? "my-1" : "pb-16")}>
          {embedded && (
            <div className="flex items-center gap-1.5 pt-1 pb-0.5">
              {model.canOpenRows ? (
                <>
                  <Link to={`/p/${db.id}`} className="inline-flex items-center gap-1.5 min-w-0 rounded px-1 -ml-1 hover-bg">
                    <span className="text-[18px] leading-none">{db.icon ?? "🗂️"}</span>
                    <span className={clsx("text-[18px] font-semibold truncate", !db.title && "text-faint")}>{db.title || t("無題")}</span>
                  </Link>
                  <Link to={`/p/${db.id}`} className="btn btn-ghost p-1 text-faint" title={t("全画面で開く")} aria-label={t("全画面で開く")}>
                    <Maximize2 size={14} />
                  </Link>
                </>
              ) : (
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <span className="text-[18px] leading-none">{db.icon ?? "🗂️"}</span>
                  <span className="text-[18px] font-semibold truncate">{db.title || t("無題")}</span>
                </span>
              )}
            </div>
          )}
          {view ? (
            <>
              <Toolbar view={view} onActivate={activate} search={search} setSearch={setSearch} panel={panel} setPanel={setPanel} onNew={onNewRow} />
              <ActiveChips view={view} setPanel={setPanel} />
              <div className="min-w-0">{body}</div>
              {search.trim() && rows.length === 0 && <div className="py-4 text-center text-sm text-faint">{t("「{0}」に一致するページはありません", search.trim())}</div>}
            </>
          ) : (
            <NoViews />
          )}
        </div>
      </DbUiContext.Provider>
    </DbContext.Provider>
  );
}

function NoViews() {
  const db = useDb();
  return (
    <div className="py-6 text-sm text-faint flex items-center gap-3">
      {t("ビューがありません")}
      {db.canEdit && (
        <button type="button" className="btn text-[13px]" onClick={() => void db.actions.createView({ type: "table" })}>
          {t("テーブルビューを作成")}
        </button>
      )}
    </div>
  );
}
