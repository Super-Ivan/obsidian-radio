import { createHash } from "node:crypto";
import { defaultEligibleFolders } from "./config";
import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { parseMarkdownNote } from "./note-parser";

export type VaultNoteSnapshot = {
  filename: string;
  contentType: "text/markdown";
  content: string;
  title: string;
  plainText: string;
  tags: string[];
  updatedAt: string;
  sizeBytes: number;
};

type SelectVaultNoteSnapshotsInput = {
  vaultRoot: string;
  folders: string[];
  limit: number;
  excludeFilenames?: string[];
  history?: { filename: string; digest?: string; content?: string }[];
  versions?: "new" | "changed";
  accept?: (filename: string) => boolean;
};

type VaultCandidate = VaultNoteSnapshot & {
  sourcePath: string;
  modifiedAtMs: number;
  chineseCharacterCount: number;
  chineseRatio: number;
};

const supportedExtensions = new Set([".md", ".markdown", ".txt"]);

/**
 * 仅有正文的 #radio 笔记可低于 600 字。已生成的正文按版本排除。
 */
export const MIN_NOTE_CHARACTERS = 600;

export function versionOf(rawMarkdown: string) {
  const plain = parseMarkdownNote({rawMarkdown, sourcePath:""}).plainText;
  return createHash("sha256").update(plain.normalize("NFC").replace(/\s+/g, "")).digest("hex");
}

const getBodyLength = (plainText: string) => plainText.replace(/\s+/g, "").length;

// Only descend into real directories within the configured vault. Check each
// component so a junction at an intermediate level cannot expand the scope.
export function normalizeScope(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const folders = new Set<string>();
  for (const raw of value) {
    if (typeof raw !== "string") return null;
    const folder = raw.trim().replace(/\\/g, "/").replace(/\/+$/, "");
    if (!folder || /[:\0]/.test(folder) || folder.split("/").some((part) =>
      !part || part.trim() === "." || part.trim() === ".."
    )) return null;
    folders.add(folder);
  }
  return [...folders];
}

function folderInsideVault(root: string, folder: string): string | null {
  let path = root;
  for (const part of folder.split("/")) {
    path = join(path, part);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return null;
  }
  return path;
}

const isSupportedNoteFile = (filename: string) => {
  const lower = filename.toLowerCase();
  return [...supportedExtensions].some((extension) => lower.endsWith(extension));
};

const countChineseCharacters = (text: string) =>
  [...text].filter((character) => character >= "\u4e00" && character <= "\u9fff").length;

const walkFiles = (root: string): string[] => {
  const stats = statSync(root, { throwIfNoEntry: false });

  if (!stats) {
    return [];
  }

  if (!stats.isDirectory()) {
    return stats.isFile() ? [root] : [];
  }

  const entries = readdirSync(root, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const entryPath = join(root, entry.name);

    if (entry.name.startsWith(".")) continue;
    if (entry.isDirectory()) {
      files.push(...walkFiles(entryPath));
      continue;
    }

    if (entry.isFile()) {
      files.push(entryPath);
    }
  }

  return files;
};

const compareCandidates = (left: VaultCandidate, right: VaultCandidate) => {
  const leftIsRadio = left.tags.includes("radio");
  const rightIsRadio = right.tags.includes("radio");
  const leftIsChinese = left.chineseCharacterCount >= 120 || left.chineseRatio >= 0.15;
  const rightIsChinese = right.chineseCharacterCount >= 120 || right.chineseRatio >= 0.15;

  if (leftIsRadio !== rightIsRadio) {
    return leftIsRadio ? -1 : 1;
  }

  if (leftIsChinese !== rightIsChinese) {
    return leftIsChinese ? -1 : 1;
  }

  // 取消「离 4500 字最近」偏好：长度不参与排序，同优先级按更新时间新→旧。
  return right.modifiedAtMs - left.modifiedAtMs;
};

export const selectVaultNoteSnapshots = ({
  vaultRoot,
  folders,
  limit,
  history = [], versions = "new", accept,
  excludeFilenames = []
}: SelectVaultNoteSnapshotsInput): VaultNoteSnapshot[] => {
  if (limit <= 0) return [];
  const candidates: VaultCandidate[] = [];
  const excluded = new Set(excludeFilenames);
  const paths = new Set(history.map(row => row.filename));
  const digests = new Set<string>();
  for (const row of history) {
    if (row.digest) digests.add(row.digest);
    else if (row.content) digests.add(versionOf(row.content));
    else excluded.add(row.filename);
  }

  for (const folder of normalizeScope(folders) ?? []) {
    const folderPath = folderInsideVault(vaultRoot, folder);
    if (!folderPath) continue;

    for (const filePath of walkFiles(folderPath)) {
      if (!isSupportedNoteFile(filePath)) {
        continue;
      }

      const sourcePath = relative(vaultRoot, filePath).split(sep).join("/");
      if (excluded.has(sourcePath) || (accept && !accept(sourcePath))) continue;
      if (paths.has(sourcePath) !== (versions === "changed")) continue;
      excluded.add(sourcePath);
      const rawMarkdown = readFileSync(filePath, "utf8");
      const parsed = parseMarkdownNote({ sourcePath, rawMarkdown });

      const body = parsed.plainText;
      if (!body || (!parsed.tags.includes("radio") && getBodyLength(body) < MIN_NOTE_CHARACTERS)) continue;
      if (digests.has(versionOf(rawMarkdown))) continue;

      const stats = statSync(filePath);
      const chineseCharacterCount = countChineseCharacters(parsed.plainText);
      const chineseRatio = chineseCharacterCount / Math.max(parsed.plainText.length, 1);

      candidates.push({
        filename: parsed.sourcePath,
        contentType: "text/markdown",
        content: rawMarkdown,
        title: parsed.title,
        plainText: parsed.plainText,
        tags: parsed.tags,
        updatedAt: stats.mtime.toISOString(),
        sizeBytes: Buffer.byteLength(rawMarkdown, "utf8"),
        sourcePath: filePath,
        modifiedAtMs: stats.mtimeMs,
        chineseCharacterCount,
        chineseRatio
      });
      // Retain only the best N note bodies, even for large vaults.
      if (candidates.length > limit) {
        candidates.sort(compareCandidates);
        candidates.pop();
      }
    }
  }

  return candidates
    .sort(compareCandidates)
    .slice(0, limit)
    .map(({ sourcePath, modifiedAtMs, chineseCharacterCount, chineseRatio, ...note }) => note);
};

export const resolveConfiguredEligibleFolders = () => {
  const raw = process.env.ELIGIBLE_FOLDERS?.trim();

  if (!raw) {
    return [...defaultEligibleFolders];
  }

  const folders = raw
    .split(",")
    .map((folder) => folder.trim())
    .filter(Boolean);

  return normalizeScope(folders) ?? [];
};

// A configured server allowlist is a hard ceiling, even for old DB settings.
export function resolveVaultScope(saved: string[]): string[] {
  const configured = resolveConfiguredEligibleFolders();
  if (!saved.length) return process.env.ELIGIBLE_FOLDERS?.trim() ? configured : [];
  const safe = normalizeScope(saved) ?? [];
  return process.env.ELIGIBLE_FOLDERS?.trim()
    ? safe.filter((folder) => configured.includes(folder))
    : safe;
}

export function snapshotUpload(note: VaultNoteSnapshot) {
  return {
    digest: versionOf(note.content),
    id: `vault:${note.filename}`,
    filename: note.filename,
    contentType: note.contentType,
    content: note.content,
    sizeBytes: note.sizeBytes,
    createdAt: note.updatedAt
  };
}
