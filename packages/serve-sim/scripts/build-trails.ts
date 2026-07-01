#!/usr/bin/env bun
// Fetch OSM way geometries + NED10m elevations and emit trail waypoint arrays.

export {};

type LL = [number, number]; // [lat, lon]

async function overpass(query: string): Promise<any> {
  const res = await fetch("https://overpass-api.de/api/interpreter", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "serve-sim trail builder",
    },
    body: new URLSearchParams({ data: query }).toString(),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`overpass ${res.status}`);
  return res.json();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function elevations(coords: LL[], dataset = "ned10m"): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < coords.length; i += 90) {
    const batch = coords.slice(i, i + 90);
    const locs = batch.map(([lat, lon]) => `${lat.toFixed(6)},${lon.toFixed(6)}`).join("|");
    const url = `https://api.opentopodata.org/v1/${dataset}?locations=${locs}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`opentopodata ${res.status}`);
    const data: any = await res.json();
    for (const r of data.results) out.push(r.elevation || 0.0);
    await sleep(1100);
  }
  return out;
}

function haversine(a: LL, b: LL): number {
  const R = 6371000;
  const lat1 = (a[0] * Math.PI) / 180;
  const lat2 = (b[0] * Math.PI) / 180;
  const lon1 = (a[1] * Math.PI) / 180;
  const lon2 = (b[1] * Math.PI) / 180;
  const h =
    Math.sin((lat2 - lat1) / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin((lon2 - lon1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function resample(points: LL[], n: number): LL[] {
  if (points.length <= n) return points;
  const cum = [0.0];
  for (let i = 1; i < points.length; i++) {
    cum.push(cum[cum.length - 1]! + haversine(points[i - 1]!, points[i]!));
  }
  const total = cum[cum.length - 1]!;
  const closed = points[0]![0] === points[points.length - 1]![0] && points[0]![1] === points[points.length - 1]![1];
  const out: LL[] = [];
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

function fmt(points: LL[], alts: number[], indent = "  "): string {
  return points
    .map(([lat, lon], i) => `${indent}{ lat: ${lat.toFixed(5)}, lng: ${lon.toFixed(5)}, alt: ${Math.round(alts[i]!)} },`)
    .join("\n");
}

function near(p: LL, q: LL, tol = 20): boolean {
  return haversine(p, q) < tol;
}

function chainLen(points: LL[]): number {
  let t = 0;
  for (let i = 1; i < points.length; i++) t += haversine(points[i - 1]!, points[i]!);
  return t;
}

// Nearest-match stitcher: at each step, extends the chain with the CLOSEST
// unused segment endpoint within tol (not just the first match in segment
// order). A first-match greedy stitch can zigzag onto the wrong parallel or
// divided-carriageway fragment when a street has several candidates within
// tolerance of the current chain end (seen on CBD streets with tram/light
// rail medians splitting the way into many short, near-parallel pieces).
function stitchFrom(segments: LL[][], startIdx: number, tol: number): LL[] {
  const used = new Array(segments.length).fill(false);
  let chain: LL[] = [...segments[startIdx]!];
  used[startIdx] = true;
  let changed = true;
  while (changed) {
    changed = false;
    let bestI = -1, bestD = Infinity, bestMode: "end-start" | "end-end" | null = null;
    for (let i = 0; i < segments.length; i++) {
      if (used[i]) continue;
      const seg = segments[i]!;
      const dEndStart = haversine(chain[chain.length - 1]!, seg[0]!);
      const dEndEnd = haversine(chain[chain.length - 1]!, seg[seg.length - 1]!);
      if (dEndStart < tol && dEndStart < bestD) { bestD = dEndStart; bestI = i; bestMode = "end-start"; }
      if (dEndEnd < tol && dEndEnd < bestD) { bestD = dEndEnd; bestI = i; bestMode = "end-end"; }
    }
    if (bestI >= 0) {
      const seg = segments[bestI]!;
      if (bestMode === "end-start") chain.push(...seg.slice(1));
      else chain.push(...seg.slice(0, -1).reverse());
      used[bestI] = true; changed = true; continue;
    }
    let bestJ = -1; bestD = Infinity; let bestMode2: "start-end" | "start-start" | null = null;
    for (let i = 0; i < segments.length; i++) {
      if (used[i]) continue;
      const seg = segments[i]!;
      const dStartEnd = haversine(chain[0]!, seg[seg.length - 1]!);
      const dStartStart = haversine(chain[0]!, seg[0]!);
      if (dStartEnd < tol && dStartEnd < bestD) { bestD = dStartEnd; bestJ = i; bestMode2 = "start-end"; }
      if (dStartStart < tol && dStartStart < bestD) { bestD = dStartStart; bestJ = i; bestMode2 = "start-start"; }
    }
    if (bestJ >= 0) {
      const seg = segments[bestJ]!;
      if (bestMode2 === "start-end") chain = [...seg, ...chain.slice(1)];
      else chain = [...[...seg].reverse(), ...chain.slice(1)];
      used[bestJ] = true; changed = true;
    }
  }
  return chain;
}

// Tries every segment as the seed and keeps the longest resulting chain —
// more robust than a single arbitrary seed when the fetched ways include
// several disconnected clusters (e.g. an unrelated cross street sharing the
// queried name).
function stitch(segments: LL[][], tol = 20): LL[] {
  if (!segments.length) return [];
  let best: LL[] = [];
  for (let i = 0; i < segments.length; i++) {
    const c = stitchFrom(segments, i, tol);
    if (chainLen(c) > chainLen(best)) best = c;
  }
  return best;
}

const log = (msg: string) => process.stderr.write(msg + "\n");

const geomToLL = (el: any): LL[] => el.geometry.map((p: any) => [p.lat, p.lon] as LL);

// 1. Apple Park ring road
log("Apple Park...");
let r = await overpass("[out:json];way(518104809);out geom;");
const ap: LL[] = geomToLL(r.elements[0]);
const ap_rs = resample(ap, 16);
const ap_alt = await elevations(ap_rs);

// 2. Golden Gate Bridge — concat S->N and N->S to make a closed there-and-back loop
log("Golden Gate...");
r = await overpass("[out:json];(way(537838948);way(595194543););out geom;");
const ways: Record<number, LL[]> = {};
for (const el of r.elements) ways[el.id] = geomToLL(el);
const sn = ways[537838948]!;
const ns = ways[595194543]!;
const gg = [...sn, ...ns.slice(1)];
const gg_rs = resample(gg, 18);
function bridgeAlt(lat: number): number {
  const s = 37.80690;
  const n = 37.82620;
  const t = (lat - s) / (n - s);
  return 30 + 37 * Math.sin(Math.max(0, Math.min(1, t)) * Math.PI);
}
const gg_alt = gg_rs.map(([lat]) => bridgeAlt(lat));

// 3. Mt Tam — Matt Davis (Stinson→Pantoll) + Steep Ravine (Pantoll→Stinson) classic loop.
log("Mt Tam...");
r = await overpass(`[out:json];
(
  way["name"="Matt Davis Trail"];
  way["name"="Steep Ravine Trail"];
);out geom;`);
const groups: Record<string, LL[][]> = { "Matt Davis Trail": [], "Steep Ravine Trail": [] };
for (const el of r.elements) {
  const name = el.tags?.name;
  if (name in groups) groups[name]!.push(geomToLL(el));
}
const md = stitch(groups["Matt Davis Trail"]!);
const sr = stitch(groups["Steep Ravine Trail"]!);
log(`  MD pts=${md.length} ${JSON.stringify(md[0])}->${JSON.stringify(md[md.length - 1])}`);
log(`  SR pts=${sr.length} ${JSON.stringify(sr[0])}->${JSON.stringify(sr[sr.length - 1])}`);
const tam_chain = stitch([md, sr], 1000);
log(`  Tam loop pts=${tam_chain.length}, closed=${near(tam_chain[0]!, tam_chain[tam_chain.length - 1]!, 1500)}`);
const tam_rs = resample(tam_chain, 22);
const tam_alt = await elevations(tam_rs);

// 4. Reservoir track
log("Reservoir...");
r = await overpass("[out:json];way(179679714);out geom;");
const cp: LL[] = geomToLL(r.elements[0]);
const cp_rs = resample(cp, 18);
const cp_alt = await elevations(cp_rs);

// 5. PCH — Pacifica section through Devil's Slide tunnel.
log("PCH...");
r = await overpass(`[out:json][timeout:60];
(
  way["ref"="CA 1"](37.5400,-122.5300,37.6200,-122.4700);
  way["name"="Cabrillo Highway"](37.5400,-122.5300,37.6200,-122.4700);
);out geom;`);
const hwy_segs: LL[][] = r.elements.map(geomToLL);
log(`  highway segments: ${hwy_segs.length}`);
let remaining = [...hwy_segs];
const chains: LL[][] = [];
while (remaining.length) {
  const seed = remaining.shift()!;
  const chain = stitch([seed, ...remaining]);
  chains.push(chain);
  const cs = new Set(chain.map((p) => `${p[0].toFixed(5)},${p[1].toFixed(5)}`));
  const newRemaining: LL[][] = [];
  for (const seg of remaining) {
    const mid = seg[Math.floor(seg.length / 2)]!;
    const key = `${mid[0].toFixed(5)},${mid[1].toFixed(5)}`;
    if (!cs.has(key)) newRemaining.push(seg);
  }
  if (newRemaining.length === remaining.length) break;
  remaining = newRemaining;
}
const hwy_chain = chains.length ? chains.reduce((a, b) => (a.length >= b.length ? a : b)) : [];
log(`  longest chain pts=${hwy_chain.length}`);
if (hwy_chain.length) {
  log(`    ${JSON.stringify(hwy_chain[0])} -> ${JSON.stringify(hwy_chain[hwy_chain.length - 1])}`);
}
const pch_loop = [...hwy_chain, ...[...hwy_chain].reverse().slice(1)];
const pch_rs = resample(pch_loop, 22);
const pch_alt = await elevations(pch_rs);

// 6. Albert Park Circuit (Melbourne) — OSM relation 280443, pit lane excluded.
log("Albert Park...");
r = await overpass('[out:json][timeout:60];relation(280443);out geom;');
const apRel = r.elements.find((e: any) => e.type === "relation");
const apWays: LL[][] = apRel.members
  .filter((mem: any) => mem.type === "way" && mem.role !== "pit_lane")
  .map((mem: any) => mem.geometry.map((p: any) => [p.lat, p.lon] as LL));
// Route relation members are already ordered head-to-tail; concatenate
// directly rather than the generic stitcher.
function chainFromOrderedWays(ways: LL[][]): LL[] {
  let chain: LL[] = [];
  for (const pts of ways) {
    if (chain.length === 0) { chain.push(...pts); continue; }
    const last = chain[chain.length - 1]!;
    if (haversine(last, pts[0]!) < haversine(last, pts[pts.length - 1]!)) chain.push(...pts.slice(1));
    else chain.push(...[...pts].reverse().slice(1));
  }
  return chain;
}
const albertParkChain = chainFromOrderedWays(apWays);
const albertPark_rs = resample(albertParkChain, 24);
const albertPark_alt = await elevations(albertPark_rs, "srtm30m");

// 7. Great Ocean Road (Melbourne) — B100 through Wye River / Kennett River,
// the most photographed clifftop stretch, trimmed to ~2.5km either side of
// the arc-length midpoint of the fetched Lorne<->Apollo Bay geometry.
log("Great Ocean Road...");
r = await overpass('[out:json][timeout:60];way["name"="Great Ocean Road"](-38.760,143.500,-38.520,143.990);out geom;');
const gorChain = stitch(r.elements.map(geomToLL), 30);
const gorTotal = chainLen(gorChain);
let gorAcc = 0, gorMid = 0;
for (let i = 1; i < gorChain.length; i++) { gorAcc += haversine(gorChain[i - 1]!, gorChain[i]!); if (gorAcc >= gorTotal / 2) { gorMid = i; break; } }
function walkArc(chain: LL[], start: number, dir: 1 | -1, target: number): number {
  let d = 0, i = start;
  while (d < target) { const j = i + dir; if (j < 0 || j >= chain.length) break; d += haversine(chain[i]!, chain[j]!); i = j; }
  return i;
}
const gorLo = walkArc(gorChain, gorMid, -1, 2500);
const gorHi = walkArc(gorChain, gorMid, 1, 2500);
const gorSeg = gorChain.slice(gorLo, gorHi + 1);
const gorLoop = [...gorSeg, ...[...gorSeg].reverse().slice(1)];
const gor_rs = resample(gorLoop, 24);
const gor_alt = await elevations(gor_rs, "srtm30m");

// 8. Beach Road (Melbourne) — Brighton to Sandringham, Melbourne's classic
// bayside cycling road.
log("Beach Road...");
r = await overpass('[out:json][timeout:60];way["name"="Beach Road"](-37.980,144.940,-37.850,145.020);out geom;');
const beachChain = stitch(r.elements.map(geomToLL), 100);
const beachLoop = [...beachChain, ...[...beachChain].reverse().slice(1)];
const beach_rs = resample(beachLoop, 20);
const beach_alt = await elevations(beach_rs, "srtm30m");

// 9. Melbourne CBD Loop — Hoddle Grid perimeter (Flinders St / Spencer St /
// La Trobe St / Spring St).
log("Melbourne CBD...");
r = await overpass(`[out:json][timeout:60];
(
  way["name"="Flinders Street"](-37.8190,144.9520,-37.8140,144.9730);
  way["name"="Spencer Street"](-37.8190,144.9500,-37.8090,144.9540);
  way["name"="La Trobe Street"](-37.8110,144.9520,-37.8060,144.9730);
  way["name"="Spring Street"](-37.8190,144.9700,-37.8090,144.9740);
);out geom;`);
const melbCbdChain = stitch(r.elements.map(geomToLL), 50);
const melbCbd_rs = resample(melbCbdChain, 24);
const melbCbd_alt = await elevations(melbCbd_rs, "srtm30m");

// 10. Sydney Harbour Bridge — Bradfield Highway, both carriageways (OSM ways
// 171978153 southbound + 388949144 northbound) forming a round trip. Deck
// altitude is synthesized as a shallow arch — the DEM reads harbour water,
// not the bridge deck.
log("Sydney Harbour Bridge...");
r = await overpass('[out:json][timeout:60];way["name"="Bradfield Highway"](-33.860,151.195,-33.840,151.220);out geom;');
const sydWays: Record<number, LL[]> = {};
for (const el of r.elements) sydWays[el.id] = geomToLL(el);
const sydGg = [...sydWays[171978153]!, ...sydWays[388949144]!.slice(1)];
const shb_rs = resample(sydGg, 18);
function shallowArch(rs: LL[], loAlt: number, hiAlt: number): number[] {
  const total = chainLen(rs);
  let acc = 0;
  return rs.map((p, i) => {
    if (i > 0) acc += haversine(rs[i - 1]!, p);
    const t = acc / total;
    const legT = t < 0.5 ? t * 2 : (1 - t) * 2;
    return Math.round(loAlt + (hiAlt - loAlt) * Math.sin((legT * Math.PI) / 2));
  });
}
const shb_alt = shallowArch(shb_rs, 48, 54);

// 11. Bondi Coastal Walk — Eastern Beaches Coastal Walk, Tamarama to Bronte
// via Waverley Cemetery, the clifftop section of the Bondi-to-Coogee track.
log("Bondi Coastal Walk...");
r = await overpass('[out:json][timeout:60];way["name"~"Coastal Walk",i](-33.930,151.250,-33.880,151.300);out geom;');
const bondiSegs = r.elements.filter((e: any) => e.tags.name === "Eastern Beaches Coastal Walk").map(geomToLL) as LL[][];
bondiSegs.sort((a, b) => chainLen(b) - chainLen(a));
const bondiChain = stitch(bondiSegs, 150);
const bondiLoop = [...bondiChain, ...[...bondiChain].reverse().slice(1)];
const bondi_rs = resample(bondiLoop, 16);
const bondi_alt = await elevations(bondi_rs, "srtm30m");

// 12. Macquarie Street, Sydney CBD — Hyde Park to the Domain.
log("Macquarie Street...");
r = await overpass('[out:json][timeout:60];way["name"="Macquarie Street"](-33.875,151.207,-33.858,151.216);out geom;');
const macqChain = stitch(r.elements.map(geomToLL), 40);
const macqLoop = [...macqChain, ...[...macqChain].reverse().slice(1)];
const macq_rs = resample(macqLoop, 18);
const macq_alt = await elevations(macq_rs, "srtm30m");

// 13. Story Bridge (Brisbane) — Bradfield Highway crossing (both
// carriageways), deck altitude synthesized as a shallow arch for the same
// DEM reason as the Sydney Harbour Bridge deck.
log("Story Bridge...");
r = await overpass('[out:json][timeout:60];way["name"="Bradfield Highway"](-27.470,153.028,-27.455,153.042);out geom;');
const storyChain = stitch(r.elements.map(geomToLL), 40);
const story_rs = resample(storyChain, 18);
const story_alt = shallowArch(story_rs, 12, 38);

// 14. Kangaroo Point Cliffs Drive (Brisbane) — clifftop lookout road opposite
// the CBD skyline.
log("Kangaroo Point...");
r = await overpass('[out:json][timeout:60];way["name"="Kangaroo Point Cliffs Drive"](-27.482,153.030,-27.465,153.045);out geom;');
const kpChain = geomToLL(r.elements[0]);
const kpLoop = [...kpChain, ...[...kpChain].reverse().slice(1)];
const kp_rs = resample(kpLoop, 14);
const kp_alt = await elevations(kp_rs, "srtm30m");

// 15. Coronation Drive (Brisbane) — riverside arterial, Milton to Toowong,
// following the Brisbane River bend.
log("Coronation Drive...");
r = await overpass('[out:json][timeout:60];way["name"="Coronation Drive"](-27.480,152.995,-27.460,153.020);out geom;');
const corChain = stitch(r.elements.map(geomToLL), 40);
const corLoop = [...corChain, ...[...corChain].reverse().slice(1)];
const cor_rs = resample(corLoop, 24);
const cor_alt = await elevations(cor_rs, "srtm30m");

// Emit
console.log("// === Apple Park ===");
console.log(fmt(ap_rs, ap_alt));
console.log("// === Golden Gate ===");
console.log(fmt(gg_rs, gg_alt));
console.log("// === Mt Tam ===");
console.log(fmt(tam_rs, tam_alt));
console.log("// === Reservoir ===");
console.log(fmt(cp_rs, cp_alt));
console.log("// === PCH ===");
console.log(fmt(pch_rs, pch_alt));
console.log("// === Albert Park Circuit ===");
console.log(fmt(albertPark_rs, albertPark_alt));
console.log("// === Great Ocean Road ===");
console.log(fmt(gor_rs, gor_alt));
console.log("// === Beach Road ===");
console.log(fmt(beach_rs, beach_alt));
console.log("// === Melbourne CBD Loop ===");
console.log(fmt(melbCbd_rs, melbCbd_alt));
console.log("// === Sydney Harbour Bridge ===");
console.log(fmt(shb_rs, shb_alt));
console.log("// === Bondi Coastal Walk ===");
console.log(fmt(bondi_rs, bondi_alt));
console.log("// === Macquarie Street ===");
console.log(fmt(macq_rs, macq_alt));
console.log("// === Story Bridge ===");
console.log(fmt(story_rs, story_alt));
console.log("// === Kangaroo Point Cliffs ===");
console.log(fmt(kp_rs, kp_alt));
console.log("// === Coronation Drive ===");
console.log(fmt(cor_rs, cor_alt));
