/**
 * ナレッジベース（Slack・会議メモ・チャンネルからまとめた知識をためるデータベース）。
 * 作るときに、どの項目が何か（種別・ステータス・出典…）を app_settings に覚えておく。
 * 名前を変えられても、AI のまとめは覚えた ID で項目を探す。
 */
import { m } from "../../shared/i18n";
import type { DbProperty, SelectOption, User } from "../../shared/types";
import type { Env } from "../env";
import type { Translate } from "../i18n";
import { loadProperties } from "../routes/databases";
import { addViews, createDatabase } from "../routes/templates";
import { getSetting, setSetting } from "./settings";
import { newId } from "./util";

export const KNOWLEDGE_KINDS = [m("決定事項"), m("手順・ノウハウ"), m("FAQ"), m("仕様"), m("トラブル対応"), m("用語")];
export const KNOWLEDGE_ORIGINS = [m("Slack"), m("会議メモ"), m("チャンネル"), m("ドキュメント"), m("手動")];

/** ナレッジベースの項目（データベースの項目 ID） */
export interface KnowledgeFields {
  kind: string | null;
  status: string | null;
  tags: string | null;
  source: string | null;
  origin: string | null;
  date: string | null;
  people: string | null;
  reviewer: string | null;
}

const settingKey = (databaseId: string) => `knowledge:${databaseId}`;

export async function createKnowledgeDatabase(env: Env, user: User, t: Translate, parentId: string | null, title?: string): Promise<string> {
  const option = (names: string[], colors: string[], group?: (i: number) => SelectOption["group"]): SelectOption[] =>
    names.map((n, i) => ({ id: newId(), name: t(n), color: colors[i % colors.length], ...(group ? { group: group(i) } : {}) }));
  const status = option([m("要確認"), m("確認済み"), m("古い")], ["orange", "green", "gray"], (i) => (i === 0 ? "todo" : "done"));
  const { id, p } = await createDatabase(env, user, parentId, title?.trim() || t("ナレッジ"), "📚", [
    { key: "title", name: t("名前"), type: "title" },
    { key: "kind", name: t("種別"), type: "select", config: { options: option(KNOWLEDGE_KINDS, ["blue", "green", "purple", "yellow", "red", "gray"]) } },
    { key: "status", name: t("ステータス"), type: "status", config: { options: status } },
    { key: "tags", name: t("タグ"), type: "multi_select", config: { options: [] } },
    { key: "source", name: t("出典"), type: "url" },
    { key: "origin", name: t("出典元"), type: "select", config: { options: option(KNOWLEDGE_ORIGINS, ["purple", "blue", "green", "brown", "gray"]) } },
    { key: "date", name: t("日付"), type: "date" },
    { key: "people", name: t("関係者"), type: "person" },
    { key: "reviewer", name: t("確認者"), type: "person" },
  ]);
  await addViews(env, id, p, [
    { name: t("すべて"), type: "table", config: (x) => ({ sorts: [{ propertyId: x.date, direction: "desc" }] }) },
    { name: t("確認待ち"), type: "board", config: (x) => ({ groupBy: x.status }) },
    { name: t("種別ごと"), type: "list", config: (x) => ({ groupBy: x.kind }) },
  ]);
  const fields: KnowledgeFields = { kind: p.kind, status: p.status, tags: p.tags, source: p.source, origin: p.origin, date: p.date, people: p.people, reviewer: p.reviewer };
  await setSetting(env, settingKey(id), fields, user.id);
  return id;
}

/** ナレッジベースの項目。作ったときに覚えた ID が無ければ、型と名前から推し量る */
export async function knowledgeFields(env: Env, databaseId: string, t: Translate): Promise<{ fields: KnowledgeFields; props: DbProperty[] }> {
  const props = await loadProperties(env, databaseId);
  const saved = await getSetting<Partial<KnowledgeFields>>(env, settingKey(databaseId), {});
  const has = (id: string | null | undefined) => (id && props.some((p) => p.id === id) ? id : null);
  const byName = (type: DbProperty["type"], ...names: string[]) =>
    props.find((p) => p.type === type && names.some((n) => p.name === n || p.name === t(n)))?.id ?? null;
  const firstOf = (type: DbProperty["type"]) => props.find((p) => p.type === type)?.id ?? null;
  return {
    props,
    fields: {
      kind: has(saved.kind) ?? byName("select", m("種別")),
      status: has(saved.status) ?? firstOf("status"),
      tags: has(saved.tags) ?? byName("multi_select", m("タグ")) ?? firstOf("multi_select"),
      source: has(saved.source) ?? byName("url", m("出典")) ?? firstOf("url"),
      origin: has(saved.origin) ?? byName("select", m("出典元")),
      date: has(saved.date) ?? byName("date", m("日付")) ?? firstOf("date"),
      people: has(saved.people) ?? byName("person", m("関係者")),
      reviewer: has(saved.reviewer) ?? byName("person", m("確認者")),
    },
  };
}
