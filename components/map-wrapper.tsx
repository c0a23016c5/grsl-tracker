"use client"

import dynamic from "next/dynamic"
import type { LocationData, MapPin, RideRequest } from "@/lib/types"
import type { Map as LeafletMap } from "leaflet"

interface MapProps {
  locations: LocationData[]
  plannedRoute?: [number, number][]
  routeOverlays?: { name: string; color: string; points: [number, number][] }[]
  onMapReady?: (map: LeafletMap) => void
  userLocation?: { lat: number; lng: number } | null
  pins?: MapPin[]
  onMapClick?: (location: { lat: number; lng: number }) => void
  onPinClick?: (pin: MapPin) => void
  rideRequests?: RideRequest[]
}

const Map = dynamic(() => import("@/components/map"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full flex items-center justify-center bg-gray-100">
      <div className="text-gray-600">地図を読み込んでいます...</div>
    </div>
  ),
})

export function MapWrapper(props: MapProps) {
  return <Map {...props} />
}
