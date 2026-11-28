import fs from "node:fs/promises";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { slugifyStr } from "../utils/slugify";
import {
  formatShanghaiNow,
  normalizeFrontmatter,
  parsePostContent,
  serializePostContent,
} from "./frontmatter";
import type {
  StudioFrontmatter,
  StudioGitStatus,
  StudioImageFile,
  StudioPost,
  StudioPostImages,
  StudioTreeData,
} from "./types";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

export const POSTS_REL_DIR = "src/content/posts";
const ASSETS_IMAGES_REL_DIR = "src/assets/images";
const PUBLIC_MEDIA_REL_DIR = "public/media";
const VIDEO_EXT_RE = /^\.(mp4|webm|mov|m4v)$/i;
const IMAGE_EXT_RE = /^\.(png|jpe?g|webp|gif|avif|svg)$/i;
const INVALID_SEGMENT_RE = /[<>:"/\\|?*\x00-\x1f]/;

const MIME_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/mp4",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
};

export function getVditorDistDir(): string {
  const pkgPath = require.resolve("vditor/package.json");
  return path.join(path.dirname(pkgPath), "dist");
}

function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

function resolveInside(rootDir: string, relPath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, relPath);
  if (
    resolvedTarget !== resolvedRoot &&
    !resolvedTarget.startsWith(resolvedRoot + path.sep)
  ) {
    throw new Error("非法路径：不允许访问工作区目录之外的文件");
  }
  return resolvedTarget;
}

function computePostSlug(relToPostsDir: string): string {
  const withoutExt = relToPostsDir.replace(/\.(md|mdx)$/i, "");
  return withoutExt
    .split("/")
    .map(seg => slugifyStr(seg))
    .join("/");
}

function validateSegment(seg: string, label = "名称"): string {
  const trimmed = seg.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") {
    throw new Error(`${label}不能为空`);
  }
  if (trimmed.startsWith("_") || trimmed.startsWith(".")) {
    throw new Error(`${label}不能以 "_" 或 "." 开头`);
  }
  if (INVALID_SEGMENT_RE.test(trimmed)) {
    throw new Error(`${label}包含非法字符（不能包含 / \\ : * ? " < > |）`);
  }
  return trimmed;
}

function normalizeRelToPosts(input: string): string {
  let norm = input.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (norm === POSTS_REL_DIR) return "";
  if (norm.startsWith(`${POSTS_REL_DIR}/`)) {
    norm = norm.slice(POSTS_REL_DIR.length + 1);
  }
  return norm;
}

function sanitizeFolderRel(
  rootDir: string,
  folderPath: string
): { absPath: string; relToPosts: string; normFilePath: string } {
  const postsRoot = resolveInside(rootDir, POSTS_REL_DIR);
  const rel = normalizeRelToPosts(folderPath);
  if (!rel) {
    return { absPath: postsRoot, relToPosts: "", normFilePath: POSTS_REL_DIR };
  }
  const segments = rel.split("/").map(seg => validateSegment(seg, "文件夹名"));
  const relToPosts = segments.join("/");
  return {
    absPath: resolveInside(postsRoot, relToPosts),
    relToPosts,
    normFilePath: `${POSTS_REL_DIR}/${relToPosts}`,
  };
}

function sanitizePostRelPath(
  rootDir: string,
  filePath: string
): {
  absPath: string;
  relToPosts: string;
  normFilePath: string;
} {
  const relToPosts = normalizeRelToPosts(filePath);
  if (!relToPosts) {
    throw new Error("文章路径不能为空");
  }
  if (!/\.(md|mdx)$/i.test(relToPosts)) {
    throw new Error("文章文件扩展名必须为 .md 或 .mdx");
  }

  const segments = relToPosts.split("/").map(seg => validateSegment(seg, "文件名"));
  const cleanRel = segments.join("/");
  const postsRoot = resolveInside(rootDir, POSTS_REL_DIR);
  const absPath = resolveInside(postsRoot, cleanRel);
  return {
    absPath,
    relToPosts: cleanRel,
    normFilePath: `${POSTS_REL_DIR}/${cleanRel}`,
  };
}

