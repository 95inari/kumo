import { Hono } from "hono";
import type { AppEnv, Env } from "../env";
import type { Access, PropertyConfig, SelectOption, User } from "../../shared/types";
import { atLeast } from "../../shared/types";
import { getAccessMap, getPageAccess } from "../access";
import { notify } from "../hub";
import { toUser, type UserRow } from "../auth";
import { newId, parseJson } from "../lib/util";
import { addDays, dayKey, dayStartMs, hourIn, isTimeZone, timeOfDay, userTimeZone } from "../lib/time";
import { translator, userLocale, type Translate } from "../i18n";

/**
 * スケジュール関連 API（マイタスク・期限リマインダー）。
 * 「タスク」= データベースの行のうち、person プロパティに誰かが入っているもの。
 * 期限 = 最初の date プロパティ（終了日があれば終了日）。日付の区切りは、その人のタイムゾーン（users.timezone）。
 */
export const taskRoutes = new Hono<AppEnv>();

// ======================================================================
// 日付（タイムゾーンごと）
// ======================================================================
const DAY_MS = 86400e3;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** 毎朝の期限通知を送る時刻（それぞれのユーザーのタイムゾーンで） */
export const REMINDER_HOUR = 8;

/** a - b（日数） */
export const diffDaysKey = (a: string, b: string): number => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS);

/** 日付プロパティの文字列 → そのタイムゾーンでの日付と時刻（時刻なしの "YYYY-MM-DD" はその日のまま） */
export function dateIn(s: unknown, timeZone: string): { day: string; time: string | null } | null {
  if (typeof s !== "string" || !s) return null;
  if (DATE_ONLY.test(s)) return { day: s, time: null };
  const t = Date.parse(s);
  if (Number.isNaN(t)) return null;
  return { day: dayKey(t, timeZone), time: s.includes("T") ? timeOfDay(t, timeZone) : null };
}

/** 期限（終了日があれば終了日）のそのタイムゾーンでの日付と時刻 */
const dueIn = (date: { start: string; end: string | null } | null, timeZone: string) => (date ? (dateIn(date.end, timeZone) ?? dateIn(date.start, timeZone)) : null);

// ======================================================================
// データベースのスキーマ（タスクとして読むのに必要なプロパティだけ）
// ======================================================================
interface PropLite {
  id: string;
  databaseId: string;
  name: string;
  type: string;
  config: PropertyConfig;
}
interface TaskSchema {
  /** 担当（person プロパティすべて） */
  person: PropLite[];
  /** 期限に使う日付（最初の date プロパティ） */
  date: PropLite | null;
  /** 最初の status プロパティ */
  status: PropLite | null;
  /** 「完了」「Done」などの名前の checkbox */
  doneCheckbox: PropLite | null;
}

const DONE_NAME = /完了|済|done|complete|finished|closed/i;

async function loadSchemas(env: Env): Promise<Map<string, TaskSchema>> {
  const { results } = await env.DB.prepare(
    "SELECT id, database_id, name, type, config FROM db_properties WHERE type IN ('person', 'date', 'status', 'checkbox') ORDER BY database_id, sort_key, created_at",
  ).all<{ id: string; database_id: string; name: string; type: string; config: string }>();
  const map = new Map<string, TaskSchema>();
  for (const r of results) {
    const p: PropLite = { id: r.id, databaseId: r.database_id, name: r.name, type: r.type, config: parseJson<PropertyConfig>(r.config, {}) };
    let s = map.get(p.databaseId);
    if (!s) map.set(p.databaseId, (s = { person: [], date: null, status: null, doneCheckbox: null }));
    if (p.type === "person") s.person.push(p);
    else if (p.type === "date") s.date ??= p;
    else if (p.type === "status") s.status ??= p;
    else if (p.type === "checkbox" && !s.doneCheckbox && DONE_NAME.test(p.name)) s.doneCheckbox = p;
  }
  // 担当者プロパティのないデータベースはタスクにならない
  for (const [k, s] of map) if (!s.person.length) map.delete(k);
  return map;
}

