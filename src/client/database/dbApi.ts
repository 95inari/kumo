import { api } from "../lib/api";
import type { DatabaseData, DbProperty, DbRow, DbView, Page, PropertyConfig, PropertyType, ViewConfig, ViewType } from "../../shared/types";

/** 公開APIのユーザー（メールなし） */
export interface PublicUser {
  id: string;
  name: string;
  avatarUrl: string | null;
  color: string;
}

/** 公開データベースのレスポンス（DatabaseData + 表示用の付加情報） */
export interface PublicDatabaseData extends DatabaseData {
  related?: Record<string, { properties: DbProperty[]; rows: DbRow[] }>;
  users?: PublicUser[];
}

export type RowPatch = {
  title?: string;
  icon?: string | null;
  cover?: string | null;
  /** マージされる。null はキー削除 */
  properties?: Record<string, unknown>;
  afterId?: string | null;
  beforeId?: string | null;
};

export type ViewPatch = {
  name?: string;
  type?: ViewType;
  /** 浅いマージ。null はキー削除 */
  config?: { [K in keyof ViewConfig]?: ViewConfig[K] | null };
  afterId?: string | null;
  beforeId?: string | null;
};

export type PropertyPatch = {
  name?: string;
  type?: PropertyType;
  /** 置き換え（全体を送る） */
  config?: PropertyConfig;
  afterId?: string | null;
  beforeId?: string | null;
};

const enc = encodeURIComponent;

export const DbApi = {
  get: (id: string) => api<DatabaseData>(`/api/databases/${enc(id)}`),
  getPublic: (token: string, id?: string) =>
    api<PublicDatabaseData>(`/api/public/databases/${enc(token)}${id ? `?id=${enc(id)}` : ""}`),

  createProperty: (dbId: string, body: { name: string; type: PropertyType; config?: PropertyConfig; afterId?: string | null; beforeId?: string | null }) =>
    api<DbProperty>(`/api/databases/${enc(dbId)}/properties`, { method: "POST", json: body }),
  updateProperty: (dbId: string, pid: string, body: PropertyPatch) =>
    api<DbProperty>(`/api/databases/${enc(dbId)}/properties/${enc(pid)}`, { method: "PATCH", json: body }),
  deleteProperty: (dbId: string, pid: string) => api(`/api/databases/${enc(dbId)}/properties/${enc(pid)}`, { method: "DELETE" }),

  createView: (dbId: string, body: { name?: string; type: ViewType; config?: ViewConfig; afterId?: string | null }) =>
    api<DbView>(`/api/databases/${enc(dbId)}/views`, { method: "POST", json: body }),
  updateView: (dbId: string, vid: string, body: ViewPatch) => api<DbView>(`/api/databases/${enc(dbId)}/views/${enc(vid)}`, { method: "PATCH", json: body }),
  deleteView: (dbId: string, vid: string) => api(`/api/databases/${enc(dbId)}/views/${enc(vid)}`, { method: "DELETE" }),
  duplicateView: (dbId: string, vid: string) => api<DbView>(`/api/databases/${enc(dbId)}/views/${enc(vid)}/duplicate`, { method: "POST" }),

  bulkRows: (dbId: string, body: { ids: string[]; archive?: boolean; properties?: Record<string, unknown> }) =>
    api<{ ok: true; count: number }>(`/api/databases/${enc(dbId)}/rows/bulk`, { method: "POST", json: body }),

  // 行 = ページ（既存の /api/pages を使う）
  createRow: (dbId: string, body: { title?: string; properties?: Record<string, unknown>; afterId?: string | null; beforeId?: string | null }) =>
    api<Page>("/api/pages", { method: "POST", json: { databaseId: dbId, ...body } }),
  updateRow: (rowId: string, body: RowPatch) => api<Page>(`/api/pages/${enc(rowId)}`, { method: "PATCH", json: body }),
  archiveRow: (rowId: string) => api(`/api/pages/${enc(rowId)}`, { method: "DELETE" }),
  duplicateRow: (rowId: string) => api<{ id: string }>(`/api/pages/${enc(rowId)}/duplicate`, { method: "POST", json: {} }),
};

export const pageToRow = (p: Page): DbRow => ({
  id: p.id,
  title: p.title,
  icon: p.icon,
  cover: p.cover,
  sortKey: p.sortKey,
  properties: p.properties ?? {},
  createdAt: p.createdAt,
  createdBy: p.createdBy,
  updatedAt: p.updatedAt,
  updatedBy: p.updatedBy,
});