async function exists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function collectTreeEntries(
  dir: string,
  baseDir: string,
  folders: string[],
  files: string[]
): Promise<void> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith("_") || entry.name.startsWith(".")) continue;
    const fullPath = path.join(dir, entry.name);
    const rel = toPosix(path.relative(baseDir, fullPath));
    if (entry.isDirectory()) {
      folders.push(rel);
      await collectTreeEntries(fullPath, baseDir, folders, files);
    } else if (entry.isFile() && /\.(md|mdx)$/i.test(entry.name)) {
      files.push(rel);
    }
  }
}

export async function listStudioTree(rootDir: string): Promise<StudioTreeData> {
  const postsRoot = resolveInside(rootDir, POSTS_REL_DIR);
  await fs.mkdir(postsRoot, { recursive: true });

  const folders: string[] = [];
  const relFiles: string[] = [];
  await collectTreeEntries(postsRoot, postsRoot, folders, relFiles);

  folders.sort((a, b) => a.localeCompare(b, "zh-CN"));

  const posts: StudioPost[] = [];
  for (const relFile of relFiles) {
    const absPath = resolveInside(postsRoot, relFile);
    const content = await fs.readFile(absPath, "utf-8");
    const { frontmatter, body } = parsePostContent(content);
    posts.push({
      filePath: `${POSTS_REL_DIR}/${relFile}`,
      relPath: relFile,
      slug: computePostSlug(relFile),
      frontmatter,
      body,
    });
  }

  posts.sort((a, b) => {
    const timeA = Date.parse(a.frontmatter.pubDatetime) || 0;
    const timeB = Date.parse(b.frontmatter.pubDatetime) || 0;
    return timeB - timeA;
  });

  return { posts, folders, postsRoot };
}

export async function saveStudioPost(
  rootDir: string,
  payload: {
    filePath: string;
    frontmatter: Partial<StudioFrontmatter>;
    body: string;
  }
): Promise<StudioPost> {
  const { absPath, relToPosts, normFilePath } = sanitizePostRelPath(
    rootDir,
    payload.filePath
  );
  const fm = normalizeFrontmatter(payload.frontmatter as Record<string, unknown>);
  if (!fm.title.trim()) {
    throw new Error("文章标题（title）不能为空");
  }

  const serialized = serializePostContent(fm, payload.body);
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  await fs.writeFile(absPath, serialized, "utf-8");

  return {
    filePath: normFilePath,
    relPath: relToPosts,
    slug: computePostSlug(relToPosts),
    frontmatter: fm,
    body: payload.body,
  };
}

async function nextUniqueFileName(
  parentAbs: string,
  baseName: string,
  ext: ".md" | ".mdx"
): Promise<{ fileName: string; baseName: string }> {
  let candidateBase = baseName;
  let index = 1;
  while (await exists(path.join(parentAbs, `${candidateBase}${ext}`))) {
    candidateBase = `${baseName} ${index}`;
    index += 1;
  }
  return { fileName: `${candidateBase}${ext}`, baseName: candidateBase };
}

async function nextUniqueFolderName(
  parentAbs: string,
  baseName: string
): Promise<string> {
  let candidate = baseName;
  let index = 1;
  while (await exists(path.join(parentAbs, candidate))) {
    candidate = `${baseName} ${index}`;
    index += 1;
  }
  return candidate;
}

