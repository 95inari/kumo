import { lazy, Suspense } from "react";
import { Route, Routes } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Api } from "./lib/api";
import { AppProvider } from "./lib/app";
import { Spinner } from "./components/ui";
import { Layout } from "./components/Layout";
import { LoginPage } from "./pages/LoginPage";
import { HomePage } from "./pages/HomePage";
import { PageView } from "./pages/PageView";

const AdminPage = lazy(() => import("./pages/AdminPage"));
const PublicPage = lazy(() => import("./pages/PublicPage"));

function BlockedPage() {
  return (
    <div className="min-h-full flex items-center justify-center p-6 bg-soft">
      <div className="popover max-w-sm p-8 text-center">
        <div className="text-4xl mb-3">🔒</div>
        <h1 className="text-lg font-semibold mb-2">アクセスがブロックされています</h1>
        <p className="text-sm text-soft">このネットワークまたは端末からのアクセスは、管理者によって制限されています。心当たりがない場合は管理者に連絡してください。</p>
      </div>
    </div>
  );
}
const MyTasksPage = lazy(() => import("./pages/MyTasksPage"));

function FullSpinner() {
  return (
    <div className="h-full flex items-center justify-center">
      <Spinner />
    </div>
  );
}

function AuthedApp() {
  const me = useQuery({ queryKey: ["me"], queryFn: Api.me, retry: false, staleTime: 60_000 });
  if (me.isLoading || !me.data) return <FullSpinner />;
  return (
    <AppProvider me={me.data}>
      <Layout>
        <Suspense fallback={<FullSpinner />}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/p/:id" element={<PageView />} />
            <Route path="/admin" element={<AdminPage />} />
            <Route path="/my-tasks" element={<MyTasksPage />} />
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
        <Route path="/share/:token" element={<PublicPage />} />
        <Route path="/blocked" element={<BlockedPage />} />
        <Route path="/*" element={<AuthedApp />} />
      </Routes>
    </Suspense>
  );
}
