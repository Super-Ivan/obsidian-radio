import { cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./app";
import { useProgramTranscript } from "./lib/use-program-transcript";
import type { ProgramRecord } from "./program";

class FakeSpeechSynthesisUtterance {
  text: string;
  lang = "";
  rate = 1;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(text: string) {
    this.text = text;
  }
}

const sessionResponse = () =>
  new Response(JSON.stringify({ authenticated: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });

const anonymousSessionResponse = () =>
  new Response(JSON.stringify({ error: "unauthorized" }), {
    status: 401,
    headers: { "Content-Type": "application/json" }
  });

const eligibleFolders = [
  "【1】人性&社会&政治&商业",
  "【0】Inbox/卡兹克风格写作待分类",
  "【5】AI&数学/AI投资观察",
  "【5】AI&数学/AI&AI agent应用"
];

const stableVoiceOptions = [
  {
    id: "zh-CN-XiaoxiaoNeural",
    label: "晓晓",
    gender: "female",
    styleHint: "warm narrative"
  },
  {
    id: "zh-CN-XiaoyiNeural",
    label: "晓伊",
    gender: "female",
    styleHint: "lively, light"
  },
  {
    id: "zh-CN-YunjianNeural",
    label: "云健",
    gender: "male",
    styleHint: "energetic, documentary"
  },
  {
    id: "zh-CN-YunxiNeural",
    label: "云希",
    gender: "male",
    styleHint: "warm, lively"
  },
  {
    id: "zh-CN-YunxiaNeural",
    label: "云夏",
    gender: "male",
    styleHint: "young, bright"
  },
  {
    id: "zh-CN-YunyangNeural",
    label: "云扬",
    gender: "male",
    styleHint: "news, professional"
  }
] as const;

describe("web shell navigation", () => {
  const speakSpy = vi.fn();
  const cancelSpy = vi.fn();

  beforeEach(() => {
    window.location.hash = "";
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        speak: speakSpy,
        cancel: cancelSpy
      }
    });
    Object.defineProperty(globalThis, "SpeechSynthesisUtterance", {
      configurable: true,
      value: FakeSpeechSynthesisUtterance
    });

    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : "";

      if (url === "/auth/session") {
        return Promise.resolve(sessionResponse());
      }

      if (url.endsWith("/settings")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              availableFolders: eligibleFolders,
              eligibleFolders,
              preferUnheardNotes: true,
              defaultMode: "daily",
              defaultVoice: "zh-CN-YunyangNeural",
              availableVoices: []
            }),
            {
              status: 200,
              headers: {
                "Content-Type": "application/json"
              }
            }
          )
        );
      }

      return Promise.resolve(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: {
            "Content-Type": "application/json"
          }
        })
      );
    });
  });

  afterEach(() => {
    cleanup();
    window.location.hash = "";
    speakSpy.mockReset();
    cancelSpy.mockReset();
    vi.restoreAllMocks();
  });

  it("renders the shell with Today active by default when the URL has no hash", () => {
    render(<App />);

    expect(screen.getByRole("heading", { name: "黑曜石电台" })).toBeVisible();
    expect(screen.getByRole("button", { name: "今天" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "生成" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Studio" })).toBeNull();
    expect(screen.getByRole("button", { name: "节目库" })).toBeVisible();
    expect(screen.getByRole("button", { name: "设置" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "今天", level: 2 })).toBeVisible();
  });

  it("keeps the frozen Studio page out of the navigation", async () => {
    render(<App />);

    expect(screen.queryByRole("button", { name: "Studio" })).toBeNull();
    expect(screen.queryByText("v2 Studio")).toBeNull();
    expect(screen.queryByLabelText("Studio 登录密码")).toBeNull();
    expect(screen.queryByLabelText("原始文字")).toBeNull();
  });

  it("reads the active section from the URL hash on first render", () => {
    window.location.hash = "#library";

    render(<App />);

    expect(screen.getByRole("button", { name: "节目库" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("heading", { name: "节目目录", level: 2 })).toBeVisible();
  });

  it("updates the URL hash and visible section when navigation changes", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: "生成" }));

    expect(window.location.hash).toBe("#generate");
    expect(screen.getByRole("button", { name: "生成" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("heading", { name: "生成新节目", level: 2 })).toBeVisible();
  });

  it("switches sections immediately even before the hashchange listener is available", async () => {
    const user = userEvent.setup();
    const addEventListenerSpy = vi
      .spyOn(window, "addEventListener")
      .mockImplementation(() => undefined);
    const removeEventListenerSpy = vi
      .spyOn(window, "removeEventListener")
      .mockImplementation(() => undefined);

    try {
      render(<App />);

      await user.click(screen.getByRole("button", { name: "节目库" }));

      expect(window.location.hash).toBe("#library");
      expect(screen.getByRole("button", { name: "节目库" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("heading", { name: "节目目录", level: 2 })).toBeVisible();
    } finally {
      addEventListenerSpy.mockRestore();
      removeEventListenerSpy.mockRestore();
    }
  });

  it("ignores late scripts after a switch and does not refetch on unchanged polls", async () => {
    const episode: ProgramRecord = {
      id: "a", title: "A", mode: "daily", status: "ready", summary: "",
      audioUrl: "/a.mp3", transcript: null, transcriptDeferred: true,
      archivedAt: null, createdAt: null, updatedAt: null
    };
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    const fetchSpy = vi.mocked(fetch)
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(Response.json({ transcript: { fullScript: "B" } }));
    const { result, rerender } = renderHook(useProgramTranscript, { initialProps: episode });
    rerender({ ...episode, id: "b" });
    expect(fetchSpy.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await waitFor(() => expect(result.current.transcript?.fullScript).toBe("B"));
    finish(Response.json({ transcript: { fullScript: "A" } }));
    rerender({ ...episode, id: "b" });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(result.current.transcript?.fullScript).toBe("B");
  });

  it("restores an unfinished episode without autoplay and plays the latest on demand", async () => {
    const user = userEvent.setup();
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    const episodes = ["最新", "上期"].map((title, index) => ({
      id: String(index), title, summary: "随笔", mode: "daily", status: "ready",
      audioUrl: `/${index}.mp3`, transcriptDeferred: true, archivedAt: null
    }));
    localStorage.setItem("or.player.v1", JSON.stringify({
      lastProgramId: "1", positions: { "1": { seconds: 74, duration: 300, updatedAt: Date.now() } }
    }));
    const fetchSpy = vi.mocked(fetch).mockImplementation(async (url) =>
      Response.json(String(url).includes("?view=") ? episodes : { authenticated: true, transcript: null })
    );
    render(<App />);
    const player = screen.getByLabelText("Audio player");
    expect(await within(player).findByText("上期")).toBeVisible();
    expect(screen.getByText("接着听 · 01:14")).toBeVisible();
    expect(play).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledWith("/programs/1/transcript", expect.anything());
    const audio = player.querySelector("audio")!;
    Object.defineProperty(audio, "duration", { value: 300 });
    fireEvent.loadedMetadata(audio);
    expect(audio.currentTime).toBe(74);
    fireEvent.timeUpdate(audio, { target: { currentTime: 75 } });
    fireEvent.timeUpdate(audio, { target: { currentTime: 78 } });
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    await user.click(screen.getByRole("button", { name: "立即播放" }));
    expect(play).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem("or.player.v1")!).positions["1"].seconds).toBe(78);
    expect(within(player).getByText("最新")).toBeVisible();
    expect(fetchSpy).toHaveBeenCalledWith("/programs/0/transcript", expect.anything());
    await user.click(await screen.findByRole("button", { name: "沉浸收听" }));
    expect(screen.getByRole("button", { name: "退出沉浸收听" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: "退出沉浸收听" })).toBeNull();
    await user.click(await screen.findByRole("button", { name: "暂停播放" }));
    expect(screen.getByRole("button", { name: "立即播放" })).toBeVisible();
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("searches summaries within the active library tab and clears empty results", async () => {
    window.location.hash = "#library";
    const user = userEvent.setup();
    const episodes = [null, "2026-01-01"].map((archivedAt, index) => ({
      id: String(index), title: "随笔", summary: "AI", mode: "daily", status: "ready", archivedAt
    }));
    vi.mocked(fetch).mockImplementation(async (url) =>
      Response.json(String(url).includes("?view=") ? episodes : { authenticated: true })
    );
    render(<App />);
    const search = await screen.findByRole("searchbox");
    await user.type(search, "ai");
    expect(await screen.findByText("找到 1 期")).toBeVisible();
    await user.type(search, "x");
    expect(screen.getByText("当前分类没有匹配的节目")).toBeVisible();
    await user.click(screen.getByText("清除搜索"));
    expect(search).toHaveValue("");
  });

  it("offers a direct shortcut from Today to the library", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole("button", { name: /查看全部节目/ }));

    expect(window.location.hash).toBe("#library");
    expect(screen.getByRole("heading", { name: "节目目录", level: 2 })).toBeVisible();
  });

  it("renders a top-level section nav that works across pages", async () => {
    const user = userEvent.setup();
    render(<App />);

    const sectionNav = screen.getByRole("navigation", { name: "Sections" });

    await user.click(within(sectionNav).getByRole("button", { name: "生成" }));
    expect(window.location.hash).toBe("#generate");

    await user.click(within(sectionNav).getByRole("button", { name: "设置" }));
    expect(window.location.hash).toBe("#settings");
  });

  it("shows the latest generated program on Today when the API returns one", async () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: "program-1",
            mode: "interactive",
            title: "即时节目：项目推进",
            summary: "围绕最新项目笔记做了一次聚焦播报。",
            status: "ready",
            audioUrl: null,
            transcript: null,
            createdAt: "2026-05-23T09:00:00.000Z",
            updatedAt: "2026-05-23T09:01:00.000Z"
          }
        ]),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json"
          }
        }
      )
    );

    render(<App />);

    const todayQueue = await screen.findByLabelText("today queue");
    expect(within(todayQueue).getByText("今日主节目")).toBeVisible();
    expect(within(todayQueue).getByText("即时节目：项目推进")).toBeVisible();
    expect(within(todayQueue).getByText("围绕最新项目笔记做了一次聚焦播报。")).toBeVisible();
    await userEvent.click(within(todayQueue).getByRole("button", { name: "试听摘要" }));
    expect(speakSpy).toHaveBeenCalled();
    expect(window.location.hash).toBe("");
  });

  it("binds the player to the latest program and plays a browser voice preview when no audio file exists", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: "program-1",
            mode: "interactive",
            title: "即时节目：项目推进",
            summary: "围绕最新项目笔记做了一次聚焦播报。",
            status: "ready",
            audioUrl: null,
            transcript: null,
            createdAt: "2026-05-23T09:00:00.000Z",
            updatedAt: "2026-05-23T09:01:00.000Z"
          }
        ]),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json"
          }
        }
      )
    );

    render(<App />);

    const player = screen.getByLabelText("Audio player");
    expect(await within(player).findByText("即时节目：项目推进")).toBeVisible();
    expect(within(player).getByText("当前仅支持浏览器中文语音预听")).toBeVisible();

    await user.click(within(player).getByRole("button", { name: "播放预听" }));

    expect(speakSpy).toHaveBeenCalledTimes(1);
    expect(speakSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining("即时节目：项目推进"),
        lang: "zh-CN"
      })
    );
  });

  it("does not offer browser preview playback for a failed program without audio", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: "program-failed",
            mode: "interactive",
            title: "Failed episode",
            summary: "Only a failed summary remains.",
            status: "failed",
            audioUrl: null,
            transcript: null,
            archivedAt: null,
            createdAt: "2026-06-15T09:00:00.000Z",
            updatedAt: "2026-06-15T09:01:00.000Z"
          }
        ]),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json"
          }
        }
      )
    );

    render(<App />);

    const player = screen.getByLabelText("Audio player");
    expect(await within(player).findByText("Failed episode")).toBeVisible();
    expect(
      within(player).getByText("\u8be5\u8282\u76ee\u751f\u6210\u5931\u8d25\uff0c\u6682\u65e0\u53ef\u64ad\u653e\u97f3\u9891")
    ).toBeVisible();

    const playButton = within(player).getByRole("button", {
      name: "\u8282\u76ee\u751f\u6210\u5931\u8d25"
    });
    expect(playButton).toBeDisabled();

    await user.click(playButton);

    expect(speakSpy).not.toHaveBeenCalled();
  });

  it("plays the real audio file when the latest program has an audio url", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: "program-1",
            mode: "interactive",
            title: "即时节目：项目推进",
            summary: "围绕最新项目笔记做了一次聚焦播报。",
            status: "ready",
            audioUrl: "/media/audio/program-1.mp3",
            transcript: null,
            createdAt: "2026-05-23T09:00:00.000Z",
            updatedAt: "2026-05-23T09:01:00.000Z"
          }
        ]),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json"
          }
        }
      )
    );

    render(<App />);

    const player = screen.getByLabelText("Audio player");
    expect(await within(player).findByText("即时节目：项目推进")).toBeVisible();
    expect(within(player).getByText("音频文件已就绪")).toBeVisible();
    const audio = player.querySelector("audio");
    expect(audio?.getAttribute("src")).toBe(
      "/media/audio/program-1.mp3?v=2026-05-23T09%3A01%3A00.000Z"
    );

    await user.click(within(player).getByRole("button", { name: "播放节目" }));

    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(pauseSpy).not.toHaveBeenCalled();
    expect(speakSpy).not.toHaveBeenCalled();
  });

  it("signs in and queues an interactive generation job from the Generate page", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    window.location.hash = "#generate";
    fetchSpy
      .mockResolvedValueOnce(anonymousSessionResponse())
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            eligibleFolders: [eligibleFolders[0], eligibleFolders[2]],
            availableFolders: [eligibleFolders[0], eligibleFolders[2]],
            preferUnheardNotes: true,
            defaultMode: "daily",
            defaultVoice: "zh-CN-YunyangNeural",
            availableVoices: stableVoiceOptions
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json"
            }
          }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            jobId: "job-123",
            programId: "program-123",
            status: "queued"
          }),
          {
            status: 202,
            headers: {
              "Content-Type": "application/json"
            }
          }
        )
      );

    render(<App />);

    await user.type(screen.getByLabelText("登录密码"), "change-me");
    await user.click(screen.getByRole("button", { name: "登录" }));
    expect(await screen.findByText("登录成功")).toBeVisible();
    expect(screen.getByText("选择内容")).toBeVisible();
    expect(screen.getByText("确认范围")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "加入生成队列" }));

    expect(fetchSpy).toHaveBeenNthCalledWith(2, "/auth/login", {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        password: "change-me"
      })
    });
    expect(fetchSpy).toHaveBeenNthCalledWith(3, "/settings", {
      credentials: "include"
    });
    expect(fetchSpy).toHaveBeenNthCalledWith(4, "/generate", {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        mode: "interactive", consent: "edge",

        voice: "zh-CN-YunyangNeural"
      })
    });
    expect(await screen.findByText("状态：已排队")).toBeVisible();
    expect(screen.getByText("任务 ID：job-123")).toBeVisible();
  });

  it("queues a Generate page request with a one-off voice selection", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    window.location.hash = "#generate";
    fetchSpy
      .mockResolvedValueOnce(anonymousSessionResponse())
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            eligibleFolders: [eligibleFolders[0]],
            availableFolders: [eligibleFolders[0]],
            preferUnheardNotes: true,
            defaultMode: "daily",
            defaultVoice: "zh-CN-YunyangNeural",
            availableVoices: stableVoiceOptions
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json"
            }
          }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            jobId: "job-voice",
            programId: "program-voice",
            status: "queued"
          }),
          {
            status: 202,
            headers: {
              "Content-Type": "application/json"
            }
          }
        )
      );

    render(<App />);

    await user.type(screen.getByLabelText("登录密码"), "change-me");
    await user.click(screen.getByRole("button", { name: "登录" }));
    expect(await screen.findByLabelText("本次音源")).toBeVisible();

    await user.selectOptions(screen.getByLabelText("本次音源"), "zh-CN-XiaoyiNeural");
    await user.click(screen.getByRole("button", { name: "加入生成队列" }));

    expect(fetchSpy).toHaveBeenNthCalledWith(4, "/generate", {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        mode: "interactive", consent: "edge",

        voice: "zh-CN-XiaoyiNeural"
      })
    });
  });

  it("shows all available folders even when the saved scope is narrower", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    window.location.hash = "#generate";
    fetchSpy
      .mockResolvedValueOnce(anonymousSessionResponse())
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            availableFolders: [eligibleFolders[0], eligibleFolders[2]],
            eligibleFolders: [eligibleFolders[0]],
            preferUnheardNotes: true,
            defaultMode: "daily"
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json"
            }
          }
        )
      );

    render(<App />);

    await user.type(screen.getByLabelText("登录密码"), "change-me");
    await user.click(screen.getByRole("button", { name: "登录" }));

    expect(await screen.findByLabelText(`目录范围：${eligibleFolders[0]}`)).toBeChecked();
    expect(screen.getByLabelText(`目录范围：${eligibleFolders[2]}`)).not.toBeChecked();
  });

  it("shows an error when sign in fails", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    window.location.hash = "#generate";
    fetchSpy.mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ message: "密码错误" }), {
          status: 401,
          headers: {
            "Content-Type": "application/json"
          }
        })
      )
    );

    render(<App />);

    await user.type(screen.getByLabelText("登录密码"), "wrong-password");
    await user.click(screen.getByRole("button", { name: "登录" }));

    const composerCard = screen.getByText("登录密码").closest(".composer-card");
    expect(composerCard).not.toBeNull();
    expect(await within(composerCard as HTMLElement).findByText("登录失败")).toBeVisible();
    expect(within(composerCard as HTMLElement).getByText("密码错误")).toBeVisible();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("shows the approved folders and #radio hint in Settings", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: "设置" }));

    expect(screen.getByText("#radio")).toBeVisible();
    expect(screen.getByText(eligibleFolders[0])).toBeVisible();
    expect(screen.getByText(eligibleFolders[2])).toBeVisible();
    expect(screen.getByText("电台声音")).toBeVisible();
  });

  it("renders Chinese voices, previews a selected voice, and saves the default voice", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    window.location.hash = "#settings";
    fetchSpy
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            availableFolders: [eligibleFolders[0]],
            eligibleFolders: [eligibleFolders[0]],
            preferUnheardNotes: true,
            defaultMode: "daily",
            defaultVoice: "zh-CN-YunyangNeural",
            availableVoices: stableVoiceOptions
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json"
            }
          }
        )
      )
      .mockResolvedValueOnce(sessionResponse())
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            audioUrl: "/media/audio/preview-zh-CN-YunxiNeural.mp3"
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json"
            }
          }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            availableFolders: [eligibleFolders[0]],
            eligibleFolders: [eligibleFolders[0]],
            preferUnheardNotes: true,
            defaultMode: "daily",
            defaultVoice: "zh-CN-YunxiNeural",
            availableVoices: stableVoiceOptions
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json"
            }
          }
        )
      );

    render(<App />);

    expect(await screen.findByRole("radio", { name: "云扬" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "晓晓" })).toBeVisible();
    expect(screen.getByRole("radio", { name: "晓伊" })).toBeVisible();
    expect(screen.getByRole("radio", { name: "云健" })).toBeVisible();
    expect(screen.getByRole("radio", { name: "云希" })).toBeVisible();
    expect(screen.getByRole("radio", { name: "云夏" })).toBeVisible();

    await user.type(screen.getByLabelText("settings password"), "change-me");
    await user.click(screen.getByRole("button", { name: "settings sign in" }));
    expect(await screen.findByText("登录成功")).toBeVisible();

    await user.click(screen.getByRole("radio", { name: "云希" }));
    await user.click(screen.getByRole("button", { name: "preview 云希" }));

    expect(await screen.findByText("试听音频")).toBeVisible();
    expect(screen.getByText("preview-zh-CN-YunxiNeural.mp3")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "save default voice" }));
    expect(await screen.findByText("默认声音已保存。")).toBeVisible();
    expect(screen.getByRole("radio", { name: "云希" })).toBeChecked();
  });

  it("retries the settings load after login and refuses to save while it still fails", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    window.location.hash = "#settings";
    fetchSpy
      .mockResolvedValueOnce(new Response("service unavailable", { status: 503 }))
      .mockResolvedValueOnce(sessionResponse())
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response("service unavailable", { status: 503 }));

    render(<App />);

    await user.type(screen.getByLabelText("settings password"), "change-me");
    await user.click(screen.getByRole("button", { name: "settings sign in" }));
    expect(await screen.findByText("登录成功")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "save default voice" }));

    expect(fetchSpy).not.toHaveBeenCalledWith(
      "/settings",
      expect.objectContaining({
        method: "PUT"
      })
    );
    expect(await screen.findByText("设置读取失败，请刷新页面后再保存声音。")).toBeVisible();
  });

  it("expires the settings session when voice preview returns 401", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    window.location.hash = "#settings";
    fetchSpy
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            availableFolders: ["folder-a"],
            eligibleFolders: ["folder-a"],
            preferUnheardNotes: true,
            defaultMode: "daily",
            defaultVoice: "zh-CN-YunyangNeural",
            availableVoices: [
              {
                id: "zh-CN-YunyangNeural",
                label: "Yunyang",
                gender: "male",
                styleHint: "Professional, Reliable"
              },
              {
                id: "zh-CN-YunjianNeural",
                label: "Yunjian",
                gender: "male",
                styleHint: "News"
              }
            ]
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json"
            }
          }
        )
      )
      .mockResolvedValueOnce(sessionResponse())
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "expired" }), {
          status: 401,
          headers: {
            "Content-Type": "application/json"
          }
        })
      );

    render(<App />);

    await user.type(screen.getByLabelText("settings password"), "change-me");
    await user.click(screen.getByRole("button", { name: "settings sign in" }));
    expect(await screen.findByText("登录成功")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "preview Yunjian" }));

    expect((await screen.findAllByText("登录状态已过期，请重新登录后再试听或保存。")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "preview Yunjian" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "save default voice" })).toBeDisabled();
  });

  it("expires the settings session when saving voices returns 401", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    window.location.hash = "#settings";
    fetchSpy
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            availableFolders: ["folder-a"],
            eligibleFolders: ["folder-a"],
            preferUnheardNotes: true,
            defaultMode: "daily",
            defaultVoice: "zh-CN-YunyangNeural",
            availableVoices: [
              {
                id: "zh-CN-YunyangNeural",
                label: "Yunyang",
                gender: "male",
                styleHint: "Professional, Reliable"
              },
              {
                id: "zh-CN-YunjianNeural",
                label: "Yunjian",
                gender: "male",
                styleHint: "News"
              },
              {
                id: "zh-CN-YunxiNeural",
                label: "Yunxi",
                gender: "male",
                styleHint: "Warm"
              }
            ]
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json"
            }
          }
        )
      )
      .mockResolvedValueOnce(sessionResponse())
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "expired" }), {
          status: 401,
          headers: {
            "Content-Type": "application/json"
          }
        })
      );

    render(<App />);

    await user.type(screen.getByLabelText("settings password"), "change-me");
    await user.click(screen.getByRole("button", { name: "settings sign in" }));
    expect(await screen.findByText("登录成功")).toBeVisible();

    await user.click(screen.getByRole("radio", { name: "Yunxi" }));
    await user.click(screen.getByRole("button", { name: "save default voice" }));

    expect((await screen.findAllByText("登录状态已过期，请重新登录后再试听或保存。")).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "save default voice" })).toBeDisabled();
  });

  it("starts playback when the user selects a different program from the library", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    fetchSpy.mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify([
            {
              id: "program-1",
              mode: "interactive",
              title: "即时节目：项目推进",
              summary: "围绕最新项目笔记做了一次聚焦播报。",
              status: "ready",
              audioUrl: "/media/audio/program-1.mp3",
              transcript: null,
              createdAt: "2026-05-23T09:00:00.000Z",
              updatedAt: "2026-05-23T09:01:00.000Z"
            },
            {
              id: "program-2",
              mode: "daily",
              title: "今日节目：商业笔记",
              summary: "把商业与社会主题笔记整理成了一期节目。",
              status: "ready",
              audioUrl: "/media/audio/program-2.mp3",
              transcript: null,
              createdAt: "2026-05-23T08:00:00.000Z",
              updatedAt: "2026-05-23T08:30:00.000Z"
            }
          ]),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json"
            }
          }
        )
      )
    );

    render(<App />);

    await user.click(screen.getByRole("button", { name: "节目库" }));

    const library = await screen.findByLabelText("saved programs");
    const switchButton = await within(library).findByRole("button", {
      name: "play 今日节目：商业笔记"
    });
    await user.click(switchButton);

    const player = screen.getByLabelText("Audio player");
    expect(within(player).getByText("今日节目：商业笔记")).toBeVisible();
    const audio = player.querySelector("audio");
    expect(audio?.getAttribute("src")).toBe(
      "/media/audio/program-2.mp3?v=2026-05-23T08%3A30%3A00.000Z"
    );
    expect(playSpy).toHaveBeenCalledTimes(1);
  });

  it("shows a seek bar and supports slower playback speeds for real audio", async () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: "program-1",
            mode: "interactive",
            title: "即时节目：项目推进",
            summary: "围绕最新项目笔记做了一次聚焦播报。",
            status: "ready",
            audioUrl: "/media/audio/program-1.mp3",
            transcript: null,
            createdAt: "2026-05-23T09:00:00.000Z",
            updatedAt: "2026-05-23T09:01:00.000Z"
          }
        ]),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json"
          }
        }
      )
    );

    render(<App />);

    const player = screen.getByLabelText("Audio player");
    await within(player).findByText("即时节目：项目推进");
    const audio = player.querySelector("audio") as HTMLAudioElement | null;
    expect(audio).not.toBeNull();

    Object.defineProperty(audio, "duration", {
      configurable: true,
      value: 600
    });
    Object.defineProperty(audio, "currentTime", {
      configurable: true,
      writable: true,
      value: 120
    });

    fireEvent.loadedMetadata(audio as HTMLAudioElement);
    fireEvent.timeUpdate(audio as HTMLAudioElement);

    const progress = within(player).getByLabelText("播放进度") as HTMLInputElement;
    expect(progress.value).toBe("120");
    expect(within(player).getByText("02:00 / 10:00")).toBeVisible();

    const speed = within(player).getByLabelText("播放速度") as HTMLSelectElement;
    fireEvent.change(speed, { target: { value: "0.8" } });
    expect(audio?.playbackRate).toBe(0.8);
  });

  it("keeps transcript collapsed by default and reveals segment-aware views on demand", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: "program-1",
            mode: "interactive",
            title: "Transcript episode",
            summary: "Segment aware playback",
            status: "ready",
            audioUrl: "/media/audio/program-1.mp3",
            transcript: {
              fullScript: "Segment A\n\nSegment B",
              sourceTitle: "Source note",
              segments: [
                {
                  index: 0,
                  spokenText: "Segment A",
                  sourceText: "Source A",
                  estimatedDurationSeconds: 18
                },
                {
                  index: 1,
                  spokenText: "Segment B",
                  sourceText: "Source B",
                  estimatedDurationSeconds: 22
                }
              ]
            },
            createdAt: "2026-05-23T09:00:00.000Z",
            updatedAt: "2026-05-23T09:01:00.000Z"
          }
        ]),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json"
          }
        }
      )
    );

    render(<App />);

    const player = screen.getByLabelText("Audio player");
    await within(player).findByText("Transcript episode");
    expect(within(player).queryByRole("tab", { name: "current transcript segment" })).toBeNull();

    await user.click(within(player).getByRole("button", { name: "toggle transcript panel" }));
    const transcriptDialog = screen.getByRole("dialog", { name: "transcript panel" });
    expect(within(transcriptDialog).getByRole("tab", { name: "current transcript segment" })).toBeVisible();
    expect(within(transcriptDialog).getByText("Segment A")).toBeVisible();

    const audio = player.querySelector("audio") as HTMLAudioElement | null;
    expect(audio).not.toBeNull();
    Object.defineProperty(audio, "duration", {
      configurable: true,
      value: 40
    });
    Object.defineProperty(audio, "currentTime", {
      configurable: true,
      writable: true,
      value: 21
    });

    fireEvent.loadedMetadata(audio as HTMLAudioElement);
    fireEvent.timeUpdate(audio as HTMLAudioElement);

    expect(within(transcriptDialog).getByText("Segment B")).toBeVisible();

    await user.click(within(transcriptDialog).getByRole("tab", { name: "source transcript text" }));
    expect(within(transcriptDialog).getByText("Source B")).toBeVisible();

    await user.click(within(transcriptDialog).getByRole("tab", { name: "full transcript script" }));
    expect(
      within(transcriptDialog).getByText(
        (content) => content.includes("Segment A") && content.includes("Segment B")
      )
    ).toBeVisible();

    await user.click(within(transcriptDialog).getByRole("button", { name: "close transcript panel" }));
    expect(screen.queryByRole("dialog", { name: "transcript panel" })).toBeNull();
  });

  it("normalizes transcript segment timing against the real audio duration", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: "program-1",
            mode: "interactive",
            title: "Normalized transcript episode",
            summary: "Longer audio than estimated script",
            status: "ready",
            audioUrl: "/media/audio/program-1.mp3",
            transcript: {
              fullScript: "Segment A\n\nSegment B",
              sourceTitle: "Source note",
              segments: [
                {
                  index: 0,
                  spokenText: "Segment A",
                  sourceText: "Source A",
                  estimatedDurationSeconds: 18
                },
                {
                  index: 1,
                  spokenText: "Segment B",
                  sourceText: "Source B",
                  estimatedDurationSeconds: 22
                }
              ]
            },
            createdAt: "2026-05-23T09:00:00.000Z",
            updatedAt: "2026-05-23T09:01:00.000Z"
          }
        ]),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json"
          }
        }
      )
    );

    render(<App />);

    const player = screen.getByLabelText("Audio player");
    await within(player).findByText("Normalized transcript episode");
    await user.click(within(player).getByRole("button", { name: "toggle transcript panel" }));

    const transcriptDialog = screen.getByRole("dialog", { name: "transcript panel" });
    const audio = player.querySelector("audio") as HTMLAudioElement | null;
    expect(audio).not.toBeNull();
    Object.defineProperty(audio, "duration", {
      configurable: true,
      value: 80
    });
    Object.defineProperty(audio, "currentTime", {
      configurable: true,
      writable: true,
      value: 21
    });

    fireEvent.loadedMetadata(audio as HTMLAudioElement);
    fireEvent.timeUpdate(audio as HTMLAudioElement);
    expect(within(transcriptDialog).getByText("Segment A")).toBeVisible();

    Object.defineProperty(audio, "currentTime", {
      configurable: true,
      writable: true,
      value: 45
    });
    fireEvent.timeUpdate(audio as HTMLAudioElement);
    expect(within(transcriptDialog).getByText("Segment B")).toBeVisible();
  });

  it("lets the user collapse the player so it takes less space over the page", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: "program-1",
            mode: "interactive",
            title: "Compact episode",
            summary: "A shorter player layout",
            status: "ready",
            audioUrl: "/media/audio/program-1.mp3",
            transcript: {
              fullScript: "Segment A",
              sourceTitle: "Source note",
              segments: [
                {
                  index: 0,
                  spokenText: "Segment A",
                  sourceText: "Source A",
                  estimatedDurationSeconds: 18
                }
              ]
            },
            createdAt: "2026-05-23T09:00:00.000Z",
            updatedAt: "2026-05-23T09:01:00.000Z"
          }
        ]),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json"
          }
        }
      )
    );

    render(<App />);

    const player = screen.getByLabelText("Audio player");
    await within(player).findByText("Compact episode");
    expect(within(player).getByLabelText("toggle transcript panel")).toBeVisible();

    await user.click(within(player).getByRole("button", { name: "toggle compact player" }));

    expect(within(player).queryByLabelText("toggle transcript panel")).toBeNull();
    expect(within(player).queryByLabelText("播放进度")).toBeNull();

    await user.click(within(player).getByRole("button", { name: "toggle compact player" }));

    expect(within(player).getByLabelText("toggle transcript panel")).toBeVisible();
    expect(within(player).getByLabelText("播放进度")).toBeVisible();
  });

  it("lets the player switch to the next ready program when multiple episodes exist", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    fetchSpy.mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            id: "program-1",
            mode: "interactive",
            title: "即时节目：AI Agent 应用观察",
            summary: "第一期节目。",
            status: "ready",
            audioUrl: "/media/audio/program-1.mp3",
            transcript: null,
            createdAt: "2026-05-24T08:00:00.000Z",
            updatedAt: "2026-05-24T08:05:00.000Z"
          },
          {
            id: "program-2",
            mode: "interactive",
            title: "即时节目：中文链路A",
            summary: "第二期节目。",
            status: "ready",
            audioUrl: "/media/audio/program-2.mp3",
            transcript: null,
            createdAt: "2026-05-24T08:10:00.000Z",
            updatedAt: "2026-05-24T08:15:00.000Z"
          }
        ]),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json"
          }
        }
      )
    );

    render(<App />);

    const player = screen.getByLabelText("Audio player");
    expect(await within(player).findByText("即时节目：AI Agent 应用观察")).toBeVisible();

    const nextButton = within(player).getByRole("button", { name: "下一条" });
    expect(nextButton).toBeEnabled();

    await user.click(nextButton);

    expect(within(player).getByText("即时节目：中文链路A")).toBeVisible();
    const audio = player.querySelector("audio");
    expect(audio?.getAttribute("src")).toBe(
      "/media/audio/program-2.mp3?v=2026-05-24T08%3A15%3A00.000Z"
    );
  });

  it("uploads selected markdown files and queues generation with returned upload ids", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.mocked(globalThis.fetch);
    window.location.hash = "#generate";

    fetchSpy
      .mockResolvedValueOnce(anonymousSessionResponse())
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            eligibleFolders: [eligibleFolders[0], eligibleFolders[2]],
            availableFolders: [eligibleFolders[0], eligibleFolders[2]],
            preferUnheardNotes: true,
            defaultMode: "daily",
            defaultVoice: "zh-CN-YunyangNeural",
            availableVoices: stableVoiceOptions
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json"
            }
          }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            upload: {
              id: "upload-1",
              filename: "note-a.md"
            }
          }),
          {
            status: 201,
            headers: {
              "Content-Type": "application/json"
            }
          }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            upload: {
              id: "upload-2",
              filename: "vault/商业/note-b.md"
            }
          }),
          {
            status: 201,
            headers: {
              "Content-Type": "application/json"
            }
          }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            episodes: [
              { jobId: "job-uploaded", title: "即时节目：Note A" },
              { jobId: "job-second", title: "即时节目：Note B" }
            ],
            jobId: "job-uploaded",
            programId: "program-uploaded",
            status: "queued"
          }),
          {
            status: 202,
            headers: {
              "Content-Type": "application/json"
            }
          }
        )
      );

    render(<App />);

    await user.type(screen.getByLabelText("登录密码"), "change-me");
    await user.click(screen.getByRole("button", { name: "登录" }));

    const fileInput = await screen.findByLabelText("选择笔记文件");
    const firstFile = new File(["# Note A\n\nAlpha"], "note-a.md", {
      type: "text/markdown"
    });
    const secondFile = new File(["# Note B\n\nBeta"], "note-b.md", {
      type: "text/markdown"
    });
    Object.defineProperty(secondFile, "webkitRelativePath", {
      configurable: true,
      value: "vault/商业/note-b.md"
    });

    await user.upload(fileInput, [firstFile, secondFile, new File(["Other"], "note-a.md", { type: "text/markdown" })]);
    const sameNames = await screen.findAllByLabelText("使用 note-a.md");
    expect(sameNames).toHaveLength(2);
    await user.click(sameNames[1]);
    expect(sameNames[0]).toBeChecked();

    const selectedCheckbox = await screen.findByLabelText("使用 vault/商业/note-b.md");
    expect(selectedCheckbox).toBeChecked();

    expect(screen.queryByText("确认范围")).toBeNull();
    expect(screen.getByText(/已选 2 篇，将分别生成 2 期/)).toBeVisible();

    await user.click(screen.getByRole("button", { name: "加入生成队列" }));
    expect(await screen.findByText("即时节目：Note A")).toBeVisible();
    expect(screen.getByText("即时节目：Note B")).toBeVisible();

    expect(fetchSpy).toHaveBeenNthCalledWith(
      4,
      "/uploads",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          filename: "note-a.md",
          content: "# Note A\n\nAlpha",
          contentType: "text/markdown"
        })
      })
    );
    expect(fetchSpy).toHaveBeenNthCalledWith(
      5,
      "/uploads",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          filename: "vault/商业/note-b.md",
          content: "# Note B\n\nBeta",
          contentType: "text/markdown"
        })
      })
    );
    expect(fetchSpy).toHaveBeenNthCalledWith(
      6,
      "/generate",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          mode: "interactive", consent: "edge",

          uploadIds: ["upload-1", "upload-2"],
          voice: "zh-CN-YunyangNeural"
        })
      })
    );
  });

  it("archives a program, shows it under 已归档, and can restore it back to 全部", async () => {
    const user = userEvent.setup();
    window.location.hash = "#library";
    const dataset: ProgramRecord[] = Array.from({ length: 14 }, (_, index) => {
      const issueNumber = 14 - index;
      const minute = String(issueNumber).padStart(2, "0");

      return {
        id: `program-${issueNumber}`,
        mode: "interactive" as const,
        title: `第${issueNumber}期节目`,
        summary: `第${issueNumber}期摘要`,
        status: "ready" as const,
        audioUrl: `/media/audio/program-${issueNumber}.mp3`,
        transcript: null,
        archivedAt: null,
        createdAt: `2026-05-30T08:${minute}:00.000Z`,
        updatedAt: `2026-05-30T08:${minute}:00.000Z`
      };
    });

    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : "";
      const method = init?.method ?? "GET";

      if (url.includes("/settings")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              availableFolders: eligibleFolders,
              eligibleFolders,
              preferUnheardNotes: true,
              defaultMode: "daily",
              defaultVoice: "zh-CN-YunyangNeural",
              availableVoices: []
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        );
      }

      if (url.startsWith("/programs?view=all") || url === "/programs?view=all" || url === "/programs") {
        return Promise.resolve(
          new Response(JSON.stringify(dataset), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          })
        );
      }

      if (url.endsWith("/archive") && method === "PATCH") {
        const id = url.split("/")[2] ?? "";
        const target = dataset.find((program) => program.id === id);

        if (target) {
          target.archivedAt = "2026-05-30T10:00:00.000Z";
        }

        return Promise.resolve(
          new Response(JSON.stringify({ program: target }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          })
        );
      }

      if (url.endsWith("/restore") && method === "PATCH") {
        const id = url.split("/")[2] ?? "";
        const target = dataset.find((program) => program.id === id);

        if (target) {
          target.archivedAt = null;
        }

        return Promise.resolve(
          new Response(JSON.stringify({ program: target }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          })
        );
      }

      return Promise.resolve(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      );
    });

    render(<App />);

    const library = await screen.findByLabelText("saved programs");
    expect(within(library).getByText("第14期节目")).toBeVisible();
    expect(within(library).queryByText("第1期节目")).toBeNull();

    const earlierGroup = screen.getByLabelText("group earlier");
    await user.click(within(earlierGroup).getByRole("button", { name: "加载更多" }));
    expect(await within(earlierGroup).findByText("第1期节目")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "more actions for 第14期节目" }));
    await user.click(screen.getByRole("menuitem", { name: "归档" }));

    expect(within(screen.getByLabelText("saved programs")).queryByText("第14期节目")).toBeNull();

    await user.click(screen.getByRole("tab", { name: "已归档" }));
    expect(within(screen.getByLabelText("saved programs")).getByText("第14期节目")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "more actions for 第14期节目" }));
    await user.click(screen.getByRole("menuitem", { name: "恢复到全部" }));

    await user.click(screen.getByRole("tab", { name: "全部" }));
    expect(within(screen.getByLabelText("saved programs")).getByText("第14期节目")).toBeVisible();
  });

  it("asks for the password inline and retries the archive action after a 401", async () => {
    const user = userEvent.setup();
    window.location.hash = "#library";
    const dataset: ProgramRecord[] = [
      {
        id: "program-2",
        mode: "interactive",
        title: "第二期节目",
        summary: "第二期摘要",
        status: "ready",
        audioUrl: "/media/audio/program-2.mp3",
        transcript: null,
        archivedAt: null,
        createdAt: "2026-05-30T08:02:00.000Z",
        updatedAt: "2026-05-30T08:02:00.000Z"
      },
      {
        id: "program-1",
        mode: "interactive",
        title: "第一期节目",
        summary: "第一期摘要",
        status: "ready",
        audioUrl: "/media/audio/program-1.mp3",
        transcript: null,
        archivedAt: null,
        createdAt: "2026-05-30T08:01:00.000Z",
        updatedAt: "2026-05-30T08:01:00.000Z"
      }
    ];
    let archiveAttempts = 0;

    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : "";
      const method = init?.method ?? "GET";

      if (url === "/auth/session") {
        return Promise.resolve(sessionResponse());
      }

      if (url === "/auth/login" && method === "POST") {
        return Promise.resolve(new Response(null, { status: 204 }));
      }

      if (url.includes("/settings")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              availableFolders: eligibleFolders,
              eligibleFolders,
              preferUnheardNotes: true,
              defaultMode: "daily",
              defaultVoice: "zh-CN-YunyangNeural",
              availableVoices: []
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        );
      }

      if (url.startsWith("/programs?view=all") || url === "/programs?view=all" || url === "/programs") {
        return Promise.resolve(
          new Response(JSON.stringify(dataset), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          })
        );
      }

      if (url.endsWith("/archive") && method === "PATCH") {
        archiveAttempts += 1;

        if (archiveAttempts === 1) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: "unauthorized" }), {
              status: 401,
              headers: { "Content-Type": "application/json" }
            })
          );
        }

        const id = url.split("/")[2] ?? "";
        const target = dataset.find((program) => program.id === id);

        if (target) {
          target.archivedAt = "2026-05-30T10:00:00.000Z";
        }

        return Promise.resolve(
          new Response(JSON.stringify({ program: target }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          })
        );
      }

      return Promise.resolve(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      );
    });

    render(<App />);

    const library = await screen.findByLabelText("saved programs");
    expect(within(library).getByText("第二期节目")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "more actions for 第二期节目" }));
    await user.click(screen.getByRole("menuitem", { name: "归档" }));

    // No native window.prompt any more: an inline login card appears and the
    // mutation is retried after signing in.
    expect(await screen.findByText("登录状态已过期")).toBeVisible();

    await user.type(screen.getByLabelText("登录密码"), "change-me");
    await user.click(screen.getByRole("button", { name: "登录" }));

    await waitFor(() => {
      expect(within(screen.getByLabelText("saved programs")).queryByText("第二期节目")).toBeNull();
    });
    expect(archiveAttempts).toBe(2);
  });

  it("deletes the current program and switches the player to the next available episode", async () => {
    const user = userEvent.setup();
    window.location.hash = "#library";
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    const dataset = [
      {
        id: "program-3",
        mode: "interactive",
        title: "第三期节目",
        summary: "第三期摘要",
        status: "ready",
        audioUrl: "/media/audio/program-3.mp3",
        transcript: null,
        archivedAt: null,
        createdAt: "2026-05-30T08:03:00.000Z",
        updatedAt: "2026-05-30T08:03:00.000Z"
      },
      {
        id: "program-2",
        mode: "interactive",
        title: "第二期节目",
        summary: "第二期摘要",
        status: "ready",
        audioUrl: "/media/audio/program-2.mp3",
        transcript: null,
        archivedAt: null,
        createdAt: "2026-05-30T08:02:00.000Z",
        updatedAt: "2026-05-30T08:02:00.000Z"
      },
      {
        id: "program-1",
        mode: "interactive",
        title: "第一期节目",
        summary: "第一期摘要",
        status: "ready",
        audioUrl: "/media/audio/program-1.mp3",
        transcript: null,
        archivedAt: null,
        createdAt: "2026-05-30T08:01:00.000Z",
        updatedAt: "2026-05-30T08:01:00.000Z"
      }
    ];

    vi.mocked(globalThis.fetch).mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : "";
      const method = init?.method ?? "GET";

      if (url.includes("/settings")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              availableFolders: eligibleFolders,
              eligibleFolders,
              preferUnheardNotes: true,
              defaultMode: "daily",
              defaultVoice: "zh-CN-YunyangNeural",
              availableVoices: []
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )
        );
      }

      if (url.startsWith("/programs?view=all") || url === "/programs?view=all" || url === "/programs") {
        return Promise.resolve(
          new Response(JSON.stringify(dataset), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          })
        );
      }

      if (url === "/programs/program-3" && method === "DELETE") {
        dataset.splice(
          dataset.findIndex((program) => program.id === "program-3"),
          1
        );

        return Promise.resolve(new Response(null, { status: 204 }));
      }

      return Promise.resolve(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        })
      );
    });

    render(<App />);

    const player = screen.getByLabelText("Audio player");
    const library = await screen.findByLabelText("saved programs");
    expect(within(library).getByText("第三期节目")).toBeVisible();
    expect(within(player).getByText("第三期节目")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "more actions for 第三期节目" }));
    await user.click(screen.getByRole("menuitem", { name: "彻底删除" }));

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(within(screen.getByLabelText("saved programs")).getByText("第二期节目")).toBeVisible();
    expect(within(player).getByText("第二期节目")).toBeVisible();
    expect(playSpy).toHaveBeenCalled();
  });
  it("resumes the saved position for the current program", async () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: "program-1",
            mode: "interactive",
            title: "即时节目：项目推进",
            summary: "围绕最新项目笔记做了一次聚焦播报。",
            status: "ready",
            audioUrl: "/media/audio/program-1.mp3",
            transcript: null,
            archivedAt: null,
            createdAt: "2026-05-23T09:00:00.000Z",
            updatedAt: "2026-05-23T09:01:00.000Z"
          }
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    window.localStorage.setItem(
      "or.player.v1",
      JSON.stringify({
        rate: 1,
        volume: 1,
        ui: { compact: false },
        lastProgramId: "program-1",
        sleep: { mode: "off" },
        positions: {
          "program-1": { seconds: 120, duration: 600, updatedAt: Date.now() }
        }
      })
    );

    render(<App />);

    const player = screen.getByLabelText("Audio player");
    await within(player).findByText("即时节目：项目推进");
    const audio = player.querySelector("audio") as HTMLAudioElement;
    Object.defineProperty(audio, "duration", { configurable: true, value: 600 });
    Object.defineProperty(audio, "currentTime", { configurable: true, writable: true, value: 0 });

    fireEvent.loadedMetadata(audio);

    expect(audio.currentTime).toBe(120);
    expect(within(player).getByLabelText("播放进度")).toHaveValue("120");
  });

  it("autoplays the next ready program when the current one ends", async () => {
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: "program-1",
            mode: "interactive",
            title: "即时节目：AI Agent 应用观察",
            summary: "第一期摘要",
            status: "ready",
            audioUrl: "/media/audio/program-1.mp3",
            transcript: null,
            archivedAt: null,
            createdAt: "2026-05-24T08:16:00.000Z",
            updatedAt: "2026-05-24T08:16:00.000Z"
          },
          {
            id: "program-2",
            mode: "daily",
            title: "即时节目：中文链路A",
            summary: "第二期摘要",
            status: "ready",
            audioUrl: "/media/audio/program-2.mp3",
            transcript: null,
            archivedAt: null,
            createdAt: "2026-05-24T08:15:00.000Z",
            updatedAt: "2026-05-24T08:15:00.000Z"
          }
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    render(<App />);

    const player = screen.getByLabelText("Audio player");
    await within(player).findByText("即时节目：AI Agent 应用观察");
    const audio = player.querySelector("audio") as HTMLAudioElement;

    fireEvent.ended(audio);

    await waitFor(() => {
      expect(within(player).getByText("即时节目：中文链路A")).toBeVisible();
    });
    expect(playSpy).toHaveBeenCalled();
  });

  it("stops after the current episode when the sleep timer says 播完本集", async () => {
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: "program-1",
            mode: "interactive",
            title: "即时节目：AI Agent 应用观察",
            summary: "第一期摘要",
            status: "ready",
            audioUrl: "/media/audio/program-1.mp3",
            transcript: null,
            archivedAt: null,
            createdAt: "2026-05-24T08:16:00.000Z",
            updatedAt: "2026-05-24T08:16:00.000Z"
          },
          {
            id: "program-2",
            mode: "daily",
            title: "即时节目：中文链路A",
            summary: "第二期摘要",
            status: "ready",
            audioUrl: "/media/audio/program-2.mp3",
            transcript: null,
            archivedAt: null,
            createdAt: "2026-05-24T08:15:00.000Z",
            updatedAt: "2026-05-24T08:15:00.000Z"
          }
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    render(<App />);

    const player = screen.getByLabelText("Audio player");
    await within(player).findByText("即时节目：AI Agent 应用观察");

    await userEvent.setup().click(within(player).getByRole("button", { name: "睡眠定时" }));
    await userEvent.setup().click(screen.getByRole("menuitem", { name: "播完本集" }));
    expect(within(player).getByText("播完本集")).toBeVisible();

    const audio = player.querySelector("audio") as HTMLAudioElement;
    fireEvent.ended(audio);

    expect(within(player).getByText("即时节目：AI Agent 应用观察")).toBeVisible();
    expect(within(player).queryByText("即时节目：中文链路A")).toBeNull();
    expect(playSpy).not.toHaveBeenCalled();
  });

  it("persists the playback rate across a remount", async () => {
    const user = userEvent.setup();
    const first = render(<App />);
    const player = screen.getByLabelText("Audio player");

    await user.selectOptions(within(player).getByLabelText("播放速度"), "1.5");
    expect(window.localStorage.getItem("or.player.v1")).toContain('"rate":1.5');

    first.unmount();
    render(<App />);

    const nextPlayer = screen.getByLabelText("Audio player");
    expect(within(nextPlayer).getByLabelText("播放速度")).toHaveValue("1.5");
  });

  it("publishes lock-screen metadata for the current program", async () => {
    const setActionHandler = vi.fn();
    const setPositionState = vi.fn();
    Object.defineProperty(navigator, "mediaSession", {
      configurable: true,
      value: { metadata: null, setActionHandler, setPositionState }
    });

    class FakeMediaMetadata {
      constructor(public init: unknown) {}
    }

    vi.stubGlobal("MediaMetadata", FakeMediaMetadata);

    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          {
            id: "program-1",
            mode: "daily",
            title: "第 12 期 · 商业笔记",
            summary: "摘要",
            status: "ready",
            audioUrl: "/media/audio/program-1.mp3",
            transcript: null,
            archivedAt: null,
            createdAt: "2026-11-17T08:00:00.000Z",
            updatedAt: "2026-11-17T08:01:00.000Z"
          }
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    try {
      render(<App />);
      const player = screen.getByLabelText("Audio player");
      await within(player).findByText("第 12 期 · 商业笔记");

      const session = (navigator as Navigator & { mediaSession: { metadata: FakeMediaMetadata | null } })
        .mediaSession;

      expect(session.metadata?.init).toEqual(
        expect.objectContaining({
          title: "第 12 期 · 商业笔记",
          artist: "黑曜石电台"
        })
      );
      expect(setActionHandler).toHaveBeenCalledWith("seekforward", expect.any(Function));
      expect(setActionHandler).toHaveBeenCalledWith("nexttrack", expect.any(Function));
    } finally {
      Reflect.deleteProperty(navigator, "mediaSession");
      vi.unstubAllGlobals();
    }
  });
});
