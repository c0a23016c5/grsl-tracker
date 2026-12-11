"use client"

import { FormEvent, useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { auth, getOperatorRole, signInOperator, signOutOperator } from "@/lib/firebase"
import { activateNotificationAudio } from "@/lib/notification-audio"

export default function OperatorLoginPage() {
  const router = useRouter()
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState("")
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    void auth.authStateReady().then(() => {
      if (auth.currentUser && !auth.currentUser.isAnonymous) void signOutOperator()
    })
  }, [])

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const audioReady = activateNotificationAudio()
    setSubmitting(true)
    setError("")
    try {
      await signInOperator(username, password)
      const uid = auth.currentUser?.uid
      const role = uid ? await getOperatorRole(uid) : null
      if (!role) {
        await signOutOperator()
        setError(`ログインは成功しましたが、このアカウント(UID: ${uid})がFirestoreの operator-users または vehicle-users に登録されていません。`)
        return
      }
      await audioReady
      router.replace("/operator/live")
    } catch (failure) {
      const code = (failure as { code?: string }).code
      setError(
        code === "permission-denied"
          ? "Firestoreのルールが未公開、または権限がありません。最新のfirestore.rulesを公開してください。"
          : code === "auth/operation-not-allowed"
            ? "FirebaseのAuthenticationでメール/パスワード認証を有効にしてください。"
            : code === "auth/network-request-failed"
              ? "通信に失敗しました。ネットワークを確認してください。"
              : "ログインできませんでした。ユーザー名とパスワードを確認してください。",
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-5 py-10">
      <form onSubmit={handleSubmit} className="w-full max-w-sm border-t-4 border-emerald-600 bg-white p-7 shadow-lg">
        <p className="text-sm font-bold uppercase tracking-wide text-emerald-700">Vehicle access</p>
        <h1 className="mt-2 text-2xl font-bold text-slate-900">車内端末ログイン</h1>
        <label className="mt-7 block text-sm font-semibold text-slate-700">
          ユーザー名
          <input
            type="text"
            autoComplete="username"
            required
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            className="mt-2 w-full rounded border border-slate-300 px-3 py-2.5"
          />
        </label>
        <label className="mt-4 block text-sm font-semibold text-slate-700">
          パスワード
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="mt-2 w-full rounded border border-slate-300 px-3 py-2.5"
          />
        </label>
        {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
        <button type="submit" disabled={submitting} className="mt-6 w-full rounded bg-emerald-700 px-4 py-3 font-bold text-white disabled:opacity-60">
          {submitting ? "確認中…" : "ログイン"}
        </button>
        <a href="/" className="mt-5 block text-center text-sm text-slate-600 underline">利用者画面へ戻る</a>
      </form>
    </main>
  )
}