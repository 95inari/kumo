import { roomName, workspacePath, workspaceUrl } from "../lib/workspaces";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { getServerByName } from "partyserver";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { atLeast, type Access, type User } from "../../shared/types";
import { getAccessMap, getPageAccess } from "../access";
import { resolveAllowedRole, toUser, type UserRow } from "../auth";
import { H_USER, type Env } from "../env";
import { translator, userLocale } from "../i18n";
import { databaseSchema } from "../lib/database";
import { ftsSetTitle } from "../lib/fts";
import { docStub, getPageRow, insertPage, type PageRow } from "../lib/pages";
import { editNote, pageChanged, pageFor } from "../lib/writes";
import { newId, parseJson, sha256 } from "../lib/util";
import { loadProperties } from "../routes/databases";
import { searchPages } from "../routes/pages";
import { describeColumns, fieldsSchema, readFields, recordValues } from "./records";
import { replaceBefore } from "./text-schema";
import { finishKnowledgeBatch, knowledgeBacklog } from "../knowledge/backlog";

const id = z.string().min(1).max(128);
const requestId = z.uuid().describe("A new UUID for this operation. Reuse the same UUID when retrying it.");
const title = z.string().trim().min(1).max(500);
const content = z.string().trim().min(1).max(48_000)
  .refine((s) => s.split("\n").length <= 1000, "Use at most 1000 lines per call.")
  .describe("Text with optional # headings, - bullets and - [ ] checkboxes, one block per line.");
const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true };
const result = (value: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }], structuredContent: value,
});

async function permittedPage(env: Env, user: User, pageId: string, min: Access) {
  const r = await pageFor(env, user, pageId, min);
  // ダイレクトメッセージは AI 連携には見せない（相手の人もいるため）
  if ("error" in r && r.error === "not_found") throw new Error("Page not found or unavailable.");
  if (!("error" in r) && r.row.dm) throw new Error("Page not found or unavailable.");
  if ("error" in r) throw new Error("This page is read-only for your account.");
  return r.row;
}

