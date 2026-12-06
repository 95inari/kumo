import { useEffect, useState } from "react";
import { Spinner } from "../components/ui";
import { Api } from "../lib/api";
import { t } from "../lib/i18n";
import { appPath } from "../lib/workspace";

export function TeamSwitchPage() {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams(location.hash.slice(1));
    const account = params.get("account");
    if (!account) {
      setFailed(true);
      return;
    }
    void Api.teamSession(account, params.get("from")).then(({ login }) => {
      if (active) location.replace(appPath(login ? `/login?${new URLSearchParams({ team: login })}` : "/"));
    }, () => {
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, []);

  return (
    <div className="min-h-full flex items-center justify-center p-6 bg-soft">
      <div className="popover max-w-sm p-6">
        {failed ? (
          <div className="space-y-3">
            <p role="alert">{t("チームを切り替えられませんでした。")}</p>
            <button className="btn" onClick={() => history.back()}>{t("戻る")}</button>
          </div>
        ) : (
          <div className="flex items-center gap-3" role="status"><Spinner />{t("チームに切り替えています…")}</div>
        )}
      </div>
    </div>
  );
}
