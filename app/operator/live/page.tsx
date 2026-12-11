"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Bell, LogOut, PanelLeft, VolumeX, X } from "lucide-react"
import { MapWrapper } from "@/components/map-wrapper"
import { ZoomControls } from "@/components/zoom-controls"
import { deleteExpiredRideRequests, getActiveRideRequests, getDisplayRoutes, getVehicleState, publishVehicleState, setRideRequestStatus, signOutOperator } from "@/lib/firebase"
import { isDemoRequest } from "@/lib/demo-mode"
import { activateNotificationAudio, getNotificationAudioContext } from "@/lib/notification-audio"
import type { RideRequest, VehicleState } from "@/lib/types"
import type { Map as LeafletMap } from "leaflet"

type Coordinate = { latitude: number; longitude: number }
const ALERT_RADIUS_METERS = 120

function toRadians(degrees: number) {
  return degrees * Math.PI / 180
}

function distanceInMeters(first: Coordinate, second: Coordinate) {
  const latitudeDelta = toRadians(second.latitude - first.latitude)
  const longitudeDelta = toRadians(second.longitude - first.longitude)
  const a = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(first.latitude)) * Math.cos(toRadians(second.latitude)) * Math.sin(longitudeDelta / 2) ** 2
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

function distanceToSegmentMeters(point: Coordinate, start: Coordinate, end: Coordinate) {
  const latitudeScale = 111320
  const longitudeScale = 111320 * Math.cos(toRadians(point.latitude))
  const local = (coordinate: Coordinate) => ({
    x: (coordinate.longitude - point.longitude) * longitudeScale,
    y: (coordinate.latitude - point.latitude) * latitudeScale,
  })
  const a = local(start)
  const b = local(end)
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lengthSquared = dx * dx + dy * dy
  if (lengthSquared === 0) return Math.hypot(a.x, a.y)
  const projection = Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / lengthSquared))
  return Math.hypot(a.x + projection * dx, a.y + projection * dy)
}

