import { useCallback, useEffect, useMemo, useState } from "react";

import { Cover } from "../components/station";
import { LoginCard } from "../components/login-card";
import { api, isAuthError } from "../lib/api";
import { useAuth } from "../lib/auth-context";
import type { ProgramRecord } from "../program";

type LibraryPageProps = {
  programs: ProgramRecord[];
  currentProgramId: string | null;
  playingId: string | null;
  onProgramsChange: (programs: ProgramRecord[]) => void;
  onSelectProgram: (program: ProgramRecord, options?: { autoplay?: boolean }) => void;
};

type LibraryView = "all" | "archived";

type ProgramGroup = {
  id: string;
  title: string;
  items: ProgramRecord[];
};

type LoadState = "loading" | "ready" | "error" | "auth";

const INITIAL_GROUP_SIZE = 6;
const GROUP_INCREMENT = 6;
const RECENT_GROUP_SIZE = 6;

function formatProgramDate(value: string | null) {
  if (!value) {
    return "等待生成";
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "等待生成";
  }

  return date.toLocaleDateString("zh-CN", {
    year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    month: "long",
    day: "numeric"
  });
}

function getReadableProgramStatusLabel(program: ProgramRecord) {
  if (program.status === "ready") {
    return "可播放";
  }

  if (program.status === "failed") {
    return "生成失败";
  }

  return "排队中";
}

function buildGroups(programs: ProgramRecord[], view: LibraryView): ProgramGroup[] {
  if (programs.length === 0) {
    return [];
  }

  if (view === "archived") {
    return [
      {
        id: "archived",
        title: "已归档",
        items: programs
      }
    ];
  }

  return [
    {
      id: "recent",
      title: "最近",
      items: programs.slice(0, RECENT_GROUP_SIZE)
    },
    {
      id: "earlier",
      title: "更早",
      items: programs.slice(RECENT_GROUP_SIZE)
    }
  ].filter((group) => group.items.length > 0);
}

function pickNextProgramAfterRemoval(
  programs: ProgramRecord[],
  removedProgramId: string
): ProgramRecord | null {
  const currentIndex = programs.findIndex((program) => program.id === removedProgramId);

  if (currentIndex === -1) {
    return programs[0] ?? null;
  }

  return programs[currentIndex + 1] ?? programs[currentIndex - 1] ?? null;
}

