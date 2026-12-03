import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { FileText, RotateCcw, Search, Trash2, LayoutTemplate, Bell, Check } from "lucide-react";
import type { PageSummary } from "../../shared/types";
import { Api } from "../lib/api";
import { defaultIcon, pageTitle, useApp } from "../lib/app";
import { useCreatePage } from "../lib/hooks";
import { formatDateTime, formatNumber, t } from "../lib/i18n";
import { Avatar, Modal, Spinner, toast } from "./ui";

// ---------- 検索（⌘K） ----------
export function SearchDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [sel, setSel] = useState(0);
  const navigate = useNavigate();
  const recents = useQuery({ queryKey: ["recents"], queryFn: Api.recents, enabled: open });
  const { pages } = useApp();
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(q.trim()), 180);
    return () => clearTimeout(timer);
  }, [q]);
  useEffect(() => {
    if (open) {
      setQ("");
      setSel(0);
    }
  }, [open]);
  const results = useQuery({ queryKey: ["search", debounced], queryFn: () => Api.search(debounced), enabled: open && !!debounced });

  const items = useMemo(() => {
    if (!debounced) return (recents.data ?? []).slice(0, 10).map((p) => ({ id: p.id, title: pageTitle(p), icon: p.icon ?? defaultIcon(p.type), snippet: "", anchor: undefined as string | undefined }));
    const fromServer = (results.data ?? []).map((r) => ({ id: r.id, title: pageTitle(r), icon: r.icon ?? defaultIcon(r.type), snippet: r.snippet, anchor: r.anchor }));
    // タイトル一致（サーバー検索の反映前でも即時に出す）
    const local = pages
      .filter((p) => pageTitle(p).toLowerCase().includes(debounced.toLowerCase()) && !fromServer.some((s) => s.id === p.id && !s.anchor))
      .slice(0, 5)
      .map((p) => ({ id: p.id, title: pageTitle(p), icon: p.icon ?? defaultIcon(p.type), snippet: "", anchor: undefined as string | undefined }));
    return [...local, ...fromServer];
  }, [debounced, results.data, recents.data, pages]);

  /** anchor: チャンネルのメッセージ番号など（?m= で開く） */
  const go = (id: string, anchor?: string) => {
    onClose();
    navigate(`/p/${id}${anchor ? `?m=${encodeURIComponent(anchor)}` : ""}`);
  };

  return (
    <Modal open={open} onClose={onClose} width={640}>
      <div className="flex items-center gap-2 px-4 border-b border-c">
        <Search size={18} className="text-faint" />
        <input
          autoFocus
          className="flex-1 bg-transparent outline-none py-3.5 text-[16px]"
          placeholder={t("ページを検索（本文・ボード上のテキストも対象）")}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            // 日本語の変換中のキー（確定の Enter など）では動かない
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setSel((s) => Math.min(s + 1, items.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSel((s) => Math.max(s - 1, 0));
            } else if (e.key === "Enter" && items[sel]) go(items[sel].id, items[sel].anchor);
          }}
        />
        {results.isFetching && <Spinner />}
      </div>
      <div className="py-2 max-h-[60vh] overflow-auto">
        <div className="px-4 py-1 text-xs text-faint">{debounced ? t("検索結果") : t("最近見たページ")}</div>
        {items.length === 0 && <div className="px-4 py-6 text-center text-sm text-faint">{debounced ? t("見つかりませんでした") : t("まだありません")}</div>}
        {items.map((it, i) => (
          <button
            key={it.id + (it.anchor ?? "")}
            className={clsx("w-full text-left px-4 py-2 flex gap-3 items-start", i === sel ? "active-bg" : "hover-bg")}
            onMouseEnter={() => setSel(i)}
            onClick={() => go(it.id, it.anchor)}
          >
            <span className="text-lg leading-6">{it.icon}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{it.title}</span>
              {it.snippet && <Snippet text={it.snippet} />}
            </span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

function Snippet({ text }: { text: string }) {
  const parts = text.split(/(«[^»]*»)/g);
  return (
    <span className="block text-[13px] text-soft line-clamp-2">
      {parts.map((p, i) =>
        p.startsWith("«") ? (
          <mark key={i} className="bg-yellow-200/70 dark:bg-yellow-500/30 text-inherit rounded-sm">
            {p.slice(1, -1)}
          </mark>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </span>
  );
}

// ---------- ゴミ箱 ----------
export function TrashDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const trash = useQuery({ queryKey: ["trash"], queryFn: Api.trash, enabled: open });
  const [filter, setFilter] = useState("");
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ["trash"] }), qc.invalidateQueries({ queryKey: ["pages"] }), qc.invalidateQueries({ queryKey: ["page"] })]);
  const list = (trash.data ?? []).filter((p) => pageTitle(p).toLowerCase().includes(filter.toLowerCase()));
  return (
    <Modal open={open} onClose={onClose} title={t("ゴミ箱")} width={560}>
      <div className="p-3">
        <input className="input mb-2" placeholder={t("ゴミ箱内を絞り込み")} value={filter} onChange={(e) => setFilter(e.target.value)} />
        {trash.isLoading && <Spinner />}
        {!trash.isLoading && list.length === 0 && <div className="py-8 text-center text-sm text-faint">{t("ゴミ箱は空です")}</div>}
        {list.map((p) => (
          <div key={p.id} className="flex items-center gap-2 px-2 py-1.5 rounded hover-bg">
            <span>{p.icon ?? defaultIcon(p.type)}</span>
            <button
              className="flex-1 truncate text-left"
              onClick={() => {
                onClose();
                navigate(`/p/${p.id}`);
              }}
            >
              {pageTitle(p)}
              <span className="ml-2 text-xs text-faint">{formatDateTime(p.archivedAt)}</span>
            </button>
            <button
              className="btn btn-ghost p-1"
              title={t("復元")}
              onClick={async () => {
                await Api.restorePage(p.id);
                await refresh();
                toast(t("復元しました"));
              }}
            >
              <RotateCcw size={15} />
            </button>
            {p.access === "full" && (
              <button
                className="btn btn-ghost p-1 text-red-500"
                title={t("完全に削除")}
                onClick={async () => {
                  if (!confirm(t("「{0}」と中のページを完全に削除します。元に戻せません。よろしいですか？", pageTitle(p)))) return;
                  let notified = false;
                  await Api.deletePermanently(p.id, (remaining) => {
                    if (!notified) toast(t("ページが多いので少しずつ削除しています（残り {0} ページ）…", formatNumber(remaining)));
                    notified = true;
                  });
                  await refresh();
                  toast(t("完全に削除しました"));
                }}
              >
                <Trash2 size={15} />
              </button>
            )}
          </div>
        ))}
      </div>
    </Modal>
  );
}

// ---------- ページ選択（移動先など） ----------
export function PagePicker({
  onPick,
  exclude,
  allowRoot,
  filter,
}: {
  onPick: (p: PageSummary | null) => void;
  exclude?: Set<string>;
  allowRoot?: boolean;
  filter?: (p: PageSummary) => boolean;
}) {
  const { pages } = useApp();
  const [q, setQ] = useState("");
  const list = pages
    .filter((p) => !exclude?.has(p.id) && (filter ? filter(p) : true) && pageTitle(p).toLowerCase().includes(q.toLowerCase()))
    .slice(0, 50);
  return (
    <div className="p-2">
      <input autoFocus className="input mb-2" placeholder={t("ページを検索")} value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="max-h-[50vh] overflow-auto">
        {allowRoot && (
          <button className="menu-item" onClick={() => onPick(null)}>
            <FileText size={15} className="text-faint" /> {t("ワークスペースのトップ")}
          </button>
        )}
        {list.map((p) => (
          <button key={p.id} className="menu-item" onClick={() => onPick(p)}>
            <span>{p.icon ?? defaultIcon(p.type)}</span>
            <span className="truncate">{pageTitle(p)}</span>
          </button>
        ))}
        {list.length === 0 && <div className="text-sm text-faint p-2">{t("見つかりません")}</div>}
      </div>
    </div>
  );
}

// ---------- テンプレート ----------
export function TemplatesDialog({ open, onClose, parentId }: { open: boolean; onClose: () => void; parentId?: string | null }) {
  const templates = useQuery({ queryKey: ["templates"], queryFn: Api.templates, enabled: open });
  const createPage = useCreatePage();
  const navigate = useNavigate();
  return (
    <Modal open={open} onClose={onClose} title={t("テンプレート")} width={560}>
      <div className="p-3">
        <p className="text-sm text-soft mb-3">{t("ページの「…」メニュー →「テンプレートにする」で、どのページもテンプレートとして使えます。")}</p>
        {templates.isLoading && <Spinner />}
        {!templates.isLoading && (templates.data ?? []).length === 0 && <div className="py-8 text-center text-sm text-faint">{t("テンプレートはまだありません")}</div>}
        {(templates.data ?? []).map((tpl) => (
          <div key={tpl.id} className="flex items-center gap-2 px-2 py-1.5 rounded hover-bg">
            <LayoutTemplate size={15} className="text-faint" />
            <span>{tpl.icon ?? defaultIcon(tpl.type)}</span>
            <span className="flex-1 truncate">{pageTitle(tpl)}</span>
            <button
              className="btn btn-ghost text-xs"
              onClick={() => {
                onClose();
                navigate(`/p/${tpl.id}`);
              }}
            >
              {t("編集")}
            </button>
            <button
              className="btn btn-primary text-xs"
              onClick={async () => {
                onClose();
                await createPage({ templateId: tpl.id, parentId: parentId ?? null });
              }}
            >
              {t("このテンプレートで作成")}
            </button>
          </div>
        ))}
      </div>
    </Modal>
  );
}

// ---------- 受信トレイ ----------
export function InboxDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const n = useQuery({ queryKey: ["notifications"], queryFn: Api.notifications });
  const marked = useRef(false);
  useEffect(() => {
    if (!open) {
      marked.current = false;
      return;
    }
    if (marked.current) return;
    marked.current = true;
    const timer = setTimeout(async () => {
      await Api.readNotifications();
      await qc.invalidateQueries({ queryKey: ["notifications"] });
    }, 1500);
    return () => clearTimeout(timer);
  }, [open, qc]);
  const label = (kind: string, body: string) =>
    kind === "mention"
      ? t("があなたをメンションしました")
      : kind === "comment"
        ? t("がコメントしました")
        : kind === "reply"
          ? t("がスレッドに返信しました")
        : kind === "knowledge"
          ? body
        : kind === "due"
          ? t("期限のお知らせ：{0}", body)
          : kind === "security"
            ? t("セキュリティ：{0}", body)
          : t("がページを共有しました（{0}）", body === "view" ? t("閲覧") : body === "edit" ? t("編集") : t("フルアクセス"));
  return (
    <Modal open={open} onClose={onClose} title={t("受信トレイ")} width={520}>
      <div className="p-2">
        {(n.data ?? []).length === 0 && (
          <div className="py-10 text-center text-sm text-faint">
            <Bell className="mx-auto mb-2 opacity-50" />
            {t("通知はありません")}
          </div>
        )}
        {(n.data ?? []).map((x) => (
          <button
            key={x.id}
            className="w-full text-left flex gap-3 px-3 py-2.5 rounded hover-bg"
            onClick={() => {
              if (!x.pageId) return;
              onClose();
              navigate(`/p/${x.pageId}${x.anchor ? `?m=${encodeURIComponent(x.anchor)}` : ""}`);
            }}
          >
            {x.kind === "due" || x.kind === "security" || x.kind === "knowledge" ? (
              <span className="h-7 w-7 shrink-0 rounded-full bg-soft flex items-center justify-center text-base">{x.kind === "due" ? "⏰" : x.kind === "knowledge" ? "📚" : "🛡️"}</span>
            ) : (
              <Avatar user={x.actor} size={28} />
            )}
            <span className="flex-1 min-w-0">
              <span className="block text-sm">
                {x.kind === "due" || x.kind === "security" || x.kind === "knowledge" ? (
                  label(x.kind, x.body)
                ) : (
                  <>
                    <b>{x.actor?.name ?? t("誰か")}</b>
                    {label(x.kind, x.body)}
                  </>
                )}
              </span>
              <span className="block text-sm text-soft truncate">{x.pageTitle || t("無題")}</span>
              {(x.kind === "comment" || x.kind === "reply" || (x.kind === "mention" && x.anchor)) && x.body && <span className="block text-xs text-faint truncate">{x.body}</span>}
              <span className="block text-xs text-faint">{formatDateTime(x.createdAt)}</span>
            </span>
            {!x.readAt && <span className="mt-2 h-2 w-2 rounded-full bg-[var(--accent)]" />}
            {x.readAt && <Check size={14} className="mt-1 text-faint" />}
          </button>
        ))}
      </div>
    </Modal>
  );
}
