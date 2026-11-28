import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { Api } from "../lib/api";

const ERRORS: Record<string, string> = {
  not_allowed: "このアカウントはまだ招待されていません。管理者にメールアドレスの登録を依頼してください。",
  state: "ログイン処理の有効期限が切れました。もう一度お試しください。",
  token: "Google との通信に失敗しました。",
  userinfo: "Google アカウント情報を取得できませんでした。",
  unverified: "メールアドレスが確認済みの Google アカウントでログインしてください。",
  blocked: "このネットワークまたは端末からのアクセスは管理者によってブロックされています。",
};

export function LoginPage() {
  const [params] = useSearchParams();
  const cfg = useQuery({ queryKey: ["auth-config"], queryFn: Api.authConfig });
  const returnTo = params.get("return_to") ?? "/";
  const error = params.get("error");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [devError, setDevError] = useState<string | null>(null);

  const devLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setDevError(null);
    try {
      await Api.devLogin(email, name || undefined);
      location.href = returnTo;
    } catch (err) {
      setDevError((err as Error).message === "not_allowed" ? ERRORS.not_allowed : (err as Error).message);
    }
  };

  return (
    <div className="min-h-full flex items-center justify-center p-6 bg-soft">
      <div className="w-full max-w-sm popover p-8">
        <div className="flex items-center gap-2 mb-6">
          <img src="/favicon.svg" alt="" className="h-8 w-8" />
          <div className="text-xl font-semibold">Kumo</div>
        </div>
        <h1 className="text-lg font-semibold mb-1">ログイン</h1>
        <p className="text-sm text-soft mb-6">管理者に招待されたアカウントでログインしてください。</p>
        {error && (
          <div className="mb-4 rounded-md border border-red-300 bg-red-50 dark:bg-red-950/40 dark:border-red-900 px-3 py-2 text-sm text-red-700 dark:text-red-300">
            {ERRORS[error] ?? "ログインに失敗しました。"}
            {params.get("email") && <div className="mt-1 text-xs opacity-80">{params.get("email")}</div>}
          </div>
        )}
        {cfg.data?.google !== false ? (
          <a href={`/auth/google?return_to=${encodeURIComponent(returnTo)}`} className="btn w-full justify-center py-2 text-[15px]">
            <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
              <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
              <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
              <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.3 0-9.7-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
              <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 38.2 44 33 44 24c0-1.3-.1-2.4-.4-3.5z" />
            </svg>
            Google でログイン
          </a>
        ) : (
          <div className="text-sm text-soft border border-c rounded-md p-3">Google ログインが未設定です（GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET）。</div>
        )}

        {cfg.data?.devLogin && (
          <form onSubmit={devLogin} className="mt-6 pt-6 border-t border-c space-y-2">
            <div className="text-xs font-medium text-amber-600 dark:text-amber-400">開発用ログイン（localhost のみ）</div>
            <input className="input" type="email" required placeholder="許可済みのメールアドレス" value={email} onChange={(e) => setEmail(e.target.value)} />
            <input className="input" placeholder="表示名（任意）" value={name} onChange={(e) => setName(e.target.value)} />
            {devError && <div className="text-xs text-red-600">{devError}</div>}
            <button className="btn w-full justify-center">このユーザーでログイン</button>
          </form>
        )}
      </div>
    </div>
  );
}
