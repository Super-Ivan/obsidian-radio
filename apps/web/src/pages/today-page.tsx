import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { loadPlayerState, readResumeSeconds } from "../lib/player-storage";
import { Icon, Cover, Signal } from "../components/station";
import { LoginCard } from "../components/login-card";
import { api, isAuthError } from "../lib/api";
import { useAuth } from "../lib/auth-context";
import type { ProgramRecord } from "../program";

const POLL_INTERVAL_MS = 15_000;

type LoadState = "loading" | "ready" | "error" | "auth";

function elapsed(seconds: number) {
  return [Math.floor(seconds / 60), seconds % 60].map((part) => String(part).padStart(2, "0")).join(":");
}

type TodayPageProps = {
  programs: ProgramRecord[];
  onProgramsChange: (programs: ProgramRecord[]) => void;
  onOpenLibrary: () => void;
  onOpenGenerate: () => void;
  onImmerse: () => void;
  onPlay: (program: ProgramRecord, options: { autoplay: boolean }) => void;
  playingId: string | null;
};

function formatProgramUpdate(value: string | null) {
  if (!value) {
    return "等待首次生成";
  }

  return new Date(value).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function getProgramModeLabel(program: ProgramRecord | null) {
  if (!program) {
    return "尚未生成";
  }

  return program.mode === "daily" ? "自动编排" : "即时节目";
}

export function TodayPage({
  programs,
  onProgramsChange,
  onOpenLibrary,
  onOpenGenerate,
  onImmerse,
  onPlay,
  playingId
}: TodayPageProps) {
  const { isAuthenticated, sessionVersion } = useAuth();
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const onProgramsChangeRef = useRef(onProgramsChange);

  onProgramsChangeRef.current = onProgramsChange;

  const loadPrograms = useCallback(async (signal: AbortSignal, showSkeleton: boolean) => {
    if (showSkeleton) {
      setLoadState("loading");
    }

    try {
      const payload = await api.listPrograms(signal);

      if (signal.aborted) {
        return;
      }

      onProgramsChangeRef.current(payload);
      setLoadState("ready");
      setErrorMessage(null);
    } catch (error) {
      if (signal.aborted) {
        return;
      }

      if (isAuthError(error)) {
        setLoadState("auth");
        return;
      }

      setLoadState("error");
      setErrorMessage(error instanceof Error ? error.message : "读取节目失败。");
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    void loadPrograms(controller.signal, true);

    const poll = () => {
      if (document.visibilityState === "hidden") {
        return;
      }

      void loadPrograms(controller.signal, false);
    };

    const intervalId = window.setInterval(poll, POLL_INTERVAL_MS);

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void loadPrograms(controller.signal, false);
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      controller.abort();
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [isAuthenticated, loadPrograms, reloadToken, sessionVersion]);

  const activePrograms = useMemo(
    () => programs.filter((program) => !program.archivedAt),
    [programs]
  );
  const latestProgram = activePrograms[0] ?? null;
  const saved = useMemo(() => loadPlayerState(), [programs, playingId]);
  const playable = activePrograms.filter((item) => item.status === "ready" && item.audioUrl);
  const resumeAt = (item: ProgramRecord) =>
    readResumeSeconds(saved, item.id, saved.positions[item.id]?.duration);
  const unfinished = playable
    .filter((item) => item.id !== latestProgram?.id && resumeAt(item) !== null)
    .sort((a, b) => saved.positions[b.id].updatedAt - saved.positions[a.id].updatedAt)[0];
  const secondary = unfinished ?? (latestProgram?.status !== "ready" ? playable[0] : null);

  function playButton(item: ProgramRecord) {
    const playing = playingId === item.id;
    const seconds = resumeAt(item);
    return (
      <button type="button" className="today-hero__cta"
        onClick={() => onPlay(item, { autoplay: true })}>
        <Icon name={playing ? "pause" : "play"} size={18} />
        {playing ? "暂停播放" : !item.audioUrl ? "试听摘要" : seconds ? `接着听 · ${elapsed(seconds)}` : "立即播放"}
      </button>
    );
  }

  const retry = () => {
    setReloadToken((token) => token + 1);
  };

  if (loadState === "auth") {
    return (
      <div className="page page--today welcome">
        <h2 className="sr-only">今天</h2>
        <LoginCard
          title="听见你的笔记"
          description="登录黑曜石电台，收听你的私人节目。"
          onSignedIn={retry}
        />
      </div>
    );
  }

  return (
    <div className="page page--today">
      <div className="sr-only">
        <h2>今天</h2>
      </div>

      {loadState === "loading" ? (
        <div className="skeleton-stack" aria-busy="true" aria-label="正在读取节目">
          <div className="skeleton skeleton--hero" />
          <div className="skeleton skeleton--row" />
          <div className="skeleton skeleton--row" />
        </div>
      ) : null}

      {loadState === "error" ? (
        <div className="error-state" role="alert">
          <strong>节目列表没有读出来</strong>
          <p>{errorMessage ?? "网络或服务暂时不可用。"}</p>
          <button type="button" className="action-pill" onClick={retry}>
            重新读取
          </button>
        </div>
      ) : null}

      {loadState === "ready" ? (
        <>
          <section className="today-hero" aria-label="today queue">
            <div className="today-hero__copy">

              <div className="today-hero__label">
                <span className="feature-label"><Icon name="today" size={18} />{latestProgram ? "今日主节目" : "私人听单"}</span>
                {latestProgram && <span>{getProgramModeLabel(latestProgram)} · {formatProgramUpdate(latestProgram.createdAt)}</span>}
              </div>
              <h3 title={latestProgram?.title}>{latestProgram?.title ?? "从一篇笔记开始"}</h3>
              <p>{latestProgram ? latestProgram.summary : "上传笔记，或从笔记库里选一个目录，生成你的第一期节目。"}</p>
            </div>
            <div className="today-hero__actions">
              {latestProgram?.status === "ready" ? playButton(latestProgram) :
                latestProgram?.status === "queued" ?
                  <span role="status">正在生成，完成后会自动更新</span> :
                  <button type="button" className="today-hero__cta" onClick={onOpenGenerate}>
                    {latestProgram ? "生成失败，重新选择笔记" : "生成第一期"}
                  </button>}
              {latestProgram?.status === "ready" && latestProgram.audioUrl && (
                <button type="button" className="listen-focus" onClick={() => {
                  if (playingId !== latestProgram.id) onPlay(latestProgram, { autoplay: true });
                  onImmerse();
                }}>
                  <Icon name="focus" size={19} />沉浸收听
                </button>
              )}

            </div>
          </section>

          {secondary && (
            <section className="resume-row" aria-label="最近收听">
              <div>
                <span className="today-hero__label">{unfinished ? "上次听到" : "最近可听"}</span>
                <strong>{secondary.title}</strong>
              </div>
              {playButton(secondary)}
            </section>
          )}
          <section className="rotation">
            <div className="rotation-heading">
              <h3>最近节目</h3>
              <button type="button" className="library-link" onClick={onOpenLibrary}>
                查看全部节目 <Icon name="arrow" size={17} />
              </button>
            </div>
            {activePrograms.slice(0, 5).map((item) => {
              const playing = playingId === item.id;
              return (
                <button type="button" key={item.id} className="episode-row"
                  aria-label={`${playing ? "暂停" : "收听"} · ${item.title}`}
                  disabled={item.status !== "ready"} data-playing={playing}
                  onClick={() => onPlay(item, { autoplay: true })}>
                  <Cover title={item.title} />
                  <span className="episode-title">{item.title}</span>
                  {playing ? <Signal active /> : <span className="episode-type">{item.status === "queued" ? "生成中" : item.status === "failed" ? "生成失败" : getProgramModeLabel(item)}</span>}
                  <span className="episode-date">{formatProgramUpdate(item.createdAt)}</span>
                  <span className="row-play"><Icon name={playing ? "pause" : "play"} size={15} /></span>
                </button>
              );
            })}
            {!activePrograms.length && <p>生成的节目会按时间排列在这里。</p>}
          </section>
        </>
      ) : null}
    </div>
  );
}
