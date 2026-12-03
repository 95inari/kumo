import { useEffect, useState } from "react";
import { Navigate, useParams } from "react-router";
import clsx from "clsx";
import { Hash, MessagesSquare, Search, SquarePen } from "lucide-react";
import { useApp } from "../lib/app";
import { t } from "../lib/i18n";
import { Spinner } from "../components/ui";
import { ChatSidebar } from "./ChatSidebar";
import { ConversationView } from "./ChatView";
import { ActivityView, SavedView, ThreadsView } from "./lists";
import { useChatOverview } from "./api";
import { BrowseChannelsDialog, CreateChannelDialog, NewDmDialog } from "./dialogs";

const LAST_KEY = "kumo.chat.last";
type Section = "threads" | "activity" | "saved";

const wideQuery = "(min-width: 768px)";
function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia(wideQuery).matches);
  useEffect(() => {
    const mq = window.matchMedia(wideQuery);
    const on = () => setWide(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return wide;
}

/**
 * チャットの画面（/chat, /chat/:id, /chat/threads など）。
 * 左に会話の一覧、右に開いている会話。スマホでは一覧と会話を切り替える。
 */
export default function ChatPage({ section }: { section?: Section }) {
  const { id } = useParams();
  const { setViewingPage } = useApp();
  const overview = useChatOverview();
  const wide = useWide();

  // 最後に開いた会話を覚えておく（/chat を開いたときにそこへ）
  useEffect(() => {
    if (id) localStorage.setItem(LAST_KEY, id);
  }, [id]);
  // 閲覧中の表示はチャンネルだけ（DM を見ていることは、ほかの人に知らせない）
  useEffect(() => {
    setViewingPage(id && !id.startsWith("dm-") ? id : null);
    return () => setViewingPage(null);
  }, [id, setViewingPage]);
  useEffect(() => {
    if (!id && !section) document.title = `${t("チャット")} - Kumo`;
  }, [id, section]);

  if (!id && !section && wide && overview.data) {
    const convs = overview.data.conversations;
    const last = localStorage.getItem(LAST_KEY);
    const target = convs.find((c) => c.id === last) ?? convs.find((c) => c.everyone) ?? convs.find((c) => !c.dm) ?? convs[0];
    if (target) return <Navigate to={`/chat/${target.id}`} replace />;
  }

  const listOnly = !id && !section;
  return (
    <div className="flex-1 min-h-0 flex">
      <div className={clsx("w-full md:w-[264px] shrink-0 md:border-r border-c", listOnly ? "flex" : "hidden md:flex")}>
        <ChatSidebar current={id ?? section ?? null} />
      </div>
      <div className={clsx("flex-1 min-w-0 flex-col", listOnly ? "hidden md:flex" : "flex")}>
        {section === "threads" ? (
          <ThreadsView />
        ) : section === "activity" ? (
          <ActivityView />
        ) : section === "saved" ? (
          <SavedView />
        ) : id ? (
          <ConversationView key={id} id={id} />
        ) : overview.isLoading ? (
          <div className="flex-1 flex items-center justify-center">
            <Spinner />
          </div>
        ) : (
          <Welcome />
        )}
      </div>
    </div>
  );
}

/** まだ会話がないとき */
function Welcome() {
  const { me } = useApp();
  const [dialog, setDialog] = useState<null | "create" | "browse" | "dm">(null);
  if (me.role === "guest") {
    return (
      <div className="flex-1 flex items-center justify-center p-6 text-center text-soft text-[14px]">
        {t("参加しているチャンネルがありません。招待した人に確かめてください。")}
      </div>
    );
  }
  return (
    <div className="flex-1 flex items-center justify-center p-6">
      <div className="max-w-md text-center">
        <div className="mx-auto mb-4 h-14 w-14 rounded-2xl bg-[color-mix(in_srgb,var(--accent)_12%,transparent)] text-[var(--accent)] flex items-center justify-center">
          <MessagesSquare size={28} />
        </div>
        <h1 className="text-xl font-bold mb-2">{t("チャットへようこそ")}</h1>
        <p className="text-soft text-[14px] mb-5">
          {t("チャンネルで話題ごとに話したり、ダイレクトメッセージで直接やりとりしたりできます。メッセージの一部を選んで、データベースの行や項目にそのまま入れることもできます。")}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <button className="btn btn-primary" onClick={() => setDialog("create")}>
            <Hash size={15} /> {t("チャンネルを作成")}
          </button>
          <button className="btn" onClick={() => setDialog("browse")}>
            <Search size={15} /> {t("チャンネルを探す")}
          </button>
          <button className="btn" onClick={() => setDialog("dm")}>
            <SquarePen size={15} /> {t("新しいメッセージ")}
          </button>
        </div>
      </div>
      {dialog === "create" && <CreateChannelDialog onClose={() => setDialog(null)} />}
      {dialog === "browse" && <BrowseChannelsDialog onClose={() => setDialog(null)} onCreate={() => setDialog("create")} />}
      {dialog === "dm" && <NewDmDialog onClose={() => setDialog(null)} />}
    </div>
  );
}