export async function createStudioPost(
  rootDir: string,
  payload: { folder?: string; name?: string; ext?: "md" | "mdx" }
): Promise<StudioPost> {
  const ext: ".md" | ".mdx" = payload.ext === "mdx" ? ".mdx" : ".md";
  const { absPath: folderAbs, relToPosts: folderRel } = sanitizeFolderRel(
    rootDir,
    payload.folder || ""
  );
  await fs.mkdir(folderAbs, { recursive: true });

  let baseName: string;
  let fileName: string;
  if (payload.name && payload.name.trim()) {
    const raw = payload.name.trim().replace(/\.(md|mdx)$/i, "");
    baseName = validateSegment(raw, "文件名");
    fileName = `${baseName}${ext}`;
    if (await exists(path.join(folderAbs, fileName))) {
      throw new Error(`文件已存在：${fileName}`);
    }
  } else {
    const unique = await nextUniqueFileName(folderAbs, "未命名", ext);
    baseName = unique.baseName;
    fileName = unique.fileName;
  }

  const relPath = folderRel ? `${folderRel}/${fileName}` : fileName;
  const filePath = `${POSTS_REL_DIR}/${relPath}`;
  const absPath = resolveInside(resolveInside(rootDir, POSTS_REL_DIR), relPath);

  const fm = normalizeFrontmatter({
    title: baseName,
    pubDatetime: formatShanghaiNow(),
    featured: false,
    draft: true,
    tags: [],
    description: "",
  });

  const body = "";
  await fs.writeFile(absPath, serializePostContent(fm, body), "utf-8");

  return {
    filePath,
    relPath,
    slug: computePostSlug(relPath),
    frontmatter: fm,
    body,
  };
}

export async function createStudioFolder(
  rootDir: string,
  payload: { parentFolder?: string; name?: string }
): Promise<{ folderPath: string }> {
  const { absPath: parentAbs, relToPosts: parentRel } = sanitizeFolderRel(
    rootDir,
    payload.parentFolder || ""
  );
  await fs.mkdir(parentAbs, { recursive: true });

  let folderName: string;
  if (payload.name && payload.name.trim()) {
    folderName = validateSegment(payload.name, "文件夹名");
    if (await exists(path.join(parentAbs, folderName))) {
      throw new Error(`文件夹已存在：${folderName}`);
    }
  } else {
    folderName = await nextUniqueFolderName(parentAbs, "未命名文件夹");
  }

  const targetAbs = path.join(parentAbs, folderName);
  await fs.mkdir(targetAbs, { recursive: false });
  const folderPath = parentRel ? `${parentRel}/${folderName}` : folderName;
  return { folderPath };
}

export async function renameStudioEntry(
  rootDir: string,
  payload: { type: "file" | "folder"; path: string; newName: string }
): Promise<{ oldPath: string; newPath: string }> {
  const cleanName = validateSegment(payload.newName, "名称");

  if (payload.type === "folder") {
    const { absPath: oldAbs, relToPosts: oldRel } = sanitizeFolderRel(
      rootDir,
      payload.path
    );
    if (!oldRel) throw new Error("不能重命名根目录");

    const parentRel = path.posix.dirname(oldRel);
    const newRel = parentRel === "." ? cleanName : `${parentRel}/${cleanName}`;
    const { absPath: newAbs } = sanitizeFolderRel(rootDir, newRel);

    if (
      oldRel.toLowerCase() !== newRel.toLowerCase() &&
      (await exists(newAbs))
    ) {
      throw new Error(`目标文件夹已存在：${cleanName}`);
    }
    await fs.rename(oldAbs, newAbs);
    return { oldPath: oldRel, newPath: newRel };
  }

  const { absPath: oldAbs, relToPosts: oldRel } = sanitizePostRelPath(
    rootDir,
    payload.path
  );
  const oldExtMatch = /\.(md|mdx)$/i.exec(oldRel);
  const oldExt = oldExtMatch ? oldExtMatch[0].toLowerCase() : ".md";
  const oldBaseName = path.posix.basename(oldRel, oldExt);

  const hasExt = /\.(md|mdx)$/i.test(cleanName);
  const finalFileName = hasExt ? cleanName : `${cleanName}${oldExt}`;
  const newBaseName = finalFileName.replace(/\.(md|mdx)$/i, "");
  validateSegment(newBaseName, "文件名");

  const parentRel = path.posix.dirname(oldRel);
  const newRel =
    parentRel === "." ? finalFileName : `${parentRel}/${finalFileName}`;
  const { absPath: newAbs } = sanitizePostRelPath(rootDir, newRel);

  if (
    oldRel.toLowerCase() !== newRel.toLowerCase() &&
    (await exists(newAbs))
  ) {
    throw new Error(`目标文件已存在：${finalFileName}`);
  }

  // Sync frontmatter.title if it still matched the old filename
  const raw = await fs.readFile(oldAbs, "utf-8");
  const parsed = parsePostContent(raw);
  if (parsed.frontmatter.title.trim() === oldBaseName) {
    parsed.frontmatter.title = newBaseName;
    await fs.writeFile(
      oldAbs,
      serializePostContent(parsed.frontmatter, parsed.body),
      "utf-8"
    );
  }

  await fs.rename(oldAbs, newAbs);
  return {
    oldPath: `${POSTS_REL_DIR}/${oldRel}`,
    newPath: `${POSTS_REL_DIR}/${newRel}`,
  };
}

