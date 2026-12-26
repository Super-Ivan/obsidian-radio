import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultPlayerState, loadPlayerState, readResumeSeconds, savePlayerState, updateProgramPosition } from "../lib/player-storage";
import type { ProgramRecord } from "../program";
import { AudioPlayer } from "./audio-player";

const episode = (id: string): ProgramRecord => ({
  id, title: id, summary: "虚构电台", mode: "daily", status: "ready",
  audioUrl: "/media/" + id + ".mp3", transcript: null,
  archivedAt: null, createdAt: null, updatedAt: null
});
const first = episode("山路");
const next = episode("小溪");
const queue: ProgramRecord[] = [
  first,
  { ...episode("未制成"), status: "failed", audioUrl: null },
  { ...episode("已归档"), archivedAt: "2026-01-01" },
  { ...episode("未完成"), status: "queued", audioUrl: null },
  { ...episode("只有摘要"), audioUrl: null },
  next
];

function mount() {
  const select = vi.fn();
  const view = render(<AudioPlayer program={first} programs={queue} autoplayRequest={null} onSelectProgram={select} />);
  const audio = view.container.querySelector("audio")!;
  Object.defineProperty(audio, "duration", { value: 200 });
  return { audio, select, unmount: view.unmount };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("mobile listening", () => {
  it("interrupts only the radio's own speech or audition and ignores a late speech callback", () => {
    const cancel = vi.fn();
    const speak = vi.fn();
    vi.stubGlobal("speechSynthesis", { speak, cancel });
    vi.stubGlobal("SpeechSynthesisUtterance", class {});
    const { container } = render(<>
      <audio data-radio-preview="" />
      <audio />
      <AudioPlayer program={{ ...first, audioUrl: null }} programs={queue}
        autoplayRequest={null} onSelectProgram={vi.fn()} />
    </>);
    const [preview, unrelated] = container.querySelectorAll("audio");
    for (const audio of [preview, unrelated]) {
      vi.spyOn(audio, "paused", "get").mockReturnValue(false);
      vi.spyOn(audio, "pause").mockImplementation(() => {});
    }
    fireEvent.click(screen.getByRole("button", { name: "播放预听" }));
    expect(preview.pause).toHaveBeenCalledOnce();
    expect(speak).toHaveBeenCalledOnce();
    const staleEnd = speak.mock.calls[0][0].onend;
    fireEvent.play(unrelated);
    expect(cancel).not.toHaveBeenCalled();
    fireEvent.play(preview);
    expect(cancel).toHaveBeenCalledOnce();
    expect(preview.pause).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "播放预听" }));
    act(() => staleEnd());
    expect(screen.getByRole("button", { name: "暂停预听" })).toBeVisible();
    expect(unrelated.pause).not.toHaveBeenCalled();
  });

  it("keeps a saved position through a timeupdate before metadata and shows compact resume time", () => {
    savePlayerState(updateProgramPosition({ ...createDefaultPlayerState(), ui: { compact: true } }, first.id, 63, 200));
    const { audio } = mount();
    fireEvent.timeUpdate(audio);
    fireEvent.loadedMetadata(audio);
    expect(audio.currentTime).toBe(63);
    expect(screen.getByText(/续听.*01:03/)).toBeVisible();
  });

  it("records actual media time on system pause and backgrounding, and finishes explicitly", () => {
    const { audio } = mount();
    fireEvent.loadedMetadata(audio);
    audio.currentTime = 71;
    fireEvent.pause(audio);
    expect(readResumeSeconds(loadPlayerState(), first.id, 200)).toBe(71);
    audio.currentTime = 87;
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    expect(readResumeSeconds(loadPlayerState(), first.id, 200)).toBe(87);
    audio.currentTime = 200;
    fireEvent.ended(audio);
    expect(readResumeSeconds(loadPlayerState(), first.id, 200)).toBeNull();
  });

  it("skips archived, failed, pending and text-only items during navigation and autoplay", () => {
    const { audio, select } = mount();
    fireEvent.click(screen.getByRole("button", { name: "下一条" }));
    fireEvent.ended(audio);
    expect(select.mock.calls).toEqual([[next, { autoplay: true }], [next, { autoplay: true }]]);
  });

  it("remembers disabling autoplay across reloads", () => {
    const firstView = mount();
    fireEvent.click(screen.getByRole("button", { name: "自动连播" }));
    firstView.unmount();
    const { audio, select } = mount();
    expect(screen.getByRole("button", { name: "自动连播" })).toHaveAttribute("aria-pressed", "false");
    fireEvent.ended(audio);
    expect(select).not.toHaveBeenCalled();
  });

  it("allows retry after a load failure without losing the previous offset", async () => {
    const { audio } = mount();
    fireEvent.loadedMetadata(audio);
    audio.currentTime = 48;
    fireEvent.timeUpdate(audio);
    Object.defineProperty(audio, "error", { value: { code: 2 } });
    fireEvent.error(audio);
    const load = vi.spyOn(audio, "load").mockImplementation(() => {
      audio.currentTime = 0;
      fireEvent.timeUpdate(audio);
    });
    vi.spyOn(audio, "play").mockResolvedValue();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "重试播放" }));
    });
    expect(load).toHaveBeenCalledOnce();
    fireEvent.loadedMetadata(audio);
    expect(audio.currentTime).toBe(48);
    expect(screen.getByRole("slider", { name: "播放进度" })).toHaveAttribute("aria-valuetext", "已播放 00:48，共 03:20");
  });

  it("fades only once at the deadline and restores volume after pausing", () => {
    vi.useFakeTimers();
    savePlayerState({ ...createDefaultPlayerState(), sleep: { mode: "minutes", minutes: 15, endsAt: Date.now() + 1000 } });
    const { audio } = mount();
    const pause = vi.spyOn(audio, "pause").mockImplementation(() => {});
    fireEvent.play(audio);
    act(() => { vi.advanceTimersByTime(9500); });
    expect(pause).toHaveBeenCalledTimes(1);
    expect(audio.volume).toBe(1);
    expect(loadPlayerState().sleep.mode).toBe("off");
  });
});
