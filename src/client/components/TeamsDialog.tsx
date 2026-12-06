import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Building2, Check, Copy, Link2, Plus, Trash2 } from "lucide-react";
import { Api } from "../lib/api";
import { useApp } from "../lib/app";
import { t } from "../lib/i18n";
import { appBase, appUrl } from "../lib/workspace";
import { Modal, Spinner, toast } from "./ui";

export function TeamsDialog({ currentName, onClose }: { currentName: string; onClose: () => void }) {
  const { me } = useApp();
  const list = useQuery({ queryKey: ["team-links", me.id], queryFn: Api.teams.list });
  const source = list.data?.source;
  const [origin, setOrigin] = useState("");
  const [name, setName] = useState("");
  const [newName, setNewName] = useState("");
  const [requestId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState<"create" | "link" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const save = async (url: string, label: string) => {
    await Api.teams.save(url, label);
    setOrigin("");
    setName("");
    setForm(null);
    await list.refetch();
  };

  return (
    <Modal open onClose={onClose} title={t("チームを切り替える")} width={460}>
      <div className="p-4 space-y-4">
        <ul className="divide-y divide-[var(--border)] rounded-lg border border-c">
          <li className="flex items-center gap-3 px-3 py-2">
            <Building2 size={17} className="text-soft shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{currentName}</div>
              {currentName !== location.host && <div className="truncate text-xs text-soft">{location.host}</div>}
            </div>
            <span className="flex items-center gap-1 text-xs text-soft shrink-0"><Check size={14} /> {t("現在のチーム")}</span>
            {appBase && (
              <button type="button" className="btn btn-ghost p-1.5 text-soft shrink-0" aria-label={t("リンクをコピー")} title={t("リンクをコピー")} onClick={() => void run(async () => {
                await navigator.clipboard.writeText(appUrl("/"));
                toast(t("リンクをコピーしました"));
              })}>
                <Copy size={15} />
              </button>
            )}
          </li>
          {list.data?.workspaces?.map((team) => (
            <li key={team.id ?? "primary"} className="px-1">
              <button type="button" className="flex w-full items-center gap-3 px-2 py-2 rounded hover-bg text-left" disabled={busy} onClick={() => void run(async () => {
                const { url } = await Api.teams.enter(team.id);
                location.assign(url);
              })}>
                <Building2 size={17} className="text-soft shrink-0" />
                <span className="flex-1 truncate font-medium">{team.name}</span>
                <ArrowRight size={15} className="text-soft shrink-0" />
              </button>
            </li>
          ))}
          {list.data?.teams.map((team) => {
            const host = new URL(team.origin).host;
            return (
              <li key={team.origin} className="flex items-center gap-1 px-1">
                <button
                  type="button"
                  className="flex items-center gap-3 px-2 py-2 flex-1 min-w-0 rounded hover-bg text-left"
                  disabled={busy}
                  onClick={() => void run(async () => {
                    const { url } = await Api.teams.switchTo(team.origin);
                    location.assign(url);
                  })}
                >
                  <Building2 size={17} className="text-soft shrink-0" />
                  <span className="flex-1 min-w-0">
                    <span className="block truncate font-medium">{team.name}</span>
                    {team.name !== host && <span className="block truncate text-xs text-soft">{host}</span>}
                  </span>
                  <ArrowRight size={15} className="text-soft shrink-0" />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost p-2 text-soft"
                  title={t("{0} を一覧から外す", team.name)}
                  aria-label={t("{0} を一覧から外す", team.name)}
                  disabled={busy}
                  onClick={() => void run(async () => {
                    await Api.teams.remove(team.origin);
                    await list.refetch();
                  })}
                >
                  <Trash2 size={15} />
                </button>
              </li>
            );
          })}
        </ul>
        {list.isPending && <Spinner />}
        {list.isError && <p className="text-sm text-red-600" role="alert">{t("チームの一覧を取得できませんでした。")}</p>}
        {source && (
          <button className="btn max-w-full" disabled={busy} onClick={() => void run(() => save(source, ""))}>
            <Plus size={15} className="shrink-0" />
            <span className="truncate">{t("切り替え元を追加（{0}）", new URL(source).host)}</span>
          </button>
        )}
        <div className="flex flex-wrap gap-2 border-t border-c pt-4">
          <button type="button" className="btn btn-primary" aria-expanded={form === "create"} disabled={busy} onClick={() => { setError(null); setForm(form === "create" ? null : "create"); }}>
            <Plus size={15} /> {t("新しいチームを作成")}
          </button>
          <button type="button" className="btn" aria-expanded={form === "link"} disabled={busy} onClick={() => { setError(null); setForm(form === "link" ? null : "link"); }}>
            <Link2 size={15} /> {t("URL でチームを追加")}
          </button>
        </div>
        {form === "create" && (
          <form className="space-y-2" onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const { url } = await Api.teams.create(newName.trim(), requestId);
              location.assign(url);
            });
          }}>
            <label className="block space-y-1">
              <span className="text-sm font-medium">{t("チーム名")}</span>
              <input className="input" autoFocus required maxLength={80} value={newName} onChange={(e) => setNewName(e.target.value)} />
            </label>
            <button className="btn btn-primary" type="submit" disabled={busy || !newName.trim()}>{t("作成")}</button>
          </form>
        )}
        {form === "link" && <form className="space-y-2" onSubmit={(e) => {
          e.preventDefault();
          void run(() => save(origin, name));
        }}>
          <label className="block space-y-1">
            <span className="text-sm font-medium">{t("チームの Kumo の URL")}</span>
            <input className="input" type="url" required maxLength={2048} placeholder="https://kumo.example.com" value={origin} onChange={(e) => setOrigin(e.target.value)} />
          </label>
          <label className="block space-y-1">
            <span className="text-sm font-medium">{t("チーム名（任意）")}</span>
            <input className="input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <button className="btn" type="submit" disabled={busy}><Plus size={15} /> {t("チームを追加")}</button>
        </form>}
        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
