import { createContext, useContext, useMemo } from "react";
import { openPeek } from "./peek";
import { useQueries, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { generateKeyBetween } from "fractional-indexing";
import type { DatabaseData, DbProperty, DbRow, DbView, PropertyConfig, SelectOption, ViewConfig, ViewType } from "../../shared/types";
import { atLeast } from "../../shared/types";
import { useApp } from "../lib/app";
import { toast } from "../components/ui";
import { DbApi, pageToRow, type PropertyPatch, type PublicDatabaseData, type RowPatch, type ViewPatch } from "./dbApi";
import { DbCompute, type LiteUser } from "./compute";
import { t } from "../lib/i18n";

export const dbKey = (id: string) => ["database", id] as const;
export const publicDbKey = (token: string, id: string) => ["public-database", token, id] as const;

/** AppProvider の外（公開ページなど）でも落ちないように */
export function useAppSafe() {
  try {
    return useApp();
  } catch {
    return null;
  }
}

const byKey = (a: { sortKey: string }, b: { sortKey: string }) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0);

/** ローカルで並べ替え後の sort_key を予測（楽観的更新用） */
function predictKey(list: { id: string; sortKey: string }[], selfId: string, afterId?: string | null, beforeId?: string | null): string | null {
  const xs = list.filter((x) => x.id !== selfId).sort(byKey);
  try {
    if (afterId) {
      const i = xs.findIndex((x) => x.id === afterId);
      if (i >= 0) return generateKeyBetween(xs[i].sortKey, xs[i + 1]?.sortKey ?? null);
    }
    if (beforeId) {
      const i = xs.findIndex((x) => x.id === beforeId);
      if (i >= 0) return generateKeyBetween(xs[i - 1]?.sortKey ?? null, xs[i].sortKey);
    }
  } catch {
    return null;
  }
  return null;
}

export const randomId = () => {
  const a = crypto.getRandomValues(new Uint8Array(10));
  return Date.now().toString(36) + Array.from(a, (b) => (b % 36).toString(36)).join("");
};

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function applyRowPatch(r: DbRow, patch: RowPatch, meId: string | null): DbRow {
  const next: DbRow = { ...r, updatedAt: Date.now(), updatedBy: meId ?? r.updatedBy };
  if (patch.title !== undefined) next.title = patch.title;
  if (patch.icon !== undefined) next.icon = patch.icon;
  if (patch.cover !== undefined) next.cover = patch.cover;
  if (patch.properties) {
    const props = { ...r.properties };
    for (const [k, v] of Object.entries(patch.properties)) {
      if (v === null || v === undefined) delete props[k];
      else props[k] = v;
    }
    next.properties = props;
  }
  return next;
}

export type DbActions = ReturnType<typeof makeActions>;

/**
 * 同じ対象（行・プロパティ・ビュー）への保存は順番に送る。
 * 設定は全体を送るので、応答順が入れ替わると古い内容で上書きされるのを防ぐ。
 */
const queues = new Map<string, Promise<unknown>>();
function serial<T>(key: string | null, fn: () => Promise<T>): Promise<T> {
  if (!key) return fn();
  const prev = queues.get(key) ?? Promise.resolve();
  const next = prev.then(fn);
  const tail = next.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return next;
}
/** データベースごとの保存中の数（全部終わってから再取得する） */
const pendingByDb = new Map<string, number>();

