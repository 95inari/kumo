import { Hono } from "hono";
import { generateKeyBetween } from "fractional-indexing";
import type { AppEnv, Env } from "../env";
import type {
  Access,
  DatabaseData,
  DbProperty,
  DbRow,
  DbView,
  PropertyConfig,
  PropertyType,
  SelectOption,
  User,
  ViewConfig,
  ViewType,
} from "../../shared/types";
import { atLeast } from "../../shared/types";
import { getPageAccess } from "../access";
import { notify } from "../hub";
import { newId, now, parseJson } from "../lib/util";
import { getPageRow, subtreeIds, toPage, type PageRow } from "../lib/pages";
import type { Translate } from "../i18n";

/** データベース API（プロパティ・ビュー・行の一括操作）。行の作成/更新/削除は /api/pages を使う */
export const databaseRoutes = new Hono<AppEnv>();

// ---------- 型・変換 ----------
interface PropRow {
  id: string;
  database_id: string;
  name: string;
  type: PropertyType;
  config: string;
  sort_key: string;
  created_at: number;
}
interface ViewRow {
  id: string;
  database_id: string;
  name: string;
  type: ViewType;
  config: string;
  sort_key: string;
  created_at: number;
}

export const PROPERTY_TYPES: PropertyType[] = [
  "title",
  "text",
  "number",
  "select",
  "multi_select",
  "status",
  "date",
  "checkbox",
  "url",
  "email",
  "phone",
  "person",
  "files",
  "relation",
  "rollup",
  "formula",
  "created_time",
  "created_by",
  "last_edited_time",
  "last_edited_by",
  "char_count",
];
const VIEW_TYPES: ViewType[] = ["table", "board", "list", "gallery", "calendar", "timeline", "flow"];
const COMPUTED: PropertyType[] = ["rollup", "formula", "created_time", "created_by", "last_edited_time", "last_edited_by", "title", "char_count"];
const OPTION_TYPES: PropertyType[] = ["select", "multi_select", "status"];
const OPTION_COLORS = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"];

const toProp = (r: PropRow): DbProperty => ({
  id: r.id,
  databaseId: r.database_id,
  name: r.name,
  type: r.type,
  config: parseJson<PropertyConfig>(r.config, {}),
  sortKey: r.sort_key,
});
const toView = (r: ViewRow): DbView => ({
  id: r.id,
  databaseId: r.database_id,
  name: r.name,
  type: r.type,
  config: parseJson<ViewConfig>(r.config, {}),
  sortKey: r.sort_key,
});
export const toRow = (r: PageRow): DbRow => ({
  id: r.id,
  title: r.title,
  icon: r.icon,
  cover: r.cover,
  sortKey: r.sort_key,
  properties: parseJson<Record<string, unknown>>(r.properties, {}),
  createdAt: r.created_at,
  createdBy: r.created_by,
  updatedAt: r.updated_at,
  updatedBy: r.updated_by,
  charCount: (r as PageRow & { char_count?: number }).char_count ?? 0,
});

export async function loadProperties(env: Env, dbId: string): Promise<DbProperty[]> {
  const { results } = await env.DB.prepare("SELECT * FROM db_properties WHERE database_id = ? ORDER BY sort_key, created_at").bind(dbId).all<PropRow>();
  return results.map(toProp);
}
async function loadViews(env: Env, dbId: string): Promise<DbView[]> {
  const { results } = await env.DB.prepare("SELECT * FROM db_views WHERE database_id = ? ORDER BY sort_key, created_at").bind(dbId).all<ViewRow>();
  return results.map(toView);
}
export async function loadRows(env: Env, dbId: string): Promise<DbRow[]> {
  const { results } = await env.DB.prepare("SELECT * FROM pages WHERE database_id = ? AND +archived_at IS NULL ORDER BY sort_key").bind(dbId).all<PageRow>();
  return results.map(toRow);
}

