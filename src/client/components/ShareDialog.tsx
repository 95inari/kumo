import { appUrl } from "../lib/workspace";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Globe, Lock, Trash2, Users } from "lucide-react";
import type { Access, PagePermission } from "../../shared/types";
import { Api } from "../lib/api";
import { useApp } from "../lib/app";
import { t } from "../lib/i18n";
import { Avatar, Modal, Spinner, Toggle, toast } from "./ui";

const LABEL: Record<Access, string> = { none: t("アクセス不可"), view: t("閲覧のみ"), edit: t("編集できる"), full: t("フルアクセス") };

function AccessSelect({ value, onChange, allowNone = true, disabled }: { value: Access; onChange: (a: Access) => void; allowNone?: boolean; disabled?: boolean }) {
  return (
    <select className="input w-auto py-1 text-[13px]" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as Access)}>
      {(["full", "edit", "view", ...(allowNone ? (["none"] as const) : [])] as Access[]).map((a) => (
        <option key={a} value={a}>
          {LABEL[a]}
        </option>
      ))}
    </select>
  );
}

export function ShareDialog({ open, onClose, pageId }: { open: boolean; onClose: () => void; pageId: string }) {
  const qc = useQueryClient();
  const { users } = useApp();
  const info = useQuery({ queryKey: ["permissions", pageId], queryFn: () => Api.permissions(pageId), enabled: open });
  const [restricted, setRestricted] = useState(false);
  const [defaultAccess, setDefaultAccess] = useState<Access>("view");
  const [perms, setPerms] = useState<PagePermission[]>([]);
  const [email, setEmail] = useState("");
  const [newAccess, setNewAccess] = useState<Access>("edit");
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!info.data) return;
    setRestricted(info.data.restricted);
    setDefaultAccess(info.data.restricted ? info.data.defaultAccess : "none");
    setPerms(info.data.permissions);
    setDirty(false);
  }, [info.data]);

  const canManage = info.data?.myAccess === "full";
  const shareUrl = info.data?.shareToken ? appUrl(`/share/${info.data.shareToken}`) : null;

  const save = async () => {
    setSaving(true);
    try {
      await Api.setPermissions(pageId, { restricted, defaultAccess, permissions: perms });
      await Promise.all([qc.invalidateQueries({ queryKey: ["permissions", pageId] }), qc.invalidateQueries({ queryKey: ["pages"] }), qc.invalidateQueries({ queryKey: ["page"] })]);
      toast(t("共有設定を保存しました"));
      setDirty(false);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };

  const addPerm = () => {
    const e = email.trim().toLowerCase();
    if (!e) return;
    setPerms((ps) => [...ps.filter((p) => p.email !== e), { email: e, access: newAccess }]);
    setEmail("");
    setDirty(true);
    if (!restricted) setRestricted(true);
  };

  return (
    <Modal open={open} onClose={onClose} title={t("共有")} width={520}>
      {!info.data ? (
        <div className="p-6 flex justify-center">
          <Spinner />
        </div>
      ) : (
        <div className="p-4 space-y-5 text-sm">
          {info.data.inheritedFrom && !restricted && (
            <div className="rounded-md bg-soft px-3 py-2 text-soft">
              {t("権限は親ページ「{0}」から継承されています。", info.data.inheritedFrom.title || t("無題"))}
            </div>
          )}
          <section>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-medium">
                {restricted ? <Lock size={16} /> : <Users size={16} />}
                {restricted ? t("アクセスを制限中") : t("ワークスペースの全員がフルアクセス")}
              </div>
              <Toggle
                checked={restricted}
                disabled={!canManage}
                onChange={(v) => {
                  setRestricted(v);
                  setDirty(true);
                }}
              />
            </div>
            <p className="text-faint text-xs mt-1">{t("制限すると、このページと中のページは下の設定に従います（管理者と作成者は常にフルアクセス）。")}</p>
            {restricted && (
              <div className="mt-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <Users size={16} className="text-faint" /> {t("ワークスペースのその他全員")}
                  </span>
                  <AccessSelect
                    value={defaultAccess}
                    disabled={!canManage}
                    onChange={(a) => {
                      setDefaultAccess(a);
                      setDirty(true);
                    }}
                  />
                </div>
                {perms.map((p) => {
                  const u = users.find((x) => x.email === p.email);
                  return (
                    <div key={p.email} className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2 min-w-0">
                        <Avatar user={u ?? { id: p.email, email: p.email, name: p.email, avatarUrl: null, role: "member", color: "#999" }} size={22} />
                        <span className="truncate">
                          {u?.name ?? p.email}
                          {u && <span className="text-faint text-xs ml-1">{p.email}</span>}
                        </span>
                      </span>
                      <span className="flex items-center gap-1 shrink-0">
                        <AccessSelect
                          value={p.access}
                          disabled={!canManage}
                          onChange={(a) => {
                            setPerms((ps) => ps.map((x) => (x.email === p.email ? { ...x, access: a } : x)));
                            setDirty(true);
                          }}
                        />
                        {canManage && (
                          <button
                            className="btn btn-ghost p-1"
                            onClick={() => {
                              setPerms((ps) => ps.filter((x) => x.email !== p.email));
                              setDirty(true);
                            }}
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            {canManage && (
              <div className="flex gap-2 mt-3">
                <input
                  className="input"
                  list="kumo-user-emails"
                  placeholder={t("メールアドレスを追加")}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && addPerm()}
                />
                <datalist id="kumo-user-emails">
                  {users.map((u) => (
                    <option key={u.id} value={u.email}>
                      {u.name}
                    </option>
                  ))}
                </datalist>
                <AccessSelect value={newAccess} onChange={setNewAccess} allowNone={false} />
                <button className="btn" onClick={addPerm}>
                  {t("追加")}
                </button>
              </div>
            )}
            {canManage && (
              <div className="flex justify-end mt-3">
                <button className="btn btn-primary" disabled={!dirty || saving} onClick={save}>
                  {saving ? t("保存中…") : t("保存")}
                </button>
              </div>
            )}
          </section>

          <section className="border-t border-c pt-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-medium">
                <Globe size={16} /> {t("Web に公開")}
              </div>
              <Toggle
                checked={!!shareUrl}
                disabled={!canManage}
                onChange={async (v) => {
                  try {
                    await Api.setShare(pageId, v);
                    await qc.invalidateQueries({ queryKey: ["permissions", pageId] });
                  } catch (e) {
                    toast((e as Error).message, "error");
                  }
                }}
              />
            </div>
            <p className="text-faint text-xs mt-1">{t("リンクを知っている人はログインなしで閲覧できます（このページのみ・編集不可）。")}</p>
            {shareUrl && (
              <div className="flex gap-2 mt-2">
                <input className="input text-xs" readOnly value={shareUrl} onFocus={(e) => e.currentTarget.select()} />
                <button
                  className="btn"
                  onClick={async () => {
                    await navigator.clipboard.writeText(shareUrl);
                    toast(t("公開リンクをコピーしました"));
                  }}
                >
                  <Copy size={14} /> {t("コピー")}
                </button>
              </div>
            )}
          </section>
          {!canManage && <p className="text-xs text-faint">{t("共有設定を変更するにはフルアクセス権限が必要です。")}</p>}
        </div>
      )}
    </Modal>
  );
}
