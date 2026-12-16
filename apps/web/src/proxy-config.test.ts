// @vitest-environment node

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

describe("vite proxy config", () => {
  it("proxies every API route the web app calls during generation", () => {
    const source = readFileSync(join(import.meta.dirname, "../vite.config.ts"), "utf8");

    expect(source).toContain('"/auth": "http://localhost:3001"');
    expect(source).toContain('"/generate": "http://localhost:3001"');
    expect(source).toContain('"/media": "http://localhost:3001"');
    expect(source).toContain('"/programs": "http://localhost:3001"');
    expect(source).toContain('"/settings": "http://localhost:3001"');
    expect(source).toContain('"/uploads": "http://localhost:3001"');
  });
});