export async function moveStudioEntry(
  rootDir: string,
  payload: { type: "file" | "folder"; path: string; targetFolder: string }
): Promise<{ oldPath: string; newPath: string }> {
  const { absPath: targetFolderAbs, relToPosts: targetRel } = sanitizeFolderRel(
    rootDir,
    payload.targetFolder || ""
  );
  await fs.mkdir(targetFolderAbs, { recursive: true });

  if (payload.type === "folder") {
    const { absPath: oldAbs, relToPosts: oldRel } = sanitizeFolderRel(
      rootDir,
      payload.path
    );
    if (!oldRel) throw new Error("不能移动根目录");
    if (
      targetRel === oldRel ||
      targetRel.startsWith(`${oldRel}/`)
    ) {
      throw new Error("不能将文件夹移动到自身或其子文件夹内");
    }

    const folderName = path.posix.basename(oldRel);
    const newRel = targetRel ? `${targetRel}/${folderName}` : folderName;
    if (newRel === oldRel) return { oldPath: oldRel, newPath: newRel };

    const { absPath: newAbs } = sanitizeFolderRel(rootDir, newRel);
    if (await exists(newAbs)) {
      throw new Error(`目标位置已存在同名文件夹：${folderName}`);
    }
    await fs.rename(oldAbs, newAbs);
    return { oldPath: oldRel, newPath: newRel };
  }

  const { absPath: oldAbs, relToPosts: oldRel } = sanitizePostRelPath(
    rootDir,
    payload.path
  );
  const fileName = path.posix.basename(oldRel);
  const newRel = targetRel ? `${targetRel}/${fileName}` : fileName;
  if (newRel === oldRel) {
    return {
      oldPath: `${POSTS_REL_DIR}/${oldRel}`,
      newPath: `${POSTS_REL_DIR}/${newRel}`,
    };
  }

  const { absPath: newAbs } = sanitizePostRelPath(rootDir, newRel);
  if (await exists(newAbs)) {
    throw new Error(`目标文件夹中已存在同名文件：${fileName}`);
  }
  await fs.rename(oldAbs, newAbs);
  return {
    oldPath: `${POSTS_REL_DIR}/${oldRel}`,
    newPath: `${POSTS_REL_DIR}/${newRel}`,
  };
}

