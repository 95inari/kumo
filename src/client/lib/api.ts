import { locale, t } from "./i18n";
import { appPath, routePath } from "./workspace";
import type {
  AccessLog,
  ActiveSession,
  BlockKind,
  BlockRule,
  SecuritySummary,
  Access,
  AllowedDomain,
  AllowedEmail,
  Notification,
  Page,
  PageSummary,
  PageType,
  PagePermission,
  Role,
  SearchResult,
  User,
  UserGroup,
} from "../../shared/types";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(appPath(path), {
    credentials: "same-origin",
    ...rest,
    headers: { "x-kumo-locale": locale, ...(json !== undefined ? { "content-type": "application/json" } : {}), ...(rest.headers ?? {}) },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  const currentPath = routePath(location.pathname);
  if (res.status === 401 && !path.startsWith("/auth") && !currentPath.startsWith("/login") && !currentPath.startsWith("/share/")) {
    location.href = appPath(`/login?return_to=${encodeURIComponent(currentPath + location.search)}`);
  }
  if (res.status === 403 && !currentPath.startsWith("/blocked")) {
    const j = (await res.clone().json().catch(() => null)) as { error?: string } | null;
    if (j?.error === "blocked") location.href = appPath("/blocked");
  }
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const j = (await res.json()) as { error?: string; message?: string };
      msg = j.message ?? j.error ?? msg;
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, msg);
  }
  const ct = res.headers.get("content-type") ?? "";
  if (ct.includes("application/json")) return (await res.json()) as T;
  return (await res.arrayBuffer()) as T;
}

export interface PageDetail {
  page: Page;
  ancestors: { id: string; title: string; icon: string | null; type: PageType }[];
  isFavorite: boolean;
}

export interface PermissionsInfo {
  restricted: boolean;
  defaultAccess: Access;
  permissions: PagePermission[];
  inheritedFrom: { id: string; title: string } | null;
  myAccess: Access;
  shareToken: string | null;
}

export interface TeamLink {
  origin: string;
  name: string;
}

