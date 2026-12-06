import { roomWorkspace } from "../lib/workspaces";
import { Server, type Connection, type ConnectionContext } from "partyserver";
import type { Env } from "../env";
import { H_USER } from "../env";
import type { User } from "../../shared/types";
import { guestPeers } from "../guests";

interface HubConnState {
  userId: string;
  pageId: string | null;
  /** 外部ゲスト: ワークスペース全体の知らせは送らず、在席は同じチャンネルの人だけ */
  guest?: boolean;
  /** ゲストと同じチャンネルにいる人（つないだときに調べる） */
  peers?: string[];
}

/** ワークスペース全体のイベント配信（ページ更新・在席表示・通知） */
export class WorkspaceHub extends Server<Env> {
  private team?: ReturnType<typeof roomWorkspace>;
  private get workspace() {
    return this.team ??= roomWorkspace(this.env, this.name);
  }

  async onConnect(conn: Connection, ctx: ConnectionContext) {
    const user = JSON.parse(ctx.request.headers.get(H_USER) ?? "null") as User | null;
    if (!user) {
      conn.close(4001, "unauthorized");
      return;
    }
    const guest = user.role === "guest";
    conn.setState({ userId: user.id, pageId: null, ...(guest ? { guest } : {}) } satisfies HubConnState);
    // ゲストと同じチャンネルの人は、あとから調べて覚える（調べ終わるまでは自分だけ）
    if (guest) conn.setState({ ...(conn.state as HubConnState), peers: await guestPeers(this.workspace.env, user.id) });
    this.sendPresence();
  }

  onMessage(conn: Connection, message: string | ArrayBuffer) {
    if (typeof message !== "string") return;
    try {
      const msg = JSON.parse(message) as { type: string; pageId?: string | null };
      if (msg.type === "presence") {
        const s = conn.state as HubConnState | null;
        if (!s) return;
        conn.setState({ ...s, pageId: msg.pageId ?? null });
        this.sendPresence();
      }
    } catch {
      /* ignore */
    }
  }

  onClose() {
    this.sendPresence();
  }

  private sendPresence() {
    const viewers: Record<string, string[]> = {};
    const online = new Set<string>();
    for (const c of this.getConnections()) {
      const s = c.state as HubConnState | null;
      if (!s) continue;
      online.add(s.userId);
      // DM を開いていることは配らない（通知を送るかどうかを決めるためだけに覚える）
      if (!s.pageId || s.pageId.startsWith("dm-")) continue;
      (viewers[s.pageId] ??= []);
      if (!viewers[s.pageId].includes(s.userId)) viewers[s.pageId].push(s.userId);
    }
    viewers["__online__"] = [...online];
    const all = JSON.stringify({ type: "presence", viewers });
    for (const c of this.getConnections()) {
      const s = c.state as HubConnState | null;
      if (!s) continue;
      if (!s.guest) {
        c.send(all);
        continue;
      }
      // ゲストには、同じチャンネルの人がオンラインかどうかだけ（だれがどのページを見ているかは送らない）
      const peers = new Set(s.peers ?? [s.userId]);
      c.send(JSON.stringify({ type: "presence", viewers: { __online__: [...online].filter((u) => peers.has(u)) } }));
    }
  }

  async onRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/broadcast" && req.method === "POST") {
      // ワークスペース全体への知らせは、外部ゲストには送らない
      const data = await req.text();
      for (const c of this.getConnections()) {
        const s = c.state as HubConnState | null;
        if (s && !s.guest) c.send(data);
      }
      return Response.json({ ok: true });
    }
    if (url.pathname === "/send" && req.method === "POST") {
      // 決めたユーザーの接続にだけ送る
      const { to, event } = await req.json<{ to: string[]; event: unknown }>();
      const users = new Set(to);
      const data = JSON.stringify(event);
      for (const c of this.getConnections()) {
        const s = c.state as HubConnState | null;
        if (s && users.has(s.userId)) c.send(data);
      }
      return Response.json({ ok: true });
    }
    if (url.pathname === "/viewing" && req.method === "POST") {
      // この会話を今開いている人（通知のプッシュを送らないため。Worker の中からだけ呼ぶ）
      const { pageId, userIds } = await req.json<{ pageId: string; userIds: string[] }>();
      const wanted = new Set(userIds);
      const out = new Set<string>();
      for (const c of this.getConnections()) {
        const s = c.state as HubConnState | null;
        if (s && s.pageId === pageId && wanted.has(s.userId)) out.add(s.userId);
      }
      return Response.json({ userIds: [...out] });
    }
    if (url.pathname === "/kick" && req.method === "POST") {
      // この人たちの接続をすぐ切る（外部ゲストを外したときなど）
      const { userIds } = await req.json<{ userIds: string[] }>();
      const ids = new Set(userIds);
      for (const c of this.getConnections()) {
        const s = c.state as HubConnState | null;
        if (s && ids.has(s.userId)) c.close(4003, "forbidden");
      }
      return Response.json({ ok: true });
    }
    return new Response("not found", { status: 404 });
  }
}