const asIds = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : typeof v === "string" && v ? [v] : []);
const asDateValue = (v: unknown): { start: string; end: string | null } | null => {
  if (typeof v === "string" && v) return { start: v, end: null };
  if (v && typeof v === "object" && typeof (v as { start?: unknown }).start === "string" && (v as { start: string }).start) {
    const end = (v as { end?: unknown }).end;
    return { start: (v as { start: string }).start, end: typeof end === "string" && end ? end : null };
  }
  return null;
};

interface TaskFacts {
  assignees: Set<string>;
  /** 期限に使う日付の値（日付の区切りは見る人のタイムゾーンで決めるので、ここでは生のまま） */
  date: { start: string; end: string | null } | null;
  statusOption: SelectOption | null;
  checked: boolean;
  done: boolean;
}

function readTask(properties: Record<string, unknown>, s: TaskSchema): TaskFacts {
  const assignees = new Set<string>();
  for (const p of s.person) for (const id of asIds(properties[p.id])) assignees.add(id);
  const date = s.date ? asDateValue(properties[s.date.id]) : null;
  const raw = s.status ? properties[s.status.id] : undefined;
  const statusOption = (s.status && typeof raw === "string" && s.status.config.options?.find((o) => o.id === raw)) || null;
  const checked = s.doneCheckbox ? properties[s.doneCheckbox.id] === true : false;
  return {
    assignees,
    date,
    statusOption,
    checked,
    done: statusOption?.group === "done" || checked,
  };
}

// ======================================================================
// マイタスク
// ======================================================================
export interface StatusChoice {
  id: string;
  name: string;
  color: string;
  group: "todo" | "in_progress" | "done";
}

export interface MyTask {
  /** 行（= ページ）の ID。更新は PATCH /api/pages/:id */
  id: string;
  title: string;
  icon: string | null;
  database: { id: string; title: string; icon: string | null };
  /** 期限（見る人のタイムゾーンでの "YYYY-MM-DD"。終了日があれば終了日） */
  due: string | null;
  /** 期限に時刻があれば "HH:mm"（見る人のタイムゾーンで） */
  dueTime: string | null;
  /** 期限に使っている日付プロパティ（データベースに無ければ null） */
  date: { propId: string; propName: string; start: string | null; end: string | null } | null;
  status: {
    propId: string;
    propName: string;
    optionId: string | null;
    name: string | null;
    color: string | null;
    group: "todo" | "in_progress" | "done" | null;
    /** 完了にするときの選択肢（"done" グループの最初） */
    doneOption: StatusChoice | null;
    /** 未完了に戻すときの選択肢（"todo" グループの最初） */
    todoOption: StatusChoice | null;
  } | null;
  checkbox: { propId: string; propName: string; checked: boolean } | null;
  done: boolean;
  /** 自分が入っている person プロパティの名前（担当者・レビュアーなど） */
  roles: string[];
  updatedAt: number;
}

export interface MyTasksResponse {
  today: string;
  tasks: MyTask[];
  /** 完了タスクが多すぎて一部だけ返したとき */
  doneTruncated: boolean;
}

const MAX_DONE = 300;

