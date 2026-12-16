import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  attachMediaSessionHandlers,
  clearMediaSession,
  createPositionStateThrottle,
  isMediaSessionSupported,
  updateNowPlayingMetadata,
  updatePositionState
} from "./media-session";

type Handler = ((details?: unknown) => void) | null;

const createMediaSessionStub = () => {
  const handlers = new Map<string, Handler>();
  const setPositionState = vi.fn();

  return {
    mediaSession: {
      metadata: null as unknown,
      setActionHandler: (action: string, handler: Handler) => {
        handlers.set(action, handler);
      },
      setPositionState
    },
    handlers,
    setPositionState
  };
};

describe("media session", () => {
  let stub: ReturnType<typeof createMediaSessionStub>;

  beforeEach(() => {
    stub = createMediaSessionStub();

    Object.defineProperty(navigator, "mediaSession", {
      configurable: true,
      value: stub.mediaSession
    });

    class FakeMediaMetadata {
      constructor(public init: unknown) {}
    }

    vi.stubGlobal("MediaMetadata", FakeMediaMetadata);
  });

  afterEach(() => {
    Reflect.deleteProperty(navigator, "mediaSession");
    vi.unstubAllGlobals();
  });

  it("detects support", () => {
    expect(isMediaSessionSupported()).toBe(true);
  });

  it("publishes title / artist / album metadata", () => {
    updateNowPlayingMetadata({ title: "第 12 期 · 商业笔记", album: "11月17日" });

    expect(stub.mediaSession.metadata).toEqual({
      init: {
        title: "第 12 期 · 商业笔记",
        artist: "黑曜石电台",
        album: "11月17日",
        artwork: []
      }
    });
  });

  it("registers lock-screen actions and forwards seek details", () => {
    const handlers = {
      onPlay: vi.fn(),
      onPause: vi.fn(),
      onSeekBackward: vi.fn(),
      onSeekForward: vi.fn(),
      onSeekTo: vi.fn(),
      onPreviousTrack: vi.fn(),
      onNextTrack: vi.fn()
    };

    const detach = attachMediaSessionHandlers(handlers);

    stub.handlers.get("play")?.();
    stub.handlers.get("pause")?.();
    stub.handlers.get("seekbackward")?.();
    stub.handlers.get("seekforward")?.();
    stub.handlers.get("seekto")?.({ seekTime: 42 });
    stub.handlers.get("previoustrack")?.();
    stub.handlers.get("nexttrack")?.();

    expect(handlers.onPlay).toHaveBeenCalledTimes(1);
    expect(handlers.onPause).toHaveBeenCalledTimes(1);
    expect(handlers.onSeekBackward).toHaveBeenCalledTimes(1);
    expect(handlers.onSeekForward).toHaveBeenCalledTimes(1);
    expect(handlers.onSeekTo).toHaveBeenCalledWith(42);
    expect(handlers.onPreviousTrack).toHaveBeenCalledTimes(1);
    expect(handlers.onNextTrack).toHaveBeenCalledTimes(1);

    detach();
    expect(stub.handlers.get("play")).toBeNull();
  });

  it("ignores a seekto without a finite seekTime", () => {
    const onSeekTo = vi.fn();
    attachMediaSessionHandlers({
      onPlay: vi.fn(),
      onPause: vi.fn(),
      onSeekBackward: vi.fn(),
      onSeekForward: vi.fn(),
      onSeekTo,
      onPreviousTrack: vi.fn(),
      onNextTrack: vi.fn()
    });

    stub.handlers.get("seekto")?.({});
    expect(onSeekTo).not.toHaveBeenCalled();
  });

  it("skips position state when duration is unknown or invalid", () => {
    updatePositionState(10, 0, 1);
    updatePositionState(Number.NaN, 100, 1);
    updatePositionState(10, Number.POSITIVE_INFINITY, 1);

    expect(stub.setPositionState).not.toHaveBeenCalled();
  });

  it("clamps the position into the duration", () => {
    updatePositionState(500, 300, 1.25);

    expect(stub.setPositionState).toHaveBeenCalledWith({
      duration: 300,
      position: 300,
      playbackRate: 1.25
    });
  });

  it("throttles position updates to about once per second", () => {
    vi.useFakeTimers();
    const throttle = createPositionStateThrottle(1000);

    throttle.push(1, 100, 1);
    throttle.push(2, 100, 1);
    expect(stub.setPositionState).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1200);
    throttle.push(3, 100, 1);
    expect(stub.setPositionState).toHaveBeenCalledTimes(2);

    vi.useRealTimers();
  });

  it("clears metadata and handlers on teardown", () => {
    attachMediaSessionHandlers({
      onPlay: vi.fn(),
      onPause: vi.fn(),
      onSeekBackward: vi.fn(),
      onSeekForward: vi.fn(),
      onSeekTo: vi.fn(),
      onPreviousTrack: vi.fn(),
      onNextTrack: vi.fn()
    });
    updateNowPlayingMetadata({ title: "x" });

    clearMediaSession();

    expect(stub.mediaSession.metadata).toBeNull();
    expect(stub.handlers.get("play")).toBeNull();
  });
});
