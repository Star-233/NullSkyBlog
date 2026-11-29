import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import {
  encodeUrlSegments,
  getEntrySlugPath,
  type VaultCollectionName,
} from "../vaultPaths";
import { slugifyStr } from "../slugify";

export type VaultNoteStage = "seedling" | "budding" | "evergreen";

export interface VaultEntryMeta {
  collection: VaultCollectionName;
  id: string;
  filePath: string;
  relFromContent: string;
  basename: string;
  title: string;
  aliases: string[];
  tags: string[];
  stage: VaultNoteStage;
  description: string;
  excerpt: string;
  url: string;
  pubDatetime: Date;
  modDatetime: Date | null;
  draft: boolean;
  body: string;
}

export interface VaultMediaMeta {
  relFromContent: string;
  basename: string;
  filename: string;
  ext: string;
  kind: "image" | "video";
  url: string;
  absPath: string;
}

export interface BacklinkItem {
  sourceUrl: string;
  sourceTitle: string;
  sourceCollection: VaultCollectionName;
  sourceStage: VaultNoteStage;
  snippet: string;
}

export interface VaultIndexSnapshot {
  entries: VaultEntryMeta[];
  publishedEntries: VaultEntryMeta[];
  entryByKey: Map<string, VaultEntryMeta>;
  entryByUrl: Map<string, VaultEntryMeta>;
  mediaByKey: Map<string, VaultMediaMeta>;
  mediaFiles: VaultMediaMeta[];
  backlinksByUrl: Map<string, BacklinkItem[]>;
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
const WIKILINK_OR_EMBED_RE = /(!?)\[\[([^[\]]+?)\]\]/g;
const MD_LINK_RE = /(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

const IMAGE_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".avif",
  ".bmp",
  ".ico",
]);
const VIDEO_EXTS = new Set([".mp4", ".webm", ".mov", ".m4v"]);

let cachedSnapshot: VaultIndexSnapshot | null = null;
let cachedAt = 0;
let cachedBase = "";
let explicitBasePath: string | null = null;
let configBaseCache: string | null | undefined = undefined;

function normalizeBasePrefix(rawBase: string): string {
  const cleaned = `/${String(rawBase || "").replace(/^\/+|\/+$/g, "")}`;
  return cleaned === "/" ? "" : cleaned;
}

function readBaseFromAstroConfig(): string | null {
  if (configBaseCache !== undefined) return configBaseCache;
  try {
    const cfgPath = path.resolve(process.cwd(), "astro.config.ts");
    if (!fs.existsSync(cfgPath)) {
      configBaseCache = null;
      return null;
    }
    const src = fs.readFileSync(cfgPath, "utf8");
    const m = /^\s*base\s*:\s*["']([^"']*)["']/m.exec(src);
    configBaseCache = m ? m[1] : null;
    return configBaseCache;
  } catch {
    configBaseCache = null;
    return null;
  }
}

export function setVaultBasePath(rawBase: string): void {
  const normalized = normalizeBasePrefix(rawBase);
  if (explicitBasePath !== normalized) {
    cachedSnapshot = null;
  }
  explicitBasePath = normalized;
  process.env.NULLSKY_VAULT_BASE = normalized || "/";
}

function githubSlugCompat(segment: string): string {
  return segment
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]+/gu, "")
    .replace(/ /g, "-");
}

export function normalizeUrlKey(rawUrl: string): string {
  const withoutHash = rawUrl.split("#")[0]?.split("?")[0] ?? "";
  let decoded = withoutHash;
  try {
    decoded = decodeURIComponent(withoutHash);
  } catch {
    // keep rawUrl when malformed percent-encoding is present
  }
  const cleaned = decoded.replace(/\/+$/, "");
  return cleaned || "/";
}

function normalizeLookupKey(input: string): string {
  return input
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.(md|mdx)$/i, "")
    .toLowerCase();
}

export function encodeUrlPathSegments(relPath: string): string {
  return relPath
    .replace(/\\/g, "/")
    .split("/")
    .filter(Boolean)
    .map(seg => encodeURIComponent(seg))
    .join("/");
}

export function isVideoExt(ext: string): boolean {
  return VIDEO_EXTS.has(ext.toLowerCase());
}

export function isImageExt(ext: string): boolean {
  return IMAGE_EXTS.has(ext.toLowerCase());
}

function parseMarkdownFile(absPath: string): {
  data: Record<string, unknown>;
  body: string;
} {
  const raw = fs.readFileSync(absPath, "utf8");
  const match = FRONTMATTER_RE.exec(raw);
  if (!match) {
    return { data: {}, body: raw };
  }
  try {
    const parsed = parseYaml(match[1]);
    return {
      data:
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {},
      body: match[2] ?? "",
    };
  } catch {
    return { data: {}, body: match[2] ?? raw };
  }
}

