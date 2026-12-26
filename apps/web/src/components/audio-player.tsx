import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  attachMediaSessionHandlers,
  clearMediaSession,
  createPositionStateThrottle,
  updateNowPlayingMetadata
} from "../lib/media-session";
import {
  createThrottledCallback,
  loadPlayerStateWithMeta,
  PLAYBACK_RATES,
  readResumeSeconds,
  savePlayerState,
  updateProgramPosition,
  type PersistedPlayerState,
  type PlaybackRate,
  type SleepMode,
  type SleepState
} from "../lib/player-storage";
import {
  buildChapters,
  expandTranscriptSegments,
  getActiveChapterIndex,
  getActiveTranscriptSegment
} from "../lib/transcript";
import type { ProgramRecord } from "../program";
import { Icon, Cover, Signal } from "./station";
import { useProgramTranscript } from "../lib/use-program-transcript";
import { TranscriptPanel, type TranscriptTab } from "./player-transcript-panel";

type AudioPlayerProps = {
  immersive?: boolean;
  onImmerse?: (active: boolean) => void;
  onPlayingChange?: (id: string | null) => void;
  program: ProgramRecord | null;
  programs: ProgramRecord[];
  autoplayRequest: {
    programId: string;
    token: number;
    pause?: boolean;
  } | null;
  onSelectProgram: (program: ProgramRecord, options?: { autoplay?: boolean }) => void;
};

type Transport = "idle" | "playing" | "paused" | "ended";

const POSITION_WRITE_INTERVAL_MS = 5000;
const SLEEP_FADE_STEPS = 8;
const SLEEP_FADE_STEP_MS = 1000;
const SKIP_SECONDS = 15;

export function shouldStartInCompactMode() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(max-width: 719px)").matches
  );
}

function safelyPauseAudio(audio: HTMLAudioElement | null) {
  if (!audio) {
    return;
  }

  try {
    audio.pause();
  } catch {
    // jsdom does not implement media pause/play completely.
  }
}

const previewSelector = "audio[data-radio-preview]";
function pausePreviews() {
  for (const preview of document.querySelectorAll<HTMLAudioElement>(previewSelector)) {
    if (!preview.paused) safelyPauseAudio(preview);
  }
}

export function formatPlaybackTime(totalSeconds: number) {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) {
    return "00:00";
  }

  const roundedSeconds = Math.floor(totalSeconds);
  const hours = Math.floor(roundedSeconds / 3600);
  const minutes = Math.floor((roundedSeconds % 3600) / 60);
  const seconds = roundedSeconds % 60;

  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function formatRemainingTime(currentSeconds: number, durationSeconds: number) {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return "-00:00";
  }

  return `-${formatPlaybackTime(Math.max(0, durationSeconds - currentSeconds))}`;
}

function formatProgramAlbum(program: ProgramRecord | null): string {
  const rawDate = program?.updatedAt ?? program?.createdAt;

  if (!rawDate) {
    return "黑曜石电台";
  }

  const date = new Date(rawDate);

  if (Number.isNaN(date.getTime())) {
    return "黑曜石电台";
  }

  return date.toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
}

