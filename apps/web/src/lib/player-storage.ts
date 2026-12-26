export const PLAYER_STORAGE_KEY = "or.player.v1";
export const POSITION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const POSITION_MAX_ENTRIES = 200;

export type SleepMode = "off" | "afterTrack" | "minutes";

export type SleepState = {
  mode: SleepMode;
  minutes?: number;
  endsAt?: number;
};

export type ProgramPosition = {
  seconds: number;
  duration: number;
  updatedAt: number;
};

export type PersistedPlayerState = {
  autoplayNext?: boolean;
  rate: number;
  volume: number;
  ui: { compact: boolean };
  lastProgramId: string | null;
  sleep: SleepState;
  positions: Record<string, ProgramPosition>;
};

export const PLAYBACK_RATES = [0.7, 0.8, 0.9, 1, 1.25, 1.5, 2] as const;

export type PlaybackRate = (typeof PLAYBACK_RATES)[number];

export const createDefaultPlayerState = (): PersistedPlayerState => ({
  rate: 1,
  volume: 1,
  ui: { compact: false },
  lastProgramId: null,
  sleep: { mode: "off" },
  positions: {}
});

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function getSafeStorage(): StorageLike | null {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function parseRate(value: unknown): PlaybackRate {
  return PLAYBACK_RATES.includes(value as PlaybackRate) ? (value as PlaybackRate) : 1;
}

function parseVolume(value: unknown): number {
  if (!isFiniteNumber(value)) {
    return 1;
  }

  return Math.min(1, Math.max(0, value));
}

function parseSleep(value: unknown): SleepState {
  if (!value || typeof value !== "object") {
    return { mode: "off" };
  }

  const candidate = value as Partial<SleepState>;

  if (candidate.mode === "afterTrack") {
    return { mode: "afterTrack" };
  }

  if (candidate.mode === "minutes" && isFiniteNumber(candidate.minutes) && isFiniteNumber(candidate.endsAt)) {
    return { mode: "minutes", minutes: candidate.minutes, endsAt: candidate.endsAt };
  }

  return { mode: "off" };
}

function parsePositions(value: unknown, now: number): Record<string, ProgramPosition> {
  if (!value || typeof value !== "object") {
    return {};
  }

  const entries = Object.entries(value as Record<string, unknown>)
    .map(([programId, rawPosition]) => {
      if (!programId || !rawPosition || typeof rawPosition !== "object") {
        return null;
      }

      const candidate = rawPosition as Partial<ProgramPosition>;

      if (!isFiniteNumber(candidate.seconds) || candidate.seconds < 0) {
        return null;
      }

      const updatedAt = isFiniteNumber(candidate.updatedAt) ? candidate.updatedAt : now;
      const duration = isFiniteNumber(candidate.duration) && candidate.duration > 0
        ? candidate.duration
        : 0;

      return [
        programId,
        {
          seconds: candidate.seconds,
          duration,
          updatedAt
        }
      ] as const;
    })
    .filter((entry): entry is readonly [string, ProgramPosition] => entry !== null)
    .filter(([, position]) => now - position.updatedAt <= POSITION_MAX_AGE_MS)
    .sort((left, right) => right[1].updatedAt - left[1].updatedAt)
    .slice(0, POSITION_MAX_ENTRIES);

  return Object.fromEntries(entries);
}

export function normalizePlayerState(
  value: unknown,
  now: number = Date.now()
): PersistedPlayerState {
  const defaults = createDefaultPlayerState();

  if (!value || typeof value !== "object") {
    return defaults;
  }

  const candidate = value as Partial<PersistedPlayerState>;

  return {
    ...(typeof candidate.autoplayNext === "boolean" ? { autoplayNext: candidate.autoplayNext } : {}),
    rate: parseRate(candidate.rate),
    volume: parseVolume(candidate.volume),
    ui: {
      compact: candidate.ui?.compact === true
    },
    lastProgramId: typeof candidate.lastProgramId === "string" ? candidate.lastProgramId : null,
    sleep: parseSleep(candidate.sleep),
    positions: parsePositions(candidate.positions, now)
  };
}

export function loadPlayerState(
  storage: StorageLike | null = getSafeStorage(),
  now: number = Date.now()
): PersistedPlayerState {
  return loadPlayerStateWithMeta(storage, now).state;
}

/** `existed` tells the player whether to trust ui.compact or fall back to the
 *  viewport default (a phone should start collapsed, a desktop expanded). */
export function loadPlayerStateWithMeta(
  storage: StorageLike | null = getSafeStorage(),
  now: number = Date.now()
): { state: PersistedPlayerState; existed: boolean } {
  if (!storage) {
    return { state: createDefaultPlayerState(), existed: false };
  }

  try {
    const raw = storage.getItem(PLAYER_STORAGE_KEY);

    if (!raw) {
      return { state: createDefaultPlayerState(), existed: false };
    }

    return { state: normalizePlayerState(JSON.parse(raw), now), existed: true };
  } catch {
    return { state: createDefaultPlayerState(), existed: false };
  }
}

export function savePlayerState(
  state: PersistedPlayerState,
  storage: StorageLike | null = getSafeStorage()
): boolean {
  if (!storage) {
    return false;
  }

  try {
    storage.setItem(PLAYER_STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function updateProgramPosition(
  state: PersistedPlayerState,
  programId: string,
  seconds: number,
  duration: number,
  now: number = Date.now()
): PersistedPlayerState {
  if (!programId || !Number.isFinite(seconds) || seconds < 0) {
    return state;
  }

  const nextPositions = {
    ...state.positions,
    [programId]: {
      seconds: Math.round(seconds),
      duration: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : 0,
      updatedAt: now
    }
  };

  const pruned = Object.fromEntries(
    Object.entries(nextPositions)
      .sort((left, right) => right[1].updatedAt - left[1].updatedAt)
      .slice(0, POSITION_MAX_ENTRIES)
  );

  return { ...state, positions: pruned };
}

export function readResumeSeconds(
  state: PersistedPlayerState,
  programId: string,
  duration: number
): number | null {
  const position = state.positions[programId];

  if (!position || position.seconds <= 1 || (position.duration > 0 && position.seconds >= position.duration - 1)) {
    return null;
  }

  const upperBound = Number.isFinite(duration) && duration > 0 ? duration - 1 : position.seconds;

  if (upperBound <= 0) {
    return null;
  }

  return Math.min(position.seconds, upperBound);
}

export type ThrottledCallback = (() => void) & { flush: () => void };

/**
 * Throttle a callback so the position write does not run on every timeupdate.
 * `flush()` runs a pending write immediately (pause / pagehide / unmount).
 */
export function createThrottledCallback(
  callback: () => void,
  intervalMs: number
): ThrottledCallback {
  let lastRunAt = 0;
  let pending = false;

  const run = () => {
    lastRunAt = Date.now();
    pending = false;
    callback();
  };

  const throttled = (() => {
    if (Date.now() - lastRunAt >= intervalMs) {
      run();
      return;
    }

    pending = true;
  }) as ThrottledCallback;

  throttled.flush = () => {
    if (pending) {
      run();
    }
  };

  return throttled;
}
