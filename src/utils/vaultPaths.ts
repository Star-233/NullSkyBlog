import { slugifyStr } from "./slugify";

export type VaultCollectionName = "posts" | "notes" | "wip";

export const BLOG_PATH = "src/content/posts";
export const NOTES_PATH = "src/content/notes";
export const WIP_PATH = "src/content/wip";

function stripCollectionPrefix(
  filePath: string | undefined,
  collectionBase: string
): string {
  if (!filePath) return "";
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.indexOf(collectionBase);
  if (idx >= 0) {
    return normalized.slice(idx + collectionBase.length);
  }
  return normalized;
}

export function getEntryPathSegments(
  filePath: string | undefined,
  collectionBase: string
): string[] {
  return stripCollectionPrefix(filePath, collectionBase)
    .split("/")
    .filter(part => part !== "")
    .filter(part => !part.startsWith("_"))
    .slice(0, -1)
    .map(segment => slugifyStr(segment));
}

export function getIdSlug(id: string): string {
  const parts = id.split("/");
  const last = parts.length > 0 ? String(parts[parts.length - 1]) : id;
  return last.replace(/\.(md|mdx)$/i, "");
}

export function getEntrySlugPath(
  collection: VaultCollectionName,
  id: string,
  filePath: string | undefined
): string {
  const collectionBase =
    collection === "notes"
      ? NOTES_PATH
      : collection === "wip"
        ? WIP_PATH
        : BLOG_PATH;
  const pathSegments = getEntryPathSegments(filePath, collectionBase);
  const slug = getIdSlug(id);
  return pathSegments.length > 0 ? [...pathSegments, slug].join("/") : slug;
}

export function encodeUrlSegments(pathStr: string): string {
  return pathStr
    .split("/")
    .filter(Boolean)
    .map(seg => encodeURIComponent(seg))
    .join("/");
}
