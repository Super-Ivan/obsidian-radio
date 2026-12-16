import { describe, expect, it } from "vitest";
import { createAppConfig } from "./config";

describe("createAppConfig", () => {
  it("normalizes configured folders", () => {
    const result = createAppConfig({
      vaultRoot: "/vault",
      eligibleFolders: ["Work", "Work/", "/Ideas"]
    });

    expect(result.eligibleFolders).toEqual(["/Work", "/Ideas"]);
  });
});
