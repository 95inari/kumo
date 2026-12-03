/**
 * 取り込み（選んだ文章 → データベースの決まった場所）の保存と取り消し。
 * 画面（ドキュメント・チャンネル）・Slack・AI のまとめから同じ処理を通す。
 * 変換の規則は src/shared/capture.ts（画面のプレビューと同じ）。
 */
import {
  APPENDABLE,
  BODY,
  CAPTURE_TYPES,
  CONVERT_ERRORS,
  TITLE,
  convertCapture,
  norm,
  titleFrom,
  type CaptureInfo,
  type CaptureMode,
  type CaptureResult,
  type CaptureSource,
  type CaptureTarget,
  type ConvertContext,
  type Converted,
} from "../../shared/capture";
import type { DbProperty, SelectOption, User } from "../../shared/types";
import { getAccessMap } from "../access";
import type { Env } from "../env";
import type { Translate } from "../i18n";
import { loadProperties } from "../routes/databases";
import type { SeedBlock, SeedRun } from "./doc-builder";
import { ftsSetTitle } from "./fts";
import { insertPage, type PageRow } from "./pages";
import { dayKey, dayStartMs, userTimeZone } from "./time";
import { newId, parseJson, sha256 } from "./util";
import { editNote, pageChanged, pageFor } from "./writes";

export class CaptureError extends Error {
  constructor(
    message: string,
    public status: 400 | 403 | 404 | 409 = 400,
  ) {
    super(message);
  }
}

export interface CaptureInput {
  /** 操作ごとの ID（やり直しても二重にならない） */
  requestId: string;
  text: string;
  source: CaptureSource;
  target: CaptureTarget;
  /** 新しい行のタイトル（タイトル以外に入れるとき。省略すると文章の 1 行目） */
  title?: string | null;
  /** 一緒に入れる値（項目ID → 保存する値。プリセットの既定値） */
  values?: Record<string, unknown> | null;
}

interface CaptureRow {
  id: string;
  user_id: string;
  request_id: string;
  source_kind: string;
  source_ref: string;
  source_url: string | null;
  source_label: string;
  excerpt: string;
  database_id: string;
  page_id: string;
  property_id: string;
  created_row: number;
  undo: string | null;
  created_at: number;
  undone_at: number | null;
}

/** 取り消しのための情報 */
interface Undo {
  /** 項目ごとの書き込む前・後の値 */
  props?: Record<string, { before: unknown; after: unknown }>;
  title?: { before: string; after: string };
  /** 本文に足したブロック */
  blocks?: string[];
}

const MAX_TEXT = 20_000;
/** 選択肢を足すときの色（画面の TAG_COLORS と同じ名前） */
const OPTION_COLORS = ["blue", "green", "orange", "purple", "pink", "yellow", "red", "brown", "gray"];

export async function convertContext(env: Env, user: User, opts: { users: boolean; current?: unknown; mode?: CaptureMode }): Promise<ConvertContext> {
  const tz = userTimeZone(env, user.timezone);
  const users = opts.users ? (await env.DB.prepare("SELECT id, name, email FROM users WHERE disabled = 0").all<{ id: string; name: string; email: string }>()).results : [];
  return {
    today: dayKey(Date.now(), tz),
    instant: (day, hour, minute) => new Date(dayStartMs(day, tz) + hour * 3600e3 + minute * 60e3).toISOString(),
    users,
    current: opts.current,
    mode: opts.mode,
  };
}

/** 本文に入れるブロック: 選んだ文章を引用にし、最後に出典を付ける */
export function sourceBlocks(text: string, source: CaptureSource, t: Translate): SeedBlock[] {
  const lines = text.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim()).slice(0, 300);
  const blocks: SeedBlock[] = lines.map((l) => ({ type: "quote", text: l }));
  const label = source.label?.trim() || source.url || "";
  if (label) {
    const runs: SeedRun[] = [{ text: `${t("出典")}: ` }, { text: label, href: safeHref(source.url) }];
    blocks.push({ type: "paragraph", text: "", runs });
  }
  return blocks;
}

