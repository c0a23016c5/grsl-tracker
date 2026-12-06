"use client"

import { onAuthStateChanged } from "firebase/auth"
import { doc, getDoc } from "firebase/firestore"
import { usePathname, useRouter } from "next/navigation"
import { useEffect, useState } from "react"
import { auth, db } from "@/lib/firebase"
import { isDemoRequest } from "@/lib/demo-mode"

type AccessState = "checking" | "admin" | "vehicle" | "denied"

export default function OperatorLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const pathname = usePathname()
  const router = useRouter()
  const [access, setAccess] = useState<AccessState>("checking")
  const [demo, setDemo] = useState(false)
  const isLoginPage = pathname === "/operator/login"
  const isLivePage = pathname === "/operator/live"

  useEffect(() => setDemo(isDemoRequest()), [])

  useEffect(() => onAuthStateChanged(auth, async (user) => {
    if (!user) {
      setAccess("denied")
      return
    }
    try {
      const operatorDoc = await getDoc(doc(db, "operator-users", user.uid))
      if (auth.currentUser?.uid !== user.uid) return
      if (operatorDoc.exists()) {
        setAccess("admin")
        return
      }
      const vehicleDoc = await getDoc(doc(db, "vehicle-users", user.uid))
      if (auth.currentUser?.uid !== user.uid) return
      setAccess(vehicleDoc.exists() ? "vehicle" : "denied")
    } catch {
      if (auth.currentUser?.uid !== user.uid) return
      setAccess("denied")
    }
  }), [])

  useEffect(() => {
    if (access === "denied" && !isLoginPage && !isDemoRequest()) router.replace("/operator/login")
    if (access === "vehicle" && !isLoginPage && !isLivePage) router.replace("/operator/live")
  }, [access, isLivePage, isLoginPage, router])

  if (demo && isLivePage) return children
  if (isLoginPage) return children
  if (access === "admin" || (access === "vehicle" && isLivePage)) return children

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 p-6 text-slate-700" aria-live="polite">
      アクセス権限を確認しています…
    </main>
  )
}