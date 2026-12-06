"use client"

import { doc, onSnapshot, Timestamp } from "firebase/firestore"
import { useCallback, useEffect, useRef, useState } from "react"
import type { Map as LeafletMap } from "leaflet"
import { MapWrapper } from "@/components/map-wrapper"
import { addMapPin, db, deleteMapPin, getActiveRideRequests, getMapPins, updateMapPin } from "@/lib/firebase"
import type { LocationData, MapPin, RideRequest } from "@/lib/types"

type Coordinate = { latitude: number; longitude: number }

function toRadians(value: number) {
  return (value * Math.PI) / 180
}

function distanceInMeters(first: Coordinate, second: Coordinate) {
  const earthRadius = 6371000
  const latitudeDelta = toRadians(second.latitude - first.latitude)
  const longitudeDelta = toRadians(second.longitude - first.longitude)
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(first.latitude)) *
      Math.cos(toRadians(second.latitude)) *
      Math.sin(longitudeDelta / 2) ** 2
  return earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

function distanceToMovementSegmentMeters(point: Coordinate, start: Coordinate, end: Coordinate) {
  const latitudeScale = 111320
  const longitudeScale = 111320 * Math.cos(toRadians(point.latitude))
  const toLocal = (coordinate: Coordinate) => ({
    x: (coordinate.longitude - point.longitude) * longitudeScale,
    y: (coordinate.latitude - point.latitude) * latitudeScale,
  })
  const localStart = toLocal(start)
  const localEnd = toLocal(end)
  const segmentX = localEnd.x - localStart.x
  const segmentY = localEnd.y - localStart.y
  const segmentLengthSquared = segmentX ** 2 + segmentY ** 2
  if (segmentLengthSquared === 0) return Math.hypot(localStart.x, localStart.y)
  const projection = Math.max(
    0,
    Math.min(1, -(localStart.x * segmentX + localStart.y * segmentY) / segmentLengthSquared),
  )
  return Math.hypot(localStart.x + projection * segmentX, localStart.y + projection * segmentY)
}

