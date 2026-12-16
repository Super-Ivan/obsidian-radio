import { afterEach, expect, it, vi } from "vitest";
import { resolveVaultScope } from "./vault";

afterEach(() => { vi.unstubAllEnvs(); });

it("keeps built-in suggestions out of automatic selection without authorization", () => {
  vi.stubEnv("ELIGIBLE_FOLDERS", undefined);
  expect(resolveVaultScope([])).toEqual([]);
});

it("normalizes the allowlist before filtering old settings", () => {
  vi.stubEnv("ELIGIBLE_FOLDERS", "Public/,Other");
  expect(resolveVaultScope(["Private", "Public"])).toEqual(["Public"]);
});

it.each([", ,", "../Private", "Public/../Private"])("does not expand invalid scope %s", (value) => {
  vi.stubEnv("ELIGIBLE_FOLDERS", value);
  expect(resolveVaultScope([])).toEqual([]);
  expect(resolveVaultScope(["Private"])).toEqual([]);
});
