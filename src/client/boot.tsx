import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router";
import { App } from "./App";
import { Toaster } from "./components/ui";
import { InstallGuide } from "./components/InstallGuide";
import { appBase } from "./lib/workspace";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 15_000, refetchOnWindowFocus: true, retry: (n, e) => n < 2 && (e as { status?: number }).status !== 403 && (e as { status?: number }).status !== 404 },
  },
});

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <BrowserRouter basename={appBase || "/"}>
      <App />
      <Toaster />
      <InstallGuide />
    </BrowserRouter>
  </QueryClientProvider>,
);