function toStringArray(value: unknown): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.map(v => String(v).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    return value
      .split(",")
      .map(v => v.trim())
      .filter(Boolean);
  }
  return [];
}

function toDateOrNull(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

function stripMarkdownForSnippet(markdown: string): string {
  return markdown
    .replace(/%%[\s\S]*?%%/g, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[\[[^\]]+\]\]/g, "")
    .replace(/\[\[([^[\]|]+)\|([^[\]]+)\]\]/g, "$2")
    .replace(/\[\[([^[\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/==([^=]+)==/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_~>-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildExcerpt(body: string, maxLen = 140): string {
  const plain = stripMarkdownForSnippet(body);
  if (plain.length <= maxLen) return plain;
  return `${plain.slice(0, maxLen).trim()}…`;
}

function buildContextSnippet(body: string, matchIndex: number, matchLen: number): string {
  const start = Math.max(0, matchIndex - 50);
  const end = Math.min(body.length, matchIndex + matchLen + 70);
  const rawSlice = body.slice(start, end);
  const clean = stripMarkdownForSnippet(rawSlice);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < body.length ? "…" : "";
  return `${prefix}${clean}${suffix}`;
}

function collectFilesRecursive(
  dirPath: string,
  contentRoot: string,
  ignoreTopDirs: Set<string>,
  results: string[]
) {
  if (!fs.existsSync(dirPath)) return;
  const items = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const item of items) {
    if (item.name.startsWith(".")) continue;
    const fullPath = path.join(dirPath, item.name);
    const relFromContent = path
      .relative(contentRoot, fullPath)
      .replace(/\\/g, "/");
    const topDir = relFromContent.split("/")[0] ?? "";
    if (ignoreTopDirs.has(topDir)) continue;

    if (item.isDirectory()) {
      if (item.name.startsWith("_")) continue;
      collectFilesRecursive(fullPath, contentRoot, ignoreTopDirs, results);
    } else if (item.isFile()) {
      if (item.name.startsWith("_")) continue;
      results.push(fullPath);
    }
  }
}

function registerLookupKey(
  map: Map<string, VaultEntryMeta>,
  key: string,
  entry: VaultEntryMeta,
  preferOverride = false
) {
  const norm = normalizeLookupKey(key);
  if (!norm) return;
  if (preferOverride || !map.has(norm)) {
    map.set(norm, entry);
  }
}

function registerMediaKey(
  map: Map<string, VaultMediaMeta>,
  key: string,
  media: VaultMediaMeta,
  preferOverride = false
) {
  const norm = key.trim().replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
  if (!norm) return;
  if (preferOverride || !map.has(norm)) {
    map.set(norm, media);
  }
}

export function getVaultBasePath(): string {
  if (explicitBasePath !== null) {
    return explicitBasePath;
  }
  const envBase = process.env.PUBLIC_BASE_URL || process.env.NULLSKY_VAULT_BASE;
  if (envBase) {
    return normalizeBasePrefix(envBase);
  }
  const metaBase =
    typeof import.meta !== "undefined"
      ? (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL
      : undefined;
  // Note: Vite / Node loaders default import.meta.env.BASE_URL to "/" when
  // evaluating astro.config.ts plugins; only trust non-root values here and
  // otherwise fall back to astro.config.ts's configured base.
  if (metaBase && metaBase !== "/") {
    return normalizeBasePrefix(metaBase);
  }
  const cfgBase = readBaseFromAstroConfig();
  if (cfgBase !== null) {
    return normalizeBasePrefix(cfgBase);
  }
  return "/NullSkyBlog";
}

export function getVaultIndex(forceRefresh = false): VaultIndexSnapshot {
  const now = Date.now();
  const basePath = getVaultBasePath();
  const ttl = process.env.NODE_ENV === "production" ? 30_000 : 1_200;

  if (
    !forceRefresh &&
    cachedSnapshot &&
    cachedBase === basePath &&
    now - cachedAt < ttl
  ) {
    return cachedSnapshot;
  }

  const contentRoot = path.resolve(process.cwd(), "src/content");
  const allFiles: string[] = [];
  collectFilesRecursive(
    contentRoot,
    contentRoot,
    new Set(["templates"]),
    allFiles
  );

  const entries: VaultEntryMeta[] = [];
  const mediaFiles: VaultMediaMeta[] = [];
  const entryByKey = new Map<string, VaultEntryMeta>();
  const entryByUrl = new Map<string, VaultEntryMeta>();
  const mediaByKey = new Map<string, VaultMediaMeta>();

  for (const absPath of allFiles) {
    const relFromContent = path
      .relative(contentRoot, absPath)
      .replace(/\\/g, "/");
    const ext = path.extname(absPath).toLowerCase();

    if (ext === ".md" || ext === ".mdx") {
      const top = relFromContent.split("/")[0];
      if (top !== "posts" && top !== "notes") continue;

      const collection: VaultCollectionName = top;
      const relInCollection = relFromContent
        .slice(collection.length + 1)
        .replace(/\.(md|mdx)$/i, "");
      const basename = path.parse(absPath).name;
      const filePath = `src/content/${relFromContent}`;
      const { data, body } = parseMarkdownFile(absPath);
      const slugOverride =
        typeof data.slug === "string" && data.slug.trim()
          ? data.slug.trim()
          : "";
      const id =
        slugOverride ||
        relInCollection
          .split("/")
          .map(seg => githubSlugCompat(seg) || slugifyStr(seg) || seg)
          .join("/");

      const stat = fs.statSync(absPath);
      const fallbackPub =
        stat.birthtime && stat.birthtime.getTime() > 0
          ? stat.birthtime
          : stat.mtime;
      const pubDatetime =
        toDateOrNull(data.pubDatetime) ??
        toDateOrNull(data.created) ??
        toDateOrNull(data.date) ??
        fallbackPub;
      const modDatetime =
        toDateOrNull(data.modDatetime) ?? toDateOrNull(data.updated);

      const title =
        typeof data.title === "string" &&
        data.title.trim() &&
        !/^(?:\{\{.*\}\}|<%.*%>)$/.test(data.title.trim())
          ? data.title.trim()
          : basename;
      const draft = Boolean(data.draft) || data.publish === false;
      const stageRaw =
        typeof data.stage === "string" ? data.stage.trim().toLowerCase() : "";
      const stage: VaultNoteStage =
        stageRaw === "seedling" ||
        stageRaw === "budding" ||
        stageRaw === "evergreen"
          ? stageRaw
          : collection === "notes"
            ? "seedling"
            : "evergreen";
      const aliases = toStringArray(data.aliases);
      const tags = toStringArray(data.tags);
      const description =
        typeof data.description === "string" ? data.description.trim() : "";

      const slugPath = getEntrySlugPath(collection, id, filePath);
      const url = `${basePath}/${collection}/${encodeUrlSegments(slugPath)}`;

      const meta: VaultEntryMeta = {
        collection,
        id,
        filePath,
        relFromContent,
        basename,
        title,
        aliases,
        tags,
        stage,
        description,
        excerpt: buildExcerpt(body),
        url,
        pubDatetime,
        modDatetime,
        draft,
        body,
      };
      entries.push(meta);
      continue;
    }

    if (isImageExt(ext) || isVideoExt(ext)) {
      const filename = path.basename(absPath);
      const basename = path.parse(absPath).name;
      const mediaUrl = `${basePath}/vault-media/${encodeUrlPathSegments(relFromContent)}`;
      const media: VaultMediaMeta = {
        relFromContent,
        basename,
        filename,
        ext,
        kind: isVideoExt(ext) ? "video" : "image",
        url: mediaUrl,
        absPath,
      };
      mediaFiles.push(media);
    }
  }

  // Also index files in public/media so ![[clip.mp4]] works seamlessly too
  const publicMediaRoot = path.resolve(process.cwd(), "public/media");
  if (fs.existsSync(publicMediaRoot)) {
    const publicFiles: string[] = [];
    collectFilesRecursive(publicMediaRoot, publicMediaRoot, new Set(), publicFiles);
    for (const absPath of publicFiles) {
      const ext = path.extname(absPath).toLowerCase();
      if (!isImageExt(ext) && !isVideoExt(ext)) continue;
      const relFromMedia = path
        .relative(publicMediaRoot, absPath)
        .replace(/\\/g, "/");
      const filename = path.basename(absPath);
      const basename = path.parse(absPath).name;
      const media: VaultMediaMeta = {
        relFromContent: `media/${relFromMedia}`,
        basename,
        filename,
        ext,
        kind: isVideoExt(ext) ? "video" : "image",
        url: `${basePath}/media/${encodeUrlPathSegments(relFromMedia)}`,
        absPath,
      };
      mediaFiles.push(media);
    }
  }

  const publishedEntries = entries.filter(e => !e.draft);

  // Register exact paths first (preferOverride = true), then basename / title / aliases
  for (const entry of publishedEntries) {
    entryByUrl.set(normalizeUrlKey(entry.url), entry);
    registerLookupKey(entryByKey, entry.relFromContent, entry, true);
    registerLookupKey(
      entryByKey,
      entry.relFromContent.replace(/^(posts|notes)\//, ""),
      entry,
      true
    );
  }
  for (const entry of publishedEntries) {
    registerLookupKey(entryByKey, entry.basename, entry, false);
    registerLookupKey(entryByKey, entry.title, entry, false);
    for (const alias of entry.aliases) {
      registerLookupKey(entryByKey, alias, entry, false);
    }
  }

  for (const media of mediaFiles) {
    registerMediaKey(mediaByKey, media.relFromContent, media, true);
    registerMediaKey(
      mediaByKey,
      media.relFromContent.replace(/^attachments\//i, ""),
      media,
      true
    );
    registerMediaKey(mediaByKey, media.filename, media, false);
  }

  // Build backlink graph from published entries
  const backlinksByUrl = new Map<string, BacklinkItem[]>();
  const addBacklink = (
    targetEntry: VaultEntryMeta,
    sourceEntry: VaultEntryMeta,
    snippet: string
  ) => {
    if (normalizeUrlKey(targetEntry.url) === normalizeUrlKey(sourceEntry.url)) {
      return;
    }
    const key = normalizeUrlKey(targetEntry.url);
    const list = backlinksByUrl.get(key) ?? [];
    if (
      list.some(
        item => normalizeUrlKey(item.sourceUrl) === normalizeUrlKey(sourceEntry.url)
      )
    ) {
      return;
    }
    list.push({
      sourceUrl: sourceEntry.url,
      sourceTitle: sourceEntry.title,
      sourceCollection: sourceEntry.collection,
      sourceStage: sourceEntry.stage,
      snippet,
    });
    backlinksByUrl.set(key, list);
  };

  for (const source of publishedEntries) {
    const cleanBody = source.body.replace(/%%[\s\S]*?%%/g, " ");

    // Match [[wikilink]] and ![[transclusion]]
    for (const match of cleanBody.matchAll(WIKILINK_OR_EMBED_RE)) {
      const inner = match[2] ?? "";
      const [rawTarget] = inner.split("|");
      const [noteRef] = (rawTarget ?? "").split("#");
      const targetKey = normalizeLookupKey(noteRef ?? "");
      if (!targetKey) continue;
      const target = entryByKey.get(targetKey);
      if (target) {
        addBacklink(
          target,
          source,
          buildContextSnippet(cleanBody, match.index ?? 0, match[0].length)
        );
      }
    }

    // Match standard markdown links pointing to internal /posts/... or /notes/...
    for (const match of cleanBody.matchAll(MD_LINK_RE)) {
      const href = (match[1] ?? "").split("#")[0]?.replace(/\/+$/, "");
      if (!href) continue;
      const normalizedHref = href.startsWith("/") ? href : `/${href}`;
      const target =
        entryByUrl.get(normalizeUrlKey(normalizedHref)) ??
        entryByUrl.get(normalizeUrlKey(`${basePath}${normalizedHref}`));
      if (target) {
        addBacklink(
          target,
          source,
          buildContextSnippet(cleanBody, match.index ?? 0, match[0].length)
        );
      }
    }
  }

  cachedSnapshot = {
    entries,
    publishedEntries,
    entryByKey,
    entryByUrl,
    mediaByKey,
    mediaFiles,
    backlinksByUrl,
  };
  cachedAt = now;
  cachedBase = basePath;
  return cachedSnapshot;
}

export function resolveVaultNoteTarget(
  rawRef: string,
  index = getVaultIndex()
): VaultEntryMeta | null {
  const key = normalizeLookupKey(rawRef);
  if (!key) return null;
  return index.entryByKey.get(key) ?? null;
}

export function resolveVaultMediaTarget(
  rawRef: string,
  currentFilePath?: string,
  index = getVaultIndex()
): VaultMediaMeta | null {
  let decoded = rawRef.trim();
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // keep rawRef if invalid percent encoding
  }

  const cleaned = decoded.replace(/\\/g, "/").replace(/^\.\//, "");
  if (currentFilePath && !cleaned.startsWith("/")) {
    const contentRoot = path.resolve(process.cwd(), "src/content");
    const absDir = path.dirname(path.resolve(process.cwd(), currentFilePath));
    const resolved = path.resolve(absDir, cleaned);
    const relFromContent = path
      .relative(contentRoot, resolved)
      .replace(/\\/g, "/")
      .toLowerCase();
    if (!relFromContent.startsWith("..")) {
      const hit = index.mediaByKey.get(relFromContent);
      if (hit) return hit;
    }
  }

  const direct = index.mediaByKey.get(cleaned.replace(/^\/+/, "").toLowerCase());
  if (direct) return direct;

  const base = path.posix.basename(cleaned).toLowerCase();
  return index.mediaByKey.get(base) ?? null;
}

export function getBacklinksForUrl(url: string): BacklinkItem[] {
  const index = getVaultIndex();
  return index.backlinksByUrl.get(normalizeUrlKey(url)) ?? [];
}