export async function duplicateStudioEntry(
  rootDir: string,
  payload: { type: "file" | "folder"; path: string }
): Promise<{ newPath: string }> {
  if (payload.type === "folder") {
    const { absPath: oldAbs, relToPosts: oldRel } = sanitizeFolderRel(
      rootDir,
      payload.path
    );
    if (!oldRel) throw new Error("不能复制根目录");

    const parentAbs = path.dirname(oldAbs);
    const parentRel = path.posix.dirname(oldRel);
    const baseName = path.posix.basename(oldRel);
    const copyName = await nextUniqueFolderName(parentAbs, baseName);
    const newRel = parentRel === "." ? copyName : `${parentRel}/${copyName}`;
    const { absPath: newAbs } = sanitizeFolderRel(rootDir, newRel);

    await fs.cp(oldAbs, newAbs, { recursive: true });
    return { newPath: newRel };
  }

  const { absPath: oldAbs, relToPosts: oldRel } = sanitizePostRelPath(
    rootDir,
    payload.path
  );
  const extMatch = /\.(md|mdx)$/i.exec(oldRel);
  const ext = (extMatch ? extMatch[0].toLowerCase() : ".md") as ".md" | ".mdx";
  const parentAbs = path.dirname(oldAbs);
  const parentRel = path.posix.dirname(oldRel);
  const baseName = path.posix.basename(oldRel, ext);

  const { fileName } = await nextUniqueFileName(parentAbs, baseName, ext);
  const newRel = parentRel === "." ? fileName : `${parentRel}/${fileName}`;
  const { absPath: newAbs } = sanitizePostRelPath(rootDir, newRel);

  await fs.copyFile(oldAbs, newAbs);
  return { newPath: `${POSTS_REL_DIR}/${newRel}` };
}

export async function deleteStudioEntry(
  rootDir: string,
  payload: { type: "file" | "folder"; path: string }
): Promise<void> {
  if (payload.type === "folder") {
    const { absPath, relToPosts } = sanitizeFolderRel(rootDir, payload.path);
    if (!relToPosts) throw new Error("不能删除根目录");
    await fs.rm(absPath, { recursive: true, force: false });
    return;
  }

  const { absPath } = sanitizePostRelPath(rootDir, payload.path);
  await fs.unlink(absPath);
}

export async function deleteStudioPost(
  rootDir: string,
  filePath: string
): Promise<void> {
  await deleteStudioEntry(rootDir, { type: "file", path: filePath });
}

export async function revealInExplorer(
  rootDir: string,
  payload: { type: "file" | "folder" | "root"; path?: string }
): Promise<void> {
  let absPath: string;
  if (payload.type === "root" || !payload.path) {
    absPath = resolveInside(rootDir, POSTS_REL_DIR);
    await fs.mkdir(absPath, { recursive: true });
  } else if (payload.type === "folder") {
    absPath = sanitizeFolderRel(rootDir, payload.path).absPath;
  } else {
    absPath = sanitizePostRelPath(rootDir, payload.path).absPath;
  }

  if (process.platform === "win32") {
    const winPath = path.win32.normalize(absPath);
    const args =
      payload.type === "root" ? [winPath] : [`/select,${winPath}`];
    spawn("explorer.exe", args, { detached: true, stdio: "ignore" }).unref();
    return;
  }

  if (process.platform === "darwin") {
    const args = payload.type === "root" ? [absPath] : ["-R", absPath];
    spawn("open", args, { detached: true, stdio: "ignore" }).unref();
    return;
  }

  const target = payload.type === "file" ? path.dirname(absPath) : absPath;
  spawn("xdg-open", [target], { detached: true, stdio: "ignore" }).unref();
}