function workspaceServer(env: Env, user: User, origin: string, canWrite: boolean) {
  const server = new McpServer({ name: "Kumo", version: "1.0.0" }, {
    instructions: "Use search or list_pages to locate a destination and fetch to read its current content or columns. Use the same requestId if retrying a create or append. Return the Kumo page URL after saving.",
  });
  const link = (page: Pick<PageRow, "id" | "title" | "type">) => ({
    id: page.id, title: page.title, type: page.type, url: `${origin}/p/${encodeURIComponent(page.id)}`,
  });

  server.registerTool("search", {
    description: "Search Kumo page titles and indexed text, including notes, board text and database rows.",
    inputSchema: { query: z.string().trim().min(1).max(300) }, annotations: readOnly,
  }, async ({ query }) => result({ results: (await searchPages(env, user, query, { dms: false })).map((p) => ({ ...link(p), snippet: p.snippet })) }));

  server.registerTool("list_pages", {
    description: "List top-level pages, a page's children, or a database's rows. Pass nextCursor to continue.",
    inputSchema: { parentId: id.optional(), cursor: id.optional() }, annotations: readOnly,
  }, async ({ parentId, cursor }) => {
    if (parentId) await permittedPage(env, user, parentId, "view");
    const access = await getAccessMap(env, user);
    const hidden = [...access].filter(([, permission]) => permission === "none").map(([id]) => id);
    const { results } = await env.DB.prepare(
      `SELECT id, title, type FROM pages WHERE parent_id IS ? AND archived_at IS NULL AND dm = 0 AND id > ?
       AND id NOT IN (SELECT value FROM json_each(?)) ORDER BY id LIMIT 41`,
    ).bind(parentId ?? null, cursor ?? "", JSON.stringify(hidden)).all<Pick<PageRow, "id" | "title" | "type">>();
    return result({ results: results.slice(0, 40).map(link), nextCursor: results.length > 40 ? results[39].id : null });
  });

  server.registerTool("fetch", {
    description: "Read a Kumo document, board's indexed text, channel messages (newest 200 per call), database schema, or row and its field values. Use list_pages to read database rows. Pass nextOffset to continue reading long text.",
    inputSchema: { id, offset: z.number().int().nonnegative().optional() }, annotations: readOnly,
  }, async ({ id, offset = 0 }) => {
    const row = await permittedPage(env, user, id, "view");
    if (row.type === "database") {
      const columns = describeColumns(await loadProperties(env, id));
      return result({ ...link(row), text: row.title, columns });
    }
    let body: { text: string; nextOffset: number | null };
    if (row.type === "doc") {
      const response = await (await docStub(env, id)).fetch(`https://do/mcp/text?offset=${offset}`);
      if (!response.ok) throw new Error("Could not read this document.");
      body = await response.json<typeof body>();
    } else if (row.type === "chat") {
      // チャンネル: 新しい 200 件ずつ（nextOffset でさらに前へ）
      const response = await (await getServerByName(env.ChatRoom, roomName(env, id))).fetch(`https://do/mcp/text?offset=${offset}`);
      if (!response.ok) throw new Error("Could not read this channel.");
      body = await response.json<typeof body>();
    } else {
      const text = await env.DB.prepare("SELECT body FROM page_fts WHERE rowid = (SELECT rid FROM page_fts_rows WHERE page_id = ?)").bind(id).first<string>("body") ?? "";
      const end = offset + 16_000;
      body = { text: text.slice(offset, end), nextOffset: end < text.length ? end : null };
    }
    const db = row.database_id;
    if (!db) return result({ ...link(row), ...body });
    const permission = await getPageAccess(env, user, db);
    if (!permission.exists || permission.archived || !atLeast(permission.access, "view")) return result({ ...link(row), ...body });
    const fields = await readFields(env, await loadProperties(env, db), parseJson(row.properties, {}));
    return result({ ...link(row), ...body, databaseId: db, fields });
  });

  if (!canWrite) return server;

  server.registerTool("create_page", {
    description: "Save a note or meeting minutes, create a task database, or add a task/record by setting parentId to a database. Fetch its columns before assigning fields. A child inherits its parent's permissions. Omitting parentId creates a workspace-wide root page.",
    inputSchema: { requestId, title, parentId: id.optional(), kind: z.enum(["document", "task_database"]).optional(),
      content: content.optional(), fields: fieldsSchema.optional(),
      sourceKey: z.string().trim().min(1).max(500).optional()
        .describe("Stable key of what this record was made from, such as a chat message link or a meeting-notes URL. With a database parent, a row made earlier from the same key is returned with created: false instead of a duplicate; then use update_page or append_to_page."),
      sourceUrl: z.url().max(2000).optional().describe("Link to the source, shown as the row's source in Kumo."),
      sourceLabel: z.string().trim().max(200).optional().describe("Short source label, such as '#dev · Tanaka' or the meeting title.") },
    annotations: write,
  }, async (input) => {
    const parent = input.parentId ? await permittedPage(env, user, input.parentId, "edit") : null;
    const db = parent?.type === "database" ? parent.id : null;
    // 同じ出典（sourceKey）から作った行があれば、それを返す（定期実行で同じものを二重に作らない）
    const sourced = !!(input.sourceKey && db);
    const pageId = sourced ? await sha256(`mcp:source:${db}:${input.sourceKey}`) : await sha256(`mcp:create:${user.id}:${input.requestId}`);
    if (sourced) {
      const prior = await getPageRow(env, pageId);
      if (prior && prior.database_id === db) {
        if (prior.archived_at !== null) throw new Error("A row from this sourceKey is in the trash. Restore it in Kumo or use another key.");
        await permittedPage(env, user, pageId, "view");
        return result({ ...link(prior), created: false });
      }
    }
    const type = input.kind === "task_database" ? "database" : "doc";
    if (type === "database" && (db || input.content)) throw new Error("Create task databases under a page or workspace root, with no document body.");
    if (input.fields?.length && !db) throw new Error("Fields require a database as the parent.");
    const existing = async () => {
      const row = await permittedPage(env, user, pageId, "view");
      if (row.type !== type || row.parent_id !== (parent?.id ?? null)) throw new Error("This requestId has already been used for another page.");
      return result({ ...link(row), created: false });
    };
    if (await getPageRow(env, pageId)) return existing();
    const values = db ? await recordValues(env, user, db, input.fields ?? []) : {};
    const properties = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null));
    // Seed the room before publishing the page and its full-text index in one D1 transaction.
    const bodyIndex = input.content ? await (await editNote(env, user, pageId, {
      kind: "append", content: input.content, requestId: "initial", initial: true,
    })).json<{ text: string; charCount: number }>() : undefined;
    const schema = type === "database" ? databaseSchema(env, pageId, translator(userLocale(env, user.locale)), true) : [];
    // 出典が分かれば、行の「出典」に出す（取り込みの記録として残す）
    const sourceRow = sourced || input.sourceUrl ? [env.DB.prepare(
      `INSERT OR IGNORE INTO captures (id, user_id, request_id, source_kind, source_ref, source_url, source_label, excerpt, database_id, page_id, property_id, created_row, created_at)
       VALUES (?, ?, ?, 'ai', ?, ?, ?, ?, ?, ?, 'body', 1, ?)`,
    ).bind(newId(), user.id, `mcp:${input.requestId}`, `ai:${input.sourceKey ?? input.sourceUrl}`.slice(0, 500), input.sourceUrl ?? null,
      input.sourceLabel ?? "", input.title.slice(0, 4000), db ?? pageId, pageId, Date.now())] : [];
    try {
      await insertPage(env, user, { id: pageId, title: input.title, type, parentId: parent?.id ?? null, databaseId: db, properties, bodyIndex }, [...schema, ...(db ? sourceRow : [])]);
    } catch (error) {
      if (await getPageRow(env, pageId)) return existing(); // concurrent retry
      throw error;
    }
    await pageChanged(env, pageId, db);
    return result({ ...link({ id: pageId, type, title: input.title }), created: true });
  });

  server.registerTool("append_to_page", {
    description: "Append editable text blocks to an existing note or database row, preserving other editors' changes.",
    inputSchema: { id, content, requestId }, annotations: write,
  }, async ({ id, content, requestId }) => {
    const row = await permittedPage(env, user, id, "edit");
    if (row.type !== "doc") throw new Error("Only documents and database rows accept text blocks.");
    await editNote(env, user, id, { kind: "append", content, requestId });
    await pageChanged(env, id, row.database_id);
    return result(link(row));
  });

  server.registerTool("replace_text", {
    description: "Edit one unique passage within a document or task's text. Fetch the current text first. If it changed or is ambiguous, no text is replaced.",
    inputSchema: { id, requestId, before: replaceBefore, after: z.string().max(4000) },
    annotations: { ...write, destructiveHint: true },
  }, async ({ id, requestId, before, after }) => {
    const row = await permittedPage(env, user, id, "edit");
    if (row.type !== "doc") throw new Error("Only documents and database rows contain editable text blocks.");
    await editNote(env, user, id, { kind: "replace", before, after, requestId });
    await pageChanged(env, id, row.database_id);
    return result(link(row));
  });

  server.registerTool("update_page", {
    description: "Rename a page or update selected fields of an existing task/database row. Omitted fields keep their current values.",
    inputSchema: { id, title: title.optional(), fields: fieldsSchema.optional() }, annotations: { ...write, destructiveHint: true },
  }, async ({ id, title, fields }) => {
    const row = await permittedPage(env, user, id, "edit");
    if (!title && !fields?.length) throw new Error("Provide a title or fields to update.");
    if (fields?.length && !row.database_id) throw new Error("Only a database row has fields.");
    let values = {};
    if (fields?.length && row.database_id) {
      await permittedPage(env, user, row.database_id, "view");
      values = await recordValues(env, user, row.database_id, fields);
    }
    const statements = [env.DB.prepare(
      "UPDATE pages SET title = coalesce(?, title), properties = json_patch(properties, ?), updated_at = ?, updated_by = ? WHERE id = ? AND archived_at IS NULL",
    ).bind(title ?? null, JSON.stringify(values), Date.now(), user.id, id)];
    if (title) statements.push(ftsSetTitle(env, id, title));
    await env.DB.batch(statements);
    await pageChanged(env, id, row.database_id);
    return result(link({ ...row, title: title ?? row.title }));
  });
  // ---- ナレッジのまとめ（Muse などがまとめる設定のとき、ここから会話を受け取る。knowledge/backlog.ts） ----
  server.registerTool("knowledge_backlog", {
    description: "Get conversations waiting to be summarized into Kumo knowledge bases: Kumo channels and meeting notes that a Kumo admin set up as knowledge sources for your account. Follow the returned guidance, write articles with create_page, append_to_page and update_page, then call finish_knowledge_batch for each batch. Returns no batches when nothing is waiting.",
    inputSchema: { sourceId: id.optional().describe("Only this knowledge source.") },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
  }, async ({ sourceId }) => result(await knowledgeBacklog(env, user, origin, sourceId)));

  server.registerTool("finish_knowledge_batch", {
    description: "Mark a knowledge_backlog batch as done so its conversations are not returned again. Call it after saving the batch's articles, or when nothing in it was worth keeping.",
    inputSchema: {
      batchId: id,
      created: z.number().int().min(0).max(500).optional().describe("Articles created."),
      updated: z.number().int().min(0).max(500).optional().describe("Existing articles appended to."),
      tasks: z.number().int().min(0).max(500).optional().describe("Tasks created."),
    },
    annotations: write,
  }, async ({ batchId, created, updated, tasks }) => result(await finishKnowledgeBatch(env, user, batchId, { created, updated, tasks })));
  return server;
}

export interface McpGrant { userId: string; canWrite: boolean; generation?: number }

export async function handleMcp(req: Request, env: Env, grant: McpGrant) {
  // Recheck membership and role on each call, including tokens granted before a role change.
  const row = await env.DB.prepare("SELECT * FROM users WHERE id = ? AND disabled = 0").bind(grant.userId).first<UserRow & { mcp_grant_generation: number }>();
  const role = row && await resolveAllowedRole(env, row.email);
  // 外部ゲストは AI 連携を使えない（前に作ったトークンでも）
  if (!row || !role || role === "guest") return Response.json({ error: "access_denied" }, { status: 403 });
  if (grant.generation !== undefined && grant.generation !== row.mcp_grant_generation) {
    const metadata = new URL("/.well-known/oauth-protected-resource" + workspacePath(env, "/mcp"), env.APP_URL || req.url);
    return new Response(null, { status: 401, headers: { "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${metadata}"` } });
  }
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const origin = workspaceUrl(env, req.url);
  const server = workspaceServer(env, toUser({ ...row, role }), origin, grant.canWrite);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    await server.close();
  }
}