function makeActions(qc: QueryClient, dbId: string, meId: string | null) {
  const key = dbKey(dbId);
  const set = (fn: (d: DatabaseData) => DatabaseData) => qc.setQueryData<DatabaseData>(key, (d) => (d ? fn(d) : d));
  const settle = () => qc.invalidateQueries({ queryKey: key });

  async function run<T>(serialKey: string | null, optimistic: (() => void) | null, call: () => Promise<T>, onOk?: (r: T) => void): Promise<T | undefined> {
    await qc.cancelQueries({ queryKey: key });
    optimistic?.();
    pendingByDb.set(dbId, (pendingByDb.get(dbId) ?? 0) + 1);
    try {
      const r = await serial(serialKey, call);
      onOk?.(r);
      return r;
    } catch (e) {
      toast(t("保存できませんでした: {0}", errMsg(e)), "error");
      return undefined;
    } finally {
      const n = (pendingByDb.get(dbId) ?? 1) - 1;
      if (n <= 0) {
        pendingByDb.delete(dbId);
        void settle();
      } else pendingByDb.set(dbId, n);
    }
  }

  const actions = {
    // ----- 行 -----
    updateRow(rowId: string, patch: RowPatch) {
      return run(
        `row:${rowId}`,
        () =>
          set((d) => {
            let rows = d.rows.map((r) => (r.id === rowId ? applyRowPatch(r, patch, meId) : r));
            if (patch.afterId !== undefined || patch.beforeId !== undefined) {
              const k = predictKey(rows, rowId, patch.afterId, patch.beforeId);
              if (k) rows = rows.map((r) => (r.id === rowId ? { ...r, sortKey: k } : r)).sort(byKey);
            }
            return { ...d, rows };
          }),
        () => DbApi.updateRow(rowId, patch),
      );
    },
    setValue(rowId: string, propId: string, value: unknown) {
      return actions.updateRow(rowId, { properties: { [propId]: value === undefined ? null : value } });
    },
    async createRow(init: { title?: string; properties?: Record<string, unknown>; afterId?: string | null; beforeId?: string | null } = {}): Promise<DbRow | undefined> {
      try {
        const page = await DbApi.createRow(dbId, init);
        const row = pageToRow(page);
        set((d) => (d.rows.some((r) => r.id === row.id) ? d : { ...d, rows: [...d.rows, row].sort(byKey) }));
        void settle();
        return row;
      } catch (e) {
        toast(t("作成できませんでした: {0}", errMsg(e)), "error");
        return undefined;
      }
    },
    deleteRows(ids: string[]) {
      if (!ids.length) return Promise.resolve(undefined);
      const idSet = new Set(ids);
      return run(
        null,
        () => set((d) => ({ ...d, rows: d.rows.filter((r) => !idSet.has(r.id)) })),
        () => (ids.length === 1 ? DbApi.archiveRow(ids[0]) : DbApi.bulkRows(dbId, { ids, archive: true })),
        () => toast(ids.length === 1 ? t("ゴミ箱に移動しました") : t("{0}件をゴミ箱に移動しました", ids.length)),
      );
    },
    bulkSet(ids: string[], properties: Record<string, unknown>) {
      const idSet = new Set(ids);
      return run(
        null,
        () => set((d) => ({ ...d, rows: d.rows.map((r) => (idSet.has(r.id) ? applyRowPatch(r, { properties }, meId) : r)) })),
        () => DbApi.bulkRows(dbId, { ids, properties }),
      );
    },
    duplicateRow(rowId: string) {
      return run(`row:${rowId}`, null, () => DbApi.duplicateRow(rowId));
    },

    // ----- プロパティ -----
    async createProperty(body: { name: string; type: DbProperty["type"]; config?: PropertyConfig; afterId?: string | null; beforeId?: string | null }) {
      try {
        const prop = await DbApi.createProperty(dbId, body);
        set((d) => ({ ...d, properties: [...d.properties.filter((p) => p.id !== prop.id), prop].sort(byKey) }));
        void settle();
        return prop;
      } catch (e) {
        toast(t("作成できませんでした: {0}", errMsg(e)), "error");
        return undefined;
      }
    },
    updateProperty(pid: string, patch: PropertyPatch) {
      return run(
        `prop:${pid}`,
        () =>
          set((d) => {
            let properties = d.properties.map((p) =>
              p.id === pid
                ? {
                    ...p,
                    name: patch.name ?? p.name,
                    config: patch.config ?? p.config,
                    // 型変更はサーバーで値を変換するので、応答を待ってから反映
                  }
                : p,
            );
            if (patch.afterId !== undefined || patch.beforeId !== undefined) {
              const k = predictKey(properties, pid, patch.afterId, patch.beforeId);
              if (k) properties = properties.map((p) => (p.id === pid ? { ...p, sortKey: k } : p)).sort(byKey);
            }
            // 名前変更: 数式の prop("旧名") も追従（サーバーと同じ処理）
            const old = d.properties.find((p) => p.id === pid);
            if (old && patch.name && patch.name.trim() && patch.name.trim() !== old.name) {
              const esc = old.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
              const re = new RegExp(`prop\\(\\s*(["'])${esc}\\1\\s*\\)`, "g");
              const to = `prop("${patch.name.trim().replace(/"/g, '\\"')}")`;
              properties = properties.map((p) =>
                p.type === "formula" && p.config.expression && p.id !== pid ? { ...p, config: { ...p.config, expression: p.config.expression.replace(re, () => to) } } : p,
              );
            }
            return { ...d, properties };
          }),
        // 型変更は値の変換を伴うので、プロパティと行を再取得でまとめて反映する（finally の invalidate）
        () => DbApi.updateProperty(dbId, pid, patch),
      );
    },
    deleteProperty(pid: string) {
      return run(
        `prop:${pid}`,
        () =>
          set((d) => ({
            ...d,
            properties: d.properties.filter((p) => p.id !== pid),
            rows: d.rows.map((r) => {
              if (!(pid in r.properties)) return r;
              const props = { ...r.properties };
              delete props[pid];
              return { ...r, properties: props };
            }),
          })),
        () => DbApi.deleteProperty(dbId, pid),
      );
    },
    /** 選択肢を追加して、追加した選択肢を返す（楽観的に即反映） */
    addOption(prop: DbProperty, name: string, color?: string): SelectOption {
      const colors = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"];
      const current = qc.getQueryData<DatabaseData>(key)?.properties.find((p) => p.id === prop.id) ?? prop;
      const options = current.config.options ?? [];
      const opt: SelectOption = { id: randomId(), name: name.trim().slice(0, 200), color: color ?? colors[(options.length + 3) % colors.length] };
      if (prop.type === "status") opt.group = "todo";
      void actions.updateProperty(prop.id, { config: { ...current.config, options: [...options, opt] } });
      return opt;
    },
    updateOptions(prop: DbProperty, fn: (opts: SelectOption[]) => SelectOption[]) {
      const current = qc.getQueryData<DatabaseData>(key)?.properties.find((p) => p.id === prop.id) ?? prop;
      return actions.updateProperty(prop.id, { config: { ...current.config, options: fn(current.config.options ?? []) } });
    },
    updatePropertyConfig(prop: DbProperty, patch: Partial<PropertyConfig>) {
      const current = qc.getQueryData<DatabaseData>(key)?.properties.find((p) => p.id === prop.id) ?? prop;
      return actions.updateProperty(prop.id, { config: { ...current.config, ...patch } });
    },

    // ----- ビュー -----
    async createView(body: { name?: string; type: ViewType; config?: ViewConfig; afterId?: string | null }) {
      try {
        const view = await DbApi.createView(dbId, body);
        set((d) => ({ ...d, views: [...d.views.filter((v) => v.id !== view.id), view].sort(byKey) }));
        void settle();
        return view;
      } catch (e) {
        toast(t("作成できませんでした: {0}", errMsg(e)), "error");
        return undefined;
      }
    },
    updateView(vid: string, patch: ViewPatch) {
      return run(
        `view:${vid}`,
        () =>
          set((d) => {
            let views = d.views.map((v) => {
              if (v.id !== vid) return v;
              const config = { ...v.config } as Record<string, unknown>;
              if (patch.config)
                for (const [k, val] of Object.entries(patch.config)) {
                  if (val === null) delete config[k];
                  else config[k] = val;
                }
              return { ...v, name: patch.name ?? v.name, type: patch.type ?? v.type, config: config as ViewConfig };
            });
            if (patch.afterId !== undefined || patch.beforeId !== undefined) {
              const k = predictKey(views, vid, patch.afterId, patch.beforeId);
              if (k) views = views.map((v) => (v.id === vid ? { ...v, sortKey: k } : v)).sort(byKey);
            }
            return { ...d, views };
          }),
        () => DbApi.updateView(dbId, vid, patch),
        (view) => {
          // 型変更時はサーバー側で既定の設定が補われる
          if (patch.type) set((d) => ({ ...d, views: d.views.map((v) => (v.id === vid ? view : v)) }));
        },
      );
    },
    deleteView(vid: string) {
      return run(`view:${vid}`, () => set((d) => ({ ...d, views: d.views.filter((v) => v.id !== vid) })), () => DbApi.deleteView(dbId, vid));
    },
    async duplicateView(vid: string): Promise<DbView | undefined> {
      try {
        const view = await DbApi.duplicateView(dbId, vid);
        set((d) => ({ ...d, views: [...d.views.filter((v) => v.id !== view.id), view].sort(byKey) }));
        void settle();
        return view;
      } catch (e) {
        toast(t("複製できませんでした: {0}", errMsg(e)), "error");
        return undefined;
      }
    },
  };
  return actions;
}

