// Shared geo helpers for turning a raw polyline into a densified,
// elevation-tagged waypoint array. Used by both `scripts/build-trails.ts`
// (offline, OSM-sourced trails baked into trails.ts) and the runtime
// `POST /api/route` handler (on-demand routes fetched from OSRM).

export type LatLng = [number, number]; // [lat, lon]

const EARTH_RADIUS_M = 6_371_000;

export function haversine(a: LatLng, b: LatLng): number {
  const lat1 = (a[0] * Math.PI) / 180;
  const lat2 = (b[0] * Math.PI) / 180;
  const lon1 = (a[1] * Math.PI) / 180;
  const lon2 = (b[1] * Math.PI) / 180;
  const h =
    Math.sin((lat2 - lat1) / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin((lon2 - lon1) / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

export function chainLen(points: LatLng[]): number {
  let t = 0;
  for (let i = 1; i < points.length; i++) t += haversine(points[i - 1]!, points[i]!);
  return t;
}

/** Resample a polyline down to `n` arc-length-evenly-spaced points. Treats
 *  the polyline as closed (wraps at n instead of n-1) when its first and
 *  last points already coincide. */
export function resample(points: LatLng[], n: number): LatLng[] {
  if (points.length <= n) return points;
  const cum = [0.0];
  for (let i = 1; i < points.length; i++) {
    cum.push(cum[cum.length - 1]! + haversine(points[i - 1]!, points[i]!));
  }
  const total = cum[cum.length - 1]!;
  const closed = points[0]![0] === points[points.length - 1]![0] && points[0]![1] === points[points.length - 1]![1];
  const out: LatLng[] = [];
  for (let i = 0; i < n; i++) {
    const t = closed ? (i * total) / n : (i * total) / (n - 1);
    let lo = 0;
    let hi = cum.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid]! <= t) lo = mid;
      else hi = mid;
    }
    const span = cum[hi]! - cum[lo]!;
    const f = span === 0 ? 0 : (t - cum[lo]!) / span;
    const a = points[lo]!;
    const b = points[hi]!;
    out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  return out;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Batched OpenTopoData elevation lookup (max 90 locations/request per their
 *  limits, 1.1s between batches to stay under the free-tier rate limit).
 *  `ned10m` only covers the continental US; use `srtm30m` (near-global,
 *  60°S-60°N) for anywhere else. */
export async function elevations(coords: LatLng[], dataset = "ned10m"): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < coords.length; i += 90) {
    const batch = coords.slice(i, i + 90);
    const locs = batch.map(([lat, lon]) => `${lat.toFixed(6)},${lon.toFixed(6)}`).join("|");
    const url = `https://api.opentopodata.org/v1/${dataset}?locations=${locs}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`opentopodata ${res.status}`);
    const data: any = await res.json();
    for (const r of data.results) out.push(r.elevation || 0.0);
    if (i + 90 < coords.length) await sleep(1100);
  }
  return out;
}
