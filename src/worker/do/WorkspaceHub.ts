import { Server, type Connection, type ConnectionContext } from "partyserver";
import type { Env } from "../env";
import { H_USER } from "../env";
import type { User } from "../../shared/types";

interface HubConnState {
  userId: string;
  pageId: string | null;
}

/** ワークスペース全体のイベント配信（ページ更新・在席表示・通知） */
export class WorkspaceHub extends Server<Env> {
  onConnect(conn: Connection, ctx: ConnectionContext) {
    const user = JSON.parse(ctx.request.headers.get(H_USER) ?? "null") as User | null;
    if (!user) {
      conn.close(4001, "unauthorized");
      return;
    }
    conn.setState({ userId: user.id, pageId: null } satisfies HubConnState);
    this.sendPresence();
  }

  onMessage(conn: Connection, message: string | ArrayBuffer) {
    if (typeof message !== "string") return;
    try {
      const msg = JSON.parse(message) as { type: string; pageId?: string | null };
      if (msg.type === "presence") {
        const s = conn.state as HubConnState;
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
      if (!s.pageId) continue;
      (viewers[s.pageId] ??= []);
      if (!viewers[s.pageId].includes(s.userId)) viewers[s.pageId].push(s.userId);
    }
    viewers["__online__"] = [...online];
    this.broadcast(JSON.stringify({ type: "presence", viewers }));
  }

  async onRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/broadcast" && req.method === "POST") {
      this.broadcast(await req.text());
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
    return new Response("not found", { status: 404 });
  }
}