export function AudioPlayer({
  program,
  programs,
  autoplayRequest,
  immersive,
  onImmerse,
  onPlayingChange,
  onSelectProgram
}: AudioPlayerProps) {
  const [initialPlayerState] = useState(() => loadPlayerStateWithMeta());
  const [audioError,setAudioError]=useState("");
  const [transport, setTransport] = useState<Transport>("idle");
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [currentTimeSeconds, setCurrentTimeSeconds] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<PlaybackRate>(initialPlayerState.state.rate as PlaybackRate);
  const [volume, setVolume] = useState(initialPlayerState.state.volume);
  const [isTranscriptOpen, setIsTranscriptOpen] = useState(false);
  const [isCompact, setIsCompact] = useState(() =>
    initialPlayerState.existed
      ? initialPlayerState.state.ui.compact
      : shouldStartInCompactMode()
  );
  const [transcriptTab, setTranscriptTab] = useState<TranscriptTab>("current-script");
  const [autoplayNext, setAutoplayNext] = useState(initialPlayerState.state.autoplayNext ?? true);
  const [sleep, setSleep] = useState<SleepState>(() => {
    const storedSleep = initialPlayerState.state.sleep;

    if (
      storedSleep.mode === "minutes" &&
      typeof storedSleep.endsAt === "number" &&
      storedSleep.endsAt <= Date.now()
    ) {
      return { mode: "off" };
    }

    return storedSleep;
  });
  const [sleepRemainingSeconds, setSleepRemainingSeconds] = useState<number | null>(null);
  const [isChaptersOpen, setIsChaptersOpen] = useState(false);
  const [isSleepMenuOpen, setIsSleepMenuOpen] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const speechRef = useRef<SpeechSynthesisUtterance | null>(null);
  const loadedUrlRef = useRef<string | null>(null);
  const dockRef = useRef<HTMLElement | null>(null);
  const handledAutoplayTokenRef = useRef<number | null>(null);
  const persistedStateRef = useRef<PersistedPlayerState>({ ...initialPlayerState.state, ui: {compact:isCompact} });
  const fadeTimerRef = useRef<number | null>(null);
  const positionStateThrottleRef = useRef(createPositionStateThrottle());
  const liveClockRef = useRef({ currentTimeSeconds: 0, durationSeconds: 0 });
  const programRef = useRef<ProgramRecord | null>(program);
  const versionedAudioUrl =
    program?.audioUrl && program.updatedAt
      ? `${program.audioUrl}?v=${encodeURIComponent(program.updatedAt)}`
      : program?.audioUrl ?? null;

  programRef.current = program;
  liveClockRef.current = { currentTimeSeconds, durationSeconds };

  const isPlaying = transport === "playing";
  useEffect(() => {
    onPlayingChange?.(isPlaying ? program?.id ?? null : null);
  }, [isPlaying, program?.id, onPlayingChange]);

  const { transcript, failed, retry } = useProgramTranscript(program);

  const persistPlayerState = useCallback((patch: Partial<PersistedPlayerState>) => {
    const nextState = { ...persistedStateRef.current, ...patch };
    persistedStateRef.current = nextState;
    savePlayerState(nextState);
    return nextState;
  }, []);

  const persistPosition = useCallback((seconds: number, duration: number, id = programRef.current?.id) => {
    if (!id) return;
    const nextState = updateProgramPosition(
      persistedStateRef.current,
      id,
      seconds,
      duration
    );
    persistedStateRef.current = nextState;
    savePlayerState(nextState);
  }, []);

  // Keep the episode ID with the sample. A pending write can be flushed
  // after React has already rendered the next episode.
  const sampleRef = useRef<{ id: string; seconds: number; duration: number } | null>(null);
  const writePositionThrottledRef = useRef<ReturnType<typeof createThrottledCallback> | null>(null);

  if (writePositionThrottledRef.current === null) {
    writePositionThrottledRef.current = createThrottledCallback(() => {
      const sample = sampleRef.current;
      if (sample) persistPosition(sample.seconds, sample.duration, sample.id);
    }, POSITION_WRITE_INTERVAL_MS);
  }

  useEffect(() => () => writePositionThrottledRef.current?.flush(), [program?.id]);

  const previewText = useMemo(() => {
    if (!program) {
      return null;
    }

    return `${program.title}。${program.summary}`;
  }, [program]);

  const transcriptSegments = useMemo(
    () => expandTranscriptSegments(transcript?.segments ?? []),
    [transcript?.segments]
  );
  const activeTranscriptSegment = useMemo(
    () => getActiveTranscriptSegment(transcriptSegments, currentTimeSeconds, durationSeconds),
    [currentTimeSeconds, durationSeconds, transcriptSegments]
  );
  const chapters = useMemo(
    () => buildChapters(transcript?.segments ?? [], durationSeconds),
    [durationSeconds, transcript?.segments]
  );
  const activeChapterIndex = useMemo(
    () => getActiveChapterIndex(chapters, currentTimeSeconds),
    [chapters, currentTimeSeconds]
  );
  const hasReadableTranscript = program?.status === "ready" && transcriptSegments.length > 0;
  const isFailedWithoutAudio = program?.status === "failed" && !versionedAudioUrl;
  const canUseVoicePreview = Boolean(
    program && !versionedAudioUrl && !isFailedWithoutAudio && previewText
  );
  const canStartPlayback = Boolean(program && (versionedAudioUrl || canUseVoicePreview));
  const progressPercent =
    durationSeconds > 0
      ? Math.min(100, Math.max(0, (currentTimeSeconds / durationSeconds) * 100))
      : 0;

  const stopSleepFade = useCallback(() => {
    if (fadeTimerRef.current !== null) {
      window.clearInterval(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
  }, []);

  const cancelSpeech = useCallback(() => {
    if (!speechRef.current) return;
    // Some browsers deliver the canceled utterance's callbacks after a new play.
    speechRef.current = null;
    window.speechSynthesis.cancel();
  }, []);

  useEffect(() => {
    // Native play does not bubble. Take focus only once a preview actually
    // starts, so a failed or blocked audition leaves the program playing.
    const onPreviewPlay = (event: Event) => {
      const preview = event.target;
      if (!(preview instanceof HTMLAudioElement) || !preview.matches(previewSelector) || preview.paused) return;
      const audio = audioRef.current;
      if (audio && !audio.paused) safelyPauseAudio(audio);
      if (speechRef.current) {
        cancelSpeech();
        setTransport("paused");
      }
    };
    document.addEventListener("play", onPreviewPlay, true);
    return () => document.removeEventListener("play", onPreviewPlay, true);
  }, [cancelSpeech]);

  const beginSleepFadeOut = useCallback(() => {
    const audio = audioRef.current;

    if (!audio) {
      cancelSpeech();
      setTransport("paused");
      setSleep({ mode: "off" });
      setSleepRemainingSeconds(null);
      persistPlayerState({ sleep: { mode: "off" } });
      return;
    }

    const startVolume = audio.volume;
    let step = 0;

    stopSleepFade();
    fadeTimerRef.current = window.setInterval(() => {
      step += 1;
      audio.volume = Math.max(0, startVolume * (1 - step / SLEEP_FADE_STEPS));

      if (step >= SLEEP_FADE_STEPS) {
        stopSleepFade();
        safelyPauseAudio(audio);
        audio.volume = startVolume;
        setTransport("paused");
        setSleep({ mode: "off" });
        setSleepRemainingSeconds(null);
        persistPlayerState({ sleep: { mode: "off" } });
        writePositionThrottledRef.current?.flush();
      }
    }, SLEEP_FADE_STEP_MS);
  }, [cancelSpeech, persistPlayerState, stopSleepFade]);

  const clearSleep = useCallback(() => {
    stopSleepFade();
    setSleepRemainingSeconds(null);
    setSleep({ mode: "off" });
    persistPlayerState({ sleep: { mode: "off" } });

    if (audioRef.current) {
      audioRef.current.volume = volume;
    }
  }, [persistPlayerState, stopSleepFade, volume]);

  useEffect(() => {
    setIsTranscriptOpen(false);
    setTranscriptTab("current-script");
    setIsChaptersOpen(false);
    setIsSleepMenuOpen(false);

    cancelSpeech();

    setAudioError("");
    loadedUrlRef.current = null;
    setTransport("idle");
    setDurationSeconds(0);
    setCurrentTimeSeconds(0);

    const audio = audioRef.current;

    if (audio && (!audio.paused || audio.currentTime > 0)) {
      safelyPauseAudio(audio);
      audio.currentTime = 0;
    }

    if (program) {
      persistPlayerState({ lastProgramId: program.id });
      updateNowPlayingMetadata({
        title: program.title,
        album: formatProgramAlbum(program)
      });

      if (typeof document !== "undefined") {
        document.title = `${program.title} · 黑曜石电台`;
      }
    }
  }, [cancelSpeech, persistPlayerState, program?.id, versionedAudioUrl]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }

    persistPlayerState({ rate: playbackRate });
  }, [persistPlayerState, playbackRate, versionedAudioUrl]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = volume;
    }

    persistPlayerState({ volume });
  }, [persistPlayerState, volume]);

  useEffect(() => {
    if (!sleep.endsAt || sleep.mode !== "minutes") {
      setSleepRemainingSeconds(null);
      return;
    }

    const endsAt = sleep.endsAt;

    const tick = () => {
      const remaining = Math.max(0, Math.round((endsAt - Date.now()) / 1000));
      setSleepRemainingSeconds(remaining);

      if (remaining <= 0 && fadeTimerRef.current === null) {
        beginSleepFadeOut();
      }
    };

    tick();
    const intervalId = window.setInterval(tick, 1000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [beginSleepFadeOut, sleep.endsAt, sleep.mode]);

  useEffect(() => {
    return () => {
      stopSleepFade();

      cancelSpeech();

      writePositionThrottledRef.current?.flush();
      clearMediaSession();
    };
  }, [cancelSpeech, stopSleepFade]);

  const saveCurrentPosition = useCallback(() => {
    writePositionThrottledRef.current?.flush();
    const audio = audioRef.current;
    const { durationSeconds } = liveClockRef.current;
    if (audio && loadedUrlRef.current && durationSeconds > 0) persistPosition(audio.currentTime, durationSeconds);
  }, [persistPosition]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") saveCurrentPosition();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", saveCurrentPosition);

    return () => {
      window.removeEventListener("pagehide", saveCurrentPosition);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [saveCurrentPosition]);

  const applyCurrentTime = useCallback((seconds: number) => {
    const audio = audioRef.current;

    if (!audio || !Number.isFinite(seconds)) {
      return;
    }

    audio.currentTime = Math.max(0, seconds);
    setCurrentTimeSeconds(Math.max(0, seconds));
    positionStateThrottleRef.current.reset();
  }, []);

  const startPlayback = useCallback(async () => {
    if (!program) {
      return;
    }

    if (versionedAudioUrl && audioRef.current) {
      const audio = audioRef.current;
      try {
        setAudioError("");
        if (audio.error) {
          loadedUrlRef.current = null;
          audio.load();
        }
        await audio.play();
        if (audio !== audioRef.current || programRef.current?.id !== program.id) return;
        setTransport("playing");
        positionStateThrottleRef.current.reset();
      } catch (error) {
        if (audio !== audioRef.current || programRef.current?.id !== program.id) return;
        if ((error as Error)?.name !== "AbortError") setAudioError("播放失败，请点播放键重试，或刷新后重新登录。");
        setTransport("paused");
      }
      return;
    }

    if (
      isFailedWithoutAudio ||
      !previewText ||
      !("speechSynthesis" in window) ||
      typeof SpeechSynthesisUtterance === "undefined"
    ) {
      return;
    }

    if (transport === "playing") {
      cancelSpeech();
      setTransport("paused");
      return;
    }

    const utterance = new SpeechSynthesisUtterance(previewText);
    utterance.lang = "zh-CN";
    utterance.rate = playbackRate;
    utterance.onend = () => {
      if (speechRef.current !== utterance) return;
      speechRef.current = null;
      setTransport("ended");
    };
    utterance.onerror = () => {
      if (speechRef.current !== utterance) return;
      speechRef.current = null;
      setTransport("paused");
    };

    cancelSpeech();
    pausePreviews();
    speechRef.current = utterance;
    window.speechSynthesis.speak(utterance);
    setTransport("playing");
  }, [cancelSpeech, isFailedWithoutAudio, playbackRate, previewText, program, transport, versionedAudioUrl]);

  useEffect(() => {
    if (!program || !autoplayRequest || autoplayRequest.programId !== program.id) {
      return;
    }

    if (handledAutoplayTokenRef.current === autoplayRequest.token) {
      return;
    }

    handledAutoplayTokenRef.current = autoplayRequest.token;
    if (autoplayRequest.pause) {
      if (audioRef.current) safelyPauseAudio(audioRef.current);
      else cancelSpeech();
      setTransport("paused");
      saveCurrentPosition();
      return;
    }
    void startPlayback();
  }, [autoplayRequest, cancelSpeech, program, playbackRate, previewText, startPlayback, saveCurrentPosition, versionedAudioUrl]);

  const togglePlayback = useCallback(async () => {
    if (!program) {
      return;
    }

    if (transport === "playing") {
      if (versionedAudioUrl && audioRef.current) {
        safelyPauseAudio(audioRef.current);
      } else {
        cancelSpeech();
      }

      setTransport("paused");
      saveCurrentPosition();
      return;
    }

    await startPlayback();
  }, [cancelSpeech, program, saveCurrentPosition, startPlayback, transport, versionedAudioUrl]);

  const seekTo = useCallback(
    (nextSeconds: number) => {
      const duration = liveClockRef.current.durationSeconds;
      if (!loadedUrlRef.current || duration <= 0 || !Number.isFinite(nextSeconds)) return;
      const target = Math.max(0, Math.min(duration, nextSeconds));
      writePositionThrottledRef.current?.flush();
      applyCurrentTime(target);
      persistPosition(target, duration);
    },
    [applyCurrentTime, persistPosition]
  );

  const handleSeek = (nextValue: string) => {
    const nextTime = Number(nextValue);

    if (Number.isFinite(nextTime)) {
      seekTo(nextTime);
    }
  };

  const skipBy = useCallback(
    (offsetSeconds: number) => {
      const { currentTimeSeconds: current, durationSeconds: duration } = liveClockRef.current;
      const nextTime = Math.max(
        0,
        Math.min(duration > 0 ? duration : Number.POSITIVE_INFINITY, current + offsetSeconds)
      );

      seekTo(nextTime);
    },
    [seekTo]
  );

  // Explicitly selecting a draft may preview its summary. Queue traversal
  // should never switch to a browser speech preview or open archived items.
  const { previousProgram, nextProgram } = useMemo(() => {
    const index = programs.findIndex((item) => item.id === program?.id);
    const adjacent = (step: number) => {
      if (index < 0) return null;
      for (let i = index + step; i >= 0 && i < programs.length; i += step) {
        const item = programs[i];
        if (item?.status === "ready" && item.audioUrl && !item.archivedAt) return item;
      }
      return null;
    };
    return { previousProgram: adjacent(-1), nextProgram: adjacent(1) };
  }, [program?.id, programs]);

  const goToNextProgram = useCallback(() => {
    if (!nextProgram) {
      return;
    }

    saveCurrentPosition();
    onSelectProgram(nextProgram, { autoplay: true });
  }, [nextProgram, onSelectProgram, saveCurrentPosition]);

  const goToPreviousProgram = useCallback(() => {
    if (!previousProgram) {
      return;
    }

    saveCurrentPosition();
    onSelectProgram(previousProgram, { autoplay: true });
  }, [onSelectProgram, previousProgram, saveCurrentPosition]);

  const handleEnded = useCallback(() => {
    setTransport("ended");
    writePositionThrottledRef.current?.flush();
    if (durationSeconds > 0) persistPosition(durationSeconds, durationSeconds);

    if (sleep.mode === "afterTrack") {
      clearSleep();
      return;
    }

    if (autoplayNext && nextProgram) {
      onSelectProgram(nextProgram, { autoplay: true });
    }
  }, [autoplayNext, clearSleep, durationSeconds, nextProgram, onSelectProgram, persistPosition, sleep.mode]);

  useEffect(() => {
    // The page must reserve exactly as much space as the dock currently takes,
    // otherwise the expanded player covers the tail of the program list.
    const root = document.documentElement;
    const dock = dockRef.current;

    if (!dock || typeof ResizeObserver === "undefined") {
      root.style.setProperty("--dock-visible-height", isCompact ? "var(--dock-h)" : "248px");
      return () => {
        root.style.removeProperty("--dock-visible-height");
      };
    }

    const update = () => {
      root.style.setProperty("--dock-visible-height", `${dock.offsetHeight}px`);
    };

    update();
    const observer = new ResizeObserver(update);
    observer.observe(dock);

    return () => {
      observer.disconnect();
    };
  }, [isCompact]);

  useEffect(() => {
    if (!isPlaying || !program) {
      return;
    }

    updateNowPlayingMetadata({
      title: program.title,
      album: formatProgramAlbum(program)
    });
  }, [isPlaying, program]);

  useEffect(() => {
    const detach = attachMediaSessionHandlers({
      onPlay: () => {
        void startPlayback();
      },
      onPause: () => {
        if (audioRef.current) {
          safelyPauseAudio(audioRef.current);
        } else {
          cancelSpeech();
        }

        setTransport("paused");
        saveCurrentPosition();
      },
      onSeekBackward: () => skipBy(-SKIP_SECONDS),
      onSeekForward: () => skipBy(SKIP_SECONDS),
      onSeekTo: (timeSeconds: number) => seekTo(timeSeconds),
      onPreviousTrack: goToPreviousProgram,
      onNextTrack: goToNextProgram
    });

    return detach;
  }, [cancelSpeech, goToNextProgram, goToPreviousProgram, saveCurrentPosition, seekTo, skipBy, startPlayback]);

  useEffect(() => {
    if (durationSeconds <= 0) {
      return;
    }

    positionStateThrottleRef.current.push(currentTimeSeconds, durationSeconds, playbackRate);
  }, [currentTimeSeconds, durationSeconds, playbackRate]);

  const handleSleepSelect = (mode: SleepMode, minutes?: number) => {
    setIsSleepMenuOpen(false);

    if (mode === "off") {
      clearSleep();
      return;
    }

    if (mode === "afterTrack") {
      setSleepRemainingSeconds(null);
      setSleep({ mode: "afterTrack" });
      persistPlayerState({ sleep: { mode: "afterTrack" } });
      return;
    }

    const endsAt = Date.now() + (minutes ?? 30) * 60 * 1000;
    setSleep({ mode: "minutes", minutes, endsAt });
    persistPlayerState({ sleep: { mode: "minutes", minutes, endsAt } });
  };

  const sleepLabel =
    sleep.mode === "afterTrack"
      ? "播完本集"
      : sleep.mode === "minutes"
        ? `睡眠 ${sleepRemainingSeconds === null ? "--:--" : formatPlaybackTime(sleepRemainingSeconds)}`
        : "睡眠定时";

  const closeTranscriptPanel = () => {
    setIsTranscriptOpen(false);
  };

  const handleToggleCompact = () => {
    setIsCompact((previousValue) => {
      const nextValue = !previousValue;

      if (nextValue) {
        setIsTranscriptOpen(false);
        setIsChaptersOpen(false);
        setIsSleepMenuOpen(false);
      }

      persistPlayerState({ ui: { compact: nextValue } });
      return nextValue;
    });
  };

  const closeRoom = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!immersive) return;
    if (!program) {
      onImmerse?.(false);
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (isTranscriptOpen) setIsTranscriptOpen(false);
      else if (isSleepMenuOpen) setIsSleepMenuOpen(false);
      else if (isChaptersOpen) setIsChaptersOpen(false);
      else onImmerse?.(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [immersive, program?.id, onImmerse, isTranscriptOpen, isSleepMenuOpen, isChaptersOpen]);

  useEffect(() => {
    if (!immersive) return;
    const previous = document.activeElement;
    closeRoom.current?.focus();
    return () => {
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    };
  }, [immersive]);

  const title = program?.title ?? "等待可播放节目";
  const displayMeta = versionedAudioUrl
    ? "音频文件已就绪"
    : isFailedWithoutAudio
      ? "该节目生成失败，暂无可播放音频"
      : program
        ? "当前仅支持浏览器中文语音预听"
        : "先生成一条节目后再开始播放";
  const displayPlayLabel = versionedAudioUrl
    ? isPlaying
      ? "暂停节目"
      : audioError ? "重试播放" : "播放节目"
    : isFailedWithoutAudio
      ? "节目生成失败"
      : isPlaying
        ? "暂停预听"
        : "播放预听";
  const transportLabel = isPlaying ? "正在播放" : transport === "ended" ? "已播完"
    : currentTimeSeconds > 1 && currentTimeSeconds < durationSeconds - 1
      ? `续听 · ${formatPlaybackTime(currentTimeSeconds)}` : "已暂停";

  const transcriptPanelText =
    transcriptTab === "current-script"
      ? activeTranscriptSegment?.spokenText ?? "当前节目还没有可显示的口播段。"
      : transcriptTab === "source-note"
        ? activeTranscriptSegment?.sourceText ?? "当前节目还没有可显示的原文。"
        : transcript?.fullScript ?? "当前节目还没有全文。";

  return (
    <>
      {immersive && (
        <section className="listening-room" aria-label="沉浸收听">
          <div className="room-heading">
            <Signal active={isPlaying} />
            <strong>{title}</strong>
            <button type="button" ref={closeRoom} aria-label="退出沉浸收听" onClick={() => onImmerse?.(false)}>
              <Icon name="close" />
            </button>
          </div>
          <div className="room-script" tabIndex={0} key={`${program?.id}-${activeTranscriptSegment?.index}`}>
            <p>{activeTranscriptSegment?.spokenText || program?.summary || title}</p>
          </div>
        </section>
      )}
      <aside
        className="player-dock"
        aria-label="Audio player"
        data-compact={isCompact}
        data-empty={!program}
        ref={dockRef}
      >
        {audioError && <div role="alert" className="audio-error">{audioError}</div>}
        <div className="player-dock__body">
          <div className="player-dock__progress-track" aria-hidden="true" data-active={isCompact}>
            <span style={{ width: `${progressPercent}%` }} />
          </div>

          <div className="player-dock__header">
            <Cover title={title} />
            <div className="player-dock__details">
              <p className="player-dock__label">{transportLabel}</p>
              <strong>{title}</strong>
              {failed && <button type="button" className="action-pill" onClick={retry}>重试加载文稿</button>}
              <p className="player-dock__meta">{displayMeta}</p>
              {activeChapterIndex >= 0 && chapters[activeChapterIndex] ? (
                <p className="player-dock__chapter-hint">
                  {`第 ${activeChapterIndex + 1} 章 · ${chapters[activeChapterIndex].title}`}
                </p>
              ) : null}
            </div>

            <button
              type="button"
              className="player-dock__icon-button"
              aria-label="toggle compact player"
              aria-pressed={isCompact}
              onClick={handleToggleCompact}
            >
              <Icon name={isCompact ? "up" : "down"} />
              <span className="sr-only">{isCompact ? "展开" : "收起"}</span>
            </button>
          </div>

          {!isCompact ? (
            <>
              <div className="player-dock__timeline">
                <label className="sr-only" htmlFor="player-progress">
                  播放进度
                </label>
                <input
                  id="player-progress"
                  aria-label="播放进度"
                  aria-valuetext={`已播放 ${formatPlaybackTime(currentTimeSeconds)}，共 ${formatPlaybackTime(durationSeconds)}`}
                  className="player-dock__range"
                  type="range"
                  min="0"
                  max={durationSeconds > 0 ? durationSeconds : 0}
                  step="1"
                  value={Math.min(currentTimeSeconds, durationSeconds || currentTimeSeconds)}
                  onChange={(event) => handleSeek(event.target.value)}
                  disabled={!versionedAudioUrl || durationSeconds === 0}
                />
                <div className="player-dock__timeline-meta">
                  <span>{`${formatPlaybackTime(currentTimeSeconds)} / ${formatPlaybackTime(durationSeconds)}`}</span>
                  <span className="player-dock__remaining">
                    {formatRemainingTime(currentTimeSeconds, durationSeconds)}
                  </span>
                  <label className="player-dock__speed">
                    <span className="sr-only">播放速度</span>
                    <select
                      aria-label="播放速度"
                      value={String(playbackRate)}
                      onChange={(event) =>
                        setPlaybackRate(Number(event.target.value) as PlaybackRate)
                      }
                    >
                      {PLAYBACK_RATES.map((rate) => (
                        <option key={rate} value={rate}>
                          {`${rate}`.replace(/\.0$/, "")}x
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>

              <div className="player-dock__chips">
                <button
                  type="button"
                  className="player-dock__chip"
                  aria-label="后退 15 秒"
                  onClick={() => skipBy(-SKIP_SECONDS)}
                  disabled={!versionedAudioUrl || !durationSeconds}
                >
                  -15s
                </button>
                <button
                  type="button"
                  className="player-dock__chip"
                  aria-label="前进 15 秒"
                  onClick={() => skipBy(SKIP_SECONDS)}
                  disabled={!versionedAudioUrl || !durationSeconds}
                >
                  +15s
                </button>
                <button
                  type="button"
                  className="player-dock__chip"
                  aria-expanded={isSleepMenuOpen}
                  aria-label="睡眠定时"
                  onClick={() => setIsSleepMenuOpen((value) => !value)}
                >
                  {sleepLabel}
                </button>
                <button
                  type="button"
                  className="player-dock__chip"
                  aria-pressed={autoplayNext}
                  aria-label="自动连播"
                  onClick={() => {
                    setAutoplayNext(!autoplayNext);
                    persistPlayerState({ autoplayNext: !autoplayNext });
                  }}
                >
                  自动连播
                </button>
                {onImmerse && !immersive && versionedAudioUrl && (
                  <button type="button" className="player-dock__chip" aria-label="打开沉浸模式"
                    title="沉浸模式" onClick={() => onImmerse(true)}>
                    <Icon name="focus" size={16} />
                  </button>
                )}
                {chapters.length > 0 ? (
                  <button
                    type="button"
                    className="player-dock__chip"
                    aria-expanded={isChaptersOpen}
                    aria-label="章节"
                    onClick={() => setIsChaptersOpen((value) => !value)}
                  >
                    {`章节 ${chapters.length}`}
                  </button>
                ) : null}
                {hasReadableTranscript ? (
                  <button
                    type="button"
                    className="player-dock__chip"
                    aria-label="toggle transcript panel"
                    aria-expanded={isTranscriptOpen}
                    onClick={() => setIsTranscriptOpen((value) => !value)}
                  >
                    {isTranscriptOpen ? "收起文本" : "查看文本"}
                  </button>
                ) : null}
              </div>

              {isSleepMenuOpen ? (
                <div className="player-dock__sheet" role="menu" aria-label="睡眠定时选项">
                  {[
                    { key: "off", label: "关闭定时" },
                    { key: "afterTrack", label: "播完本集" },
                    { key: "15", label: "15 分钟后" },
                    { key: "30", label: "30 分钟后" },
                    { key: "60", label: "60 分钟后" }
                  ].map((option) => (
                    <button
                      key={option.key}
                      type="button"
                      role="menuitem"
                      className="player-dock__sheet-item"
                      onClick={() => {
                        if (option.key === "off") {
                          handleSleepSelect("off");
                          return;
                        }

                        if (option.key === "afterTrack") {
                          handleSleepSelect("afterTrack");
                          return;
                        }

                        handleSleepSelect("minutes", Number(option.key));
                      }}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              ) : null}

              {isChaptersOpen && chapters.length > 0 ? (
                <ol className="player-dock__chapters" aria-label="章节列表">
                  {chapters.map((chapter) => (
                    <li key={chapter.index}>
                      <button
                        type="button"
                        className="player-dock__chapter"
                        data-active={chapter.index === activeChapterIndex}
                        onClick={() => {
                          seekTo(chapter.startSeconds);
                          setIsChaptersOpen(false);
                        }}
                      >
                        <span className="player-dock__chapter-time">
                          {formatPlaybackTime(chapter.startSeconds)}
                        </span>
                        <span className="player-dock__chapter-title">{chapter.title}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              ) : null}
            </>
          ) : null}

          <div className="player-dock__footer">
            <button
              type="button"
              className="player-dock__icon-button player-dock__volume-toggle"
              aria-label={volume > 0 ? "静音" : "取消静音"}
              onClick={() => setVolume((value) => (value > 0 ? 0 : 1))}
            >
              <Icon name={volume > 0 ? "volume" : "mute"} />
            </button>

            <div className="player-dock__controls">
              <button
                type="button"
                aria-label="上一条"
                onClick={goToPreviousProgram}
                disabled={!previousProgram}
              >
                <Icon name="prev" />
              </button>
              <button
                type="button"
                className="player-dock__play"
                aria-label={displayPlayLabel}
                onClick={() => void togglePlayback()}
                disabled={!canStartPlayback}
              >
                <Icon name={isPlaying ? "pause" : "play"} size={23} />
              </button>
              <button
                type="button"
                aria-label="下一条"
                onClick={goToNextProgram}
                disabled={!nextProgram}
              >
                <Icon name="next" />
              </button>
            </div>
          </div>
        </div>

        {versionedAudioUrl ? (
          <audio
            ref={audioRef}
            src={versionedAudioUrl}
            preload="metadata"
            onEnded={handleEnded}
            onPause={() => {
              saveCurrentPosition();
              setTransport((current) => (current === "ended" ? current : "paused"));
            }}
            onPlay={(event) => {
              if (!event.currentTarget.paused) pausePreviews();
              setAudioError("");
              setTransport("playing");
            }}
            onLoadedMetadata={(event) => {
              const audio = event.currentTarget;
              const nextDuration = Number.isFinite(audio.duration) ? audio.duration : 0;
              loadedUrlRef.current = versionedAudioUrl;
              setDurationSeconds(nextDuration);

              const currentProgram = programRef.current;
              const resumeSeconds = currentProgram
                ? readResumeSeconds(persistedStateRef.current, currentProgram.id, nextDuration)
                : null;

              if (resumeSeconds !== null) {
                audio.currentTime = resumeSeconds;
                setCurrentTimeSeconds(resumeSeconds);
              } else {
                setCurrentTimeSeconds(audio.currentTime || 0);
              }

              audio.playbackRate = playbackRate;
              audio.volume = volume;
              positionStateThrottleRef.current.reset();
            }}
            onTimeUpdate={(event) => {
              // Loading/resetting media can emit timeupdate at zero before
              // loadedmetadata has had a chance to restore the saved offset.
              if (loadedUrlRef.current !== versionedAudioUrl || !durationSeconds) return;
              const seconds = event.currentTarget.currentTime || 0;
              liveClockRef.current = { currentTimeSeconds: seconds, durationSeconds };
              setCurrentTimeSeconds(seconds);
              if (program) {
                sampleRef.current = { id: program.id, seconds, duration: durationSeconds };
                writePositionThrottledRef.current?.();
              }
            }}
            onError={() => {
              writePositionThrottledRef.current?.flush();
              loadedUrlRef.current = null;
              setAudioError("音频未能加载，请检查网络后点播放键重试，或刷新页面重新登录。");
              setTransport("paused");
            }}
          />
        ) : null}
      </aside>

      <TranscriptPanel
        isOpen={isTranscriptOpen}
        hasReadableTranscript={hasReadableTranscript}
        sourceTitle={transcript?.sourceTitle ?? null}
        activeSegment={activeTranscriptSegment}
        tab={transcriptTab}
        onTabChange={setTranscriptTab}
        panelText={transcriptPanelText}
        onClose={closeTranscriptPanel}
      />
    </>
  );
}
