"use client"

import { useEffect, useState, useCallback } from "react"
import { MapWrapper } from "@/components/map-wrapper"
import { ZoomControls } from "@/components/zoom-controls"
import { PassengerCount } from "@/components/passenger-count"
import { RouteInfo } from "@/components/route-info"
import { cancelRideRequest, createRideRequest, getDisplayRoute, getMapPins, getRealtimeLocations, getCurrentScheduleStatus, getDateCollections, getVehicleState, watchRideRequest } from "@/lib/firebase"
import type { LocationData, MapPin, DaySchedule, RideRequest, VehicleState } from "@/lib/types"
import type { Map as LeafletMap } from "leaflet"

export default function Home() {
  const [locations, setLocations] = useState<LocationData[]>([])
  const [map, setMap] = useState<LeafletMap | null>(null)
  const [collectionName, setCollectionName] = useState<string>("")
  const [userLocation, setUserLocation] = useState<{ lat: number; lng: number } | null>(null)
  const [vehicleState, setVehicleState] = useState<VehicleState | null>(null)
  const [now, setNow] = useState(Date.now())
  const [pins, setPins] = useState<MapPin[]>([])
  const [myRideRequest, setMyRideRequest] = useState<RideRequest | null>(null)
  const rideRequestActive = myRideRequest !== null && Date.parse(myRideRequest.expiresAt) > now
  const remainingMinutes = myRideRequest ? Math.max(1, Math.ceil((Date.parse(myRideRequest.expiresAt) - now) / 60000)) : 0
  const [rideNotice, setRideNotice] = useState("")
  const [cancelling, setCancelling] = useState(false)
  const [locationError, setLocationError] = useState("")
  const [plannedRoute, setPlannedRoute] = useState<[number, number][]>([])
  const [currentSchedule, setCurrentSchedule] = useState<DaySchedule | null>(null)
  const [isOperating, setIsOperating] = useState<boolean>(false)
  const [nextOperation, setNextOperation] = useState<{
    date: string
    dayOfWeek: string
    startTime: string
    endTime: string
    startLocation: string
    routeType: "循環ルート" | "フリー運行"
  } | null>(null)

  useEffect(() => {
    const stored = window.localStorage.getItem("myRideRequest")
    if (!stored) return
    try {
      const request = JSON.parse(stored) as RideRequest
      if (Date.parse(request.expiresAt) > Date.now()) setMyRideRequest(request)
      else window.localStorage.removeItem("myRideRequest")
    } catch {
      window.localStorage.removeItem("myRideRequest")
    }
  }, [])

  useEffect(() => {
    if (!myRideRequest) return
    return watchRideRequest(myRideRequest.id, (status) => {
      if (status === "active") return
      window.localStorage.removeItem("myRideRequest")
      setMyRideRequest(null)
      if (status === "completed") setRideNotice("乗車を確認しました。ご利用ありがとうございます。")
    })
  }, [myRideRequest?.id])

  useEffect(() => {
    const unsubscribePins = getMapPins(setPins)
    const unsubscribeVehicle = getVehicleState(setVehicleState, () => {
      setLocationError("車両の現在地を読み込めません。FirebaseのFirestoreルールを確認してください。")
    })
    const clock = window.setInterval(() => setNow(Date.now()), 5000)
    return () => {
      unsubscribePins()
      unsubscribeVehicle()
      window.clearInterval(clock)
    }
  }, [])

  // 今日の日付から最新のコレクション名を自動選択
  useEffect(() => {
    const selectLatestCollection = async () => {
      const today = new Date()
      const year = today.getFullYear()
      const month = String(today.getMonth() + 1).padStart(2, "0")
      const day = String(today.getDate()).padStart(2, "0")
      const todayDatePrefix = `${year}${month}${day}`
      
      try {
        // 利用可能なコレクションのリストを取得
        const availableCollections = await getDateCollections()
        
        // 今日の日付で始まるコレクションをフィルタリング
        const todayCollections = availableCollections.filter((name) => name.startsWith(todayDatePrefix))
        
        if (todayCollections.length > 0) {
          // 最新のコレクションを選択
          // コレクション名が "YYYYMMDD" または "YYYYMMDD_N" の形式の場合、
          // "_" の後の数字が大きいものを最新とする
          const sortedCollections = [...todayCollections].sort((a, b) => {
            // "_" で分割して比較
            const partsA = a.split("_")
            const partsB = b.split("_")
            
            // 数字部分を取得（存在しない場合は0とする）
            const numA = partsA.length > 1 ? parseInt(partsA[1], 10) || 0 : 0
            const numB = partsB.length > 1 ? parseInt(partsB[1], 10) || 0 : 0
            
            // 数字が大きいものを最新とする
            return numB - numA
          })
          
          const latestCollection = sortedCollections[0]
          setCollectionName(latestCollection)
        } else {
          // Rulesで登録済み運行IDだけが読めるため、未登録コレクションは購読しない。
          setCollectionName("")
          setLocations([])
        }
      } catch (error) {
        console.error("[Firebase] 運行ID一覧の取得に失敗しました:", error)
        setCollectionName("")
        setLocations([])
      }
    }
    
    selectLatestCollection()
  }, [])

  // Firestoreからリアルタイムでデータを取得
  useEffect(() => {
    if (!collectionName) return

    const unsubscribe = getRealtimeLocations(collectionName, (newLocations) => {
      setLocations(newLocations)
      setLocationError("")
    }, (error) => {
      setLocations([])
      setLocationError(error.code === "permission-denied" ? "位置情報の閲覧権限がありません。date-index/dates に今日の運行IDが登録されているか確認してください。" : "Firestoreから位置情報を取得できませんでした。")
    })

    return () => {
      unsubscribe()
    }
  }, [collectionName])

  useEffect(() => {
    let startTimer: NodeJS.Timeout | null = null
    let endTimer: NodeJS.Timeout | null = null
    let scheduleCheckInterval: NodeJS.Timeout | null = null

    // 運行開始・終了時刻を計算してタイマーを設定する関数
    const setupTimers = async () => {
      const status = await getCurrentScheduleStatus()
      if (!status) return

      // 既存のタイマーをクリア
      if (startTimer) clearTimeout(startTimer)
      if (endTimer) clearTimeout(endTimer)

      setIsOperating(status.isOperating)
      setCurrentSchedule(status.schedule)
      setNextOperation(status.nextOperation || null)

      const now = new Date()
      const currentTime = now.getTime()

      if (status.isOperating && status.schedule) {
        // 現在運行中の場合：運行終了時刻にタイマーを設定
        const [endHour, endMinute] = status.schedule.endTime.split(":").map(Number)
        const endDate = new Date(now)
        endDate.setHours(endHour, endMinute, 0, 0)

        // 終了時刻が今日の場合はそのまま、過去の場合は明日に設定
        if (endDate.getTime() <= currentTime) {
          endDate.setDate(endDate.getDate() + 1)
        }

          const timeUntilEnd = endDate.getTime() - currentTime
          if (timeUntilEnd > 0) {
            endTimer = setTimeout(async () => {
              setIsOperating(false)
              // 終了後に次の運行を取得
              await setupTimers()
            }, timeUntilEnd)
          }
      } else if (status.nextOperation) {
        // 現在運行時間外の場合：次の運行開始時刻にタイマーを設定
        // nextOperation.dateは "12/2(火)" のような形式なので、日付部分を抽出
        const dateMatch = status.nextOperation.date.match(/^(\d+)\/(\d+)/)
        if (dateMatch) {
          const [, monthStr, dayStr] = dateMatch
          const month = parseInt(monthStr, 10)
          const day = parseInt(dayStr, 10)
          const [startHour, startMinute] = status.nextOperation.startTime.split(":").map(Number)

          // 現在の年を基準に日付を作成
          let startDate = new Date(now.getFullYear(), month - 1, day, startHour, startMinute, 0, 0)

          // 開始時刻が過去の場合は、次の年を試す
          if (startDate.getTime() <= currentTime) {
            startDate = new Date(now.getFullYear() + 1, month - 1, day, startHour, startMinute, 0, 0)
          }

          // それでも過去の場合は、今月の該当日を探す（月をまたぐ場合）
          if (startDate.getTime() <= currentTime) {
            const currentMonth = now.getMonth()
            const currentYear = now.getFullYear()
            // 今月の該当日を試す
            startDate = new Date(currentYear, currentMonth, day, startHour, startMinute, 0, 0)
            // それでも過去の場合は来月
            if (startDate.getTime() <= currentTime) {
              startDate = new Date(currentYear, currentMonth + 1, day, startHour, startMinute, 0, 0)
            }
          }

          const timeUntilStart = startDate.getTime() - currentTime
          if (timeUntilStart > 0 && timeUntilStart < 30 * 24 * 60 * 60 * 1000) {
            // 30日以内の場合のみタイマーを設定
            startTimer = setTimeout(async () => {
              // 開始時にスケジュールを再読み込み
              await setupTimers()
            }, timeUntilStart)
          }
        }
      }
    }

    // 初回読み込み
    setupTimers()

    // スケジュール変更対応のため、1時間ごとに再チェック
    // （スケジュール変更はめったにないため、1時間ごとで十分）
    scheduleCheckInterval = setInterval(setupTimers, 60 * 60 * 1000) // 1時間

    return () => {
      if (startTimer) clearTimeout(startTimer)
      if (endTimer) clearTimeout(endTimer)
      if (scheduleCheckInterval) clearInterval(scheduleCheckInterval)
    }
  }, [])

  useEffect(() => {
    void getDisplayRoute().then(setPlannedRoute).catch(() => setPlannedRoute([]))
  }, [])

  // ユーザーの現在位置を中心に
  const handleUserLocation = useCallback(() => {
    if (!map) return

    if (userLocation) {
      map.setView([userLocation.lat, userLocation.lng], 16)
    } else {
      if ("geolocation" in navigator) {
        navigator.geolocation.getCurrentPosition(
          (position) => {
            const newLocation = {
              lat: position.coords.latitude,
              lng: position.coords.longitude,
            }
            setUserLocation(newLocation)
            setLocationError("")
            map.setView([newLocation.lat, newLocation.lng], 16)
          },
          (error) => {
            console.error("[v0] Geolocation error:", error.code, error.message)
            if (error.code === 1) {
              console.error("[v0] Location permission denied by user")
            } else if (error.code === 2) {
              console.error("[v0] Location unavailable")
            } else if (error.code === 3) {
              console.error("[v0] Location request timeout")
            }
            const message = error.code === 1
              ? "ブラウザの位置情報利用が許可されていません。サイト設定で位置情報を許可してください。"
              : error.code === 2
                ? "現在地を取得できません。端末の位置情報とWi-Fiを確認してください。"
                : "現在地の取得がタイムアウトしました。もう一度お試しください。"
            setLocationError(message)
            alert(message)
          },
        )
      } else {
        const message = "このブラウザは位置情報に対応していません。"
        setLocationError(message)
        alert(message)
      }
    }
  }, [map, userLocation])

  const handleRideRequest = useCallback(async () => {
    if (rideRequestActive) return
    let location = userLocation
    if (!location) {
      try {
        const position = await new Promise<GeolocationPosition>((resolve, reject) => {
          navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 })
        })
        location = { lat: position.coords.latitude, lng: position.coords.longitude }
        setUserLocation(location)
      } catch {
        setLocationError("乗車希望には現在地の許可が必要です。")
        return
      }
    }
    try {
      const request = await createRideRequest(location.lat, location.lng)
      setMyRideRequest(request)
      setRideNotice("")
      window.localStorage.setItem("myRideRequest", JSON.stringify(request))
      setLocationError("")
    } catch (error) {
      const code = (error as { code?: string }).code
      const message = code === "auth/operation-not-allowed"
        ? "Firebase Authenticationで匿名認証を有効にしてください。"
        : code === "permission-denied"
          ? "乗車希望の保存権限がありません。Firestoreのセキュリティルールを設定してください。"
          : code?.startsWith("auth/")
            ? "Firebase Authenticationの設定を確認してください。"
            : "乗車希望を送信できませんでした。通信状況とFirebaseの設定を確認して再度お試しください。"
      setLocationError(message)
    }
  }, [rideRequestActive, userLocation])

  const handleCancelRideRequest = useCallback(async () => {
    if (!myRideRequest || cancelling) return
    setCancelling(true)
    try {
      await cancelRideRequest(myRideRequest.id)
      window.localStorage.removeItem("myRideRequest")
      setMyRideRequest(null)
      setRideNotice("乗車希望を取り消しました。")
    } catch {
      setLocationError("取り消せませんでした。通信状況を確認して再度お試しください。")
    } finally {
      setCancelling(false)
    }
  }, [myRideRequest, cancelling])

  const currentVehicleLocations = vehicleState
    ? now - Date.parse(vehicleState.updatedAt) <= 30000 ? [{ ...vehicleState, timestamp: vehicleState.updatedAt }] : []
    : isOperating ? locations : []

  return (
    <main className="w-full h-screen relative overflow-hidden">
      <div className="absolute inset-0" style={{ zIndex: 1 }}>
        <MapWrapper
          locations={currentVehicleLocations}
          onMapReady={setMap}
          userLocation={userLocation}
          plannedRoute={plannedRoute} // Simplified - route already controlled by useEffect
          pins={pins}
          rideRequests={rideRequestActive && myRideRequest ? [myRideRequest] : []}
        />
      </div>

      {locationError && (
        <div style={{ position: "fixed", top: 16, left: "50%", transform: "translateX(-50%)", zIndex: 10001, maxWidth: "min(90vw, 640px)", padding: "10px 14px", borderRadius: 8, background: "#fff7ed", border: "1px solid #fb923c", color: "#9a3412", fontSize: 13, boxShadow: "0 2px 8px rgba(0,0,0,.16)" }}>
          {locationError}
        </div>
      )}

      {!isOperating && nextOperation && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            backgroundColor: "rgba(255, 255, 255, 0.85)",
            zIndex: 2,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
          }}
        >
          <div
            style={{
              textAlign: "center",
              padding: "32px",
              color: "#000",
              // PC と同じサンセリフ系フォントスタックを明示的に指定
              fontFamily:
                '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
            }}
          >
            <div style={{ fontSize: "25px", fontWeight: "500", lineHeight: "1.6" }}>次回の運行は</div>
            <div style={{ fontSize: "29px", fontWeight: "700", marginTop: "8px", lineHeight: "1.4" }}>
              {nextOperation.date}({nextOperation.dayOfWeek}){nextOperation.startTime}~{nextOperation.endTime}
            </div>
            <div style={{ fontSize: "23px", fontWeight: "600", marginTop: "8px", color: "#1f2937" }}>
              {nextOperation.routeType}
            </div>
            <div style={{ fontSize: "23px", marginTop: "16px", color: "#000" }}>
              スタート地点は{nextOperation.startLocation}です
            </div>
          </div>
        </div>
      )}

      <div
        style={{
          position: "fixed",
          top: 16,
          left: 16,
          zIndex: 9999,
          width: 250,
          pointerEvents: "auto",
        }}
      >
        <div style={{ background: "white", borderRadius: 10, padding: 12, boxShadow: "0 2px 10px rgba(0,0,0,.2)" }}>
          <strong>乗車希望</strong>
          <div style={{ marginTop: 8, fontSize: 13 }}>ボタンを押すと現在地を車内端末へ共有します。</div>
          <div style={{ marginTop: 6, fontSize: 12, lineHeight: 1.5, color: "#64748b" }}>送信した地点は車内端末だけに共有され、15分後に自動で削除されます。</div>
          {rideRequestActive && myRideRequest ? (
            <>
              <div style={{ marginTop: 12, padding: "10px 12px", borderRadius: 8, background: "#fff7ed", border: "1px solid #fdba74", color: "#9a3412", fontWeight: 700, textAlign: "center" }}>
                乗車希望中（あと約{remainingMinutes}分）
              </div>
              <button
                type="button"
                onClick={() => void handleCancelRideRequest()}
                disabled={cancelling}
                style={{ width: "100%", marginTop: 8, padding: "10px 12px", border: "1px solid #cbd5e1", borderRadius: 8, background: "white", color: "#334155", fontWeight: 700, cursor: cancelling ? "default" : "pointer" }}
              >
                {cancelling ? "取り消し中…" : "取り消す"}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void handleRideRequest()}
              style={{ width: "100%", marginTop: 12, padding: "10px 12px", border: 0, borderRadius: 8, background: "#f97316", color: "white", fontWeight: 700, cursor: "pointer" }}
            >
              乗りたいボタン
            </button>
          )}
          {rideNotice && !rideRequestActive && (
            <div style={{ marginTop: 8, fontSize: 13, color: "#166534", fontWeight: 600 }}>{rideNotice}</div>
          )}
          <a href="/operator/login" style={{ display: "block", marginTop: 12, textAlign: "right", color: "#475569", fontSize: 12, textDecoration: "underline" }}>
            車内端末ログイン
          </a>
        </div>
      </div>

      {isOperating && (
        <div
          style={{
            position: "fixed",
            top: "16px",
            left: "16px",
            zIndex: 9999,
            pointerEvents: "auto",
          }}
        >
          <PassengerCount />
        </div>
      )}

      <div
        style={{
          position: "fixed",
          top: "16px",
          right: "16px",
          zIndex: 9999,
          pointerEvents: "auto",
        }}
      >
        <ZoomControls map={map} onUserLocation={handleUserLocation} />
      </div>

      {isOperating && (
        <div
          style={{
            position: "fixed",
            bottom: 0,
            left: 0,
            right: 0,
            zIndex: 9999,
            pointerEvents: "auto",
          }}
        >
          <RouteInfo schedule={currentSchedule} isOperating={isOperating} />
        </div>
      )}
    </main>
  )
}
