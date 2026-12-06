import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { Api } from "../lib/api";
import { t } from "../lib/i18n";
import { LanguageSelect } from "../components/LanguagePicker";
import { MonitorSmartphone } from "lucide-react";
import { openInstallGuide } from "../components/InstallGuide";
import { isStandalone } from "../lib/pwa";
import { localRedirect } from "../../shared/workspace";
import { appBase, appPath } from "../lib/workspace";

const ERRORS: Record<string, string> = {
  not_allowed: t("このアカウントはまだ招待されていません。管理者にメールアドレスの登録を依頼してください。"),
  state: t("ログイン処理の有効期限が切れました。もう一度お試しください。"),
  token: t("Google との通信に失敗しました。"),
  userinfo: t("Google アカウント情報を取得できませんでした。"),
  unverified: t("メールアドレスが確認済みの Google アカウントでログインしてください。"),
  blocked: t("このネットワークまたは端末からのアクセスは管理者によってブロックされています。"),
  invite_invalid: t("招待のリンクが無効か、期限が切れています。招待した人に新しいリンクを頼んでください。"),
  invite_email: t("招待されたメールアドレスと違うアカウントです。招待されたメールアドレスの Google アカウントを選んで、もう一度ログインしてください。"),
  invite_closed: t("この招待は使えなくなりました（チャンネルの設定が変わったなど）。招待した人に確かめてください。"),
  team_account: t("切り替え元と同じメールアドレスの Google アカウントを選び直してください。"),
  team_expired: t("チーム切り替えの有効期限が切れました。切り替え元からやり直してください。"),
};

export function LoginPage() {
  const [params] = useSearchParams();
  const cfg = useQuery({ queryKey: ["auth-config"], queryFn: Api.authConfig });
  const team = params.get("team") || undefined;
  const returnTo = team ? "/" : localRedirect(params.get("return_to"));
  const googleParams = new URLSearchParams({ return_to: returnTo });
  if (team) googleParams.set("team", team);
  const error = params.get("error");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [devError, setDevError] = useState<string | null>(null);
  const [guestBusy, setGuestBusy] = useState(false);
  // 外部ゲストの招待リンクから来たとき（リンクのトークンはサーバーがクッキーに移してある）
  const fromInvite = !team && params.get("invite") === "1";
  const invite = useQuery({ queryKey: ["invite-info"], queryFn: Api.inviteInfo, enabled: fromInvite, retry: false });
  const inv = invite.data?.invite ?? null;

  const devLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setDevError(null);
    try {
      const r = await Api.devLogin(email, name || undefined, team);
      location.href = appPath(r.pageId ? `/chat/${encodeURIComponent(r.pageId)}` : returnTo);
    } catch (err) {
      const code = (err as Error).message;
      setDevError(ERRORS[code] ?? code);
    }
  };

  return (
    <div className="min-h-full flex flex-col items-center justify-center gap-4 p-6 bg-soft">
      <div className="w-full max-w-sm popover p-8">
        <div className="flex items-center gap-2 mb-6">
          <img src="/favicon.svg" alt="" className="h-8 w-8" />
          <div className="text-xl font-semibold">{team || appBase ? cfg.data?.teamName ?? "Kumo" : "Kumo"}</div>
        </div>
        <h1 className="text-lg font-semibold mb-1">{inv ? t("#{0} への招待", inv.channel) : t("ログイン")}</h1>
        {inv ? (
          <div className="text-sm text-soft mb-6 space-y-2">
            <p>{t("{0} さんが、外部ゲストとして #{1} に招待しています。参加すると、このチャンネルだけを見たり書いたりできます。", inv.inviter, inv.channel)}</p>
            <p>{t("招待されたメールアドレス（{0}）の Google アカウントでログインしてください。", inv.email)}</p>
          </div>
        ) : (
          !(cfg.data?.demo && !cfg.data.google) && <p className="text-sm text-soft mb-6">{team ? t("切り替え元と同じメールアドレスでログインしてください。") : t("管理者に招待されたアカウントでログインしてください。")}</p>
        )}
        {error && (
          <div className="mb-4 rounded-md border border-red-300 bg-red-50 dark:bg-red-950/40 dark:border-red-900 px-3 py-2 text-sm text-red-700 dark:text-red-300">
            {ERRORS[error] ?? t("ログインに失敗しました。")}
            {params.get("email") && <div className="mt-1 text-xs opacity-80">{params.get("email")}</div>}
          </div>
        )}
        {cfg.data?.demo && (
          <div className="mb-6 space-y-2">
            <button
              className="btn btn-primary w-full justify-center py-2 text-[15px]"
              disabled={guestBusy}
              onClick={async () => {
                setGuestBusy(true);
                try {
                  await Api.demoLogin();
                  location.href = appPath(returnTo);
                } catch (err) {
                  setGuestBusy(false);
                  setDevError((err as Error).message);
                }
              }}
            >
              {t("ゲストとして試す")}
            </button>
            <p className="text-xs text-soft">{t("ログインせずに試せます。データはだれでも見られて、1時間ごとに消えます。")}</p>
            {devError && <div className="text-xs text-red-600">{devError}</div>}
          </div>
        )}
        {cfg.data?.demo && !cfg.data.google ? null : cfg.data?.google !== false ? (
          <a href={appPath(`/auth/google?${googleParams}`)} className="btn w-full justify-center py-2 text-[15px]">
            <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
              <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
              <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
              <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.3 0-9.7-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
              <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 38.2 44 33 44 24c0-1.3-.1-2.4-.4-3.5z" />
            </svg>
            {t("Google でログイン")}
          </a>
        ) : (
          <div className="text-sm text-soft border border-c rounded-md p-3">{t("Google ログインが未設定です（GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET）。")}</div>
        )}

        {cfg.data?.devLogin && (
          <form onSubmit={devLogin} className="mt-6 pt-6 border-t border-c space-y-2">
            <div className="text-xs font-medium text-amber-600 dark:text-amber-400">{t("開発用ログイン（localhost のみ）")}</div>
            <input className="input" type="email" required placeholder={t("許可済みのメールアドレス")} value={email} onChange={(e) => setEmail(e.target.value)} />
            <input className="input" placeholder={t("表示名（任意）")} value={name} onChange={(e) => setName(e.target.value)} />
            {devError && <div className="text-xs text-red-600">{devError}</div>}
            <button className="btn w-full justify-center">{t("このユーザーでログイン")}</button>
          </form>
        )}
      </div>
      <div className="flex items-center gap-4">
        <LanguageSelect />
        {/* スマホは、先にホーム画面に追加して、追加した Kumo でログインすると 1 回で済む */}
        {!isStandalone() && (
          <button type="button" className="inline-flex items-center gap-1 text-xs text-soft hover:underline" onClick={openInstallGuide}>
            <MonitorSmartphone size={13} /> {t("アプリとして使う")}
          </button>
        )}
      </div>
    </div>
  );
}
