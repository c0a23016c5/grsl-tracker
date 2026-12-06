// 開発サーバー専用のUI確認モード。本番ビルドでは常にfalse。
export function isDemoRequest(): boolean {
  return (
    process.env.NODE_ENV !== "production" &&
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("demo") === "1"
  )
}
