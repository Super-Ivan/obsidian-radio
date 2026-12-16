import { describe, expect, it } from "vitest";

describe("db bootstrap", () => {
  it("loads the db entrypoint module", async () => {
    const module = await import("./index");

    expect(module).toBeTypeOf("object");
  });
});
