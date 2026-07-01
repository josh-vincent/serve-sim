// Server-side "import a route between two addresses" pipeline: geocode via
// Nominatim, fetch a driving route from OSRM's public demo server, then
// densify + tag with elevation the same way scripts/build-trails.ts does for
// the curated OSM trails (see ./route-geo.ts for the shared math).
//
// Both Nominatim and OSRM's public demo instance are free, keyless services
// meant for occasional/interactive use, not high-volume automation — see
// https://operations.osmfoundation.org/policies/nominatim/ and
// https://github.com/Project-OSRM/osrm-backend/wiki/Demo-server. That's a
// good fit here since this only runs when a user explicitly clicks Import,
// and the two geocode lookups are sequenced (not parallel) to stay under
// Nominatim's documented 1 req/sec limit.

import { elevations, resample, type LatLng } from "./route-geo";

const USER_AGENT = "serve-sim route import (https://github.com/josh-vincent/serve-sim)";

export class RouteImportError extends Error {
  readonly code: "input" | "geocode" | "route";

  constructor(message: string, code: "input" | "geocode" | "route") {
    super(message);
    this.name = "RouteImportError";
    this.code = code;
  }
}

interface ImportedWaypoint {
  lat: number;
  lng: number;
  alt?: number;
}

export interface ImportedRoute {
  name: string;
  waypoints: ImportedWaypoint[];
  distanceMeters: number;
}

async function geocode(address: string): Promise<{ lat: number; lng: number; label: string }> {
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(address)}`;
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new RouteImportError(`Geocoding failed (${res.status})`, "geocode");
  const results: any[] = await res.json();
  const hit = results[0];
  if (!hit) throw new RouteImportError(`Couldn't find "${address}"`, "geocode");
  return { lat: Number(hit.lat), lng: Number(hit.lon), label: String(hit.display_name ?? address) };
}

async function fetchDrivingRoute(from: LatLng, to: LatLng): Promise<{ coords: LatLng[]; distanceMeters: number }> {
  const url = `https://router.project-osrm.org/route/v1/driving/${from[1]},${from[0]};${to[1]},${to[0]}?overview=full&geometries=geojson`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new RouteImportError(`Routing service error (${res.status})`, "route");
  const data: any = await res.json();
  const route = data.routes?.[0];
  if (!route) throw new RouteImportError("No driving route found between those two addresses", "route");
  const coords: LatLng[] = route.geometry.coordinates.map(([lon, lat]: [number, number]) => [lat, lon] as LatLng);
  return { coords, distanceMeters: route.distance as number };
}

/** ~1 waypoint per 150m of route, clamped to a sane range so a very long
 *  route doesn't balloon the elevation lookup or the client-side densify
 *  pass, and a very short one still gets enough points to look like a road. */
function waypointCountFor(distanceMeters: number): number {
  const target = Math.round(distanceMeters / 150);
  return Math.max(12, Math.min(120, target));
}

/** Nominatim's display_name is a full comma-separated address; keep only
 *  the first component for a short, human-friendly trail name. */
function shortLabel(displayName: string): string {
  const [first] = displayName.split(",");
  return (first ?? displayName).trim();
}

export async function importRouteBetweenAddresses(fromAddress: string, toAddress: string): Promise<ImportedRoute> {
  const from = fromAddress.trim();
  const to = toAddress.trim();
  if (!from || !to) throw new RouteImportError("Both a start and end address are required", "input");

  // Sequenced, not Promise.all — see the file header re: Nominatim rate limits.
  const fromHit = await geocode(from);
  const toHit = await geocode(to);

  const { coords, distanceMeters } = await fetchDrivingRoute([fromHit.lat, fromHit.lng], [toHit.lat, toHit.lng]);

  const sampled = resample(coords, waypointCountFor(distanceMeters));

  let alts: number[];
  try {
    alts = await elevations(sampled, "srtm30m");
  } catch {
    // Elevation is a nice-to-have, not required for GPS simulation — fall
    // back to flat rather than failing the whole import.
    alts = sampled.map(() => 0);
  }

  const waypoints: ImportedWaypoint[] = sampled.map(([lat, lng], i) => ({
    lat,
    lng,
    alt: Math.round(alts[i] ?? 0),
  }));

  return {
    name: `${shortLabel(fromHit.label)} → ${shortLabel(toHit.label)}`,
    waypoints,
    distanceMeters,
  };
}
