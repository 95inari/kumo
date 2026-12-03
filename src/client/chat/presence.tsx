import clsx from "clsx";
import type { User } from "../../shared/types";
import { t } from "../lib/i18n";
import { Avatar } from "../components/ui";

/** アイコンの右下に在席の印 */
export function PresenceAvatar({ user, online, size = 20 }: { user?: User; online: boolean; size?: number }) {
  return (
    <span className="relative inline-flex shrink-0">
      <Avatar user={user} size={size} />
      <span
        className={clsx(
          "absolute -right-0.5 -bottom-0.5 rounded-full border-2 border-[var(--bg)]",
          online ? "bg-emerald-500" : "bg-[var(--bg)] shadow-[inset_0_0_0_1.5px_var(--fg-faint)]",
        )}
        style={{ width: Math.max(8, size * 0.42), height: Math.max(8, size * 0.42) }}
        title={online ? t("オンライン") : t("オフライン")}
      />
    </span>
  );
}

