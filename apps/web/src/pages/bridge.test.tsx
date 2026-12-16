import { afterEach, expect, it, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../lib/api";
import { Bridge } from "./bridge";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it("shows the received version, requires device consent and only submits the selected event", async () => {
  const user = userEvent.setup();
  const item = {
    event: "event-2",
    source: "source",
    revision: 2,
    title: "随笔",
    extent: "full",
    preview: "预览文章",
    allow_voice: true,
    allow_edit: false,
    produced: false,
  };
  const data = {
    devices: [{ source: "source", name: "本地设备", paired: true, voice: "edge" }],
    items: [item],
  };
  vi.spyOn(api, "bridge")
    .mockResolvedValueOnce({ ...data, items: [{ ...item, allow_voice: false }] })
    .mockResolvedValue(data);
  const queue = vi.spyOn(api, "queueGeneration").mockResolvedValue({ jobId: "job", status: "queued" });
  render(
    <Bridge
      provider="edge"
      editor={{
        enabled: false,
        editUploads: false,
        editRss: false,
        voiceFolders: [],
        editFolders: [],
        provider: "openai",
        model: "demo",
        configured: false,
        stored: false,
        models: {},
      }}
    />,
  );
  await user.click(screen.getByText("刷新设备与收件箱"));
  await user.click(await screen.findByText(/本地设备/));
  await user.click(screen.getByText(/第 2 版/));
  expect(screen.getByText("采集端未授权语音")).toBeDisabled();
  expect(queue).not.toHaveBeenCalled();
  await user.click(screen.getByText("刷新设备与收件箱"));
  await user.click(await screen.findByText("原文合成此篇"));
  expect(queue).toHaveBeenCalledWith({ mode: "interactive", consent: "edge", deliveryId: "event-2" });
});
