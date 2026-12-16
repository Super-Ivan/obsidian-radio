import { describe, expect, it, vi } from "vitest";

import {
  createDefaultPlayerState,
  createThrottledCallback,
  loadPlayerState,
  loadPlayerStateWithMeta,
  normalizePlayerState,
  PLAYER_STORAGE_KEY,
  POSITION_MAX_ENTRIES,
  readResumeSeconds,
  savePlayerState,
  updateProgramPosition,
  type PersistedPlayerState
} from "./player-storage";

const createStorage = () => {
  const store = new Map<string, string>();

  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    raw: store
  };
};

describe("player storage", () => {
  it("starts from defaults when nothing is stored", () => {
    const storage = createStorage();

    const { state, existed } = loadPlayerStateWithMeta(storage);

    expect(existed).toBe(false);
    expect(state).toEqual(createDefaultPlayerState());
    expect(state.rate).toBe(1);
    expect(state.positions).toEqual({});
  });

  it("round-trips a saved state", () => {
    const storage = createStorage();
    const state: PersistedPlayerState = {
      rate: 1.25,
      volume: 0.5,
      ui: { compact: true },
      lastProgramId: "program-1",
      sleep: { mode: "afterTrack" },
      positions: { "program-1": { seconds: 30, duration: 600, updatedAt: 1000 } }
    };

    expect(savePlayerState(state, storage)).toBe(true);
    expect(loadPlayerState(storage, 2000)).toEqual(state);
    expect(storage.raw.get(PLAYER_STORAGE_KEY)).toContain('"rate":1.25');
  });

  it("falls back to defaults on corrupt JSON and invalid fields", () => {
    const storage = createStorage();
    storage.setItem(PLAYER_STORAGE_KEY, "{not json");

    expect(loadPlayerState(storage)).toEqual(createDefaultPlayerState());

    const normalized = normalizePlayerState({
      rate: 9,
      volume: 42,
      ui: { compact: "yes" },
      lastProgramId: 12,
      sleep: { mode: "minutes" },
      positions: { broken: { seconds: -1 } }
    });

    expect(normalized.rate).toBe(1);
    expect(normalized.volume).toBe(1);
    expect(normalized.ui.compact).toBe(false);
    expect(normalized.lastProgramId).toBeNull();
    expect(normalized.sleep).toEqual({ mode: "off" });
    expect(normalized.positions).toEqual({});
  });

  it("keeps a valid minutes sleep deadline", () => {
    const now = 1_000_000;
    const normalized = normalizePlayerState(
      { sleep: { mode: "minutes", minutes: 30, endsAt: now + 1000 } },
      now
    );

    expect(normalized.sleep).toEqual({ mode: "minutes", minutes: 30, endsAt: now + 1000 });
  });

  it("drops positions older than 30 days", () => {
    const now = 40 * 24 * 60 * 60 * 1000;

    const normalized = normalizePlayerState(
      {
        positions: {
          old: { seconds: 10, duration: 100, updatedAt: now - 31 * 24 * 60 * 60 * 1000 },
          fresh: { seconds: 20, duration: 100, updatedAt: now - 1000 }
        }
      },
      now
    );

    expect(Object.keys(normalized.positions)).toEqual(["fresh"]);
  });

  it("caps stored positions with an LRU trim", () => {
    let state = createDefaultPlayerState();

    for (let index = 0; index < POSITION_MAX_ENTRIES + 12; index += 1) {
      state = updateProgramPosition(state, `program-${index}`, index, 600, 1000 + index);
    }

    expect(Object.keys(state.positions)).toHaveLength(POSITION_MAX_ENTRIES);
    expect(state.positions["program-0"]).toBeUndefined();
    expect(state.positions[`program-${POSITION_MAX_ENTRIES + 11}`]).toBeDefined();
  });

  it("resumes from the saved position and clamps it to the duration", () => {
    const state = updateProgramPosition(createDefaultPlayerState(), "program-1", 120, 600);

    expect(readResumeSeconds(state, "program-1", 600)).toBe(120);
    const finished = updateProgramPosition(state, "program-1", 600, 600);
    expect(readResumeSeconds(finished, "program-1", 600)).toBeNull();
    expect(readResumeSeconds(state, "program-1", 90)).toBe(89);
    expect(readResumeSeconds(state, "unknown", 600)).toBeNull();
    expect(readResumeSeconds(state, "program-1", 0)).toBe(120);
  });

  it("ignores near-zero positions", () => {
    const state = updateProgramPosition(createDefaultPlayerState(), "program-1", 0.4, 600);

    expect(readResumeSeconds(state, "program-1", 600)).toBeNull();
  });

  it("throttles writes but can flush the pending one", () => {
    vi.useFakeTimers();
    const writes: number[] = [];
    const throttled = createThrottledCallback(() => writes.push(Date.now()), 5000);

    throttled();
    throttled();
    throttled();
    expect(writes).toHaveLength(1);

    throttled.flush();
    expect(writes).toHaveLength(2);

    vi.useRealTimers();
  });
});
