import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { USER_GROUP_NAME_LIMIT, type UserGroup } from "../../shared/types";
import { Avatar, Spinner, toast } from "../components/ui";
import { Api } from "../lib/api";
import { useApp } from "../lib/app";
import { t } from "../lib/i18n";

const groupsKey = ["admin-user-groups"];

export function UserGroupsPanel() {
  const qc = useQueryClient();
  const groups = useQuery({ queryKey: groupsKey, queryFn: Api.admin.userGroups });
  const [newName, setNewName] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const selected = groups.data?.find((group) => group.id === selectedId) ?? groups.data?.[0];
  const create = useMutation({
    mutationFn: Api.admin.createUserGroup,
    onSuccess: async (group) => {
      await qc.invalidateQueries({ queryKey: groupsKey });
      setSelectedId(group.id);
      setNewName("");
    },
    onError: (error) => toast(error.message, "error"),
  });

  return (
    <div className="space-y-4">
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (newName.trim() && !create.isPending) create.mutate(newName.trim());
        }}
      >
        <input
          className="input min-w-32 flex-1"
          aria-label={t("グループ名")}
          placeholder={t("グループ名")}
          value={newName}
          maxLength={USER_GROUP_NAME_LIMIT}
          disabled={create.isPending}
          onChange={(e) => setNewName(e.target.value)}
        />
        <button type="submit" className="btn btn-primary" disabled={!newName.trim() || create.isPending}>
          <Plus size={15} /> {t("グループを作成")}
        </button>
      </form>
      {groups.isPending && <Spinner />}
      {groups.isError && <div role="alert" className="text-sm text-red-600 dark:text-red-400">{groups.error.message}</div>}
      {groups.data?.length === 0 && <p className="text-sm text-faint">{t("ユーザーグループはまだありません")}</p>}
      {selected && (
        <section className="rounded-xl border border-c p-4 space-y-4">
          <select
            className="input"
            aria-label={t("ユーザーグループ")}
            value={selected.id}
            onChange={(e) => setSelectedId(e.target.value)}
          >
            {groups.data?.map((group) => (
              <option key={group.id} value={group.id}>{group.name}</option>
            ))}
          </select>
          <GroupEditor key={selected.id} group={selected} />
        </section>
      )}
    </div>
  );
}

function GroupEditor({ group }: { group: UserGroup }) {
  const { users } = useApp();
  const qc = useQueryClient();
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const memberIds = new Set(group.memberIds);
  const query = search.trim().toLowerCase();
  const visibleUsers = users.filter((user) => user.role !== "guest" && (user.name.toLowerCase().includes(query) || user.email.toLowerCase().includes(query)));
  const name = nameDraft ?? group.name;
  const change = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onSuccess: () => qc.invalidateQueries({ queryKey: groupsKey }),
    onError: (error) => toast(error.message, "error"),
  });

  return (
    <>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim() || name.trim() === group.name || change.isPending) return;
          change.mutate(() => Api.admin.renameUserGroup(group.id, name.trim()), { onSuccess: () => setNameDraft(null) });
        }}
      >
        <input
          className="input min-w-32 flex-1"
          aria-label={t("名前を変更")}
          value={name}
          maxLength={USER_GROUP_NAME_LIMIT}
          disabled={change.isPending}
          onChange={(e) => setNameDraft(e.target.value)}
        />
        <button type="submit" className="btn" disabled={!name.trim() || name.trim() === group.name || change.isPending}>
          {t("保存")}
        </button>
        <button
          type="button"
          className="btn text-red-600 dark:text-red-400"
          disabled={change.isPending}
          onClick={() => {
            if (window.confirm(t("グループ「{0}」を削除しますか？", group.name))) {
              change.mutate(() => Api.admin.removeUserGroup(group.id));
            }
          }}
        >
          <Trash2 size={14} /> {t("削除")}
        </button>
      </form>
      <div className="space-y-2">
        <h2 className="text-sm font-semibold">{t("メンバー")} <span className="font-normal text-faint">{t("{0} 人", memberIds.size)}</span></h2>
        <input
          className="input"
          type="search"
          aria-label={t("メンバーを検索")}
          placeholder={t("メンバーを検索")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="max-h-72 overflow-y-auto scrollbar-thin">
          {visibleUsers.length === 0 && <div className="px-2 py-3 text-sm text-faint">{t("該当するメンバーがいません")}</div>}
          {visibleUsers.map((user) => (
            <label key={user.id} className="flex items-center gap-2 rounded px-2 py-1.5 text-sm hover-bg">
              <input
                type="checkbox"
                className="accent-[var(--accent)]"
                checked={memberIds.has(user.id)}
                disabled={change.isPending}
                onChange={(e) => {
                  const member = e.target.checked;
                  change.mutate(() => Api.admin.setUserGroupMember(group.id, user.id, member));
                }}
              />
              <Avatar user={user} size={24} />
              <span className="min-w-0 flex flex-wrap gap-x-2">
                <span className="truncate font-medium">{user.name}</span>
                <span className="truncate text-xs text-soft">{user.email}</span>
              </span>
            </label>
          ))}
        </div>
      </div>
    </>
  );
}
