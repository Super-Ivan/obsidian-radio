import { describe, expect, it } from "vitest";

describe("api bootstrap", () => {
  it("loads the server bootstrap module", async () => {
    const module = await import("./server");

    expect(module).toBeTypeOf("object");
  });
});
