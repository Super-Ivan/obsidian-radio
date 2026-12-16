import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { MIN_NOTE_CHARACTERS, selectVaultNoteSnapshots } from "./vault";

const LONG_ZH_BODY = "这是一篇足够长的中文笔记，用来验证选文策略在取消目标时长偏好之后仍然只看最低字数门槛与内容信号。";

const makeVault = (tempDirsToRemove: string[]) => {
  const vaultRoot = mkdtempSync(join(tmpdir(), "obsidian-radio-vault-select-"));
  tempDirsToRemove.push(vaultRoot);
  mkdirSync(join(vaultRoot, "Inbox"), { recursive: true });

  return vaultRoot;
};

const writeNote = (vaultRoot: string, name: string, body: string) => {
  writeFileSync(join(vaultRoot, "Inbox", name), `# ${name}\n\n${body}`);
};

const setMtime = (vaultRoot: string, name: string, iso: string) => {
  const when = new Date(iso);
  utimesSync(join(vaultRoot, "Inbox", name), when, when);
};

describe("vault note selection", () => {
  const tempDirsToRemove: string[] = [];

  afterEach(() => {
    while (tempDirsToRemove.length > 0) {
      const dir = tempDirsToRemove.pop();

      if (dir) {
        rmSync(dir, { force: true, recursive: true });
      }
    }
  });

  it("deduplicates overlapping folders and rejects parent traversal", () => {
    const root = makeVault(tempDirsToRemove);
    writeNote(root, "eligible.md", LONG_ZH_BODY.repeat(20));
    expect(selectVaultNoteSnapshots({ vaultRoot: root, folders: ["Inbox", "Inbox/"], limit: 2 })).toHaveLength(1);
    expect(selectVaultNoteSnapshots({ vaultRoot: root, folders: ["Inbox/../Inbox"], limit: 2 })).toHaveLength(0);
  });

  it("exposes the 600 character minimum gate", () => {
    expect(MIN_NOTE_CHARACTERS).toBe(600);
  });

  it("prefers real Chinese notes over longer English reference material", () => {
    const vaultRoot = makeVault(tempDirsToRemove);

    writeNote(
      vaultRoot,
      "technical-writing-handbook.md",
      "This is English reference material. ".repeat(400)
    );
    writeNote(vaultRoot, "ai-agent-observations.md", LONG_ZH_BODY.repeat(20));

    const selected = selectVaultNoteSnapshots({
      vaultRoot,
      folders: ["Inbox"],
      limit: 1
    });

    expect(selected).toHaveLength(1);
    expect(selected[0]?.filename).toBe("Inbox/ai-agent-observations.md");
  });

  it("skips notes shorter than the 600 character minimum", () => {
    const vaultRoot = makeVault(tempDirsToRemove);

    writeNote(vaultRoot, "too-short.md", "太短的笔记，不应该被选入节目。".repeat(5));

    const onlyShort = selectVaultNoteSnapshots({
      vaultRoot,
      folders: ["Inbox"],
      limit: 1
    });

    expect(onlyShort).toEqual([]);

    writeNote(vaultRoot, "long-enough.md", LONG_ZH_BODY.repeat(20));

    const withLong = selectVaultNoteSnapshots({
      vaultRoot,
      folders: ["Inbox"],
      limit: 1
    });

    expect(withLong).toHaveLength(1);
    expect(withLong[0]?.filename).toBe("Inbox/long-enough.md");
  });

  it("does not prefer a shorter note: length is no longer a ranking signal", () => {
    const vaultRoot = makeVault(tempDirsToRemove);

    // 长文更新、短文更旧：旧的「离 4500 字最近」逻辑会选短文，新策略应选更新的长文。
    writeNote(vaultRoot, "very-long-report.md", LONG_ZH_BODY.repeat(120));
    writeNote(vaultRoot, "short-but-dense.md", LONG_ZH_BODY.repeat(14));
    setMtime(vaultRoot, "very-long-report.md", "2026-11-17T08:00:00.000Z");
    setMtime(vaultRoot, "short-but-dense.md", "2026-11-10T08:00:00.000Z");

    const selected = selectVaultNoteSnapshots({
      vaultRoot,
      folders: ["Inbox"],
      limit: 1
    });

    expect(selected).toHaveLength(1);
    expect(selected[0]?.filename).toBe("Inbox/very-long-report.md");
  });

  it("keeps #radio priority over plain notes even when the radio note is older", () => {
    const vaultRoot = makeVault(tempDirsToRemove);

    writeNote(vaultRoot, "plain-note.md", `${LONG_ZH_BODY.repeat(20)}`);
    writeNote(vaultRoot, "radio-note.md", `#radio\n\n${LONG_ZH_BODY.repeat(20)}`);
    setMtime(vaultRoot, "radio-note.md", "2026-11-01T08:00:00.000Z");
    setMtime(vaultRoot, "plain-note.md", "2026-11-16T08:00:00.000Z");

    const selected = selectVaultNoteSnapshots({
      vaultRoot,
      folders: ["Inbox"],
      limit: 1
    });

    expect(selected).toHaveLength(1);
    expect(selected[0]?.filename).toBe("Inbox/radio-note.md");
  });

  it("skips excluded vault filenames", () => {
    const vaultRoot = makeVault(tempDirsToRemove);

    writeNote(vaultRoot, "first.md", LONG_ZH_BODY.repeat(20));
    writeNote(vaultRoot, "second.md", LONG_ZH_BODY.repeat(20));

    const selected = selectVaultNoteSnapshots({
      vaultRoot,
      folders: ["Inbox"],
      limit: 1,
      excludeFilenames: ["Inbox/first.md"]
    });

    expect(selected).toHaveLength(1);
    expect(selected[0]?.filename).toBe("Inbox/second.md");
  });
});