export async function saveUploadedImage(
  rootDir: string,
  payload: {
    postFilePath: string;
    filename: string;
    dataBase64: string;
    basePath?: string;
  }
): Promise<{
  kind: "image" | "video";
  relativePath: string;
  assetPath: string;
}> {
  const { relToPosts, normFilePath } = sanitizePostRelPath(
    rootDir,
    payload.postFilePath
  );
  const postSlug = computePostSlug(relToPosts).replace(/\//g, "-");

  const parsedName = path.parse(payload.filename || "image.png");
  const safeBase =
    parsedName.name
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "") || "media";

  const isVideo = VIDEO_EXT_RE.test(parsedName.ext);
  const ext = isVideo
    ? parsedName.ext.toLowerCase()
    : IMAGE_EXT_RE.test(parsedName.ext)
      ? parsedName.ext.toLowerCase()
      : ".png";

  const cleanBase64 = payload.dataBase64.replace(/^data:[^;]+;base64,/, "");
  const buffer = Buffer.from(cleanBase64, "base64");
  if (buffer.length === 0) {
    throw new Error("上传文件内容为空");
  }

  const uniqueName = `${Date.now()}-${safeBase}${ext}`;

  if (isVideo) {
    const mediaRel = `posts/${postSlug}/${uniqueName}`;
    const publicMediaRoot = resolveInside(rootDir, PUBLIC_MEDIA_REL_DIR);
    const absMediaPath = resolveInside(publicMediaRoot, mediaRel);
    await fs.mkdir(path.dirname(absMediaPath), { recursive: true });
    await fs.writeFile(absMediaPath, buffer);

    const base = (payload.basePath || "").replace(/\/+$/, "");
    const publicUrl = `${base}/media/${mediaRel}`;
    return {
      kind: "video",
      relativePath: publicUrl,
      assetPath: `${PUBLIC_MEDIA_REL_DIR}/${mediaRel}`,
    };
  }

  const assetRelToAssetsImages = `posts/${postSlug}/${uniqueName}`;
  const assetPosixPath = `${ASSETS_IMAGES_REL_DIR}/${assetRelToAssetsImages}`;

  const assetsRoot = resolveInside(rootDir, ASSETS_IMAGES_REL_DIR);
  const absAssetPath = resolveInside(assetsRoot, assetRelToAssetsImages);

  await fs.mkdir(path.dirname(absAssetPath), { recursive: true });
  await fs.writeFile(absAssetPath, buffer);

  const relativePath = path.posix.relative(
    path.posix.dirname(normFilePath),
    assetPosixPath
  );

  return { kind: "image", relativePath, assetPath: assetPosixPath };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripImageReferences(body: string, relativePath: string): string {
  const escaped = escapeRegExp(relativePath);
  const mdImageRe = new RegExp(
    `!\\[[^\\]]*\\]\\(\\s*<?${escaped}>?(?:\\s+["'][^"']*["'])?\\s*\\)\\s*\\r?\\n?`,
    "g"
  );
  const htmlImageRe = new RegExp(
    `<img\\b[^>]*\\bsrc=["']${escaped}["'][^>]*>\\s*\\r?\\n?`,
    "gi"
  );
  const htmlVideoRe = new RegExp(
    `<video\\b[^>]*\\bsrc=["']${escaped}["'][^>]*>(?:\\s*</video>)?\\s*\\r?\\n?`,
    "gi"
  );
  return body
    .replace(mdImageRe, "")
    .replace(htmlImageRe, "")
    .replace(htmlVideoRe, "")
    .replace(/\n{3,}/g, "\n\n")
    .trimEnd();
}

function extractLocalImageLinks(body: string): string[] {
  const found = new Set<string>();
  const mdRe = /!\[[^\]]*\]\(\s*<?((?:\.\.\/)+assets\/images\/[^\s)"'>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g;
  const htmlRe = /<img\b[^>]*\bsrc=["']((?:\.\.\/)+assets\/images\/[^"']+)["'][^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = mdRe.exec(body)) !== null) {
    found.add(m[1]);
  }
  while ((m = htmlRe.exec(body)) !== null) {
    found.add(m[1]);
  }
  return [...found];
}

export async function listPostImages(
  rootDir: string,
  payload: { postFilePath: string; body?: string; basePath?: string }
): Promise<StudioPostImages> {
  const { absPath: postAbs, relToPosts, normFilePath } = sanitizePostRelPath(
    rootDir,
    payload.postFilePath
  );
  const body =
    typeof payload.body === "string"
      ? payload.body
      : parsePostContent(await fs.readFile(postAbs, "utf-8")).body;

  const postSlug = computePostSlug(relToPosts).replace(/\//g, "-");
  const folderRel = `posts/${postSlug}`;
  const assetsRoot = resolveInside(rootDir, ASSETS_IMAGES_REL_DIR);
  const postAssetsDir = resolveInside(assetsRoot, folderRel);
  const publicMediaRoot = resolveInside(rootDir, PUBLIC_MEDIA_REL_DIR);
  const postMediaDir = resolveInside(publicMediaRoot, folderRel);
  const base = (payload.basePath || "").replace(/\/+$/, "");

  const files: StudioImageFile[] = [];
  if (await exists(postAssetsDir)) {
    const entries = await fs.readdir(postAssetsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const absFile = path.join(postAssetsDir, entry.name);
      const stat = await fs.stat(absFile);
      const assetRelPath = `${folderRel}/${entry.name}`;
      const assetPosixPath = `${ASSETS_IMAGES_REL_DIR}/${assetRelPath}`;
      const relativePath = path.posix.relative(
        path.posix.dirname(normFilePath),
        assetPosixPath
      );
      files.push({
        kind: "image",
        filename: entry.name,
        relativePath,
        previewPath: `${base}/assets/images/${assetRelPath}`,
        sizeBytes: stat.size,
        referencedInBody: body.includes(relativePath),
      });
    }
  }

  if (await exists(postMediaDir)) {
    const entries = await fs.readdir(postMediaDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const absFile = path.join(postMediaDir, entry.name);
      const stat = await fs.stat(absFile);
      const mediaRelPath = `${folderRel}/${entry.name}`;
      const publicUrl = `${base}/media/${mediaRelPath}`;
      files.push({
        kind: "video",
        filename: entry.name,
        relativePath: publicUrl,
        previewPath: publicUrl,
        sizeBytes: stat.size,
        referencedInBody:
          body.includes(publicUrl) || body.includes(`/media/${mediaRelPath}`),
      });
    }
  }

  files.sort((a, b) => b.filename.localeCompare(a.filename));

  const brokenLinks: string[] = [];
  const postDirPosix = path.posix.dirname(normFilePath);
  for (const relLink of extractLocalImageLinks(body)) {
    const resolvedFromRoot = path.posix.normalize(
      path.posix.join(postDirPosix, relLink)
    );
    try {
      const absTarget = resolveInside(rootDir, resolvedFromRoot);
      if (!(await exists(absTarget))) {
        brokenLinks.push(relLink);
      }
    } catch {
      brokenLinks.push(relLink);
    }
  }

  return { files, brokenLinks };
}

export async function stripPostImagesAndSave(
  rootDir: string,
  payload: {
    postFilePath: string;
    relativePaths: string[];
    frontmatter?: Partial<StudioFrontmatter>;
    body?: string;
  }
): Promise<StudioPost> {
  const { absPath: postAbs, normFilePath } = sanitizePostRelPath(
    rootDir,
    payload.postFilePath
  );
  const existing = parsePostContent(await fs.readFile(postAbs, "utf-8"));
  let nextBody =
    typeof payload.body === "string" ? payload.body : existing.body;

  for (const relPath of payload.relativePaths) {
    nextBody = stripImageReferences(nextBody, relPath);
  }

  const fm = payload.frontmatter
    ? normalizeFrontmatter({
        ...existing.frontmatter,
        ...payload.frontmatter,
      } as Record<string, unknown>)
    : existing.frontmatter;

  return saveStudioPost(rootDir, {
    filePath: normFilePath,
    frontmatter: fm,
    body: nextBody,
  });
}

export async function removePostImageFiles(
  rootDir: string,
  payload: { postFilePath: string; relativePaths: string[] }
): Promise<void> {
  const { normFilePath } = sanitizePostRelPath(rootDir, payload.postFilePath);
  const postDirPosix = path.posix.dirname(normFilePath);
  const assetsRoot = resolveInside(rootDir, ASSETS_IMAGES_REL_DIR);
  const publicMediaRoot = resolveInside(rootDir, PUBLIC_MEDIA_REL_DIR);
  const postsRoot = resolveInside(rootDir, POSTS_REL_DIR);

  const folders: string[] = [];
  const allPostFiles: string[] = [];
  await collectTreeEntries(postsRoot, postsRoot, folders, allPostFiles);

  for (const relPath of payload.relativePaths) {
    let absTarget: string | null = null;
    let searchNeedle = "";
    let cleanRoot = assetsRoot;

    const mediaMarkerIdx = relPath.indexOf("/media/");
    if (mediaMarkerIdx !== -1) {
      const relToMedia = relPath.slice(mediaMarkerIdx + "/media/".length);
      absTarget = resolveInside(publicMediaRoot, relToMedia);
      searchNeedle = relToMedia;
      cleanRoot = publicMediaRoot;
    } else {
      const resolvedPosix = path.posix.normalize(
        path.posix.join(postDirPosix, relPath)
      );
      if (resolvedPosix.startsWith(`${ASSETS_IMAGES_REL_DIR}/`)) {
        const relToAssets = resolvedPosix.slice(ASSETS_IMAGES_REL_DIR.length + 1);
        absTarget = resolveInside(assetsRoot, relToAssets);
        searchNeedle = relToAssets;
        cleanRoot = assetsRoot;
      }
    }

    if (!absTarget || !(await exists(absTarget))) continue;

    // Verify no post still references this asset
    let stillReferenced = false;
    for (const pf of allPostFiles) {
      const content = await fs.readFile(resolveInside(postsRoot, pf), "utf-8");
      if (content.includes(searchNeedle)) {
        stillReferenced = true;
        break;
      }
    }
    if (!stillReferenced) {
      await fs.unlink(absTarget);
      const parentDir = path.dirname(absTarget);
      try {
        const remaining = await fs.readdir(parentDir);
        if (remaining.length === 0 && parentDir !== cleanRoot) {
          await fs.rmdir(parentDir);
        }
      } catch {}
    }
  }
}

export async function getGitStatus(rootDir: string): Promise<StudioGitStatus> {
  const [{ stdout: branchOut }, { stdout: statusOut }] = await Promise.all([
    execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: rootDir,
    }),
    execFileAsync("git", ["status", "--short"], { cwd: rootDir }),
  ]);

  const changes = statusOut
    .split(/\r?\n/)
    .map(line => line.trimEnd())
    .filter(Boolean);

  return {
    branch: branchOut.trim() || "main",
    changes,
    clean: changes.length === 0,
  };
}