/** DatabaseData をまとめて読み込む（公開ページからも使う） */
export async function loadDatabaseData(env: Env, row: PageRow, access: Access): Promise<DatabaseData> {
  const [properties, views, rows] = await Promise.all([loadProperties(env, row.id), loadViews(env, row.id), loadRows(env, row.id)]);
  return { database: toPage(row, access), properties, views, rows };
}

async function requireDb(env: Env, user: User, id: string, min: Access) {
  const row = await getPageRow(env, id);
  if (!row || row.type !== "database") return { error: "not_found" as const, status: 404 as const };
  const { access } = await getPageAccess(env, user, id);
  const effective: Access = row.archived_at && atLeast(access, "view") ? "view" : access;
  if (!atLeast(effective, min)) return { error: "forbidden" as const, status: 403 as const };
  return { row, access: effective };
}

/** 小さなリスト（プロパティ・ビュー）内で afterId / beforeId の位置に入る sort_key を作る */
function keyBetweenIn(items: { id: string; sortKey: string }[], selfId: string | null, opts: { afterId?: string | null; beforeId?: string | null }): string {
  const list = items.filter((x) => x.id !== selfId).sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  const safe = (a: string | null, b: string | null) => {
    try {
      return generateKeyBetween(a, b);
    } catch {
      return generateKeyBetween(list.length ? list[list.length - 1].sortKey : null, null);
    }
  };
  if (opts.afterId) {
    const i = list.findIndex((x) => x.id === opts.afterId);
    if (i >= 0) return safe(list[i].sortKey, list[i + 1]?.sortKey ?? null);
  }
  if (opts.beforeId) {
    const i = list.findIndex((x) => x.id === opts.beforeId);
    if (i >= 0) return safe(list[i - 1]?.sortKey ?? null, list[i].sortKey);
  }
  return safe(list.length ? list[list.length - 1].sortKey : null, null);
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null ? [] : [v]);

function sanitizeConfig(type: PropertyType, config: unknown): PropertyConfig {
  const c: PropertyConfig = isObj(config) ? (config as PropertyConfig) : {};
  if (OPTION_TYPES.includes(type)) {
    const seen = new Set<string>();
    c.options = asArr(c.options)
      .filter(isObj)
      .map((o, i) => {
        const opt: SelectOption = {
          id: typeof o.id === "string" && o.id ? o.id : newId(),
          name: String(o.name ?? "").slice(0, 200),
          color: typeof o.color === "string" ? o.color : OPTION_COLORS[i % OPTION_COLORS.length],
        };
        if (type === "status") opt.group = o.group === "in_progress" || o.group === "done" ? o.group : "todo";
        return opt;
      })
      .filter((o) => !seen.has(o.id) && (seen.add(o.id), true));
  }
  return c;
}

function defaultConfig(t: Translate, type: PropertyType): PropertyConfig {
  if (type === "status")
    return {
      options: [
        { id: newId(), name: t("未着手"), color: "gray", group: "todo" },
        { id: newId(), name: t("進行中"), color: "blue", group: "in_progress" },
        { id: newId(), name: t("完了"), color: "green", group: "done" },
      ],
    };
  if (type === "select" || type === "multi_select") return { options: [] };
  if (type === "number") return { numberFormat: "number" };
  if (type === "formula") return { expression: "" };
  if (type === "rollup") return { rollupFunction: "show_original" };
  return {};
}

// ----- 型変更時の値変換 -----
// i18n-ignore（入力された文字を見分ける表）
const TRUTHY = new Set(["true", "yes", "y", "1", "on", "✓", "✔", "☑", "x", "はい", "済", "完了", "済み"]);

