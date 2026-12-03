import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Globe } from "lucide-react";
import type { GuestSettings } from "../../shared/chat";
import { useApp } from "../lib/app";
import { formatDateTime, t } from "../lib/i18n";
import { Spinner, Toggle, toast } from "../components/ui";
import { GuestAdminApi } from "../chat/api";

const splitDomains = (s: string) =>
  s
    .split(/[\s,、]+/)
    .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
    .filter(Boolean);

/** 管理画面の「外部ゲスト」タブ: 使うかどうか・招待できる人・上限・ドメイン、ゲストと招待の一覧 */
export function GuestsPanel() {
  const { userById } = useApp();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-guests"], queryFn: GuestAdminApi.get });
  const [form, setForm] = useState<(GuestSettings & { allowText: string; denyText: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (q.data && !form) setForm({ ...q.data.settings, allowText: q.data.settings.allowDomains.join("\n"), denyText: q.data.settings.denyDomains.join("\n") });
  }, [q.data, form]);
  if (q.isLoading || !form) return <Spinner />;
  if (!q.data) return <p className="text-red-600 text-sm">{(q.error as Error | null)?.message}</p>;
  const d = q.data;
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-guests"] });
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      await refresh();
      if (ok) toast(ok);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(
      () =>
        GuestAdminApi.saveSettings({
          enabled: form.enabled,
          inviters: form.inviters,
          maxGuests: form.maxGuests,
          allowDomains: splitDomains(form.allowText),
          denyDomains: splitDomains(form.denyText),
        }),
      t("保存しました"),
    );

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-c p-4 space-y-4 text-sm">
        <h2 className="font-semibold flex items-center gap-2">
          <Globe size={18} /> {t("外部ゲスト")}
          <span className={`ml-2 text-xs rounded-full px-2 py-0.5 ${d.settings.enabled ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200" : "bg-soft text-soft"}`}>
            {d.settings.enabled ? t("オン") : t("オフ")}
          </span>
        </h2>
        <p className="text-soft">
          {t("ワークスペースの外の人を、招待のリンクで決めた非公開チャンネルだけに招けます。ゲストはそのチャンネルのチャットしか見られず、ページ・データベース・ほかのチャンネル・メンバーのメールアドレスは見えません。相手は招待されたメールアドレスの Google アカウントでログインします。")}
        </p>
        {d.demo ? (
          <p className="text-faint">{t("デモでは使えない機能です。自分の環境に立てると使えます。")}</p>
        ) : (
          <>
            <label className="flex items-center gap-2">
              <Toggle checked={form.enabled} onChange={(v) => setForm({ ...form, enabled: v })} /> {t("外部ゲストを使う")}
            </label>
            <div className="grid grid-cols-[140px_1fr] gap-x-3 gap-y-3 items-start">
              <span className="text-soft pt-1">{t("招待できる人")}</span>
              <div className="space-y-1">
                {(
                  [
                    ["owners", t("管理者と、チャンネルを作った人")],
                    ["admins", t("管理者だけ")],
                  ] as const
                ).map(([v, label]) => (
                  <label key={v} className="flex items-center gap-2">
                    <input type="radio" name="guest-inviters" checked={form.inviters === v} onChange={() => setForm({ ...form, inviters: v })} /> {label}
                  </label>
                ))}
              </div>
              <label className="text-soft pt-1" htmlFor="guest-max">
                {t("ゲストの上限")}
              </label>
              <input
                id="guest-max"
                className="input w-28"
                type="number"
                min={1}
                max={10000}
                value={form.maxGuests}
                onChange={(e) => setForm({ ...form, maxGuests: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
              />
              <label className="text-soft pt-1" htmlFor="guest-allow">
                {t("招待できるドメイン")}
              </label>
              <div>
                <textarea id="guest-allow" className="input h-16" value={form.allowText} placeholder="partner.example.com" onChange={(e) => setForm({ ...form, allowText: e.target.value })} />
                <div className="text-xs text-faint mt-1">{t("空なら、どのドメインでも招待できます。改行かカンマで区切ります。")}</div>
              </div>
              <label className="text-soft pt-1" htmlFor="guest-deny">
                {t("招待できないドメイン")}
              </label>
              <textarea id="guest-deny" className="input h-16" value={form.denyText} placeholder="competitor.example.com" onChange={(e) => setForm({ ...form, denyText: e.target.value })} />
            </div>
            <p className="text-xs text-faint">
              {t("オフにすると、ゲストは全員すぐに使えなくなります（参加の記録は残るので、オンに戻すと期限内の人はまた使えます）。ワークスペースのメンバーやドメインで許可した人は、ゲストとしては招待できません。")}
            </p>
            <button className="btn btn-primary" disabled={busy} onClick={() => void save()}>
              {t("保存")}
            </button>
          </>
        )}
      </section>

      <section className="rounded-xl border border-c p-4 space-y-3 text-sm">
        <h3 className="font-semibold">{t("ゲスト（{0} 人）", d.guests.length)}</h3>
        {!d.guests.length && <p className="text-faint">{t("まだいません。")}</p>}
        <div className="divide-y divide-[var(--border)]">
          {d.guests.map((g) => (
            <div key={g.id} className="py-2.5 flex flex-wrap items-start gap-x-4 gap-y-1">
              <div className="min-w-[200px]">
                <div className="font-medium">{g.name}</div>
                <div className="text-xs text-faint">{g.email}</div>
                <div className="text-xs text-faint">{g.lastLoginAt ? t("最終ログイン {0}", formatDateTime(g.lastLoginAt)) : t("まだログインしていません")}</div>
              </div>
              <div className="flex-1 flex flex-wrap gap-1.5">
                {g.channels.map((ch) => (
                  <span key={ch.id} className="text-xs rounded-md border border-c px-2 py-0.5" title={t("招待: {0}", userById(ch.invitedBy ?? "")?.name ?? "")}>
                    #{ch.name}
                    <span className="text-faint"> · {ch.expiresAt ? t("{0} まで", formatDateTime(ch.expiresAt)) : t("期限なし")}</span>
                  </span>
                ))}
              </div>
              <button
                className="btn text-xs text-red-600 dark:text-red-400"
                disabled={busy}
                onClick={() => {
                  if (!confirm(t("{0} をすべてのチャンネルから外しますか？すぐにログアウトされます。", g.name))) return;
                  void run(() => GuestAdminApi.remove(g.id), t("外しました"));
                }}
              >
                {t("すべてから外す")}
              </button>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-c p-4 space-y-3 text-sm">
        <h3 className="font-semibold">{t("使われていない招待（{0} 件）", d.invites.length)}</h3>
        {!d.invites.length && <p className="text-faint">{t("まだありません。")}</p>}
        <div className="divide-y divide-[var(--border)]">
          {d.invites.map((i) => (
            <div key={i.id} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-medium">{i.email}</span>
              <span className="text-faint">→ #{i.channel.name}</span>
              <span className="text-xs text-faint">{t("招待: {0}", userById(i.invitedBy ?? "")?.name ?? "")}</span>
              <span className="text-xs text-faint">{t("{0} まで", formatDateTime(i.expiresAt))}</span>
              <span className="flex-1" />
              <button className="btn text-xs" disabled={busy} onClick={() => void run(() => GuestAdminApi.revokeInvite(i.id), t("招待を取り消しました"))}>
                {t("取り消す")}
              </button>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
