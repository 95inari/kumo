import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Menu as MenuIcon, Shield, Trash2, UserPlus, Globe } from "lucide-react";
import type { BlockKind, Role } from "../../shared/types";
import { AccessLogPanel, BlockDialog, BlocksPanel, SecuritySummaryCards, SessionsPanel } from "./AdminSecurity";
import { KnowledgePanel } from "./AdminIntegrations";
import { GuestsPanel } from "./AdminGuests";
import { UserGroupsPanel } from "./AdminUserGroups";
import { Api } from "../lib/api";
import { useApp } from "../lib/app";
import { formatDateTime, formatNumber, t } from "../lib/i18n";
import { Avatar, Spinner, toast } from "../components/ui";

export default function AdminPage() {
  const { me, sidebarOpen, setSidebarOpen, setViewingPage } = useApp();
  const qc = useQueryClient();
  const allowed = useQuery({ queryKey: ["admin-allowed"], queryFn: Api.admin.allowed, enabled: me.role === "admin" });
  const domains = useQuery({ queryKey: ["admin-domains"], queryFn: Api.admin.domains, enabled: me.role === "admin" });
  const cfg = useQuery({ queryKey: ["auth-config"], queryFn: Api.authConfig });
  const [emails, setEmails] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [domain, setDomain] = useState("");
  const [domainRole, setDomainRole] = useState<Role>("member");
  const [filter, setFilter] = useState("");
  const [tab, setTab] = useState<"users" | "groups" | "logs" | "sessions" | "blocks" | "guests" | "integrations">(() => {
    const v = new URLSearchParams(location.search).get("tab");
    return v === "groups" || v === "logs" || v === "sessions" || v === "blocks" || v === "guests" || v === "integrations" ? v : "users";
  });
  const [blockDraft, setBlockDraft] = useState<{ kind: BlockKind; value: string } | null>(null);

  useEffect(() => {
    document.title = `${t("管理")} - Kumo`;
    setViewingPage(null);
  }, [setViewingPage]);

  if (me.role !== "admin") return <div className="p-10 text-center text-soft">{t("管理者のみアクセスできます")}</div>;

  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ["admin-allowed"] }), qc.invalidateQueries({ queryKey: ["users"] })]);

  const add = async () => {
    const list = emails
      .split(/[\s,;、]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!list.length) return;
    try {
      const r = await Api.admin.addAllowed(list, role);
      toast(t("{0} 件のメールアドレスを登録しました", formatNumber(r.added.length)));
      setEmails("");
      await refresh();
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };

  const rows = (allowed.data ?? []).filter((a) => !filter || a.email.includes(filter.toLowerCase()) || a.user?.name.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="flex-1 overflow-y-auto">
      {!sidebarOpen && (
        <button className="btn btn-ghost p-1.5 m-2" onClick={() => setSidebarOpen(true)}>
          <MenuIcon size={18} />
        </button>
      )}
      <div className={`${tab === "users" || tab === "groups" ? "max-w-4xl" : "max-w-6xl"} mx-auto px-6 py-10 space-y-8`}>
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Shield size={22} /> {t("管理")}
          </h1>
          <div className="flex flex-wrap gap-1 mt-4 border-b border-c">
            {(
              [
                ["users", t("ユーザー::複数")],
                ["groups", t("ユーザーグループ")],
                ["logs", t("足跡")],
                ["sessions", t("端末::複数")],
                ["blocks", t("ブロック::タブ")],
                ["guests", t("外部ゲスト")],
                ["integrations", t("ナレッジの自動まとめ")],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setTab(k)}
                className={`px-3 py-2 text-sm -mb-px border-b-2 ${tab === k ? "border-[var(--fg)] font-medium" : "border-transparent text-soft hover:text-[var(--fg)]"}`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {tab === "groups" && <UserGroupsPanel />}
        {tab === "guests" && <GuestsPanel />}
        {tab === "integrations" && (
          <div className="space-y-6">
            <KnowledgePanel />
          </div>
        )}
        {(tab === "logs" || tab === "sessions" || tab === "blocks") && (
          <div className="space-y-4">
            <SecuritySummaryCards />
            {tab === "logs" && <AccessLogPanel onBlock={setBlockDraft} />}
            {tab === "sessions" && <SessionsPanel onBlock={setBlockDraft} />}
            {tab === "blocks" && <BlocksPanel onBlock={setBlockDraft} />}
          </div>
        )}
        <BlockDialog draft={blockDraft} onClose={() => setBlockDraft(null)} />

        {tab === "users" && (
        <>
        <div>
          <p className="text-sm text-soft">{t("ここに登録したメールアドレスの Google アカウントだけがログインできます。登録を削除すると、そのユーザーは即座にログアウトされます。")}</p>
          {cfg.data && !cfg.data.google && (
            <div className="mt-3 text-sm rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 px-3 py-2">
              {t("Google ログインが未設定です。")}<code>GOOGLE_CLIENT_ID</code> / <code>GOOGLE_CLIENT_SECRET</code> {t("を設定してください。")}
            </div>
          )}
        </div>

        <section className="rounded-xl border border-c p-4 space-y-3">
          <h2 className="font-semibold flex items-center gap-2">
            <UserPlus size={18} /> {t("ユーザーを招待")}
          </h2>
          <textarea
            className="input min-h-[80px]"
            placeholder={t("メールアドレス（複数はカンマ・改行区切り）\n例: tanaka@example.com, suzuki@example.com")}
            value={emails}
            onChange={(e) => setEmails(e.target.value)}
          />
          <div className="flex items-center gap-2">
            <select className="input w-auto" value={role} onChange={(e) => setRole(e.target.value as Role)}>
              <option value="member">{t("メンバー")}</option>
              <option value="admin">{t("管理者")}</option>
            </select>
            <button className="btn btn-primary" onClick={add} disabled={!emails.trim()}>
              {t("登録")}
            </button>
            <span className="text-xs text-faint">{t("登録後、その人は「Google でログイン」から入れます。")}</span>
          </div>
        </section>

        <section>
          <div className="flex items-center justify-between mb-2 gap-2">
            <h2 className="font-semibold">{t("登録済みユーザー（{0}）", formatNumber(allowed.data?.length ?? 0))}</h2>
            <input className="input w-56" placeholder={t("絞り込み")} value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
          {allowed.isLoading && <Spinner />}
          <div className="rounded-xl border border-c overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-faint text-xs">
                <tr className="border-b border-c">
                  <th className="text-left font-normal px-3 py-2">{t("ユーザー")}</th>
                  <th className="text-left font-normal px-3 py-2">{t("ロール")}</th>
                  <th className="text-left font-normal px-3 py-2">{t("最終ログイン")}</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.email} className="border-b border-c last:border-0">
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2">
                        <Avatar user={a.user ?? { id: a.email, email: a.email, name: a.email, avatarUrl: null, role: a.role, color: "#aaa" }} size={26} />
                        <div className="min-w-0">
                          <div className="truncate">{a.user?.name ?? <span className="text-faint">{t("未ログイン")}</span>}</div>
                          <div className="text-xs text-faint truncate">{a.email}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      {a.bootstrap ? (
                        <span className="text-xs text-faint">{t("管理者（環境変数で指定）")}</span>
                      ) : (
                        <select
                          className="input w-auto py-1 text-[13px]"
                          value={a.role}
                          disabled={a.email === me.email}
                          onChange={async (e) => {
                            try {
                              await Api.admin.setRole(a.email, e.target.value as Role);
                              await refresh();
                            } catch (err) {
                              toast((err as Error).message, "error");
                            }
                          }}
                        >
                          <option value="member">{t("メンバー")}</option>
                          <option value="admin">{t("管理者")}</option>
                        </select>
                      )}
                    </td>
                    <td className="px-3 py-2 text-xs text-soft whitespace-nowrap">{a.lastLoginAt ? formatDateTime(a.lastLoginAt) : "—"}</td>
                    <td className="px-3 py-2 text-right">
                      {!a.bootstrap && a.email !== me.email && (
                        <button
                          className="btn btn-ghost p-1 text-red-500"
                          title={t("登録を削除")}
                          onClick={async () => {
                            if (!confirm(t("{0} のログインを禁止します。よろしいですか？", a.email))) return;
                            await Api.admin.removeAllowed(a.email);
                            await refresh();
                            toast(t("削除しました"));
                          }}
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-xl border border-c p-4 space-y-3">
          <h2 className="font-semibold flex items-center gap-2">
            <Globe size={18} /> {t("ドメインで許可（任意）")}
          </h2>
          <p className="text-xs text-soft">{t("登録したドメインのメールアドレスを持つ Google アカウントは、個別に登録しなくてもログインできます（Google Workspace 向け）。")}</p>
          <div className="flex gap-2">
            <input className="input" placeholder="example.com" value={domain} onChange={(e) => setDomain(e.target.value)} />
            <select className="input w-auto" value={domainRole} onChange={(e) => setDomainRole(e.target.value as Role)}>
              <option value="member">{t("メンバー")}</option>
              <option value="admin">{t("管理者")}</option>
            </select>
            <button
              className="btn"
              disabled={!domain.trim()}
              onClick={async () => {
                try {
                  await Api.admin.addDomain(domain, domainRole);
                  setDomain("");
                  await qc.invalidateQueries({ queryKey: ["admin-domains"] });
                } catch (e) {
                  toast((e as Error).message, "error");
                }
              }}
            >
              {t("追加")}
            </button>
          </div>
          {(domains.data ?? []).map((d) => (
            <div key={d.domain} className="flex items-center justify-between text-sm px-2 py-1 rounded hover-bg">
              <span>
                @{d.domain} <span className="text-xs text-faint">{t("（{0}）", d.role === "admin" ? t("管理者") : t("メンバー"))}</span>
              </span>
              <button
                className="btn btn-ghost p-1 text-red-500"
                onClick={async () => {
                  await Api.admin.removeDomain(d.domain);
                  await qc.invalidateQueries({ queryKey: ["admin-domains"] });
                }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}
        </section>
        </>
        )}
      </div>
    </div>
  );
}