/** timeZone: 見ている端末のタイムゾーン（省略時はユーザーに保存したもの） */
export async function loadMyTasks(env: Env, user: User, nowMs = Date.now(), timeZone = userTimeZone(env, user.timezone)): Promise<MyTasksResponse> {
  const today = dayKey(nowMs, timeZone);
  const collator = new Intl.Collator(userLocale(env, user.locale), { numeric: true });
  const schemas = await loadSchemas(env);
  if (!schemas.size) return { today, tasks: [], doneTruncated: false };
  // ユーザーID（JSON 文字列）を含む行だけを先に絞る。正確な判定はあとで行う
  const [{ results: rows }, { results: dbs }, access] = await Promise.all([
    env.DB.prepare(
      `SELECT id, database_id, title, icon, properties, updated_at FROM pages
       WHERE database_id IS NOT NULL AND archived_at IS NULL AND is_template = 0 AND instr(properties, ?) > 0`,
    )
      .bind(JSON.stringify(user.id))
      .all<{ id: string; database_id: string; title: string; icon: string | null; properties: string; updated_at: number }>(),
    env.DB.prepare("SELECT id, title, icon FROM pages WHERE type = 'database' AND archived_at IS NULL AND is_template = 0").all<{
      id: string;
      title: string;
      icon: string | null;
    }>(),
    getAccessMap(env, user),
  ]);
  const dbById = new Map(dbs.map((d) => [d.id, d]));
  const open: MyTask[] = [];
  const done: MyTask[] = [];
  for (const r of rows) {
    const s = schemas.get(r.database_id);
    const db = dbById.get(r.database_id);
    if (!s || !db) continue;
    if (!atLeast((access.get(r.id) ?? "none") as Access, "view")) continue;
    const props = parseJson<Record<string, unknown>>(r.properties, {});
    const f = readTask(props, s);
    if (!f.assignees.has(user.id)) continue;
    const options = s.status?.config.options ?? [];
    const choice = (o: SelectOption | undefined): StatusChoice | null => (o ? { id: o.id, name: o.name, color: o.color, group: o.group ?? "todo" } : null);
    const due = dueIn(f.date, timeZone);
    const task: MyTask = {
      id: r.id,
      title: r.title,
      icon: r.icon,
      database: { id: db.id, title: db.title, icon: db.icon },
      due: due?.day ?? null,
      dueTime: due?.time ?? null,
      date: s.date ? { propId: s.date.id, propName: s.date.name, start: f.date?.start ?? null, end: f.date?.end ?? null } : null,
      status: s.status
        ? {
            propId: s.status.id,
            propName: s.status.name,
            optionId: f.statusOption?.id ?? null,
            name: f.statusOption?.name ?? null,
            color: f.statusOption?.color ?? null,
            group: f.statusOption?.group ?? null,
            doneOption: choice(options.find((o) => o.group === "done")),
            todoOption: choice(options.find((o) => (o.group ?? "todo") === "todo")),
          }
        : null,
      checkbox: s.doneCheckbox ? { propId: s.doneCheckbox.id, propName: s.doneCheckbox.name, checked: f.checked } : null,
      done: f.done,
      roles: s.person.filter((p) => asIds(props[p.id]).includes(user.id)).map((p) => p.name),
      updatedAt: r.updated_at,
    };
    (f.done ? done : open).push(task);
  }
  open.sort(
    (a, b) =>
      (a.due ?? "9999-99-99").localeCompare(b.due ?? "9999-99-99") ||
      (a.dueTime ?? "99:99").localeCompare(b.dueTime ?? "99:99") ||
      collator.compare(a.title, b.title) ||
      a.id.localeCompare(b.id),
  );
  done.sort((a, b) => b.updatedAt - a.updatedAt);
  return { today, tasks: [...open, ...done.slice(0, MAX_DONE)], doneTruncated: done.length > MAX_DONE };
}

// ?tz=: 画面を開いている端末のタイムゾーン（「今日」をその端末に合わせる）
taskRoutes.get("/mine", async (c) => {
  const user = c.get("user");
  const tz = c.req.query("tz");
  return c.json(await loadMyTasks(c.env, user, Date.now(), isTimeZone(tz) ? tz : userTimeZone(c.env, user.timezone)));
});

// ======================================================================
// 期限リマインダー（毎朝の cron と、管理者の手動実行から使う）
// ======================================================================
export interface ReminderResult {
  /** UTC の今日（ユーザーごとの「今日」はそれぞれのタイムゾーンで決める） */
  today: string;
  dryRun: boolean;
  /** この回の対象にしたユーザー数（毎時の実行では、いまが朝 8 時の人だけ） */
  targetUsers: number;
  /** 期限が 今日・明日・昨日（期限切れ1日目）の未完了タスク数 */
  tasks: number;
  /** 通知すべき（ユーザー, タスク）の組 */
  candidates: number;
  created: number;
  /** 今日すでに通知済み */
  duplicates: number;
  /** 閲覧権限がない・無効なユーザー */
  skipped: number;
  /** 通知を受け取ったユーザー数 */
  users: number;
}

