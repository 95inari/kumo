import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { ChevronDown, ChevronRight, FileText, Globe, Hash, MessageSquareQuote, Sparkles } from "lucide-react";
import type { CaptureInfo, CaptureSourceKind } from "../../shared/capture";
import { useApp } from "../lib/app";
import { formatDateTime, t } from "../lib/i18n";
import { CaptureApi } from "./api";

const KIND_ICON: Record<CaptureSourceKind, typeof Hash> = { chat: Hash, slack: MessageSquareQuote, doc: FileText, web: Globe, ai: Sparkles };

/** データベースの行の「出典」: どこから取り込んだか（チャット・ドキュメントなど。slack は以前の Slack 連携で入れたもの） */
export function CaptureSources({ pageId }: { pageId: string }) {
  const q = useQuery({ queryKey: ["captures", "row", pageId], queryFn: () => CaptureApi.forRow(pageId), staleTime: 30_000 });
  const [open, setOpen] = useState(true);
  const { userById } = useApp();
  const list = q.data ?? [];
  if (!list.length) return null;
  // 同じ出どころからの取り込みはまとめる
  const groups = new Map<string, CaptureInfo[]>();
  for (const c of list) groups.set(c.sourceRef, [...(groups.get(c.sourceRef) ?? []), c]);
  return (
    <div className="mt-1 text-[13px]">
      <button type="button" className="flex items-center gap-1 h-[30px] px-1.5 rounded text-faint hover-bg" onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        {t("出典 {0}件", groups.size)}
      </button>
      {open && (
        <ul className="ml-6 space-y-1.5 pb-1">
          {[...groups.values()].map((items) => {
            const c = items[0];
            const Icon = KIND_ICON[c.sourceKind] ?? Globe;
            const label = c.sourceLabel || c.sourceUrl || c.sourceRef;
            return (
              <li key={c.sourceRef} className="flex gap-2 min-w-0">
                <Icon size={14} className="text-faint shrink-0 mt-0.5" />
                <div className="min-w-0">
                  {c.sourceUrl?.startsWith("/") ? (
                    <Link to={c.sourceUrl} className="text-soft hover:underline">
                      {label}
                    </Link>
                  ) : c.sourceUrl ? (
                    <a href={c.sourceUrl} target="_blank" rel="noreferrer" className="text-soft hover:underline">
                      {label}
                    </a>
                  ) : (
                    <span className="text-soft">{label}</span>
                  )}
                  <span className="text-faint text-xs ml-2">
                    {userById(c.userId)?.name} · {formatDateTime(c.createdAt)}
                  </span>
                  <div className="text-faint line-clamp-2 whitespace-pre-wrap break-words">{c.excerpt}</div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
