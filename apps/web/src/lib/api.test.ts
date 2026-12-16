import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  api,
  ApiError,
  AuthError,
  DEFAULT_AUTH_ERROR_MESSAGE,
  isAuthError
} from "./api";

const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" }
  });

describe("api client", () => {
  const fetchSpy = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();

  beforeEach(() => {
    fetchSpy.mockReset();
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends cookies with every GET and parses JSON", async () => {
    fetchSpy.mockResolvedValue(json([{ id: "program-1" }]));

    const programs = await api.listPrograms();

    expect(fetchSpy).toHaveBeenCalledWith("/programs?view=all&fields=summary", { credentials: "include" });
    expect(programs).toEqual([{ id: "program-1" }]);
  });

  it("serializes JSON bodies and keeps the method", async () => {
    fetchSpy.mockResolvedValue(json({ jobId: "job-1", status: "queued" }, 202));

    await api.queueGeneration({
      mode: "interactive",

      voice: "zh-CN-YunyangNeural"
    });

    expect(fetchSpy).toHaveBeenCalledWith("/generate", {
      credentials: "include",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "interactive",

        voice: "zh-CN-YunyangNeural"
      })
    });
  });

  it("treats 204 as an empty success", async () => {
    fetchSpy.mockResolvedValue(new Response(null, { status: 204 }));

    await expect(api.login("secret")).resolves.toBeNull();
  });

  it("maps a 401 on a data endpoint to AuthError with a session-expired message", async () => {
    fetchSpy.mockResolvedValue(json({ error: "unauthorized" }, 401));

    const error = await api.listPrograms().catch((caught: unknown) => caught);

    expect(isAuthError(error)).toBe(true);
    expect(error).toBeInstanceOf(AuthError);
    expect((error as AuthError).message).toBe(DEFAULT_AUTH_ERROR_MESSAGE);
    expect((error as AuthError).status).toBe(401);
  });

  it("keeps the server message for a wrong password on login", async () => {
    fetchSpy.mockResolvedValue(json({ message: "密码错误" }, 401));

    const error = await api.login("wrong").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect(isAuthError(error)).toBe(false);
    expect((error as ApiError).message).toBe("密码错误");
  });

  it("exposes status and body for other failures", async () => {
    fetchSpy.mockResolvedValue(json({ message: "boom" }, 503));

    const error = await api.getSettings().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(503);
    expect((error as ApiError).message).toBe("boom");
  });

  it("forwards the abort signal so polling can be cancelled", async () => {
    fetchSpy.mockResolvedValue(json([]));
    const controller = new AbortController();

    await api.listPrograms(controller.signal);

    expect(fetchSpy).toHaveBeenCalledWith("/programs?view=all&fields=summary", {
      credentials: "include",
      signal: controller.signal
    });
  });
});