type Kind = "today" | "tomorrow" | "overdue";
/** 通知の候補（文面は受け取る人の言語で、書き込むときに作る） */
type Due = { pageId: string; kind: Kind; title: string };
const bodyFor = (t: Translate, kind: Kind, title: string) => {
  const name = title || t("無題");
  return (kind === "today" ? t("今日が期限：{0}", name) : kind === "tomorrow" ? t("明日が期限：{0}", name) : t("期限切れ：{0}", name)).slice(0, 300);
};

/**
 * 期限の通知を作る。
 * atHour: その時刻（各ユーザーのタイムゾーンで）の人だけを対象にする（毎時の cron 用）。省略すると全員（管理者の手動実行）。
 * 同じユーザー・ページへの期限通知は、その人のタイムゾーンで 1 日 1 件まで。
 */
export async function runDueReminders(env: Env, opts: { now?: number; dryRun?: boolean; atHour?: number } = {}): Promise<ReminderResult> {
  const nowMs = opts.now ?? Date.now();
  const dryRun = !!opts.dryRun;
  const utcToday = dayKey(nowMs, "UTC");
  const result: ReminderResult = { today: utcToday, dryRun, targetUsers: 0, tasks: 0, candidates: 0, created: 0, duplicates: 0, skipped: 0, users: 0 };

  // 対象のユーザーと、それぞれの「今日」
  const { results: userRows } = await env.DB.prepare("SELECT * FROM users WHERE disabled = 0").all<UserRow>();
  const users = new Map<string, { user: User; timeZone: string; today: string }>();
  for (const row of userRows) {
    const user = toUser(row);
    const timeZone = userTimeZone(env, user.timezone);
    if (opts.atHour !== undefined && hourIn(nowMs, timeZone) !== opts.atHour) continue;
    users.set(user.id, { user, timeZone, today: dayKey(nowMs, timeZone) });
  }
  result.targetUsers = users.size;
  if (!users.size) return result;

  const schemas = await loadSchemas(env);
  for (const [k, s] of schemas) if (!s.date) schemas.delete(k);
  if (!schemas.size) return result;

  // 期限の候補（昨日〜明日）に近い日付文字列を含む行だけを読む。
  // タイムゾーンによって「今日」は UTC の前後 1 日ずれ、時刻付き（UTC の ISO 文字列）でもさらに ±1 日なので、前後 3 日分で探す
  const needles = [-3, -2, -1, 0, 1, 2, 3].map((n) => `"${addDays(utcToday, n)}`);
  const [{ results: rows }, { results: dbs }, { results: sent }] = await Promise.all([
    env.DB.prepare(
      `SELECT id, database_id, title, properties FROM pages
       WHERE database_id IS NOT NULL AND archived_at IS NULL AND is_template = 0
         AND (${needles.map(() => "instr(properties, ?) > 0").join(" OR ")})`,
    )
      .bind(...needles)
      .all<{ id: string; database_id: string; title: string; properties: string }>(),
    env.DB.prepare("SELECT id FROM pages WHERE type = 'database' AND archived_at IS NULL AND is_template = 0").all<{ id: string }>(),
    // どのタイムゾーンでも「今日」は 2 日前より後に始まる
    env.DB.prepare("SELECT user_id, page_id, created_at FROM notifications WHERE kind = 'due' AND created_at >= ?")
      .bind(nowMs - 2 * DAY_MS)
      .all<{ user_id: string; page_id: string | null; created_at: number }>(),
  ]);
  const liveDbs = new Set(dbs.map((d) => d.id));
  const dayStarts = new Map([...users].map(([uid, u]) => [uid, dayStartMs(u.today, u.timeZone)]));
  const already = new Set(sent.filter((n) => n.created_at >= (dayStarts.get(n.user_id) ?? Infinity)).map((n) => `${n.user_id}\u0000${n.page_id}`));

  // ユーザーごとの通知候補（期限の日付は、その人のタイムゾーンで決める）
  const perUser = new Map<string, Due[]>();
  for (const r of rows) {
    const s = schemas.get(r.database_id);
    if (!s || !liveDbs.has(r.database_id)) continue;
    const f = readTask(parseJson<Record<string, unknown>>(r.properties, {}), s);
    if (f.done || !f.date || !f.assignees.size) continue;
    let counted = false;
    const title = r.title.trim();
    for (const uid of f.assignees) {
      const u = users.get(uid);
      if (!u) continue; // いまは対象の時刻でない人、無効な人
      const due = dueIn(f.date, u.timeZone);
      if (!due) continue;
      const d = diffDaysKey(due.day, u.today);
      const kind: Kind | null = d === 0 ? "today" : d === 1 ? "tomorrow" : d === -1 ? "overdue" : null;
      if (!kind) continue;
      if (!counted) {
        result.tasks++;
        counted = true;
      }
      result.candidates++;
      if (already.has(`${uid}\u0000${r.id}`)) {
        result.duplicates++;
        continue;
      }
      const list = perUser.get(uid) ?? [];
      list.push({ pageId: r.id, kind, title });
      perUser.set(uid, list);
    }
  }

  for (const [uid, list] of perUser) {
    const { user } = users.get(uid)!;
    const dayStart = dayStarts.get(uid)!;
    // 閲覧権限の確認（数が多ければ全ページの権限をまとめて計算）
    let allowed: Due[];
    if (list.length > 20) {
      const map = await getAccessMap(env, user);
      allowed = list.filter((x) => atLeast(map.get(x.pageId) ?? "none", "view"));
    } else {
      allowed = [];
      for (const x of list) {
        const a = await getPageAccess(env, user, x.pageId);
        if (a.exists && !a.archived && atLeast(a.access, "view")) allowed.push(x);
      }
    }
    result.skipped += list.length - allowed.length;
    if (!allowed.length) continue;
    if (dryRun) {
      result.created += allowed.length;
      result.users++;
      continue;
    }
    let created = 0;
    const tr = translator(userLocale(env, user.locale));
    for (let i = 0; i < allowed.length; i += 50) {
      const createdAt = Date.now();
      // 同時実行（cron と手動実行など）でも 1 日 1 件になるよう、挿入時にも重複を確認する
      const res = await env.DB.batch(
        allowed.slice(i, i + 50).map((x) =>
          env.DB.prepare(
            `INSERT INTO notifications (id, user_id, actor_id, page_id, kind, body, created_at)
             SELECT ?, ?, NULL, ?, 'due', ?, ?
             WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE user_id = ? AND page_id = ? AND kind = 'due' AND created_at >= ?)`,
          ).bind(newId(), uid, x.pageId, bodyFor(tr, x.kind, x.title), createdAt, uid, x.pageId, dayStart),
        ),
      );
      for (const r of res) {
        const changes = r.meta?.changes;
        if (changes === undefined || changes > 0) created++;
        else result.duplicates++;
      }
    }
    result.created += created;
    if (created) {
      result.users++;
      await notify(env, { type: "notifications", userId: uid });
    }
  }
  return result;
}

/** 管理者向け: リマインダーを今すぐ実行（?dryRun=1 で件数だけ） */
taskRoutes.post("/run-reminders", async (c) => {
  const user = c.get("user");
  if (user.role !== "admin") return c.json({ error: "forbidden" }, 403);
  const dryRun = ["1", "true"].includes(c.req.query("dryRun") ?? "");
  return c.json(await runDueReminders(c.env, { dryRun }));
});