export function useDbActions(databaseId: string) {
  const qc = useQueryClient();
  const app = useAppSafe();
  const meId = app?.me.id ?? null;
  return useMemo(() => makeActions(qc, databaseId, meId), [qc, databaseId, meId]);
}

// ---------- モデル（データ + 計算 + 権限 + 操作） ----------
export interface DbModel {
  databaseId: string;
  data: DatabaseData;
  compute: DbCompute;
  canEdit: boolean;
  publicMode: boolean;
  actions: DbActions;
  meId: string | null;
  users: LiteUser[];
  openRow: (rowId: string) => void;
  canOpenRows: boolean;
}

export function useDbModel(databaseId: string, opts: { readOnly?: boolean; publicToken?: string } = {}) {
  const { readOnly, publicToken } = opts;
  const app = useAppSafe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const actions = useDbActions(databaseId);
  const query = useQuery<DatabaseData | PublicDatabaseData>({
    queryKey: publicToken ? publicDbKey(publicToken, databaseId) : dbKey(databaseId),
    queryFn: () => (publicToken ? DbApi.getPublic(publicToken, databaseId) : DbApi.get(databaseId)),
    enabled: !!databaseId,
    retry: (n, e) => n < 2 && !(e && typeof e === "object" && "status" in e && [403, 404].includes((e as { status: number }).status)),
  });
  const data = query.data;
  const publicMode = !!publicToken;

  // リレーション先
  const relIds = useMemo(() => {
    if (!data || publicMode) return [];
    const s = new Set<string>();
    for (const p of data.properties) if (p.type === "relation" && p.config.relationDatabaseId && p.config.relationDatabaseId !== databaseId) s.add(p.config.relationDatabaseId);
    return [...s].sort();
  }, [data, publicMode, databaseId]);
  const relQueries = useQueries({
    queries: relIds.map((id) => ({
      queryKey: dbKey(id),
      queryFn: () => DbApi.get(id),
      retry: false,
      staleTime: 15_000,
    })),
  });
  const relStamp = relQueries.map((q) => `${q.dataUpdatedAt}`).join(",");

  const publicUsers = (data as PublicDatabaseData | undefined)?.users;
  const appUsers = app?.users;
  const users: LiteUser[] = useMemo(() => {
    const list: LiteUser[] = (publicUsers ?? []).map((u) => ({ ...u }));
    for (const u of appUsers ?? []) if (!list.some((x) => x.id === u.id)) list.push({ id: u.id, name: u.name || u.email, avatarUrl: u.avatarUrl, color: u.color });
    return list;
  }, [publicUsers, appUsers]);

  const compute = useMemo(() => {
    if (!data) return null;
    const umap = new Map(users.map((u) => [u.id, u]));
    const related = (data as PublicDatabaseData).related;
    return new DbCompute(
      databaseId,
      data,
      (id) => related?.[id] ?? qc.getQueryData<DatabaseData>(dbKey(id)),
      (id) => (id ? umap.get(id) : undefined),
    );
    // relStamp: 関連先の更新で作り直す
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, users, databaseId, qc, relStamp]);

  const meId = app && app.me.id !== "guest" ? app.me.id : null;
  const model: DbModel | null = useMemo(() => {
    if (!data || !compute) return null;
    const canEdit = !readOnly && !publicMode && atLeast(data.database.access, "edit") && data.database.archivedAt == null;
    return {
      databaseId,
      data,
      compute,
      canEdit,
      publicMode,
      actions,
      meId,
      users,
      canOpenRows: !publicMode,
      openRow: (rowId: string) => {
        // 画面右のパネル（サイドピーク）で開く。全画面はパネルの「全画面で開く」から
        if (!publicMode) openPeek(navigate, rowId);
      },
    };
  }, [data, compute, readOnly, publicMode, databaseId, actions, meId, users, navigate]);

  return { model, query };
}

export const DbContext = createContext<DbModel | null>(null);
export function useDb(): DbModel {
  const v = useContext(DbContext);
  if (!v) throw new Error("useDb outside DbContext");
  return v;
}

/** 関連先データベース（リレーション編集用） */
export function useRelatedDatabase(dbId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: dbKey(dbId ?? ""),
    queryFn: () => DbApi.get(dbId!),
    enabled: !!dbId && enabled,
    retry: false,
    staleTime: 15_000,
  });
}

/** DatabaseView の UI 状態（ヘッダーメニューからフィルターパネルを開くなど） */
export interface DbUi {
  openPanel: (panel: "filter" | "sort" | "properties" | "settings") => void;
  /** 作成直後にタイトル編集を始める行 */
  editTitleOf: string | null;
  setEditTitleOf: (rowId: string | null) => void;
  embedded: boolean;
}
export const DbUiContext = createContext<DbUi>({ openPanel: () => {}, editTitleOf: null, setEditTitleOf: () => {}, embedded: false });
export const useDbUi = () => useContext(DbUiContext);
