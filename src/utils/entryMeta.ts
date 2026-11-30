import fs from "node:fs";
import path from "node:path";
import type { CollectionEntry } from "astro:content";
import type { VaultCollectionName } from "./vaultPaths";

export type VaultCollectionEntry =
  | CollectionEntry<"posts">
  | CollectionEntry<"notes">
  | CollectionEntry<"wip">;

export const ENTRY_KIND_META: Record<
  VaultCollectionName,
  { label: string; emoji: string; description: string }
> = {
  posts: {
    label: "文章",
    emoji: "📄",
    description: "博客文章",
  },
  notes: {
    label: "常青笔记",
    emoji: "🌲",
    description: "验证过的明确观点，可被长期引用",
  },
  wip: {
    label: "待整理",
    emoji: "🧩",
    description: "还没想透的问题、初步猜想与攒起来的样例",
  },
};

const fsDateCache = new Map<string, { birthtime: Date; mtime: Date }>();

function getFileTimes(filePath: string | undefined): {
  birthtime: Date;
  mtime: Date;
} {
  if (!filePath) {
    const now = new Date();
    return { birthtime: now, mtime: now };
  }

  const cached = fsDateCache.get(filePath);
  if (cached) return cached;

  try {
    const absPath = path.isAbsolute(filePath)
      ? filePath
      : path.resolve(process.cwd(), filePath);
    const stat = fs.statSync(absPath);
    const birthtime =
      stat.birthtime && stat.birthtime.getTime() > 0
        ? stat.birthtime
        : stat.mtime;
    const result = { birthtime, mtime: stat.mtime };
    fsDateCache.set(filePath, result);
    return result;
  } catch {
    const now = new Date();
    return { birthtime: now, mtime: now };
  }
}

export function getEntryBasename(
  id: string,
  filePath?: string | undefined
): string {
  if (filePath) {
    const parsed = path.parse(filePath);
    if (parsed.name) return parsed.name;
  }
  const parts = id.split("/");
  return parts[parts.length - 1]?.replace(/\.(md|mdx)$/i, "") || id;
}

export function getEntryTitle(entry: {
  id: string;
  filePath?: string;
  data: { title?: string | undefined };
}): string {
  const raw = entry.data.title?.trim();
  if (raw && !/^(?:\{\{.*\}\}|<%.*%>)$/.test(raw)) return raw;
  return getEntryBasename(entry.id, entry.filePath);
}

export function getEntryDates(entry: {
  filePath?: string;
  data: {
    pubDatetime?: Date;
    created?: Date;
    date?: Date;
    modDatetime?: Date | null;
    updated?: Date | null;
  };
}): { pubDatetime: Date; modDatetime: Date | null } {
  const fallback = getFileTimes(entry.filePath);
  const pubDatetime =
    entry.data.pubDatetime ??
    entry.data.created ??
    entry.data.date ??
    fallback.birthtime;
  const modDatetime = entry.data.modDatetime ?? entry.data.updated ?? null;
  return { pubDatetime, modDatetime };
}

export function isEntryDraft(entry: {
  data: { draft?: boolean; publish?: boolean };
}): boolean {
  return Boolean(entry.data.draft) || entry.data.publish === false;
}
