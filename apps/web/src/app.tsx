import { useCallback, useEffect, useMemo, useState } from "react";

import { loadPlayerState, readResumeSeconds } from "./lib/player-storage";
import { Icon, Signal, StationClock } from "./components/station";
import { AudioPlayer } from "./components/audio-player";
import { RadioAccess } from "./components/radio-access";
import { LoginCard } from "./components/login-card";
import { Bridge } from "./pages/bridge";
import { AuthProvider, useAuth } from "./lib/auth-context";
import { GeneratePage } from "./pages/generate-page";
import { LibraryPage } from "./pages/library-page";
import { SettingsPage } from "./pages/settings-page";
import { TodayPage } from "./pages/today-page";
import type { ProgramRecord } from "./program";

const offline = document.documentElement.dataset.radio === "offline";
const sections = [
  { id: "today", label: "今天" },
  { id: "generate", label: "生成" },
  { id: "library", label: "节目库" },
  { id: "settings", label: "设置" }
] as const;

type SectionId = (typeof sections)[number]["id"];

type ProgramSelectionOptions = {
  autoplay?: boolean;
};

function isSectionId(value: string): value is SectionId {
  return sections.some((section) => section.id === value);
}

function getSectionFromHash(hash: string): SectionId {
  const rawValue = hash.replace(/^#/, "").trim().toLowerCase();
  if (offline && rawValue==="generate") return "today";
  return isSectionId(rawValue) ? rawValue : "today";
}

function AppShell() {
  const [activeSection, setActiveSection] = useState<SectionId>(() =>
    getSectionFromHash(window.location.hash)
  );
  const [immersive, setImmersive] = useState(false);
  const [initialState] = useState(() => loadPlayerState());
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [programs, setPrograms] = useState<ProgramRecord[]>([]);
  const [currentProgramId, setCurrentProgramId] = useState<string | null>(null);
  const [autoplayRequestToken, setAutoplayRequestToken] = useState(0);
  const [autoplayProgramId, setAutoplayProgramId] = useState<string | null>(null);

  useEffect(() => {
    const syncSectionFromHash = () => {
      setImmersive(false);
      setActiveSection(getSectionFromHash(window.location.hash));
    };

    window.addEventListener("hashchange", syncSectionFromHash);

    return () => {
      window.removeEventListener("hashchange", syncSectionFromHash);
    };
  }, []);

  const navigateToSection = (sectionId: SectionId) => {
    const nextHash = `#${sectionId}`;

    setActiveSection(sectionId);

    if (window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
  };

  const activePrograms = useMemo(
    () => programs.filter((program) => !program.archivedAt),
    [programs]
  );

  const currentProgram = useMemo(() => {
    if (currentProgramId) {
      const selectedProgram = programs.find((program) => program.id === currentProgramId);

      if (selectedProgram) {
        return selectedProgram;
      }
    }

    return activePrograms[0] ?? programs[0] ?? null;
  }, [activePrograms, currentProgramId, programs]);

  const syncPrograms = useCallback((nextPrograms: ProgramRecord[]) => {
    setPrograms(nextPrograms);
    setCurrentProgramId((previousProgramId) => {
      if (nextPrograms.length === 0) {
        return null;
      }

      if (previousProgramId && nextPrograms.some((program) => program.id === previousProgramId)) {
        return previousProgramId;
      }

      const unfinished = nextPrograms.find((item) =>
        item.id === initialState.lastProgramId && !item.archivedAt && item.status === "ready" &&
        item.audioUrl && readResumeSeconds(initialState, item.id, initialState.positions[item.id]?.duration) !== null
      );
      return (
        unfinished?.id ??
        nextPrograms.find((item) => !item.archivedAt && item.status === "ready")?.id ??
        nextPrograms.find((program) => !program.archivedAt)?.id ??
        nextPrograms[0]?.id ??
        null
      );
    });
  }, [initialState]);

  const handleSelectProgram = useCallback(
    (program: ProgramRecord, options?: ProgramSelectionOptions) => {
      setCurrentProgramId(program.id);

      if (options?.autoplay) {
        setAutoplayProgramId(program.id);
        setAutoplayRequestToken((previousToken) => previousToken + 1);
      }
    },
    []
  );

  return (
    <div className="shell" data-section={activeSection} data-playing={!!playingId}>
      <div className="shell__frame" inert={immersive}>
        <header className="masthead">
          <Signal active={!!playingId} />
          <h1>黑曜石电台</h1>
          <StationClock />
        </header>

        <main className="content">
          {activeSection === "today" ? (
            <TodayPage
              onImmerse={() => setImmersive(true)}
              programs={programs}
              onProgramsChange={syncPrograms}
              onOpenLibrary={() => navigateToSection("library")}
              onOpenGenerate={() => navigateToSection("generate")}
              onPlay={handleSelectProgram}
              playingId={playingId}
            />
          ) : null}
          {activeSection === "generate" ? <GeneratePage /> : null}
          {activeSection === "library" ? (
            <LibraryPage
              programs={programs}
              currentProgramId={currentProgram?.id ?? null}
              playingId={playingId}
              onProgramsChange={syncPrograms}
              onSelectProgram={handleSelectProgram}
            />
          ) : null}
          {activeSection === "settings" && (offline ? <div className="page">
            <h2>设置与收件箱</h2>
            <p>内网模式 · 仅预览，不自动编辑、合成或制播。收听进度保存在当前浏览器。</p>
            <RadioAccess/>
            <Bridge previewOnly provider="edge" />
          </div> : <SettingsPage />)}
        </main>
      </div>

      <AudioPlayer
        immersive={immersive}
        onImmerse={setImmersive}
        onPlayingChange={setPlayingId}
        program={currentProgram}
        programs={programs}
        autoplayRequest={
          autoplayProgramId
            ? {
                programId: autoplayProgramId,
                pause: playingId === autoplayProgramId,
                token: autoplayRequestToken
              }
            : null
        }
        onSelectProgram={handleSelectProgram}
      />

      <nav inert={immersive} className="tabbar" aria-label="Sections">
        {sections.filter(section=>!offline || section.id!=="generate").map((section) => (
          <button
            key={section.id}
            type="button"
            className="tabbar__item"
            data-active={activeSection === section.id}
            aria-pressed={activeSection === section.id}
            onClick={() => navigateToSection(section.id)}
          >
            <Icon name={section.id} />
            <span className="tabbar__label">{section.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

function OfflineGate() {
  const {status,reportAuthError}=useAuth();
  useEffect(()=>{
    if(status!=="authenticated")return;
    let live=true;
    const check=()=>{void fetch("/auth/session",{cache:"no-store"}).then(r=>{
      if(live&&r.status===401)reportAuthError();
    }).catch(()=>{})};
    const timer=setInterval(check,60000);
    window.addEventListener("pageshow",check);
    window.addEventListener("focus",check);
    return ()=>{live=false;clearInterval(timer);window.removeEventListener("pageshow",check);window.removeEventListener("focus",check)};
  },[status,reportAuthError]);
  if(status==="authenticated") return <AppShell />;
  return <div className="shell offline-signin"><div className="shell__frame">
    <header className="masthead"><Signal active={false}/><h1>黑曜石电台</h1></header>
    <main className="page page--today welcome">
      {status==="checking" ? <p role="status">正在检查登录状态…</p> :
      <LoginCard title="听见你的笔记" description="使用家庭电台口令。共用设备请取消勾选，临时登录最长 4 小时。" submitLabel="登录收听"/>}
    </main>
  </div></div>;
}

export function App() {
  return (
    <AuthProvider>
      {offline ? <OfflineGate/> : <AppShell />}
    </AuthProvider>
  );
}
