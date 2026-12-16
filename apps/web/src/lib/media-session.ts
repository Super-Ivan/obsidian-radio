export type MediaSessionHandlers = {
  onPlay: () => void;
  onPause: () => void;
  onSeekBackward: () => void;
  onSeekForward: () => void;
  onSeekTo: (timeSeconds: number) => void;
  onPreviousTrack: () => void;
  onNextTrack: () => void;
};

export type NowPlayingMetadata = {
  title: string;
  album?: string;
  artworkUrl?: string;
};

const APP_NAME = "黑曜石电台";

type MediaSessionLike = {
  metadata: unknown;
  setActionHandler: (action: string, handler: ((details?: unknown) => void) | null) => void;
  setPositionState?: (state?: { duration: number; position: number; playbackRate: number }) => void;
};

function getMediaSession(): MediaSessionLike | null {
  if (typeof navigator === "undefined") {
    return null;
  }

  const session = (navigator as Navigator & { mediaSession?: MediaSessionLike }).mediaSession;

  return session ?? null;
}

export function isMediaSessionSupported(): boolean {
  return getMediaSession() !== null;
}

export function createArtwork(artworkUrl: string | undefined, sizes = "512x512") {
  if (!artworkUrl) {
    return [];
  }

  return [{ src: artworkUrl, sizes, type: "image/png" }];
}

export function updateNowPlayingMetadata(metadata: NowPlayingMetadata | null): void {
  const session = getMediaSession();

  if (!session) {
    return;
  }

  if (!metadata) {
    session.metadata = null;
    return;
  }

  const MediaMetadataCtor = (window as Window & { MediaMetadata?: new (init: unknown) => unknown })
    .MediaMetadata;

  if (typeof MediaMetadataCtor !== "function") {
    return;
  }

  session.metadata = new MediaMetadataCtor({
    title: metadata.title,
    artist: APP_NAME,
    album: metadata.album ?? APP_NAME,
    artwork: createArtwork(metadata.artworkUrl)
  });
}

const MEDIA_SESSION_ACTIONS = [
  "play",
  "pause",
  "seekbackward",
  "seekforward",
  "seekto",
  "previoustrack",
  "nexttrack"
];

export function attachMediaSessionHandlers(handlers: MediaSessionHandlers): () => void {
  const session = getMediaSession();

  if (!session) {
    return () => undefined;
  }

  const register = (action: string, handler: (details?: unknown) => void) => {
    try {
      session.setActionHandler(action, handler);
    } catch {
      // Some browsers reject unsupported actions; ignore them individually.
    }
  };

  register("play", () => handlers.onPlay());
  register("pause", () => handlers.onPause());
  register("seekbackward", () => handlers.onSeekBackward());
  register("seekforward", () => handlers.onSeekForward());
  register("seekto", (details) => {
    const seekTime = (details as { seekTime?: number } | undefined)?.seekTime;

    if (typeof seekTime === "number" && Number.isFinite(seekTime)) {
      handlers.onSeekTo(seekTime);
    }
  });
  register("previoustrack", () => handlers.onPreviousTrack());
  register("nexttrack", () => handlers.onNextTrack());

  return () => {
    for (const action of MEDIA_SESSION_ACTIONS) {
      try {
        session.setActionHandler(action, null);
      } catch {
        // ignore
      }
    }
  };
}

/** setPositionState throws when the position/duration pair is inconsistent. */
export function updatePositionState(
  position: number,
  duration: number,
  playbackRate: number
): void {
  const session = getMediaSession();

  if (!session?.setPositionState) {
    return;
  }

  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position)) {
    return;
  }

  const safePosition = Math.min(Math.max(0, position), duration);

  try {
    session.setPositionState({
      duration,
      position: safePosition,
      playbackRate: Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1
    });
  } catch {
    // ignore invalid state transitions
  }
}

export type PositionStateThrottle = {
  push: (position: number, duration: number, playbackRate: number) => void;
  reset: () => void;
};

/** Throttle setPositionState to roughly once per second (spec recommendation). */
export function createPositionStateThrottle(intervalMs = 1000): PositionStateThrottle {
  let lastRunAt = 0;

  return {
    push(position, duration, playbackRate) {
      const now = Date.now();

      if (now - lastRunAt < intervalMs) {
        return;
      }

      lastRunAt = now;
      updatePositionState(position, duration, playbackRate);
    },
    reset() {
      lastRunAt = 0;
    }
  };
}

export function clearMediaSession(): void {
  const session = getMediaSession();

  if (!session) {
    return;
  }

  session.metadata = null;

  for (const action of MEDIA_SESSION_ACTIONS) {
    try {
      session.setActionHandler(action, null);
    } catch {
      // ignore
    }
  }
}
