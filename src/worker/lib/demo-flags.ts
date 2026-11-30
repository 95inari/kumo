/**
 * デモモードの判定（wrangler の vars で DEMO_MODE=true のときだけ。ふつうの Kumo では使わない）。
 * 仕組みは src/worker/demo.ts。
 */
import type { Env } from "../env";
import { normEmail } from "./util";

export const isDemo = (env: Env): boolean => env.DEMO_MODE === "true";

/** ゲストのメールアドレスのドメイン（実在しない .invalid） */
export const GUEST_DOMAIN = "guest.kumo.invalid";

export const isGuestEmail = (email: string): boolean => normEmail(email).endsWith(`@${GUEST_DOMAIN}`);

/** デモの案内に出す、Kumo のリポジトリ */
export const DEMO_REPO_URL = "https://github.com/95inari/kumo";