function valueToText(v: unknown, from: DbProperty, userNames: Map<string, string>): string | null {
  if (v == null || v === "") return null;
  const optName = (id: unknown) => from.config.options?.find((o) => o.id === id)?.name;
  switch (from.type) {
    case "select":
    case "status":
      return optName(v) ?? null;
    case "multi_select":
      return asArr(v).map(optName).filter(Boolean).join(", ") || null;
    case "date":
      if (isObj(v)) return String(v.start ?? "") + (v.end ? ` → ${v.end}` : "") || null;
      return null;
    case "checkbox":
      return v ? "Yes" : null;
    case "person":
      return asArr(v).map((id) => userNames.get(String(id))).filter(Boolean).join(", ") || null;
    case "files":
      return asArr(v).filter(isObj).map((f) => String(f.url ?? "")).filter(Boolean).join(", ") || null;
    case "relation":
      return null;
    case "number":
      return typeof v === "number" ? String(v) : null;
    default:
      return typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : null;
  }
}

function parseDateText(s: string): { start: string; end: null } | null {
  const m = s.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (m) return { start: `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`, end: null };
  return null;
}

/** 1つの値を from → to に変換。undefined = 値を削除 */
function convertValue(
  v: unknown,
  from: DbProperty,
  to: { type: PropertyType; config: PropertyConfig },
  helpers: { userNames: Map<string, string>; ensureOption: (name: string) => string; relationChanged: boolean },
): unknown {
  if (v == null) return undefined;
  const ft = from.type;
  const tt = to.type;
  const validIds = new Set((to.config.options ?? []).map((o) => o.id));
  if (COMPUTED.includes(tt)) return undefined;
  // 同じ型（オプション削除・リレーション先変更への追従）
  if (ft === tt) {
    if (tt === "select" || tt === "status") return validIds.has(String(v)) ? v : undefined;
    if (tt === "multi_select") {
      const ids = asArr(v).filter((id) => validIds.has(String(id)));
      return ids.length ? ids : undefined;
    }
    if (tt === "relation" && helpers.relationChanged) return undefined;
    return v;
  }
  const text = valueToText(v, from, helpers.userNames);
  switch (tt) {
    case "text":
    case "url":
    case "email":
    case "phone":
      return text ?? undefined;
    case "number": {
      if (typeof v === "number") return v;
      if (ft === "checkbox") return v ? 1 : 0;
      if (!text) return undefined;
      const n = Number(text.replace(/[,，¥$%\s]/g, ""));
      return Number.isFinite(n) ? n : undefined;
    }
    case "checkbox":
      if (ft === "number") return v !== 0;
      return text ? TRUTHY.has(text.trim().toLowerCase()) : undefined;
    case "select":
    case "status": {
      if ((ft === "select" || ft === "status") && validIds.has(String(v))) return v;
      if (ft === "multi_select") {
        const first = asArr(v).find((id) => validIds.has(String(id)));
        if (first) return first;
      }
      const name = (text ?? "").split(",")[0]?.trim();
      return name ? helpers.ensureOption(name.slice(0, 100)) : undefined;
    }
    case "multi_select": {
      if ((ft === "select" || ft === "status") && validIds.has(String(v))) return [v];
      if (!text) return undefined;
      const ids = [...new Set(text.split(/[,、]/).map((s) => s.trim()).filter(Boolean).slice(0, 30).map((n) => helpers.ensureOption(n.slice(0, 100))))];
      return ids.length ? ids : undefined;
    }
    case "date":
      return text ? (parseDateText(text) ?? undefined) : undefined;
    case "person":
      return undefined;
    case "files":
      if (text && /^(https?:\/\/|\/files\/)/.test(text.trim())) {
        const parts = text.split(/,\s*/).filter(Boolean);
        return parts.map((u) => ({ url: u, name: decodeURIComponent(u.split("/").pop() || u) }));
      }
      return undefined;
    case "relation":
      return undefined;
    default:
      return undefined;
  }
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function batchRun(env: Env, stmts: D1PreparedStatement[]) {
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
}

// ---------- 取得 ----------
databaseRoutes.get("/:id", async (c) => {
  const r = await requireDb(c.env, c.get("user"), c.req.param("id"), "view");
  if ("error" in r) return c.json({ error: r.error }, r.status);
  return c.json(await loadDatabaseData(c.env, r.row, r.access));
});

// ---------- プロパティ ----------
databaseRoutes.post("/:id/properties", async (c) => {
  const t = c.get("t");
  const user = c.get("user");
  const dbId = c.req.param("id");
  const r = await requireDb(c.env, user, dbId, "edit");
  if ("error" in r) return c.json({ error: r.error }, r.status);
  const body = await c.req.json<{ name?: string; type: PropertyType; config?: PropertyConfig; afterId?: string | null; beforeId?: string | null }>();
  if (!PROPERTY_TYPES.includes(body.type) || body.type === "title") return c.json({ error: "invalid type" }, 400);
  const props = await loadProperties(c.env, dbId);
  const name = (body.name ?? "").trim().slice(0, 200) || t("プロパティ");
  const config = sanitizeConfig(body.type, { ...defaultConfig(t, body.type), ...(body.config ?? {}) });
  const id = newId();
  const sortKey = keyBetweenIn(props, null, { afterId: body.afterId, beforeId: body.beforeId });
  await c.env.DB.prepare("INSERT INTO db_properties (id, database_id, name, type, config, sort_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, dbId, name, body.type, JSON.stringify(config), sortKey, now())
    .run();
  await notify(c.env, { type: "database", databaseId: dbId });
  const prop: DbProperty = { id, databaseId: dbId, name, type: body.type, config, sortKey };
  return c.json(prop, 201);
});

databaseRoutes.patch("/:id/properties/:pid", async (c) => {
  const t = c.get("t");
  const user = c.get("user");
  const dbId = c.req.param("id");
  const pid = c.req.param("pid");
  const r = await requireDb(c.env, user, dbId, "edit");
  if ("error" in r) return c.json({ error: r.error }, r.status);
  const body = await c.req.json<{
    name?: string;
    type?: PropertyType;
    config?: PropertyConfig;
    afterId?: string | null;
    beforeId?: string | null;
  }>();
  const props = await loadProperties(c.env, dbId);
  const prop = props.find((p) => p.id === pid);
  if (!prop) return c.json({ error: "not_found" }, 404);

  let type = prop.type;
  if (body.type !== undefined && body.type !== prop.type) {
    if (prop.type === "title" || body.type === "title" || !PROPERTY_TYPES.includes(body.type)) return c.json({ error: "invalid type" }, 400);
    type = body.type;
  }
  const typeChanged = type !== prop.type;
  let config: PropertyConfig;
  if (body.config !== undefined) config = { ...body.config };
  else if (typeChanged) config = { ...prop.config };
  else config = prop.config;
  if (typeChanged) {
    // 選択肢を引き継ぐ（select ⇄ status ⇄ multi_select）
    if (OPTION_TYPES.includes(type)) {
      if (!config.options?.length && OPTION_TYPES.includes(prop.type)) config.options = prop.config.options ?? [];
      if (!config.options) config.options = type === "status" ? (defaultConfig(t, "status").options ?? []) : [];
    }
    for (const [k, v] of Object.entries(defaultConfig(t, type))) if ((config as Record<string, unknown>)[k] === undefined) (config as Record<string, unknown>)[k] = v;
  }
  config = sanitizeConfig(type, config);

  const sets: string[] = [];
  const args: unknown[] = [];
  const set = (col: string, v: unknown) => {
    sets.push(`${col} = ?`);
    args.push(v);
  };
  let name = prop.name;
  if (body.name !== undefined) {
    name = body.name.trim().slice(0, 200) || prop.name;
    if (name !== prop.name) set("name", name);
  }
  if (typeChanged) set("type", type);
  if (body.config !== undefined || typeChanged) set("config", JSON.stringify(config));
  let sortKey = prop.sortKey;
  if (body.afterId !== undefined || body.beforeId !== undefined) {
    sortKey = keyBetweenIn(props, pid, { afterId: body.afterId, beforeId: body.beforeId });
    set("sort_key", sortKey);
  }

  // 行の値の書き換えが必要か
  const oldIds = new Set((prop.config.options ?? []).map((o) => o.id));
  const newIds = new Set((config.options ?? []).map((o) => o.id));
  const optionsRemoved = OPTION_TYPES.includes(type) && [...oldIds].some((id) => !newIds.has(id));
  const relationChanged = type === "relation" && prop.type === "relation" && (config.relationDatabaseId ?? null) !== (prop.config.relationDatabaseId ?? null);
  const stmts: D1PreparedStatement[] = [];
  if ((typeChanged && !COMPUTED.includes(prop.type)) || optionsRemoved || relationChanged || (typeChanged && COMPUTED.includes(type))) {
    const { results: rows } = await c.env.DB.prepare("SELECT id, properties FROM pages WHERE database_id = ?").bind(dbId).all<{ id: string; properties: string }>();
    const userNames = new Map<string, string>();
    if (prop.type === "person") {
      const { results: us } = await c.env.DB.prepare("SELECT id, name, email FROM users").all<{ id: string; name: string; email: string }>();
      for (const u of us) userNames.set(u.id, u.name || u.email.split("@")[0]);
    }
    const options = [...(config.options ?? [])];
    let optionsAdded = false;
    const ensureOption = (n: string) => {
      const found = options.find((o) => o.name === n);
      if (found) return found.id;
      const o: SelectOption = { id: newId(), name: n, color: OPTION_COLORS[options.length % OPTION_COLORS.length] };
      if (type === "status") o.group = "todo";
      options.push(o);
      optionsAdded = true;
      return o.id;
    };
    for (const row of rows) {
      const values = parseJson<Record<string, unknown>>(row.properties, {});
      if (!(pid in values)) continue;
      const nv = convertValue(values[pid], prop, { type, config: { ...config, options } }, { userNames, ensureOption, relationChanged });
      if (JSON.stringify(nv) === JSON.stringify(values[pid])) continue;
      if (nv === undefined) delete values[pid];
      else values[pid] = nv;
      stmts.push(c.env.DB.prepare("UPDATE pages SET properties = ? WHERE id = ?").bind(JSON.stringify(values), row.id));
    }
    if (optionsAdded) {
      config = { ...config, options };
      const i = sets.findIndex((s) => s.startsWith("config"));
      if (i >= 0) args[i] = JSON.stringify(config);
      else set("config", JSON.stringify(config));
    }
  }
  // 名前変更時は数式内の prop("旧名") を追従
  if (name !== prop.name) {
    const re = new RegExp(`prop\\(\\s*(["'])${escapeRegex(prop.name)}\\1\\s*\\)`, "g");
    for (const p of props) {
      if (p.type !== "formula" || !p.config.expression || !re.test(p.config.expression)) continue;
      re.lastIndex = 0;
      const to = `prop("${name.replace(/"/g, '\\"')}")`;
      const expression = p.config.expression.replace(re, () => to);
      stmts.push(c.env.DB.prepare("UPDATE db_properties SET config = ? WHERE id = ?").bind(JSON.stringify({ ...p.config, expression }), p.id));
    }
  }
  if (sets.length) stmts.unshift(c.env.DB.prepare(`UPDATE db_properties SET ${sets.join(", ")} WHERE id = ?`).bind(...args, pid));
  if (stmts.length) {
    await batchRun(c.env, stmts);
    await notify(c.env, { type: "database", databaseId: dbId });
  }
  const out: DbProperty = { ...prop, name, type, config, sortKey };
  return c.json(out);
});

databaseRoutes.delete("/:id/properties/:pid", async (c) => {
  const t = c.get("t");
  const user = c.get("user");
  const dbId = c.req.param("id");
  const pid = c.req.param("pid");
  const r = await requireDb(c.env, user, dbId, "edit");
  if ("error" in r) return c.json({ error: r.error }, r.status);
  const prop = await c.env.DB.prepare("SELECT * FROM db_properties WHERE id = ? AND database_id = ?").bind(pid, dbId).first<PropRow>();
  if (!prop) return c.json({ error: "not_found" }, 404);
  if (prop.type === "title") return c.json({ error: t("タイトルプロパティは削除できません") }, 400);
  const views = await loadViews(c.env, dbId);
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare("DELETE FROM db_properties WHERE id = ?").bind(pid),
    c.env.DB.prepare(`UPDATE pages SET properties = json_remove(properties, '$."' || ? || '"') WHERE database_id = ? AND json_type(properties, '$."' || ? || '"') IS NOT NULL`).bind(
      pid,
      dbId,
      pid,
    ),
  ];
  for (const v of views) {
    const cfg = { ...v.config };
    const before = JSON.stringify(cfg);
    if (cfg.filters) cfg.filters = cfg.filters.filter((f) => f.propertyId !== pid);
    if (cfg.sorts) cfg.sorts = cfg.sorts.filter((s) => s.propertyId !== pid);
    if (cfg.groupBy === pid) cfg.groupBy = null;
    if (cfg.calendarBy === pid) delete cfg.calendarBy;
    if (cfg.timelineBy === pid) delete cfg.timelineBy;
    if (cfg.timelineDependency === pid) delete cfg.timelineDependency;
    if (cfg.timelineColumns) cfg.timelineColumns = cfg.timelineColumns.filter((x) => x !== pid);
    if (cfg.flowEdgeProperty === pid) delete cfg.flowEdgeProperty;
    if (cfg.flowCardProperties) cfg.flowCardProperties = cfg.flowCardProperties.filter((x) => x !== pid);
    if (cfg.cardPreview === pid) cfg.cardPreview = "cover";
    if (cfg.visibleProperties) cfg.visibleProperties = cfg.visibleProperties.filter((x) => x !== pid);
    if (cfg.hiddenProperties) cfg.hiddenProperties = cfg.hiddenProperties.filter((x) => x !== pid);
    if (cfg.propertyOrder) cfg.propertyOrder = cfg.propertyOrder.filter((x) => x !== pid);
    if (cfg.columnWidths && pid in cfg.columnWidths) {
      cfg.columnWidths = { ...cfg.columnWidths };
      delete cfg.columnWidths[pid];
    }
    if (JSON.stringify(cfg) !== before) stmts.push(c.env.DB.prepare("UPDATE db_views SET config = ? WHERE id = ?").bind(JSON.stringify(cfg), v.id));
  }
  await batchRun(c.env, stmts);
  await notify(c.env, { type: "database", databaseId: dbId });
  return c.json({ ok: true });
});

// ---------- ビュー ----------
function defaultViewConfig(type: ViewType, props: DbProperty[]): ViewConfig {
  if (type === "board") {
    const g = props.find((p) => p.type === "status") ?? props.find((p) => p.type === "select");
    return g ? { groupBy: g.id } : {};
  }
  if (type === "calendar") {
    const d = props.find((p) => p.type === "date");
    return d ? { calendarBy: d.id } : {};
  }
  if (type === "gallery") return { cardPreview: "cover", cardSize: "medium" };
  if (type === "timeline") {
    const d = props.find((p) => p.type === "date");
    const dep = props.find((p) => p.type === "relation" && /前提|依存|depend/i.test(p.name));
    return { ...(d ? { timelineBy: d.id } : {}), timelineZoom: "week", ...(dep ? { timelineDependency: dep.id } : {}) };
  }
  if (type === "flow") {
    const e = props.find((p) => p.type === "relation" && p.config.relationDatabaseId === p.databaseId);
    return e ? { flowEdgeProperty: e.id } : {};
  }
  return {};
}
const viewLabel = (t: Translate): Record<ViewType, string> => ({
  table: t("テーブル"),
  board: t("ボード::ビュー"),
  list: t("リスト"),
  gallery: t("ギャラリー"),
  calendar: t("カレンダー"),
  timeline: t("タイムライン"),
  flow: t("フロー"),
});

databaseRoutes.post("/:id/views", async (c) => {
  const t = c.get("t");
  const user = c.get("user");
  const dbId = c.req.param("id");
  const r = await requireDb(c.env, user, dbId, "edit");
  if ("error" in r) return c.json({ error: r.error }, r.status);
  const body = await c.req.json<{ name?: string; type: ViewType; config?: ViewConfig; afterId?: string | null }>();
  if (!VIEW_TYPES.includes(body.type)) return c.json({ error: "invalid type" }, 400);
  const [props, views] = await Promise.all([loadProperties(c.env, dbId), loadViews(c.env, dbId)]);
  const config: ViewConfig = { ...defaultViewConfig(body.type, props), ...(isObj(body.config) ? body.config : {}) };
  const name = (body.name ?? "").trim().slice(0, 100) || viewLabel(t)[body.type];
  const id = newId();
  const sortKey = keyBetweenIn(views, null, { afterId: body.afterId });
  await c.env.DB.prepare("INSERT INTO db_views (id, database_id, name, type, config, sort_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, dbId, name, body.type, JSON.stringify(config), sortKey, now())
    .run();
  await notify(c.env, { type: "database", databaseId: dbId });
  const view: DbView = { id, databaseId: dbId, name, type: body.type, config, sortKey };
  return c.json(view, 201);
});

/** config は浅いマージ（値が null のキーは削除） */
databaseRoutes.patch("/:id/views/:vid", async (c) => {
  const user = c.get("user");
  const dbId = c.req.param("id");
  const vid = c.req.param("vid");
  const r = await requireDb(c.env, user, dbId, "edit");
  if ("error" in r) return c.json({ error: r.error }, r.status);
  const body = await c.req.json<{ name?: string; type?: ViewType; config?: Partial<Record<keyof ViewConfig, unknown>>; afterId?: string | null; beforeId?: string | null }>();
  const views = await loadViews(c.env, dbId);
  const view = views.find((v) => v.id === vid);
  if (!view) return c.json({ error: "not_found" }, 404);
  const next: DbView = { ...view, config: { ...view.config } };
  if (body.name !== undefined) next.name = body.name.trim().slice(0, 100) || view.name;
  if (body.type !== undefined) {
    if (!VIEW_TYPES.includes(body.type)) return c.json({ error: "invalid type" }, 400);
    if (body.type !== view.type) {
      next.type = body.type;
      const props = await loadProperties(c.env, dbId);
      for (const [k, v] of Object.entries(defaultViewConfig(body.type, props))) {
        const cur = (next.config as Record<string, unknown>)[k];
        if (cur === undefined || cur === null) (next.config as Record<string, unknown>)[k] = v;
      }
    }
  }
  if (isObj(body.config)) {
    const cfg = next.config as Record<string, unknown>;
    for (const [k, v] of Object.entries(body.config)) {
      if (v === null) delete cfg[k];
      else cfg[k] = v;
    }
  }
  if (body.afterId !== undefined || body.beforeId !== undefined) next.sortKey = keyBetweenIn(views, vid, { afterId: body.afterId, beforeId: body.beforeId });
  await c.env.DB.prepare("UPDATE db_views SET name = ?, type = ?, config = ?, sort_key = ? WHERE id = ?")
    .bind(next.name, next.type, JSON.stringify(next.config), next.sortKey, vid)
    .run();
  await notify(c.env, { type: "database", databaseId: dbId });
  return c.json(next);
});

databaseRoutes.delete("/:id/views/:vid", async (c) => {
  const t = c.get("t");
  const user = c.get("user");
  const dbId = c.req.param("id");
  const vid = c.req.param("vid");
  const r = await requireDb(c.env, user, dbId, "edit");
  if ("error" in r) return c.json({ error: r.error }, r.status);
  const views = await loadViews(c.env, dbId);
  if (!views.some((v) => v.id === vid)) return c.json({ error: "not_found" }, 404);
  if (views.length <= 1) return c.json({ error: t("最後のビューは削除できません") }, 400);
  await c.env.DB.prepare("DELETE FROM db_views WHERE id = ?").bind(vid).run();
  await notify(c.env, { type: "database", databaseId: dbId });
  return c.json({ ok: true });
});

databaseRoutes.post("/:id/views/:vid/duplicate", async (c) => {
  const t = c.get("t");
  const user = c.get("user");
  const dbId = c.req.param("id");
  const vid = c.req.param("vid");
  const r = await requireDb(c.env, user, dbId, "edit");
  if ("error" in r) return c.json({ error: r.error }, r.status);
  const views = await loadViews(c.env, dbId);
  const view = views.find((v) => v.id === vid);
  if (!view) return c.json({ error: "not_found" }, 404);
  const id = newId();
  const name = t("{0} のコピー", view.name).slice(0, 100);
  const sortKey = keyBetweenIn(views, null, { afterId: vid });
  await c.env.DB.prepare("INSERT INTO db_views (id, database_id, name, type, config, sort_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, dbId, name, view.type, JSON.stringify(view.config), sortKey, now())
    .run();
  await notify(c.env, { type: "database", databaseId: dbId });
  const out: DbView = { id, databaseId: dbId, name, type: view.type, config: view.config, sortKey };
  return c.json(out, 201);
});

// ---------- 行の一括操作（複数選択の削除・一括編集） ----------
databaseRoutes.post("/:id/rows/bulk", async (c) => {
  const user = c.get("user");
  const dbId = c.req.param("id");
  const r = await requireDb(c.env, user, dbId, "edit");
  if ("error" in r) return c.json({ error: r.error }, r.status);
  const body = await c.req.json<{ ids: string[]; archive?: boolean; properties?: Record<string, unknown> }>();
  const ids = [...new Set(asArr(body.ids).map(String))].slice(0, 500);
  if (!ids.length) return c.json({ ok: true, count: 0 });
  const rows: { id: string; properties: string }[] = [];
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await c.env.DB.prepare(`SELECT id, properties FROM pages WHERE database_id = ? AND id IN (${chunk.map(() => "?").join(",")})`)
      .bind(dbId, ...chunk)
      .all<{ id: string; properties: string }>();
    rows.push(...results);
  }
  const t = now();
  const stmts: D1PreparedStatement[] = [];
  if (body.archive) {
    const all = new Set<string>();
    for (const row of rows) for (const sid of await subtreeIds(c.env, row.id)) all.add(sid);
    const list = [...all];
    for (let i = 0; i < list.length; i += 90) {
      const chunk = list.slice(i, i + 90);
      stmts.push(
        c.env.DB.prepare(`UPDATE pages SET archived_at = ?, archived_by = ? WHERE +archived_at IS NULL AND id IN (${chunk.map(() => "?").join(",")})`).bind(t, user.id, ...chunk),
      );
    }
  } else if (isObj(body.properties)) {
    for (const row of rows) {
      const merged = { ...parseJson<Record<string, unknown>>(row.properties, {}), ...body.properties };
      for (const k of Object.keys(merged)) if (merged[k] === null) delete merged[k];
      stmts.push(c.env.DB.prepare("UPDATE pages SET properties = ?, updated_at = ?, updated_by = ? WHERE id = ?").bind(JSON.stringify(merged), t, user.id, row.id));
    }
  }
  await batchRun(c.env, stmts);
  await notify(c.env, { type: "database", databaseId: dbId });
  return c.json({ ok: true, count: rows.length });
});