export default function SimulationViewerPage() {
  const [locations, setLocations] = useState<LocationData[]>([])
  const [map, setMap] = useState<LeafletMap | null>(null)
  const [status, setStatus] = useState("未開始")
  const [source, setSource] = useState("")
  const [lastUpdate, setLastUpdate] = useState(0)
  const [now, setNow] = useState(Date.now())
  const [error, setError] = useState("")
  const [pins, setPins] = useState<MapPin[]>([])
  const [rideRequests, setRideRequests] = useState<RideRequest[]>([])
  const [nearbyRideRequest, setNearbyRideRequest] = useState<RideRequest | null>(null)
  const [pinRadius, setPinRadius] = useState(100)
  const [nearbyPins, setNearbyPins] = useState<{ pin: MapPin; distance: number }[]>([])
  const [isNearbyListOpen, setIsNearbyListOpen] = useState(false)
  const [selectedPin, setSelectedPin] = useState<MapPin | null>(null)
  const [nearbyPin, setNearbyPin] = useState<MapPin | null>(null)
  const [newPinLocation, setNewPinLocation] = useState<{ lat: number; lng: number } | null>(null)
  const [editingPin, setEditingPin] = useState<MapPin | null>(null)
  const [pinBuildingName, setPinBuildingName] = useState("")
  const [pinDescription, setPinDescription] = useState("")
  const [isSavingPin, setIsSavingPin] = useState(false)
  const [audioEnabled, setAudioEnabled] = useState(false)
  const audioContextRef = useRef<AudioContext | null>(null)
  const previousNearbyPinIdsRef = useRef<Set<string> | null>(null)
  const previousLocationRef = useRef<Coordinate | null>(null)
  const previousNearbyRideRequestIdsRef = useRef<Set<string>>(new Set())
  const centeredRef = useRef(false)
  const sourceRef = useRef("")

  useEffect(() => getMapPins(setPins, (pinError) => {
    setError(`地図ピンの取得に失敗しました：${pinError.code || pinError.message || "権限エラー"}`)
  }), [])
  useEffect(() => getActiveRideRequests(setRideRequests), [])

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 5000)
    return () => clearInterval(interval)
  }, [])

  useEffect(() => {
    // 既存の地図が初期化された後に監視を開始する。
    if (!map) return
    return onSnapshot(doc(db, "simulation", "current"), (snapshot) => {
      if (!snapshot.exists()) {
        setStatus("データ未作成")
        setLocations([])
        return
      }
      const data = snapshot.data()
      const state = typeof data.status === "string" ? data.status : "不明"
      setStatus(state)
      setSource(typeof data.sourceCollection === "string" ? data.sourceCollection : "")
      setError("")
      const updated = data.updatedAt instanceof Timestamp
        ? data.updatedAt.toMillis()
        : Date.parse(String(data.timestamp ?? ""))
      setLastUpdate(Number.isFinite(updated) ? updated : 0)

      if (state === "stopped") {
        setLocations([])
        setNearbyPin(null)
        previousNearbyPinIdsRef.current = new Set()
        previousLocationRef.current = null
        sourceRef.current = ""
        centeredRef.current = false
        return
      }
      if (!Number.isFinite(data.latitude) || !Number.isFinite(data.longitude)) return
      const newSource = String(data.sourceCollection ?? "")
      if (sourceRef.current !== newSource) {
        sourceRef.current = newSource
        centeredRef.current = false
        previousNearbyPinIdsRef.current = new Set()
        previousLocationRef.current = null
      }
      const point: LocationData = {
        id: `${newSource}:${data.pointIndex ?? "?"}`,
        latitude: data.latitude,
        longitude: data.longitude,
        timestamp: typeof data.timestamp === "string" ? data.timestamp : new Date(),
        ...(typeof data.speed === "number" ? { speed: data.speed } : {}),
        ...(typeof data.heading === "number" ? { heading: data.heading } : {}),
        ...(typeof data.accuracy === "number" ? { accuracy: data.accuracy } : {}),
      }
      setLocations((old) => {
        if (!old.length || !old[0].id?.startsWith(`${newSource}:`)) return [point]
        if (old[old.length - 1].id === point.id) return old
        return [...old.slice(-5), point]
      })
    }, (e) => setError(`GPS受信に失敗しました：${e.message}`))
  }, [map])

  useEffect(() => {
    const currentLocation = locations[locations.length - 1]
    if (!currentLocation || status === "stopped") {
      setNearbyPins([])
      return
    }

    const previousLocation = previousLocationRef.current
    const nearbyPins = pins
      .map((pin) => {
        const distance = distanceInMeters(currentLocation, pin)
        return { pin, distance }
      })
      .filter(({ distance }) => distance <= pinRadius)
      .sort((a, b) => a.distance - b.distance)
    setNearbyPins(nearbyPins)

    const nearbyPinIds = new Set(nearbyPins.map(({ pin }) => pin.id))
    const previousIds = previousNearbyPinIdsRef.current ?? new Set<string>()
    const newlyEnteredPin = nearbyPins.find(({ pin }) => !previousIds.has(pin.id))?.pin
    const crossedPin = previousLocation
      ? pins.find((pin) => {
          if (previousIds.has(pin.id)) return false
          return distanceToMovementSegmentMeters(pin, previousLocation, currentLocation) <= pinRadius
        })
      : undefined

    if (newlyEnteredPin || crossedPin) {
      setNearbyPin(newlyEnteredPin || crossedPin || null)
      playArrivalSound()
    }
    previousNearbyPinIdsRef.current = nearbyPinIds
    previousLocationRef.current = currentLocation
  }, [locations, pinRadius, pins, status])

  useEffect(() => {
    const currentLocation = locations[locations.length - 1]
    if (!currentLocation || status === "stopped") {
      setNearbyRideRequest(null)
      previousNearbyRideRequestIdsRef.current = new Set()
      return
    }

    const nearbyRequests = rideRequests.filter((request) => distanceInMeters(currentLocation, request) <= 120)
    const nearbyIds = new Set(nearbyRequests.map((request) => request.id))
    const newlyArrived = nearbyRequests.find((request) => !previousNearbyRideRequestIdsRef.current.has(request.id))
    if (newlyArrived) {
      setNearbyRideRequest(newlyArrived)
      playArrivalSound()
    }
    previousNearbyRideRequestIdsRef.current = nearbyIds
  }, [locations, rideRequests, status])

  function playArrivalSound() {
    const audioContext = audioContextRef.current
    if (!audioContext || !audioEnabled) return
    const oscillator = audioContext.createOscillator()
    const gain = audioContext.createGain()
    oscillator.type = "sine"
    oscillator.frequency.setValueAtTime(880, audioContext.currentTime)
    oscillator.frequency.exponentialRampToValueAtTime(660, audioContext.currentTime + 0.16)
    gain.gain.setValueAtTime(0.0001, audioContext.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.18, audioContext.currentTime + 0.01)
    gain.gain.exponentialRampToValueAtTime(0.0001, audioContext.currentTime + 0.18)
    oscillator.connect(gain)
    gain.connect(audioContext.destination)
    oscillator.start()
    oscillator.stop(audioContext.currentTime + 0.18)
  }

  async function enableAudio() {
    const audioContext = audioContextRef.current || new AudioContext()
    audioContextRef.current = audioContext
    await audioContext.resume()
    setAudioEnabled(true)
  }

  const openNewPin = useCallback((location: { lat: number; lng: number }) => {
    setNewPinLocation(location)
    setPinBuildingName("")
    setPinDescription("")
  }, [])

  const openEditPin = useCallback((pin: MapPin) => {
    setEditingPin(pin)
    setPinBuildingName(pin.buildingName)
    setPinDescription(pin.description)
  }, [])

  async function savePin() {
    if (!newPinLocation || !pinBuildingName.trim() || !pinDescription.trim()) return
    setIsSavingPin(true)
    try {
      await addMapPin(newPinLocation.lat, newPinLocation.lng, pinBuildingName, pinDescription)
      setNewPinLocation(null)
      setPinBuildingName("")
      setPinDescription("")
    } catch (saveError) {
      setError(`ピンの保存に失敗しました：${String(saveError)}`)
    } finally {
      setIsSavingPin(false)
    }
  }

  async function updatePin() {
    if (!editingPin || !pinBuildingName.trim() || !pinDescription.trim()) return
    setIsSavingPin(true)
    try {
      await updateMapPin(editingPin.id, pinBuildingName, pinDescription)
      setEditingPin(null)
      setPinBuildingName("")
      setPinDescription("")
    } catch (updateError) {
      setError(`ピンの更新に失敗しました：${String(updateError)}`)
    } finally {
      setIsSavingPin(false)
    }
  }

  async function removePin() {
    if (!editingPin || !window.confirm("このピンを削除しますか？")) return
    setIsSavingPin(true)
    try {
      await deleteMapPin(editingPin.id)
      setEditingPin(null)
      setPinBuildingName("")
      setPinDescription("")
    } catch (deleteError) {
      setError(`ピンの削除に失敗しました：${String(deleteError)}`)
    } finally {
      setIsSavingPin(false)
    }
  }

  useEffect(() => {
    if (!map || !locations.length || centeredRef.current) return
    const last = locations[locations.length - 1]
    map.setView([last.latitude, last.longitude], 16)
    centeredRef.current = true
  }, [map, locations])

  const stale = status === "playing" && lastUpdate > 0 && now - lastUpdate > 30000
  const currentLocation = locations[locations.length - 1]
  const nearestPinDistance = currentLocation && pins.length > 0
    ? Math.round(Math.min(...pins.map((pin) => distanceInMeters(currentLocation, pin))))
    : null

  return (
    <main className="relative h-screen w-screen overflow-hidden">
      <div className="absolute inset-0">
        <MapWrapper
          locations={locations}
          onMapReady={setMap}
          pins={pins}
          userLocation={currentLocation ? { lat: currentLocation.latitude, lng: currentLocation.longitude } : null}
          rideRequests={rideRequests}
          onMapClick={openNewPin}
          onPinClick={openEditPin}
        />
      </div>
      <div className="absolute left-4 top-4 z-[1000] max-w-sm rounded-xl border border-orange-200 bg-white/95 p-4 shadow-lg">
        <p className="font-bold text-orange-600">シミュレーション中（実際の運行ではありません）</p>
        <h1 className="mt-1 text-lg font-bold text-slate-900">グリスロ運行テスト</h1>
        <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3">
          <p className="font-bold text-emerald-800">検証設定</p>
          <p className="mt-1 text-xs text-emerald-700">ピンの範囲・通知音・近隣リストをここで操作できます。</p>
          <label className="mt-3 block text-sm text-slate-700">
            ピン通知半径（m）
            <input
              type="number"
              min="10"
              max="5000"
              value={pinRadius}
              onChange={(event) => setPinRadius(Math.max(10, Math.min(5000, Number(event.target.value) || 10)))}
              className="mt-1 w-full rounded border border-slate-300 bg-white p-2"
            />
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" onClick={() => setPinRadius(100)} className="rounded border border-slate-300 bg-white px-2 py-1 text-xs">100m</button>
            <button type="button" onClick={() => setPinRadius(1000)} className="rounded border border-slate-300 bg-white px-2 py-1 text-xs">1000m</button>
            <button type="button" onClick={() => setPinRadius(5000)} className="rounded border border-slate-300 bg-white px-2 py-1 text-xs">テスト用5000m</button>
          </div>
        </div>
        <p className="mt-1 text-sm text-slate-700">状態：{stale ? "更新停止（30秒以上未受信）" : status}</p>
        <p className="text-sm text-slate-700">元の運行記録：{source || "未選択"}</p>
        <p className="text-sm text-slate-700">読み込み済みピン：{pins.length}件 / 範囲内：{nearbyPins.length}件</p>
        <p className="text-sm text-slate-700">乗車希望：{rideRequests.length}件 / 車両120m以内：{rideRequests.filter((request) => currentLocation ? distanceInMeters(currentLocation, request) <= 120 : false).length}件</p>
        {locations.length > 0 && (
          <p className="text-xs text-slate-500">
            シミュレーション現在地：{locations[locations.length - 1].latitude.toFixed(6)}, {locations[locations.length - 1].longitude.toFixed(6)}
          </p>
        )}
        {nearestPinDistance !== null && (
          <p className="text-xs text-slate-500">最寄りピンまで：約{nearestPinDistance}m</p>
        )}
        <label className="mt-2 block text-sm text-slate-700">
          現在の通知半径：{pinRadius}m
          <input
            className="mt-1 w-full"
            type="range"
            min="10"
            max="5000"
            step="10"
            value={pinRadius}
            onChange={(event) => setPinRadius(Number(event.target.value))}
          />
        </label>
        <button type="button" onClick={() => void enableAudio()} className="mt-2 rounded bg-blue-600 px-3 py-2 text-sm font-semibold text-white">
          {audioEnabled ? "通知音：有効" : "通知音を有効化"}
        </button>
        <button type="button" onClick={() => setIsNearbyListOpen(true)} className="mt-2 ml-2 rounded bg-emerald-600 px-3 py-2 text-sm font-semibold text-white">
          近くの建造物 ({nearbyPins.length})
        </button>
        {lastUpdate > 0 && (
          <p className="text-sm text-slate-700">
            最終受信：{new Date(lastUpdate).toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo" })}
          </p>
        )}
        {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
      </div>

      {(newPinLocation || editingPin) && (
        <div
          className="fixed inset-0 z-[2200] flex items-center justify-center bg-black/40 p-5"
          onClick={() => {
            setNewPinLocation(null)
            setEditingPin(null)
          }}
        >
          <div className="w-full max-w-lg rounded-2xl bg-white p-7 shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <h2 className="text-2xl font-bold text-slate-900">{editingPin ? "共有内容を編集" : "乗りたいボタン（グリスロへ自分の位置情報を共有）"}</h2>
            {newPinLocation && (
              <p className="mt-2 text-xs text-slate-500">
                {newPinLocation.lat.toFixed(6)}, {newPinLocation.lng.toFixed(6)}
              </p>
            )}
            <label className="mt-4 block text-sm font-semibold text-slate-700">グリスロ側に事前に伝えたいこと</label>
            <textarea
              value={pinDescription}
              onChange={(event) => setPinDescription(event.target.value)}
              placeholder="例：交差点の北側で待っています。車いすを利用しています。"
              rows={5}
              className="mt-3 w-full resize-y rounded border border-slate-300 p-3"
            />
            <div className="mt-5 flex items-center justify-end gap-2">
              {editingPin && (
                <button type="button" onClick={() => void removePin()} disabled={isSavingPin} className="mr-auto rounded px-4 py-2 text-red-700 hover:bg-red-50">
                  削除
                </button>
              )}
              <button type="button" onClick={() => { setNewPinLocation(null); setEditingPin(null) }} disabled={isSavingPin} className="rounded border border-slate-300 px-4 py-2">
                キャンセル
              </button>
              <button
                type="button"
                onClick={() => void (editingPin ? updatePin() : savePin())}
                disabled={isSavingPin || !pinBuildingName.trim() || !pinDescription.trim()}
                className="rounded bg-blue-600 px-4 py-2 font-semibold text-white disabled:opacity-40"
              >
                {isSavingPin ? "送信中..." : editingPin ? "更新" : "乗りたい！"}
              </button>
            </div>
          </div>
        </div>
      )}

      {isNearbyListOpen && (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-black/40 p-5" onClick={() => setIsNearbyListOpen(false)}>
          <div className="w-full max-w-xl rounded-2xl bg-white p-7 shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <h2 className="text-2xl font-bold text-slate-900">近くの建造物</h2>
            <p className="mt-1 text-sm text-slate-500">シミュレーション中の現在地から {pinRadius}m以内</p>
            {nearbyPins.length === 0 ? (
              <p className="mt-6 rounded bg-slate-100 p-5 text-center text-slate-600">指定範囲内にピンがありません。</p>
            ) : (
              <div className="mt-5 grid gap-2">
                {nearbyPins.map(({ pin, distance }) => (
                  <button key={pin.id} type="button" onClick={() => setSelectedPin(pin)} className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 p-4 text-left hover:bg-slate-100">
                    <span className="font-bold text-slate-900">{pin.buildingName}</span>
                    <span className="text-sm text-slate-500">{Math.round(distance)}m</span>
                  </button>
                ))}
              </div>
            )}
            <button type="button" onClick={() => setIsNearbyListOpen(false)} className="mt-6 ml-auto block rounded border border-slate-300 px-5 py-2">閉じる</button>
          </div>
        </div>
      )}

      {selectedPin && (
        <div className="fixed inset-0 z-[2100] flex items-center justify-center bg-black/45 p-5" onClick={() => setSelectedPin(null)}>
          <div className="w-full max-w-xl rounded-2xl bg-white p-8 shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <p className="text-base font-semibold text-slate-500">建造物の紹介</p>
            <h2 className="mt-2 text-3xl font-bold text-slate-900">{selectedPin.buildingName}</h2>
            <p className="mt-5 whitespace-pre-wrap text-lg leading-8 text-slate-700">{selectedPin.description}</p>
            <button type="button" onClick={() => setSelectedPin(null)} className="mt-7 ml-auto block rounded border border-slate-300 px-5 py-2">閉じる</button>
          </div>
        </div>
      )}

      {nearbyPin && (
        <div
          className="fixed inset-0 z-[2000] flex items-center justify-center bg-black/40 p-5"
          onClick={() => setNearbyPin(null)}
        >
          <div className="w-full max-w-xl rounded-2xl bg-white p-8 shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <p className="text-base font-semibold text-slate-500">指定範囲に入りました</p>
            <h2 className="mt-2 text-3xl font-bold text-slate-900">{nearbyPin.buildingName}</h2>
            <p className="mt-5 whitespace-pre-wrap text-lg leading-8 text-slate-700">{nearbyPin.description}</p>
            <button type="button" onClick={() => setNearbyPin(null)} className="mt-7 ml-auto block rounded border border-slate-300 px-5 py-2 text-base">
              閉じる
            </button>
          </div>
        </div>
      )}

      {nearbyRideRequest && (
        <div className="fixed inset-0 z-[2300] flex items-center justify-center bg-black/45 p-5" onClick={() => setNearbyRideRequest(null)}>
          <div className="w-full max-w-xl rounded-2xl bg-white p-8 shadow-2xl" onClick={(event) => event.stopPropagation()}>
            <p className="text-base font-semibold text-orange-600">乗車希望者が120m以内にいます</p>
            <h2 className="mt-2 text-3xl font-bold text-slate-900">乗車希望</h2>
            <p className="mt-5 text-lg leading-8 text-slate-700">乗車希望地点へ向かってください。</p>
            <p className="mt-2 text-sm text-slate-500">位置：{nearbyRideRequest.latitude.toFixed(6)}, {nearbyRideRequest.longitude.toFixed(6)}</p>
            <button type="button" onClick={() => setNearbyRideRequest(null)} className="mt-7 ml-auto block rounded border border-slate-300 px-5 py-2">確認</button>
          </div>
        </div>
      )}
    </main>
  )
}
