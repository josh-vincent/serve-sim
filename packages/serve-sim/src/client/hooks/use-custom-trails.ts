import { useCallback, useEffect, useState } from "react";
import type { Trail } from "../trails";

// Trails imported from two addresses at runtime (see location-emulation-tool
// "Import route") aren't baked into DEFAULT_TRAILS — they're persisted here
// so they survive a page reload, following the same defensive
// try/localStorage/catch pattern as use-simulator-resize.ts.
export const CUSTOM_TRAILS_STORAGE_KEY = "serve-sim:custom-trails";

// Exported so unit tests can exercise the persistence logic directly without
// rendering the hook (this repo tests pure helpers rather than mounting
// React — see simulator-resize-visuals.test.ts for the same pattern).
export function readCustomTrails(): Trail[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(CUSTOM_TRAILS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Trail[]) : [];
  } catch {
    return [];
  }
}

export function writeCustomTrails(trails: Trail[]) {
  try {
    window.localStorage.setItem(CUSTOM_TRAILS_STORAGE_KEY, JSON.stringify(trails));
  } catch {
    // Private browsing / quota exceeded — the imported trail still works for
    // this session, it just won't survive a reload.
  }
}

export function addTrailTo(trails: Trail[], trail: Trail): Trail[] {
  return [...trails.filter((t) => t.id !== trail.id), trail];
}

export function removeTrailFrom(trails: Trail[], id: string): Trail[] {
  return trails.filter((t) => t.id !== id);
}

export function useCustomTrails() {
  const [customTrails, setCustomTrails] = useState<Trail[]>(() => readCustomTrails());

  useEffect(() => {
    writeCustomTrails(customTrails);
  }, [customTrails]);

  const addCustomTrail = useCallback((trail: Trail) => {
    setCustomTrails((prev) => addTrailTo(prev, trail));
  }, []);

  const removeCustomTrail = useCallback((id: string) => {
    setCustomTrails((prev) => removeTrailFrom(prev, id));
  }, []);

  return { customTrails, addCustomTrail, removeCustomTrail };
}
