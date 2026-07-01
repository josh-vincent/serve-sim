import { afterEach, describe, expect, mock, test } from "bun:test";
import { importRouteBetweenAddresses, RouteImportError } from "../route-import";

const NOMINATIM_HIT = (lat: number, lon: number, label: string) => [{ lat: String(lat), lon: String(lon), display_name: label }];

// A short zig-zag "driving route" — enough points that resample() has
// something to do, short enough to stay well under the 90-location
// elevation batch limit.
const OSRM_COORDS: [number, number][] = Array.from({ length: 20 }, (_, i) => [151.2 + i * 0.001, -33.87 + i * 0.001]);

function fixtureFetch(overrides: Partial<{ fromGeocode: any; toGeocode: any; osrm: any; elevation: any }> = {}) {
  let call = 0;
  return mock(async (url: string) => {
    call++;
    if (url.includes("nominatim.openstreetmap.org")) {
      const isFirst = call === 1;
      const body = isFirst
        ? (overrides.fromGeocode ?? NOMINATIM_HIT(-33.87, 151.2, "Circular Quay, Sydney, NSW, Australia"))
        : (overrides.toGeocode ?? NOMINATIM_HIT(-33.89, 151.27, "Bondi Beach, Sydney, NSW, Australia"));
      return new Response(JSON.stringify(body));
    }
    if (url.includes("router.project-osrm.org")) {
      const body = overrides.osrm ?? {
        routes: [{
          distance: 8300,
          geometry: { coordinates: OSRM_COORDS },
        }],
      };
      return new Response(JSON.stringify(body));
    }
    if (url.includes("opentopodata.org")) {
      const count = (url.match(/\|/g)?.length ?? 0) + 1;
      const body = overrides.elevation ?? { results: Array.from({ length: count }, () => ({ elevation: 12 })) };
      return new Response(JSON.stringify(body));
    }
    throw new Error(`unexpected fetch url: ${url}`);
  });
}

describe("importRouteBetweenAddresses", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("geocodes both addresses, routes, and returns a densified waypoint list", async () => {
    globalThis.fetch = fixtureFetch() as unknown as typeof fetch;

    const result = await importRouteBetweenAddresses("Circular Quay", "Bondi Beach");

    expect(result.name).toBe("Circular Quay → Bondi Beach");
    expect(result.distanceMeters).toBe(8300);
    expect(result.waypoints.length).toBeGreaterThan(1);
    for (const wp of result.waypoints) {
      expect(typeof wp.lat).toBe("number");
      expect(typeof wp.lng).toBe("number");
      expect(wp.alt).toBe(12);
    }
  });

  test("rejects blank addresses without making a network call", async () => {
    const fetchSpy = mock(async () => new Response("{}"));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    await expect(importRouteBetweenAddresses("", "Bondi Beach")).rejects.toThrow(RouteImportError);
    await expect(importRouteBetweenAddresses("   ", "Bondi Beach")).rejects.toThrow(RouteImportError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("surfaces a geocode error when an address has no match", async () => {
    globalThis.fetch = fixtureFetch({ fromGeocode: [] }) as unknown as typeof fetch;

    await expect(importRouteBetweenAddresses("Nowhereville", "Bondi Beach")).rejects.toMatchObject({
      code: "geocode",
    });
  });

  test("surfaces a route error when OSRM finds no driving route", async () => {
    globalThis.fetch = fixtureFetch({ osrm: { routes: [] } }) as unknown as typeof fetch;

    await expect(importRouteBetweenAddresses("Circular Quay", "Bondi Beach")).rejects.toMatchObject({
      code: "route",
    });
  });

  test("falls back to flat altitude when the elevation service fails", async () => {
    let call = 0;
    globalThis.fetch = mock(async (url: string) => {
      call++;
      if (url.includes("nominatim.openstreetmap.org")) {
        const body = call === 1 ? NOMINATIM_HIT(-33.87, 151.2, "A") : NOMINATIM_HIT(-33.89, 151.27, "B");
        return new Response(JSON.stringify(body));
      }
      if (url.includes("router.project-osrm.org")) {
        return new Response(JSON.stringify({ routes: [{ distance: 8300, geometry: { coordinates: OSRM_COORDS } }] }));
      }
      return new Response("", { status: 500 });
    }) as unknown as typeof fetch;

    const result = await importRouteBetweenAddresses("A", "B");
    expect(result.waypoints.every((wp) => wp.alt === 0)).toBe(true);
  });
});
