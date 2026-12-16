import { describe, expect, it } from "vitest";
import { App } from "./app";

describe("web bootstrap", () => {
  it("exports the app shell", () => {
    expect(App).toBeTypeOf("function");
  });
});
