import { lazy, Suspense, useEffect } from "react";
import { Navigate, Route, Routes } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Api } from "./lib/api";
import { hasChosenLocale, locale, setLocale, t, timeZone } from "./lib/i18n";
import { isLocale } from "../shared/i18n";
import type { User } from "../shared/types";
import { AppProvider } from "./lib/app";
import { Spinner } from "./components/ui";
import { Layout } from "./components/Layout";
import { LoginPage } from "./pages/LoginPage";
import { TeamSwitchPage } from "./pages/TeamSwitchPage";
import { HomePage } from "./pages/HomePage";
import { PageView } from "./pages/PageView";

const AdminPage = lazy(() => import("./pages/AdminPage"));
const PublicPage = lazy(() => import("./pages/PublicPage"));

function BlockedPage() {
  return (
    <div className="min-h-full flex items-center justify-center p-6 bg-soft">
      <div className="popover max-w-sm p-8 text-center">
        <div className="text-4xl mb-3">🔒</div>
        <h1 className="text-lg font-semibold mb-2">{t("アクセスがブロックされています")}</h1>
        <p className="text-sm text-soft">{t("このネットワークまたは端末からのアクセスは、管理者によって制限されています。心当たりがない場合は管理者に連絡してください。")}</p>
      </div>
    </div>
  );
}
const MyTasksPage = lazy(() => import("./pages/MyTasksPage"));
const ChatPage = lazy(() => import("./chat/ChatPage"));

function FullSpinner() {
  return (
    <div className="h-full flex items-center justify-center">
      <Spinner />
    </div>
  );
}

/**
 * 画面の言語とタイムゾーンをアカウントに合わせる。
 * この端末で言語を選んでいなければ、アカウントに保存された言語に切り替える（ほかの端末で選んだ言語）。
 * それ以外は、この端末の言語・タイムゾーンをアカウントに保存する（通知の文面や「今日」の区切りに使う）。
 */
function syncPreferences(me: User) {
  if (!hasChosenLocale() && isLocale(me.locale) && me.locale !== locale) {
    void setLocale(me.locale);
    return;
  }
  const patch: { locale?: string; timezone?: string } = {};
  if (me.locale !== locale && (hasChosenLocale() || !me.locale)) patch.locale = locale;
  if (me.timezone !== timeZone) patch.timezone = timeZone;
  if (patch.locale || patch.timezone) void Api.updateMe(patch).catch(() => {});
}

function AuthedApp() {
  const me = useQuery({ queryKey: ["me"], queryFn: Api.me, retry: false, staleTime: 60_000 });
  const meId = me.data?.id;
  useEffect(() => {
    if (me.data) syncPreferences(me.data);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meId]);
  if (me.isLoading || !me.data) return <FullSpinner />;
  // 外部ゲストは、チャット画面だけ（Kumo のサイドバーやページは出さない）
  if (me.data.role === "guest") {
    return (
      <AppProvider me={me.data}>
        <div className="h-full flex overflow-hidden">
          <main className="flex-1 min-w-0 h-full overflow-hidden flex flex-col">
            <Suspense fallback={<FullSpinner />}>
              <Routes>
                <Route path="/chat" element={<ChatPage />} />
                <Route path="/chat/threads" element={<ChatPage section="threads" />} />
                <Route path="/chat/activity" element={<ChatPage section="activity" />} />
                <Route path="/chat/saved" element={<ChatPage section="saved" />} />
                <Route path="/chat/:id" element={<ChatPage />} />
                <Route path="*" element={<Navigate to="/chat" replace />} />
              </Routes>
            </Suspense>
          </main>
        </div>
      </AppProvider>
    );
  }
  return (
    <AppProvider me={me.data}>
      <Layout>
        <Suspense fallback={<FullSpinner />}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/p/:id" element={<PageView />} />
            <Route path="/admin" element={<AdminPage />} />
            <Route path="/my-tasks" element={<MyTasksPage />} />
            <Route path="/chat" element={<ChatPage />} />
            <Route path="/chat/threads" element={<ChatPage section="threads" />} />
            <Route path="/chat/activity" element={<ChatPage section="activity" />} />
            <Route path="/chat/saved" element={<ChatPage section="saved" />} />
            <Route path="/chat/:id" element={<ChatPage />} />
            <Route path="*" element={<HomePage />} />
          </Routes>
        </Suspense>
      </Layout>
    </AppProvider>
  );
}

export function App() {
  return (
    <Suspense fallback={<FullSpinner />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/team-switch" element={<TeamSwitchPage />} />
        <Route path="/share/:token" element={<PublicPage />} />
        <Route path="/blocked" element={<BlockedPage />} />
        <Route path="/*" element={<AuthedApp />} />
      </Routes>
    </Suspense>
  );
}