export default function OperatorLivePage() {
  const router = useRouter()
  const watchIdRef = useRef<number | null>(null)
  const lastPublishRef = useRef<{ at: number; point: Coordinate } | null>(null)
  const ownLocationRef = useRef<Coordinate | null>(null)
  const previousVehicleRef = useRef<Coordinate | null>(null)
  const nearbyIdsRef = useRef(new Set<string>())
  const notifiedIdsRef = useRef(new Set<string>())
  const [vehicle, setVehicle] = useState<VehicleState | null>(null)
  const [map, setMap] = useState<LeafletMap | null>(null)
  const [requests, setRequests] = useState<RideRequest[]>([])
  const [demoMode, setDemoMode] = useState(false)
  const [triggeredAlerts, setTriggeredAlerts] = useState<RideRequest[]>([])
  const [confirmedIds, setConfirmedIds] = useState<string[]>([])
  const [popupOpen, setPopupOpen] = useState(false)
  const [consoleOpen, setConsoleOpen] = useState(true)
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false)
  const [routeOverlays, setRouteOverlays] = useState<{ name: string; color: string; points: [number, number][] }[]>([])
  const [boarding, setBoarding] = useState(false)
  const [audioEnabled, setAudioEnabled] = useState(false)
  const [error, setError] = useState("")
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    if (isDemoRequest()) {
      setDemoMode(true)
      const target = { latitude: 35.6428991, longitude: 140.0467733 }
      setRequests([{
        id: "demo-request",
        ...target,
        status: "active",
        ownerUid: "demo",
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      }])
      let step = 0
      const mover = window.setInterval(() => {
        step = Math.min(step + 1, 40)
        setVehicle({ latitude: target.latitude - 0.0036 + step * 0.00008, longitude: target.longitude, heading: 0, speed: 4, updatedAt: new Date().toISOString() })
      }, 500)
      const demoClock = window.setInterval(() => setNow(Date.now()), 1000)
      return () => {
        window.clearInterval(mover)
        window.clearInterval(demoClock)
      }
    }
    const purgeExpiredRequests = () => {
      void deleteExpiredRideRequests().catch(() => setError("期限切れ地点の削除に失敗しました。"))
    }
    const unsubscribeRequests = getActiveRideRequests(setRequests, (failure) => {
      setError(failure.code === "permission-denied" ? "乗車希望の閲覧権限がありません。管理者登録を確認してください。" : "乗車希望を取得できませんでした。")
    })
    const unsubscribeVehicle = getVehicleState(setVehicle, () => setError("車両位置を読み込めませんでした。"))
    const clock = window.setInterval(() => setNow(Date.now()), 5000)
    purgeExpiredRequests()
    const cleanup = window.setInterval(purgeExpiredRequests, 30000)
    return () => {
      unsubscribeRequests()
      unsubscribeVehicle()
      window.clearInterval(clock)
      window.clearInterval(cleanup)
    }
  }, [])

  useEffect(() => {
    void getDisplayRoutes().then(setRouteOverlays).catch(() => setRouteOverlays([]))
  }, [])

  useEffect(() => {
    if (isDemoRequest()) return
    if (!navigator.geolocation) {
      setError("この端末は位置情報に対応していません。")
      return
    }

    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => {
        const point = { latitude: position.coords.latitude, longitude: position.coords.longitude }
        ownLocationRef.current = point
        const previous = lastPublishRef.current
        if (previous && Date.now() - previous.at < 5000) return
        lastPublishRef.current = { at: Date.now(), point }
        const nextVehicle: Omit<VehicleState, "updatedAt"> = {
          ...point,
          ...(Number.isFinite(position.coords.heading) && position.coords.heading !== null ? { heading: position.coords.heading } : {}),
          ...(Number.isFinite(position.coords.speed) && position.coords.speed !== null ? { speed: position.coords.speed } : {}),
          accuracy: position.coords.accuracy,
        }
        void publishVehicleState(nextVehicle).catch(() => setError("車両位置を共有できません。通信と管理者権限を確認してください。"))
        setVehicle({ ...nextVehicle, updatedAt: new Date().toISOString() })
        setError("")
      },
      (failure) => {
        setError(failure.code === 1 ? "位置情報の利用が許可されていません。端末設定で許可してください。" : "車両の現在地を取得できません。")
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
    )

    return () => {
      if (watchIdRef.current !== null) navigator.geolocation.clearWatch(watchIdRef.current)
      watchIdRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!vehicle) {
      previousVehicleRef.current = null
      nearbyIdsRef.current.clear()
      return
    }
    const activeRequests = requests.filter((request) => Date.parse(request.expiresAt) > now)
    const point = { latitude: vehicle.latitude, longitude: vehicle.longitude }
    const previous = previousVehicleRef.current
    const nearby = activeRequests.filter((request) => distanceInMeters(point, request) <= ALERT_RADIUS_METERS)
    const nearbyIds = new Set(nearby.map((request) => request.id))
    const entered = activeRequests.filter((request) => {
      if (notifiedIdsRef.current.has(request.id) || nearbyIdsRef.current.has(request.id)) return false
      const distance = distanceInMeters(point, request)
      return distance <= ALERT_RADIUS_METERS || Boolean(previous && distanceToSegmentMeters(request, previous, point) <= ALERT_RADIUS_METERS)
    })
    if (entered.length) {
      for (const request of entered) notifiedIdsRef.current.add(request.id)
      setTriggeredAlerts((queue) => [...queue, ...entered.filter((request) => !queue.some((item) => item.id === request.id))])
      setPopupOpen(true)
      playArrivalSound(true)
    }
    for (const id of notifiedIdsRef.current) {
      if (!activeRequests.some((request) => request.id === id)) notifiedIdsRef.current.delete(id)
    }
    nearbyIdsRef.current = nearbyIds
    previousVehicleRef.current = point
  }, [vehicle, requests, now])

  function ringAlarm(context: AudioContext) {
    // 高低2音を交互に鳴らす大音量のアラーム音
    const start = context.currentTime
    ;[988, 1319, 988, 1319, 988, 1319].forEach((frequency, index) => {
      const oscillator = context.createOscillator()
      const gain = context.createGain()
      const at = start + index * 0.22
      oscillator.type = "square"
      oscillator.frequency.setValueAtTime(frequency, at)
      gain.gain.setValueAtTime(0.0001, at)
      gain.gain.exponentialRampToValueAtTime(0.5, at + 0.01)
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.2)
      oscillator.connect(gain)
      gain.connect(context.destination)
      oscillator.start(at)
      oscillator.stop(at + 0.21)
    })
  }

  function playArrivalSound(announce = false) {
    navigator.vibrate?.([400, 150, 400, 150, 800])
    const context = getNotificationAudioContext()
    if (!context || context.state !== "running" || !audioEnabled) return
    ringAlarm(context)
    if (announce && "speechSynthesis" in window) {
      window.setTimeout(() => {
        const speech = new SpeechSynthesisUtterance("乗車希望のお客様が近くにいます")
        speech.lang = "ja-JP"
        window.speechSynthesis.cancel()
        window.speechSynthesis.speak(speech)
      }, 1500)
    }
  }

  const centerOnOwnLocation = useCallback(() => {
    if (!map) return
    const own = ownLocationRef.current
    if (own) {
      map.setView([own.latitude, own.longitude], 16)
      return
    }
    navigator.geolocation?.getCurrentPosition(
      (position) => map.setView([position.coords.latitude, position.coords.longitude], 16),
      () => setError("現在地を取得できません。位置情報の許可を確認してください。"),
      { enableHighAccuracy: true, timeout: 10000 },
    )
  }, [map])

  async function handleSignOut() {
    await signOutOperator()
    router.replace("/operator/login")
  }

  const visibleRequests = requests.filter((request) => Date.parse(request.expiresAt) > now)
  const activeAlerts = triggeredAlerts.filter((alert) => visibleRequests.some((request) => request.id === alert.id))
  const unconfirmedCount = activeAlerts.filter((alert) => !confirmedIds.includes(alert.id)).length
  const stale = vehicle ? now - Date.parse(vehicle.updatedAt) > 30000 : true
  const mapLocations = vehicle && !stale ? [{ ...vehicle, timestamp: vehicle.updatedAt }] : []

  function confirmAlerts(ids: string[]) {
    setConfirmedIds((current) => [...new Set([...current, ...ids])])
    window.speechSynthesis?.cancel()
  }

  const requestsByDistance = vehicle && !stale
    ? visibleRequests.map((request) => ({ request, distance: Math.round(distanceInMeters(vehicle, request)) })).sort((a, b) => a.distance - b.distance)
    : []
  const nearest = requestsByDistance[0]
  const nearCount = requestsByDistance.filter(({ distance }) => distance <= ALERT_RADIUS_METERS).length

  async function markBoarded(request: RideRequest, distance: number | null) {
    const label = distance === null ? "" : `（約${distance}m）`
    if (boarding || !window.confirm(`この乗車希望${label}を乗車済みにしますか？`)) return
    setBoarding(true)
    try {
      if (demoMode) setRequests((current) => current.filter((item) => item.id !== request.id))
      else await setRideRequestStatus(request.id, "completed")
      confirmAlerts([request.id])
    } catch {
      setError("乗車済みにできませんでした。通信状況と権限を確認してください。")
    } finally {
      setBoarding(false)
    }
  }

  useEffect(() => {
    const context = getNotificationAudioContext()
    const syncAudioState = () => setAudioEnabled(context?.state === "running")
    syncAudioState()
    context?.addEventListener("statechange", syncAudioState)
    return () => context?.removeEventListener("statechange", syncAudioState)
  }, [])

  useEffect(() => {
    if (unconfirmedCount === 0 || !audioEnabled) return
    const timer = window.setInterval(playArrivalSound, 4000)
    return () => window.clearInterval(timer)
  }, [unconfirmedCount > 0, audioEnabled])

  return (
    <main className="relative h-screen w-screen overflow-hidden bg-slate-100">
      <div className="absolute inset-0">
        <MapWrapper
          onMapReady={setMap}
          locations={mapLocations}
          userLocation={vehicle && !stale ? { lat: vehicle.latitude, lng: vehicle.longitude } : null}
          rideRequests={visibleRequests}
          routeOverlays={routeOverlays}
        />
      </div>
      <div className="fixed right-4 top-4 z-[1000] flex flex-col gap-3">
        <button
          type="button"
          onClick={() => setConsoleOpen((open) => !open)}
          aria-label={consoleOpen ? "運行パネルを閉じる" : "運行パネルを開く"}
          aria-expanded={consoleOpen}
          className="relative flex h-12 w-12 items-center justify-center rounded-full bg-white/95 text-slate-700 shadow-lg"
        >
          <PanelLeft size={24} />
          {!consoleOpen && error && <span className="absolute -right-1 -top-1 h-3 w-3 rounded-full bg-red-600" />}
        </button>
        <ZoomControls map={map} onUserLocation={centerOnOwnLocation} />
        <button
          type="button"
          onClick={() => setPopupOpen(true)}
          aria-label="乗車希望の通知を確認"
          className="relative flex h-12 w-12 items-center justify-center rounded-full text-white shadow-lg"
          style={{ background: "linear-gradient(135deg, #00C950 0%, #00D492 100%)" }}
        >
          <Bell size={24} />
          {unconfirmedCount > 0 && (
            <span className="absolute -right-1 -top-1 flex h-6 min-w-[1.5rem] items-center justify-center rounded-full bg-red-600 px-1 text-xs font-bold text-white">{unconfirmedCount}</span>
          )}
        </button>
      </div>
      <section className={`absolute left-4 top-4 z-[1000] w-[min(calc(100vw-96px),360px)] border-l-4 border-emerald-600 bg-white/95 p-4 shadow-xl backdrop-blur ${consoleOpen ? "" : "hidden"}`}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-emerald-700">Vehicle console</p>
            <h1 className="mt-1 text-xl font-bold text-slate-900">車内運行画面</h1>
            {demoMode && <p className="mt-1 text-xs font-bold text-orange-600">デモ表示（開発用・Firebase未接続）</p>}
          </div>
          <button type="button" title="ログアウト" aria-label="ログアウト" onClick={() => setLogoutConfirmOpen(true)} className="rounded border border-slate-300 p-2 text-slate-600 hover:bg-slate-100">
            <LogOut size={18} />
          </button>
        </div>
        <div className="mt-4 flex items-center gap-2 text-sm font-semibold">
          <span className={`h-2.5 w-2.5 rounded-full ${vehicle && !stale ? "bg-emerald-500" : "bg-slate-400"}`} />
          <span>{!vehicle ? "現在地を取得しています…" : stale ? "位置情報が停止中" : "現在地を共有中"}</span>
        </div>
        {vehicle && <p className="mt-1 text-xs text-slate-500">最終更新 {new Date(vehicle.updatedAt).toLocaleTimeString("ja-JP")}{stale ? "・30秒以上更新なし" : ""}</p>}
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600">
          {routeOverlays.map((route) => (
            <span key={route.name} className="inline-flex items-center gap-1"><span className="h-[3px] w-4" style={{ backgroundColor: route.color }} />{route.name}</span>
          ))}
        </div>
        <button
          type="button"
          onClick={() => nearest && void markBoarded(nearest.request, nearest.distance)}
          disabled={!nearest || boarding}
          className="mt-4 w-full rounded bg-emerald-700 px-4 py-3 font-bold text-white disabled:opacity-40"
        >
          {nearest ? `乗車済み（最寄り 約${nearest.distance}m）` : "乗車済み"}
        </button>
        <div className="mt-4 border-t border-slate-200 pt-3">
          <p className="text-sm text-slate-500">乗車待ちのお客様</p>
          <p className="text-3xl font-bold text-slate-900">{visibleRequests.length}<span className="ml-1 text-base font-medium">人</span></p>
          <p className="text-sm font-semibold text-orange-700">うち120m以内 {nearCount}人</p>
        </div>
        {!audioEnabled && (
          <button type="button" onClick={() => void activateNotificationAudio().then(setAudioEnabled)} className="mt-3 flex w-full items-center justify-center gap-2 rounded border border-amber-400 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900">
            <VolumeX size={16} />音が出ない場合はタップして有効化
          </button>
        )}
        {error && <p role="alert" className="mt-3 rounded bg-red-50 p-2 text-sm text-red-800">{error}</p>}
      </section>
      <div className="fixed bottom-4 left-1/2 z-[1000] -translate-x-1/2">
        <div className={`whitespace-nowrap rounded-full px-5 py-3 text-base font-bold shadow-lg ${nearest && nearest.distance <= ALERT_RADIUS_METERS ? "bg-red-600 text-white" : "bg-white/95 text-slate-800"}`}>
          {!vehicle || stale ? "現在地を取得しています…" : nearest ? `最寄りの乗車待ち 約${nearest.distance}m${nearest.distance <= ALERT_RADIUS_METERS ? "（接近中）" : ""}` : "乗車待ちはいません"}
        </div>
      </div>
      {logoutConfirmOpen && (
        <div className="fixed inset-0 z-[3500] flex items-center justify-center bg-slate-950/50 p-5" onClick={() => setLogoutConfirmOpen(false)}>
          <section role="alertdialog" aria-modal="true" aria-labelledby="logout-title" className="w-full max-w-sm bg-white p-6 text-center shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <h2 id="logout-title" className="text-xl font-bold text-slate-900">ログアウトしますか？</h2>
            <p className="mt-2 text-sm text-slate-600">ログアウトすると、この端末の位置共有と乗車希望の通知が停止します。</p>
            <div className="mt-6 flex gap-3">
              <button type="button" autoFocus onClick={() => setLogoutConfirmOpen(false)} className="flex-1 rounded border border-slate-300 px-4 py-3 font-bold text-slate-700 hover:bg-slate-50">いいえ</button>
              <button type="button" onClick={() => void handleSignOut()} className="flex-1 rounded bg-slate-900 px-4 py-3 font-bold text-white">はい</button>
            </div>
          </section>
        </div>
      )}
      {popupOpen && (
        <div className="fixed inset-0 z-[3000] flex items-center justify-center bg-slate-950/50 p-5" onClick={() => setPopupOpen(false)}>
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="ride-alert-title"
            className={`relative w-full max-w-md border-t-8 bg-white p-6 shadow-2xl ${unconfirmedCount > 0 ? "border-red-600" : "border-emerald-600"}`}
            onClick={(event) => event.stopPropagation()}
          >
            <button type="button" aria-label="閉じる" onClick={() => setPopupOpen(false)} className="absolute right-3 top-3 rounded p-1 text-slate-500 hover:bg-slate-100">
              <X size={22} />
            </button>
            <h2 id="ride-alert-title" className="pr-8 text-2xl font-extrabold text-slate-900">{unconfirmedCount > 0 ? "お客様が近くにいます" : "乗車希望の通知"}</h2>
            {activeAlerts.length === 0 ? (
              <p className="mt-4 text-slate-600">確認が必要な通知はありません。</p>
            ) : (
              <ul className="mt-4 space-y-3">
                {activeAlerts.map((alert) => {
                  const confirmed = confirmedIds.includes(alert.id)
                  const distance = vehicle ? Math.round(distanceInMeters(vehicle, alert)) : null
                  return (
                    <li key={alert.id} className="flex items-center justify-between gap-3 border border-slate-200 p-3">
                      <div>
                        <p className="text-lg font-bold text-slate-900">{distance === null ? "距離を測定中" : `約${distance}m`}</p>
                        <p className="text-xs text-slate-500">地図の赤い「乗」マーク・{new Date(alert.createdAt).toLocaleTimeString("ja-JP")}に送信</p>
                      </div>
                      <div className="flex flex-col items-stretch gap-2">
                        {confirmed ? (
                          <span className="text-center text-sm font-semibold text-emerald-700">確認済み</span>
                        ) : (
                          <button type="button" onClick={() => confirmAlerts([alert.id])} className="rounded bg-slate-900 px-4 py-2 font-bold text-white">確認済み</button>
                        )}
                        <button type="button" onClick={() => void markBoarded(alert, distance)} disabled={boarding} className="rounded border border-emerald-700 px-4 py-2 font-bold text-emerald-700 disabled:opacity-40">乗車済み</button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
            {unconfirmedCount > 1 && (
              <button type="button" onClick={() => confirmAlerts(activeAlerts.map((alert) => alert.id))} className="mt-4 w-full rounded border border-slate-300 px-4 py-2 font-semibold text-slate-700 hover:bg-slate-50">すべて確認済みにする</button>
            )}
            {unconfirmedCount > 0 && <p className="mt-3 text-xs text-slate-500">×で閉じても、確認済みにするまでアラーム音は続きます。右上の緑のボタンからいつでも再確認できます。</p>}
          </section>
        </div>
      )}
    </main>
  )
}