export const Api = {
  authConfig: () => api<{ google: boolean; devLogin: boolean; teamName: string; demo: { repoUrl: string } | null }>("/auth/config"),
  /** デモモードで、ゲストとして入る */
  demoLogin: () => api<{ ok: true }>("/auth/demo/login", { method: "POST" }),
  devLogin: (email: string, name?: string, team?: string) => api<{ ok: true; user: User; pageId?: string }>("/auth/dev-login", { method: "POST", json: { email, name, team } }),
  /** 外部ゲストの招待リンクから来たときの、招待の中身 */
  inviteInfo: () => api<{ invite: { channel: string; inviter: string; email: string; expiresAt: number } | null }>("/auth/invite-info"),
  logout: () => api("/auth/logout", { method: "POST" }),
  teamSession: (account: string, from: string | null) => api<{ login: string | null }>("/auth/team-session", { method: "POST", json: { account, from } }),
  teams: {
    list: () => api<{ teams: TeamLink[]; workspaces: { id: string | null; name: string }[]; source: string | null }>("/api/teams"),
    create: (name: string, requestId: string) => api<{ id: string; name: string; url: string }>("/api/teams", { method: "POST", json: { name, requestId } }),
    enter: (id: string | null) => api<{ url: string }>("/api/teams/enter", { method: "POST", json: { id } }),
    save: (origin: string, name: string) => api<TeamLink>("/api/teams", { method: "PUT", json: { origin, name } }),
    remove: (origin: string) => api<{ ok: true }>(`/api/teams?${new URLSearchParams({ origin })}`, { method: "DELETE" }),
    switchTo: (origin: string) => api<{ url: string }>("/api/teams/switch", { method: "POST", json: { origin } }),
  },
  me: () => api<User>("/api/me"),
  /** 画面の言語とタイムゾーンを保存する */
  updateMe: (body: { locale?: string; timezone?: string }) => api<User>("/api/me", { method: "PATCH", json: body }),
  users: () => api<User[]>("/api/users"),

  pages: () => api<{ pages: PageSummary[]; favorites: string[] }>("/api/pages"),
  recents: () => api<PageSummary[]>("/api/recents"),
  templates: () => api<PageSummary[]>("/api/templates"),
  createGameProject: (body: { title?: string; startDate?: string; parentId?: string | null }) =>
    api<{ id: string }>("/api/templates/game-project", { method: "POST", json: body }),
  /** ナレッジベース（チャンネル・会議メモからまとめた知識をためるデータベース）を作る */
  createKnowledgeBase: (body: { parentId?: string | null; title?: string }) => api<{ id: string }>("/api/templates/knowledge", { method: "POST", json: body }),
  page: (id: string) => api<PageDetail>(`/api/pages/${id}`),
  createPage: (body: {
    type?: PageType;
    parentId?: string | null;
    databaseId?: string | null;
    title?: string;
    icon?: string | null;
    properties?: Record<string, unknown>;
    afterId?: string | null;
    beforeId?: string | null;
    templateId?: string | null;
    isTemplate?: boolean;
  }) => api<Page>("/api/pages", { method: "POST", json: body }),
  updatePage: (
    id: string,
    body: Partial<{
      title: string;
      icon: string | null;
      cover: string | null;
      fullWidth: boolean;
      isTemplate: boolean;
      parentId: string | null;
      afterId: string | null;
      beforeId: string | null;
      properties: Record<string, unknown>;
    }>,
  ) => api<Page>(`/api/pages/${id}`, { method: "PATCH", json: body }),
  duplicatePage: (id: string, asTemplate = false) => api<{ id: string }>(`/api/pages/${id}/duplicate`, { method: "POST", json: { asTemplate } }),
  archivePage: (id: string) => api(`/api/pages/${id}`, { method: "DELETE" }),
  restorePage: (id: string) => api(`/api/pages/${id}/restore`, { method: "POST" }),
  /** 完全に削除（中のページが多いときはサーバーが少しずつ消すので、終わるまで繰り返す） */
  deletePermanently: async (id: string, onProgress?: (remaining: number) => void) => {
    for (let i = 0; i < 2000; i++) {
      const r = await api<{ ok: boolean; done?: boolean; remaining?: number }>(`/api/pages/${id}/permanent`, { method: "DELETE" });
      if (r.done !== false) return r;
      onProgress?.(r.remaining ?? 0);
    }
    throw new Error(t("削除が終わりませんでした。もう一度お試しください。"));
  },
  trash: () => api<(PageSummary & { archivedAt: number })[]>("/api/trash"),
  favorite: (id: string, on: boolean) => api(`/api/favorites/${id}`, { method: on ? "PUT" : "DELETE" }),
  backlinks: (id: string) => api<PageSummary[]>(`/api/pages/${id}/backlinks`),
  permissions: (id: string) => api<PermissionsInfo>(`/api/pages/${id}/permissions`),
  setPermissions: (id: string, body: { restricted: boolean; defaultAccess: Access; permissions: PagePermission[] }) =>
    api(`/api/pages/${id}/permissions`, { method: "PUT", json: body }),
  setShare: (id: string, enabled: boolean) => api<{ shareToken: string | null }>(`/api/pages/${id}/share`, { method: "POST", json: { enabled } }),
  search: (q: string) => api<SearchResult[]>(`/api/search?q=${encodeURIComponent(q)}`),
  notifications: () => api<Notification[]>("/api/notifications"),
  readNotifications: () => api("/api/notifications/read", { method: "POST" }),
  createNotifications: (body: { userIds: string[]; pageId: string; kind: "mention" | "comment"; body?: string }) =>
    api("/api/notifications", { method: "POST", json: body }),

  publicPage: (token: string) => api<{ page: Page }>(`/api/public/pages/${token}`),

  admin: {
    allowed: () => api<(AllowedEmail & { bootstrap?: boolean })[]>("/api/admin/allowed"),
    addAllowed: (emails: string[], role: Role) => api<{ added: string[] }>("/api/admin/allowed", { method: "POST", json: { emails, role } }),
    setRole: (email: string, role: Role) => api(`/api/admin/allowed/${encodeURIComponent(email)}`, { method: "PATCH", json: { role } }),
    removeAllowed: (email: string) => api(`/api/admin/allowed/${encodeURIComponent(email)}`, { method: "DELETE" }),
    userGroups: () => api<UserGroup[]>("/api/admin/groups"),
    createUserGroup: (name: string) => api<UserGroup>("/api/admin/groups", { method: "POST", json: { name } }),
    renameUserGroup: (id: string, name: string) => api(`/api/admin/groups/${id}`, { method: "PATCH", json: { name } }),
    removeUserGroup: (id: string) => api(`/api/admin/groups/${id}`, { method: "DELETE" }),
    setUserGroupMember: (id: string, userId: string, member: boolean) =>
      api(`/api/admin/groups/${id}/members/${userId}`, { method: member ? "PUT" : "DELETE" }),
    domains: () => api<AllowedDomain[]>("/api/admin/domains"),
    addDomain: (domain: string, role: Role) => api("/api/admin/domains", { method: "POST", json: { domain, role } }),
    removeDomain: (domain: string) => api(`/api/admin/domains/${encodeURIComponent(domain)}`, { method: "DELETE" }),
    securitySummary: () => api<SecuritySummary>("/api/admin/security/summary"),
    accessLogs: (p: { event?: string; q?: string; userId?: string; before?: number | null }) => {
      const qs = new URLSearchParams();
      if (p.event) qs.set("event", p.event);
      if (p.q) qs.set("q", p.q);
      if (p.userId) qs.set("userId", p.userId);
      if (p.before) qs.set("before", String(p.before));
      return api<{ logs: AccessLog[]; nextBefore: number | null }>(`/api/admin/security/logs?${qs}`);
    },
    sessions: () => api<ActiveSession[]>("/api/admin/security/sessions"),
    revokeSession: (id: string) => api(`/api/admin/security/sessions/${encodeURIComponent(id)}`, { method: "DELETE" }),
    logoutAll: (userId: string) => api<{ count: number }>(`/api/admin/security/users/${encodeURIComponent(userId)}/logout-all`, { method: "POST" }),
    blocks: () => api<BlockRule[]>("/api/admin/security/blocks"),
    addBlock: (body: { kind: BlockKind; value: string; reason?: string; hours?: number | null }) =>
      api<{ revokedSessions: number }>("/api/admin/security/blocks", { method: "POST", json: body }),
    removeBlock: (id: string) => api(`/api/admin/security/blocks/${encodeURIComponent(id)}`, { method: "DELETE" }),
  },
};

/** channel: チャットの添付（そのチャンネルを見られる人にだけ配信される） */
export async function uploadFile(file: File, opts: { channel?: string } = {}): Promise<{ url: string; name: string; size: number; type: string }> {
  const form = new FormData();
  form.append("file", file);
  return api(`/api/files${opts.channel ? `?channel=${encodeURIComponent(opts.channel)}` : ""}`, { method: "POST", body: form });
}
