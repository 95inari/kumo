import { isWorkspaceId, workspacePrefix } from "../../shared/workspace";
import { workspaceDb } from "../do/WorkspaceData";
import type { Env } from "../env";
import { newId } from "./util";

export interface Workspace {
  id: string;
  name: string;
  owner_email: string;
}

export const primaryEnv = (env: Env) => env.root ?? env;
export const workspacePath = (env: Env, path: string) => workspacePrefix(env.workspaceId) + path;
export const workspaceUrl = (env: Env, url: string) => new URL(env.APP_URL || url).origin + workspacePrefix(env.workspaceId);

export function findWorkspace(env: Env, id: string) {
  return primaryEnv(env).DB.prepare("SELECT id, name, owner_email FROM workspaces WHERE id = ?").bind(id).first<Workspace>();
}

export async function createWorkspace(env: Env, email: string, name: string, requestId: string) {
  const db = primaryEnv(env).DB;
  await db.prepare("INSERT INTO workspaces (id, name, owner_email, request_id, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(owner_email, request_id) DO NOTHING")
    .bind(newId(), name, email, requestId, Date.now()).run();
  return (await db.prepare("SELECT id, name, owner_email FROM workspaces WHERE owner_email = ? AND request_id = ?").bind(email, requestId).first<Workspace>())!;
}

export async function listWorkspaces(env: Env, email: string) {
  const domain = email.split("@")[1] ?? "";
  const { results } = await primaryEnv(env).DB.prepare(`
    SELECT id, name FROM workspaces WHERE owner_email = ? OR id IN (
      SELECT workspace_id FROM workspace_emails WHERE email = ? AND role <> 'blocked'
      UNION SELECT workspace_id FROM workspace_domains WHERE domain = ?
      EXCEPT SELECT workspace_id FROM workspace_emails WHERE email = ? AND role = 'blocked'
    ) ORDER BY name COLLATE NOCASE, id
  `).bind(email, email, domain, email).all<Pick<Workspace, "id" | "name">>();
  return results;
}

export async function workspaceMemberRole(env: Env, email: string): Promise<"admin" | "member" | null> {
  const domain = email.split("@")[1] ?? "";
  const role = await primaryEnv(env).DB.prepare(`
    SELECT CASE WHEN w.owner_email = ? THEN 'admin' ELSE coalesce(e.role, d.role) END AS role
    FROM workspaces w
    LEFT JOIN workspace_emails e ON e.workspace_id = w.id AND e.email = ?
    LEFT JOIN workspace_domains d ON d.workspace_id = w.id AND d.domain = ? WHERE w.id = ?
  `).bind(email, email, domain, env.workspaceId).first<string>("role");
  return role === "admin" || role === "member" ? role : null;
}

export function workspaceEnv(env: Env, id: string, database?: Env["DB"]): Env {
  const root = primaryEnv(env);
  return { ...root, root, workspaceId: id, DB: database ?? workspaceDb(root.WorkspaceData, id), OAUTH_KV: workspaceKv(root.OAUTH_KV, id) };
}

export const roomName = (env: Env, pageId: string) => env.workspaceId ? `${env.workspaceId}:${pageId}` : pageId;

export function roomWorkspace(env: Env, name: string) {
  const separator = name.indexOf(":");
  const id = separator >= 0 ? name.slice(0, separator) : "";
  return isWorkspaceId(id) ? { env: workspaceEnv(env, id), pageId: name.slice(separator + 1) } : { env, pageId: name };
}

/** OAuth のトークン、クライアント登録と同意情報をワークスペースごとに分ける。 */
function workspaceKv(kv: KVNamespace, id: string): KVNamespace {
  const prefix = `workspace:${id}:`;
  return {
    get: ((key: string, options?: KVNamespaceGetOptions<"text">) => kv.get(prefix + key, options)) as KVNamespace["get"],
    getWithMetadata: ((key: string, options?: KVNamespaceGetOptions<"text">) => kv.getWithMetadata(prefix + key, options ?? { type: "text" })) as KVNamespace["getWithMetadata"],
    put: (key, value, options) => kv.put(prefix + key, value, options),
    delete: (key) => kv.delete(prefix + key),
    async list<T>(options?: KVNamespaceListOptions) {
      const found = await kv.list<T>({ ...options, prefix: prefix + (options?.prefix ?? "") });
      return { ...found, keys: found.keys.map((key) => ({ ...key, name: key.name.slice(prefix.length) })) };
    },
  };
}