export function LibraryPage({
  programs,
  currentProgramId,
  playingId,
  onProgramsChange,
  onSelectProgram
}: LibraryPageProps) {
  const { sessionVersion } = useAuth();
  const [view, setView] = useState<LibraryView>("all");
  const [openMenuProgramId, setOpenMenuProgramId] = useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, number>>({
    recent: INITIAL_GROUP_SIZE,
    earlier: INITIAL_GROUP_SIZE,
    archived: INITIAL_GROUP_SIZE
  });
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [loadErrorMessage, setLoadErrorMessage] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [authPrompt, setAuthPrompt] = useState<{ run: () => Promise<void> } | null>(null);

  const loadPrograms = useCallback(async (signal?: AbortSignal) => {
    const payload = await api.listPrograms(signal);
    if (!signal?.aborted) onProgramsChange(payload);
    return payload;
  }, [onProgramsChange]);

  useEffect(() => {
    const controller = new AbortController();

    const run = async () => {
      setLoadState("loading");
      setLoadErrorMessage(null);

      try {
        await loadPrograms(controller.signal);

        if (!controller.signal.aborted) {
          setLoadState("ready");
        }
      } catch (error) {
        if (controller.signal.aborted) {
          return;
        }

        if (isAuthError(error)) {
          setLoadState("auth");
          return;
        }

        setLoadState("error");
        setLoadErrorMessage(error instanceof Error ? error.message : "读取节目库失败。");
      }
    };

    void run();

    return () => {
      controller.abort();
    };
  }, [loadPrograms, reloadToken, sessionVersion]);

  const [query, setQuery] = useState("");
  const keyword = query.trim().toLowerCase();
  const visiblePrograms = useMemo(
    () => programs.filter((program) =>
      Boolean(program.archivedAt) === (view === "archived") &&
      `${program.title} ${program.summary}`.toLowerCase().includes(keyword)
    ),
    [programs, view, keyword]
  );
  const groups = useMemo(() => buildGroups(visiblePrograms, view), [view, visiblePrograms]);

  const waiting = programs.some((program) => program.status === "queued");
  useEffect(() => {
    if (!waiting || loadState !== "ready" || isSubmitting || authPrompt) return;
    const controller = new AbortController();
    let busy = false;
    const refresh = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        await loadPrograms(controller.signal);
      } catch (error) {
        if (!controller.signal.aborted && isAuthError(error)) setLoadState("auth");
      } finally {
        busy = false;
      }
    };
    const timer = window.setInterval(refresh, 8000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [waiting, loadState, isSubmitting, authPrompt, loadPrograms]);

  const refreshAfterMutation = async () => {
    const payload = await loadPrograms();
    setOpenMenuProgramId(null);
    return payload;
  };

  const performMutation = async (
    action: () => Promise<unknown>,
    failureMessage: string,
    afterSuccess?: (items: ProgramRecord[]) => void
  ) => {
    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      await action();
      const updated = await refreshAfterMutation();
      afterSuccess?.(updated);
      setAuthPrompt(null);
    } catch (error) {
      if (isAuthError(error)) {
        // Session expired mid-action: show the inline login card and retry the
        // same mutation once the listener signs in again.
        setAuthPrompt({
          run: async () => {
            setIsSubmitting(true);

            try {
              await action();
              const updated = await refreshAfterMutation();
              afterSuccess?.(updated);
              setAuthPrompt(null);
            } catch (retryError) {
              setErrorMessage(
                retryError instanceof Error ? retryError.message : failureMessage
              );
            } finally {
              setIsSubmitting(false);
            }
          }
        });
        return;
      }

      setErrorMessage(error instanceof Error ? error.message : failureMessage);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleArchiveToggle = (program: ProgramRecord) => {
    void performMutation(
      () =>
        program.archivedAt
          ? api.restoreProgram(program.id)
          : api.archiveProgram(program.id),
      "节目状态更新失败，请稍后再试。"
    );
  };

  const handleDelete = async (program: ProgramRecord) => {
    const confirmed = window.confirm(`从节目库删除《${program.title}》？音频文件和生成记录仍会保留。`);

    if (!confirmed) {
      return;
    }

    const nextProgram =
      currentProgramId === program.id ? pickNextProgramAfterRemoval(programs, program.id) : null;

    await performMutation(
      () => api.deleteProgram(program.id),
      "删除失败，请稍后再试。",
      (updated) => {
        if (!nextProgram || updated.some((item) => item.id === program.id)) return;
        const available = updated.find((item) => item.id === nextProgram.id && !item.archivedAt);
        if (available?.status === "ready") onSelectProgram(available, { autoplay: true });
      }
    );
  };

  const retry = () => {
    setReloadToken((token) => token + 1);
  };

  return (
    <div className="page page--library">
      <div className="page__heading page__heading--editorial">
        <p className="page__kicker">Library</p>
        <h2>节目目录</h2>

      </div>

      <div className="library-toolbar" aria-label="library toolbar">
        <div className="library-toggle" role="tablist" aria-label="library views">
          <button
            type="button"
            role="tab"
            aria-selected={view === "all"}
            className="library-toggle__button"
            data-active={view === "all"}
            onClick={() => setView("all")}
          >
            全部
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === "archived"}
            className="library-toggle__button"
            data-active={view === "archived"}
            onClick={() => setView("archived")}
          >
            已归档
          </button>
        </div>
        <input type="search" className="library-search" aria-label="搜索节目"
          placeholder="搜索标题或摘要" value={query}
          onChange={(event) => { setQuery(event.target.value); setOpenMenuProgramId(null); }} />
        {errorMessage ? <p className="library-toolbar__error" role="alert">{errorMessage}</p> : null}
      </div>

      {authPrompt ? (
        <LoginCard
          title="登录状态已过期"
          description="重新输入密码后会接着完成刚才那一步操作。"
          onSignedIn={() => {
            void authPrompt.run();
          }}
        />
      ) : null}

      {loadState === "loading" ? (
        <div className="skeleton-stack" aria-busy="true" aria-label="正在读取节目库">
          <div className="skeleton skeleton--row" />
          <div className="skeleton skeleton--row" />
          <div className="skeleton skeleton--row" />
        </div>
      ) : null}

      {loadState === "error" ? (
        <div className="error-state" role="alert">
          <strong>节目库没有读出来</strong>
          <p>{loadErrorMessage ?? "网络或服务暂时不可用。"}</p>
          <button type="button" className="action-pill" onClick={retry}>
            重新读取
          </button>
        </div>
      ) : null}

      {loadState === "auth" ? (
        <LoginCard
          title="登录后查看节目库"
          description="节目库里的音频需要登录才能读取。"
          onSignedIn={retry}
        />
      ) : null}

      {loadState === "ready" && keyword && (
        <div className="search-result" role="status">
          <span>{visiblePrograms.length ? `找到 ${visiblePrograms.length} 期` : "当前分类没有匹配的节目"}</span>
          <button className="library-link" type="button" onClick={() => setQuery("")}>清除搜索</button>
        </div>
      )}

      {loadState === "ready" && !keyword && groups.length === 0 ? (
        <article className="archive-card archive-card--empty">
          <span>{view === "archived" ? "还没有归档节目" : "尚无节目"}</span>
          <h3>{view === "archived" ? "先从全部节目里归档几期内容" : "先去生成页加入一条新节目请求"}</h3>
          <p>
            {view === "archived"
              ? "归档适合留档但不想继续出现在主目录里的节目。"
              : "当第一期节目整理完成后，这里会成为你的节目目录页。"}
          </p>
        </article>
      ) : null}

      {loadState === "ready" && groups.length > 0 ? (
        <div className="library-sections" aria-label="saved programs">
          {groups.map((group) => {
            const visibleCount = expandedGroups[group.id] ?? INITIAL_GROUP_SIZE;
            const visibleItems = group.items.slice(0, visibleCount);
            const canLoadMore = visibleCount < group.items.length;

            return (
              <section key={group.id} className="library-section" aria-label={`group ${group.id}`}>
                <div className="library-section__header">
                  <h3>{group.title}</h3>
                  <span>{`${group.items.length} 条`}</span>
                </div>

                <ol className="archive-grid">
                  {visibleItems.map((program) => {
                    const isCurrent = currentProgramId === program.id;
                    const menuOpen = openMenuProgramId === program.id;

                    return (
                      <li key={program.id}>
                        <article
                          className="archive-card archive-card--managed"
                          data-current={isCurrent}
                        >
                          <Cover title={program.title} />
                          <div className="archive-card__topline">
                            <span>
                              {`${formatProgramDate(program.updatedAt ?? program.createdAt)} · ${getReadableProgramStatusLabel(program)}`}
                            </span>
                            <div className="archive-card__menu-wrap">
                              <button
                                type="button"
                                className="archive-card__menu-trigger"
                                aria-label={`more actions for ${program.title}`}
                                aria-expanded={menuOpen}
                                onClick={() =>
                                  setOpenMenuProgramId((previous) =>
                                    previous === program.id ? null : program.id
                                  )
                                }
                              >
                                <span aria-hidden="true">⋯</span>
                              </button>
                              {menuOpen ? (
                                <div className="archive-card__menu" role="menu">
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => handleArchiveToggle(program)}
                                    disabled={isSubmitting}
                                  >
                                    {program.archivedAt ? "恢复到全部" : "归档"}
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => void handleDelete(program)}
                                    disabled={isSubmitting || program.status === "queued"}
                                  >
                                    彻底删除
                                  </button>
                                </div>
                              ) : null}
                            </div>
                          </div>
                          <h3>{program.title}</h3>
                          <p>{program.summary}</p>
                          <button
                            type="button"
                            className="archive-card__action"
                            disabled={program.status !== "ready"}
                            aria-label={`play ${program.title}`}
                            onClick={() => onSelectProgram(program, { autoplay: true })}
                          >
                            {program.status !== "ready" ? getReadableProgramStatusLabel(program) : playingId === program.id ? "暂停播放" : isCurrent ? "播放当前节目" : "播放节目"}
                          </button>
                        </article>
                      </li>
                    );
                  })}
                </ol>

                {canLoadMore ? (
                  <div className="library-section__more">
                    <button
                      type="button"
                      className="library-section__more-button"
                      onClick={() =>
                        setExpandedGroups((previous) => ({
                          ...previous,
                          [group.id]: (previous[group.id] ?? INITIAL_GROUP_SIZE) + GROUP_INCREMENT
                        }))
                      }
                    >
                      加载更多
                    </button>
                  </div>
                ) : null}
              </section>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