/** リンクにしてよい URL（http(s) と、Kumo の中のパス） */
function safeHref(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  if (url.startsWith("/") && !url.startsWith("//")) return url;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" || u.protocol === "slack:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** 選択肢の名前 → ID（無い名前は選択肢に足す。足すにはデータベースの編集権限が要る） */
export async function optionIds(env: Env, user: User, databaseId: string, prop: DbProperty, names: string[], t: Translate): Promise<string[]> {
  const options: SelectOption[] = [...(prop.config.options ?? [])];
  const find = (n: string) => options.find((o) => norm(o.name) === norm(n));
  const missing = [...new Set(names.filter((n) => !find(n)))];
  if (missing.length) {
    const perm = await pageFor(env, user, databaseId, "edit");
    if ("error" in perm) throw new CaptureError(t("選択肢「{0}」がありません", missing[0]));
    for (const name of missing) options.push({ id: newId(), name, color: OPTION_COLORS[options.length % OPTION_COLORS.length] });
    const config = { ...prop.config, options };
    await env.DB.prepare("UPDATE db_properties SET config = ? WHERE id = ? AND database_id = ?").bind(JSON.stringify(config), prop.id, databaseId).run();
    prop.config = config;
  }
  return names.map((n) => find(n)!.id);
}

/** 変換した値を保存する形にする（選択肢の名前は ID に） */
async function storedValue(env: Env, user: User, databaseId: string, prop: DbProperty, conv: Extract<Converted, { ok: true }>, t: Translate) {
  if (prop.type === "select" || prop.type === "status") return (await optionIds(env, user, databaseId, prop, [conv.value as string], t))[0];
  if (prop.type === "multi_select") return optionIds(env, user, databaseId, prop, conv.value as string[], t);
  return conv.value;
}

/** 一緒に入れる値のうち、このデータベースの書き込める項目だけを残す */
function cleanValues(props: DbProperty[], values: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!values || typeof values !== "object") return out;
  for (const [k, v] of Object.entries(values)) {
    const p = props.find((x) => x.id === k);
    if (!p || p.type === "title" || !CAPTURE_TYPES.has(p.type)) continue;
    if (JSON.stringify(v ?? null).length > 4000) continue;
    out[k] = v ?? null;
  }
  return out;
}

async function resultOf(env: Env, cap: CaptureRow): Promise<CaptureResult> {
  const row = await env.DB.prepare("SELECT title FROM pages WHERE id = ?").bind(cap.page_id).first<{ title: string }>();
  return { id: cap.id, databaseId: cap.database_id, rowId: cap.page_id, title: row?.title ?? "", createdRow: !!cap.created_row, propertyId: cap.property_id };
}

