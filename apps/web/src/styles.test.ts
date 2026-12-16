import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const stylesPath = resolve(process.cwd(), "src/styles.css");
const indexHtmlPath = resolve(process.cwd(), "index.html");
const styles = readFileSync(stylesPath, "utf8");
const indexHtml = readFileSync(indexHtmlPath, "utf8");

describe("design tokens", () => {
  it("keeps a shared heading and body stack and a single type scale", () => {
    expect(styles).toContain('--font-sans: system-ui, -apple-system, "PingFang SC"');
    expect(styles).toContain('--font-serif: var(--font-sans);');
    expect(styles).toContain("--fs-xs: 0.75rem;");
    expect(styles).toContain("--fs-sm: 0.8125rem;");
    expect(styles).toContain("--fs-base: 1rem;");
    expect(styles).toContain("--fs-xl: 1.75rem;");
    // 中文不能有负字距：负值会让汉字相贴
    expect(styles).not.toContain("letter-spacing: -");
    // 固定底部两层的高度必须写进令牌，页面让位才能算准
    expect(styles).toContain("--tabbar-h: 56px;");
    expect(styles).toContain("--dock-h: 88px;");
  });

  it("uses the dawn palette with one accent", () => {
    expect(styles).toContain("color-scheme: dark;");
    expect(styles).toContain("--bg: #09161d;");
    expect(styles).toContain("--ink: #f4f6f3;");
    expect(styles).toContain("--accent: #ffb473;");
  });
});

describe("responsive styles", () => {
  it("keeps long mobile content inside the viewport", () => {
    expect(styles).toContain(".shell {\n  min-height: 100dvh;\n  position: relative;\n  overflow-x: hidden;");
    expect(styles).toContain("button,\ninput,\ntextarea,\nselect {\n  font: inherit;\n  color: inherit;\n  max-width: 100%;");
    expect(styles).toContain("overflow-wrap: anywhere;");
    expect(styles).toContain("text-wrap: pretty;");
  });

  it("reserves space for the dock and the tab bar so nothing is covered", () => {
    expect(styles).toContain(
      "calc(var(--dock-visible-height) + var(--tabbar-h) + var(--sp-4) + env(safe-area-inset-bottom, 0px))"
    );
    expect(styles).toContain("bottom: calc(var(--tabbar-h) + env(safe-area-inset-bottom, 0px));");
    expect(styles).toContain(".tabbar {\n  position: fixed;");
    expect(styles).toContain("grid-template-columns: repeat(4, minmax(0, 1fr));");
  });

  it("declares the viewport safe-area cover so env() is not a no-op on iOS", () => {
    expect(indexHtml).toContain("viewport-fit=cover");
    expect(indexHtml).toContain('<html lang="zh-CN">');
    expect(styles).toContain("env(safe-area-inset-bottom, 0px)");
  });

  it("keeps touch targets and accessibility affordances", () => {
    expect(styles).toContain("min-height: 44px;");
    expect(styles).toContain(":focus-visible {");
    expect(styles).toContain("@media (prefers-reduced-motion: reduce)");
    expect(styles).toContain(".sr-only {");
  });

  it("renders loading and error states instead of a silent empty list", () => {
    expect(styles).toContain(".skeleton-stack {");
    expect(styles).toContain(".error-state,");
    expect(styles).toContain(".login-card {");
  });
});
