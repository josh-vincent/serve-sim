import { afterEach, describe, expect, mock, test } from "bun:test";
import { chainLen, elevations, haversine, resample, type LatLng } from "../route-geo";

describe("haversine", () => {
  test("one degree of latitude is ~111.2 km", () => {
    const a: LatLng = [0, 0];
    const b: LatLng = [1, 0];
    expect(haversine(a, b)).toBeGreaterThan(110_500);
    expect(haversine(a, b)).toBeLessThan(111_500);
  });

  test("distance to self is zero", () => {
    expect(haversine([12.3, 45.6], [12.3, 45.6])).toBe(0);
  });
});

describe("chainLen", () => {
  test("sums consecutive haversine distances", () => {
    const points: LatLng[] = [[0, 0], [0, 0.001], [0, 0.002]];
    const expected = haversine(points[0]!, points[1]!) + haversine(points[1]!, points[2]!);
    expect(chainLen(points)).toBeCloseTo(expected, 6);
  });

  test("single point has zero length", () => {
    expect(chainLen([[1, 1]])).toBe(0);
  });
});

describe("resample", () => {
  test("returns the input unchanged when already at or under the target count", () => {
    const points: LatLng[] = [[0, 0], [0, 1]];
    expect(resample(points, 5)).toBe(points);
  });

  test("open polyline: first and last output points match the input endpoints", () => {
    const points: LatLng[] = [[0, 0], [0, 0.01], [0, 0.02], [0, 0.05]];
    const out = resample(points, 3);
    expect(out.length).toBe(3);
    expect(out[0]).toEqual(points[0]!);
    expect(out[2]![0]).toBeCloseTo(points[3]![0]!, 6);
    expect(out[2]![1]).toBeCloseTo(points[3]![1]!, 6);
  });

  test("closed loop: output does not repeat the shared start/end point", () => {
    const loop: LatLng[] = [[0, 0], [0, 0.01], [0.01, 0.01], [0.01, 0], [0, 0]];
    const out = resample(loop, 4);
    expect(out.length).toBe(4);
    expect(out[0]).toEqual(loop[0]!);
    // A true 4-way resample of a closed square shouldn't put the last output
    // point back on the start.
    expect(out[3]).not.toEqual(loop[0]!);
  });

  test("output points are evenly spaced by arc length", () => {
    const points: LatLng[] = [[0, 0], [0, 0.02], [0, 0.04], [0, 0.06], [0, 0.08]];
    const out = resample(points, 3);
    const d0 = haversine(out[0]!, out[1]!);
    const d1 = haversine(out[1]!, out[2]!);
    expect(d0).toBeCloseTo(d1, -1);
  });
});

describe("elevations", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("returns one elevation per coordinate, batched under the request limit", async () => {
    const calls: string[] = [];
    globalThis.fetch = mock(async (url: string) => {
      calls.push(url);
      const count = (url.match(/\|/g)?.length ?? 0) + 1;
      return new Response(
        JSON.stringify({ results: Array.from({ length: count }, (_, i) => ({ elevation: i })) }),
      );
    }) as unknown as typeof fetch;

    const coords: LatLng[] = Array.from({ length: 5 }, (_, i) => [i, i] as LatLng);
    const out = await elevations(coords, "srtm30m");
    expect(out.length).toBe(5);
    expect(calls.length).toBe(1);
    expect(calls[0]).toContain("srtm30m");
  });

  test("falls back to 0 for a missing elevation value", async () => {
    globalThis.fetch = mock(async () =>
      new Response(JSON.stringify({ results: [{ elevation: null }] })),
    ) as unknown as typeof fetch;
    const out = await elevations([[0, 0]]);
    expect(out).toEqual([0]);
  });

  test("throws when the API responds with a non-OK status", async () => {
    globalThis.fetch = mock(async () => new Response("", { status: 500 })) as unknown as typeof fetch;
    await expect(elevations([[0, 0]])).rejects.toThrow(/opentopodata/);
  });
});
