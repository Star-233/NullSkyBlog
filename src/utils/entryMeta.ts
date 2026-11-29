import fs from "node:fs";
import path from "node:path";
import type { CollectionEntry } from "astro:content";

export type VaultCollectionEntry =
  | CollectionEntry<"posts">
  | CollectionEntry<"notes">;

export type NoteStage = "seedling" | "budding" | "evergreen";

export const NOTE_STAGE_META: Record<
  NoteStage,
  { label: string; emoji: string; description: string }
> = {
  seedling: {
    label: "种子",
    emoji: "🌱",
    description: "初步想法与零散记录，正在生长",
  },
  budding: {
    label: "培育中",
    emoji: "🌿",
    description: "已有结构与关联，仍在持续打磨",
  },
  evergreen: {
    label: "常青",
    emoji: "🌲",
    description: "观点相对成熟，可被长期引用",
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

export function getEntryStage(entry: VaultCollectionEntry): NoteStage {
  if (entry.data.stage) return entry.data.stage;
  return entry.collection === "notes" ? "seedling" : "evergreen";
}

export function isEntryDraft(entry: {
  data: { draft?: boolean; publish?: boolean };
}): boolean {
  return Boolean(entry.data.draft) || entry.data.publish === false;
}