export async function publishToGitHub(
  rootDir: string,
  payload: { message?: string; runCheck?: boolean }
): Promise<{ output: string }> {
  const logs: string[] = [];

  if (payload.runCheck) {
    const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
    const { stdout, stderr } = await execFileAsync(
      pnpmCmd,
      ["astro", "check"],
      {
        cwd: rootDir,
        shell: process.platform === "win32",
      }
    );
    logs.push("[astro check]", stdout.trim(), stderr.trim());
  }

  const status = await getGitStatus(rootDir);
  if (!status.clean) {
    const commitMsg =
      (payload.message || "").trim() || `docs: update blog (${formatShanghaiNow()})`;
    await execFileAsync("git", ["add", "."], { cwd: rootDir });
    const { stdout: commitOut } = await execFileAsync(
      "git",
      ["commit", "-m", commitMsg],
      { cwd: rootDir }
    );
    logs.push("[git commit]", commitOut.trim());
  } else {
    logs.push("[git commit] 工作区无新增改动，将直接推送本地提交");
  }

  const { stdout: pushOut, stderr: pushErr } = await execFileAsync(
    "git",
    ["push", "origin", status.branch],
    { cwd: rootDir }
  );
  logs.push("[git push]", pushOut.trim(), pushErr.trim());

  return { output: logs.filter(Boolean).join("\n") };
}

export async function tryServeStaticFile(
  rootDir: string,
  relPath: string
): Promise<{ content: Buffer; contentType: string } | null> {
  try {
    const decoded = decodeURIComponent(relPath.split("?")[0]);
    const safeRel = decoded.replace(/^\/+/, "");
    if (!safeRel) return null;

    const absPath = resolveInside(rootDir, safeRel);
    const stat = await fs.stat(absPath);
    if (!stat.isFile()) return null;

    const ext = path.extname(absPath).toLowerCase();
    const content = await fs.readFile(absPath);
    return {
      content,
      contentType: MIME_TYPES[ext] || "application/octet-stream",
    };
  } catch {
    return null;
  }
}