export async function performCapture(env: Env, user: User, input: CaptureInput, t: Translate): Promise<CaptureResult> {
  const text = input.text.replace(/\r\n/g, "\n").trim();
  if (!text) throw new CaptureError(t(CONVERT_ERRORS.empty));
  if (text.length > MAX_TEXT) throw new CaptureError(t("文章が長すぎます（{0} 字まで）", MAX_TEXT));
  const prior = await env.DB.prepare("SELECT * FROM captures WHERE user_id = ? AND request_id = ?").bind(user.id, input.requestId).first<CaptureRow>();
  if (prior) return resultOf(env, prior);

  const { target, source } = input;
  const dbr = await pageFor(env, user, target.databaseId, "view");
  if ("error" in dbr || dbr.row.type !== "database") throw new CaptureError(t("データベースが見つかりません"), 404);
  const db = dbr.row;
  let row: PageRow | null = null;
  if (target.rowId) {
    const r = await pageFor(env, user, target.rowId, "edit");
    if ("error" in r) throw new CaptureError(r.error === "not_found" ? t("行が見つかりません") : t("この行を編集する権限がありません"), r.error === "not_found" ? 404 : 403);
    if (r.row.database_id !== db.id) throw new CaptureError(t("行がこのデータベースにありません"));
    row = r.row;
  } else {
    const r = await pageFor(env, user, db.id, "edit");
    if ("error" in r) throw new CaptureError(t("このデータベースに行を追加する権限がありません"), 403);
  }

  const props = await loadProperties(env, db.id);
  const pid = target.propertyId;
  let prop: DbProperty | null = null;
  if (pid === TITLE) prop = props.find((p) => p.type === "title") ?? { id: TITLE, databaseId: db.id, name: TITLE, type: "title", config: {}, sortKey: "" };
  else if (pid !== BODY) {
    prop = props.find((p) => p.id === pid) ?? null;
    if (!prop || !CAPTURE_TYPES.has(prop.type)) throw new CaptureError(t("この項目には入れられません"));
  }
  const mode: CaptureMode = target.mode === "append" && prop && APPENDABLE.has(prop.type) ? "append" : "set";
  const rowProps = row ? parseJson<Record<string, unknown>>(row.properties, {}) : {};

  // 選んだ文章を項目の型に合わせて変換する
  let newTitle: string | undefined;
  const values = cleanValues(props, input.values);
  if (prop) {
    const current = prop.type === "title" ? row?.title : rowProps[prop.id];
    const conv = convertCapture(prop, text, await convertContext(env, user, { users: prop.type === "person", current, mode }));
    if (!conv.ok) throw new CaptureError(t(CONVERT_ERRORS[conv.error]));
    if (prop.type === "title") newTitle = conv.value as string;
    else values[prop.id] = await storedValue(env, user, db.id, prop, conv, t);
  }

  const captureId = newId();
  const at = Date.now();
  const insertCapture = (pageId: string, createdRow: boolean, undo: Undo | null) =>
    env.DB.prepare(
      `INSERT INTO captures (id, user_id, request_id, source_kind, source_ref, source_url, source_label, excerpt, database_id, page_id, property_id, created_row, undo, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(captureId, user.id, input.requestId, source.kind, source.ref.slice(0, 500), source.url?.slice(0, 2000) ?? null, (source.label ?? "").slice(0, 300),
      text.slice(0, 4000), db.id, pageId, pid, createdRow ? 1 : 0, undo ? JSON.stringify(undo) : null, at);

  let rowId: string;
  let title: string;
  if (!row) {
    // 新しい行: 選んだ文章（引用）と出典を本文に入れ、検索の索引・取り込みの記録と同時に作る
    rowId = await sha256(`capture:${user.id}:${input.requestId}`);
    title = (newTitle ?? (input.title?.trim() || titleFrom(text))).slice(0, 500);
    const seeded = await (await editNote(env, user, rowId, { kind: "blocks", requestId: "initial", blocks: sourceBlocks(text, source, t), initial: true }))
      .json<{ text: string; charCount: number }>();
    const properties = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null));
    try {
      await insertPage(env, user, { id: rowId, type: "doc", parentId: db.id, databaseId: db.id, title, properties, bodyIndex: seeded }, [insertCapture(rowId, true, null)]);
    } catch (error) {
      // 同じ操作が同時に届いたとき
      const again = await env.DB.prepare("SELECT * FROM captures WHERE user_id = ? AND request_id = ?").bind(user.id, input.requestId).first<CaptureRow>();
      if (again) return resultOf(env, again);
      throw error;
    }
  } else {
    rowId = row.id;
    title = newTitle ?? row.title;
    const undo: Undo = {};
    if (pid === BODY) {
      const res = await (await editNote(env, user, row.id, { kind: "blocks", requestId: `capture:${input.requestId}`, blocks: sourceBlocks(text, source, t) }))
        .json<{ blockIds?: string[] }>();
      undo.blocks = res.blockIds ?? [];
    }
    const patch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(values)) {
      undo.props ??= {};
      undo.props[k] = { before: rowProps[k] ?? null, after: v };
      patch[k] = v;
    }
    if (newTitle !== undefined) undo.title = { before: row.title, after: newTitle };
    const stmts = [insertCapture(row.id, false, undo)];
    if (Object.keys(patch).length || newTitle !== undefined) {
      stmts.push(
        env.DB.prepare("UPDATE pages SET title = coalesce(?, title), properties = json_patch(properties, ?), updated_at = ?, updated_by = ? WHERE id = ?")
          .bind(newTitle ?? null, JSON.stringify(patch), at, user.id, row.id),
      );
      if (newTitle !== undefined) stmts.push(ftsSetTitle(env, row.id, newTitle));
    }
    await env.DB.batch(stmts);
  }
  await pageChanged(env, rowId, db.id);
  return { id: captureId, databaseId: db.id, rowId, title, createdRow: !row, propertyId: pid };
}

/** 取り込みを取り消す（作った行はゴミ箱へ、書き換えた値は元に戻し、足した本文は消す） */
export async function undoCapture(env: Env, user: User, id: string, t: Translate): Promise<void> {
  const cap = await env.DB.prepare("SELECT * FROM captures WHERE id = ? AND user_id = ?").bind(id, user.id).first<CaptureRow>();
  if (!cap) throw new CaptureError(t("取り込みの記録が見つかりません"), 404);
  if (cap.undone_at) throw new CaptureError(t("すでに取り消しています"), 409);
  const undo = parseJson<Undo>(cap.undo, {});
  const r = await pageFor(env, user, cap.page_id, "edit");
  const at = Date.now();
  if (cap.created_row) {
    // ゴミ箱に入っている（＝もう消えている）ならそのまま取り消し済みにする
    if ("error" in r && r.error === "read_only") throw new CaptureError(t("この行を編集する権限がありません"), 403);
    if (!("error" in r)) await env.DB.prepare("UPDATE pages SET archived_at = ?, archived_by = ? WHERE id = ? AND archived_at IS NULL").bind(at, user.id, cap.page_id).run();
  } else {
    if ("error" in r) throw new CaptureError(r.error === "not_found" ? t("行が見つかりません") : t("この行を編集する権限がありません"), r.error === "not_found" ? 404 : 403);
    const row = r.row;
    const current = parseJson<Record<string, unknown>>(row.properties, {});
    const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const changedLater = Object.entries(undo.props ?? {}).some(([k, v]) => !same(current[k], v.after)) || (undo.title && row.title !== undo.title.after);
    if (changedLater) throw new CaptureError(t("そのあと書き換えられているので、取り消せません"), 409);
    if (undo.blocks?.length) await editNote(env, user, row.id, { kind: "remove", requestId: `undo:${cap.id}`, ids: undo.blocks });
    const patch = Object.fromEntries(Object.entries(undo.props ?? {}).map(([k, v]) => [k, v.before ?? null]));
    if (Object.keys(patch).length || undo.title) {
      await env.DB.batch([
        env.DB.prepare("UPDATE pages SET title = coalesce(?, title), properties = json_patch(properties, ?), updated_at = ?, updated_by = ? WHERE id = ?")
          .bind(undo.title?.before ?? null, JSON.stringify(patch), at, user.id, row.id),
        ...(undo.title ? [ftsSetTitle(env, row.id, undo.title.before)] : []),
      ]);
    }
  }
  await env.DB.prepare("UPDATE captures SET undone_at = ? WHERE id = ?").bind(at, cap.id).run();
  await pageChanged(env, cap.page_id, cap.database_id);
}

/** 取り込みの記録（行の出典、またはメッセージの保存済み表示）。見られない行の分は返さない */
export async function listCaptures(env: Env, user: User, where: { pageId: string } | { sourcePrefix: string }): Promise<CaptureInfo[]> {
  const sql = `SELECT c.*, p.title AS row_title, p.icon AS row_icon, p.properties AS row_props FROM captures c JOIN pages p ON p.id = c.page_id
     WHERE c.undone_at IS NULL AND p.archived_at IS NULL AND ${"pageId" in where ? "c.page_id = ?" : "c.source_ref >= ? AND c.source_ref < ?"}
     ORDER BY c.created_at DESC LIMIT 200`;
  const stmt = env.DB.prepare(sql);
  const { results } = await ("pageId" in where ? stmt.bind(where.pageId) : stmt.bind(where.sourcePrefix, where.sourcePrefix + "￿"))
    .all<CaptureRow & { row_title: string; row_icon: string | null; row_props: string }>();
  if (!results.length) return [];
  const access = await getAccessMap(env, user);
  const visible = results.filter((r) => (access.get(r.page_id) ?? "none") !== "none");
  // 行のステータス（データベースごとの最初のステータス項目）
  const statusProp = new Map<string, DbProperty | null>();
  for (const dbId of new Set(visible.map((r) => r.database_id))) {
    statusProp.set(dbId, (await loadProperties(env, dbId)).find((p) => p.type === "status") ?? null);
  }
  return visible.map((r) => {
    const sp = statusProp.get(r.database_id);
    const v = sp ? parseJson<Record<string, unknown>>(r.row_props, {})[sp.id] : undefined;
    const opt = sp?.config.options?.find((o) => o.id === v);
    return {
      id: r.id,
      sourceKind: r.source_kind as CaptureInfo["sourceKind"],
      sourceRef: r.source_ref,
      sourceUrl: r.source_url,
      sourceLabel: r.source_label,
      excerpt: r.excerpt.slice(0, 300),
      databaseId: r.database_id,
      rowId: r.page_id,
      rowTitle: r.row_title,
      rowIcon: r.row_icon,
      propertyId: r.property_id,
      createdRow: !!r.created_row,
      userId: r.user_id,
      createdAt: r.created_at,
      status: opt ? { name: opt.name, color: opt.color } : null,
    };
  });
}
