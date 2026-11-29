#!/usr/bin/env bash
# Cloudflare への初回セットアップ & デプロイ
#   bash scripts/setup-cloudflare.sh
#   KUMO_LOCATION=weur bash scripts/setup-cloudflare.sh   … D1 / R2 を置く地域を指定するとき（wnam enam weur eeur apac oc。省略すると Cloudflare が近くを選ぶ）
# やること: ログイン確認 → D1 / R2 作成 → マイグレーション → ビルド → デプロイ → シークレット設定
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -d "$HOME/.nvm/versions/node" ] && ! node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' 2>/dev/null; then
  NODE22=$(ls -d "$HOME"/.nvm/versions/node/v22* 2>/dev/null | tail -1 || true)
  [ -n "$NODE22" ] && export PATH="$NODE22/bin:$PATH"
fi
node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' || { echo "Node.js 22 以上が必要です"; exit 1; }

echo "== 1. Cloudflare へのログイン確認"
if ! npx wrangler whoami >/dev/null 2>&1; then
  npx wrangler login
fi
npx wrangler whoami | sed -n '1,8p'

echo "== 2. D1 データベース"
if grep -q '00000000-0000-0000-0000-000000000000' wrangler.jsonc; then
  OUT=$(npx wrangler d1 create kumo-db ${KUMO_LOCATION:+--location "$KUMO_LOCATION"} < /dev/null 2>&1 || true)
  echo "$OUT" | tail -5
  ID=$(echo "$OUT" | grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -1 || true)
  if [ -z "$ID" ]; then
    ID=$(npx wrangler d1 info kumo-db --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).uuid||"")}catch{console.log("")}})')
  fi
  [ -z "$ID" ] && { echo "D1 の ID を取得できませんでした。wrangler.jsonc の database_id を手で設定してください"; exit 1; }
  sed -i.bak "s/00000000-0000-0000-0000-000000000000/$ID/" wrangler.jsonc && rm -f wrangler.jsonc.bak
  echo "database_id = $ID を wrangler.jsonc に設定しました"
else
  echo "設定済み"
fi

echo "== 3. R2 バケット"
npx wrangler r2 bucket create kumo-files ${KUMO_LOCATION:+--location "$KUMO_LOCATION"} < /dev/null 2>&1 | tail -2 || true

echo "== 4. ビルド"
npx vite build

echo "== 5. マイグレーション（ビルド後の設定を使う）"
npx wrangler d1 migrations apply DB --remote

echo "== 6. デプロイ"
npx wrangler deploy

echo "== 7. シークレット（未設定のものだけ聞きます）"
EXISTING=$(npx wrangler secret list 2>/dev/null || echo "[]")
ask_secret() {
  local name="$1" prompt="$2"
  if echo "$EXISTING" | grep -q "\"$name\""; then
    echo "$name は設定済み"
    return
  fi
  read -r -p "$prompt: " value
  if [ -n "$value" ]; then
    printf '%s' "$value" | npx wrangler secret put "$name"
  else
    echo "$name はスキップしました（あとで npx wrangler secret put $name）"
  fi
}
ask_secret BOOTSTRAP_ADMIN_EMAILS "最初の管理者の Google メールアドレス（カンマ区切りで複数可）"
echo
echo "Google ログイン用の OAuth クライアントを作成してください（README の手順）。"
echo "  承認済みのリダイレクト URI:  https://<このWorkerのURL>/auth/google/callback"
ask_secret GOOGLE_CLIENT_ID "GOOGLE_CLIENT_ID"
ask_secret GOOGLE_CLIENT_SECRET "GOOGLE_CLIENT_SECRET"

echo
echo "完了しました。上の wrangler deploy に表示された URL を開き、管理者アカウントでログインしてください。"
