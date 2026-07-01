import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  addTrailTo,
  CUSTOM_TRAILS_STORAGE_KEY,
  readCustomTrails,
  removeTrailFrom,
  writeCustomTrails,
} from "../client/hooks/use-custom-trails";
import type { Trail } from "../client/trails";

const sampleTrail: Trail = {
  id: "custom-1",
  name: "A → B",
  description: "Imported • 1.2 km",
  mode: "drive",
  waypoints: [{ lat: 0, lng: 0 }, { lat: 0, lng: 0.01 }],
  loop: false,
};

// bun test runs without a DOM — fake just enough of localStorage's surface
// for these module-level functions, which is all `typeof window` gates on.
class FakeLocalStorage {
  private store = new Map<string, string>();
  getItem(key: string) { return this.store.has(key) ? this.store.get(key)! : null; }
  setItem(key: string, value: string) { this.store.set(key, value); }
  removeItem(key: string) { this.store.delete(key); }
}

describe("use-custom-trails persistence", () => {
  const originalWindow = (globalThis as any).window;

  beforeEach(() => {
    (globalThis as any).window = { localStorage: new FakeLocalStorage() };
  });

  afterEach(() => {
    (globalThis as any).window = originalWindow;
  });

  test("readCustomTrails returns [] when nothing is stored", () => {
    expect(readCustomTrails()).toEqual([]);
  });

  test("readCustomTrails returns [] outside a browser environment", () => {
    (globalThis as any).window = undefined;
    expect(readCustomTrails()).toEqual([]);
  });

  test("readCustomTrails returns [] for corrupt JSON instead of throwing", () => {
    window.localStorage.setItem(CUSTOM_TRAILS_STORAGE_KEY, "{not json");
    expect(readCustomTrails()).toEqual([]);
  });

  test("writeCustomTrails then readCustomTrails round-trips", () => {
    writeCustomTrails([sampleTrail]);
    expect(readCustomTrails()).toEqual([sampleTrail]);
  });

  test("addTrailTo appends and de-dupes by id", () => {
    const withOne = addTrailTo([], sampleTrail);
    expect(withOne).toEqual([sampleTrail]);

    const replaced = { ...sampleTrail, name: "A → B (v2)" };
    const withReplaced = addTrailTo(withOne, replaced);
    expect(withReplaced).toEqual([replaced]);
  });

  test("removeTrailFrom drops only the matching id", () => {
    const other: Trail = { ...sampleTrail, id: "custom-2", name: "C → D" };
    const remaining = removeTrailFrom([sampleTrail, other], sampleTrail.id);
    expect(remaining).toEqual([other]);
  });
});
