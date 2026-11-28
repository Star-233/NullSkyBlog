import Vditor from "vditor";
import { searchStudioPosts } from "./obsidian-search";
import type {
  StudioFrontmatter,
  StudioGitStatus,
  StudioPost,
  StudioPostImages,
  StudioTreeData,
} from "./types";

const rootEl = document.getElementById("studio-app");
const basePath = rootEl?.dataset.base ?? "";
const apiBase = `${basePath}/__studio/api`;
const vditorCdn = `${basePath}/__studio/vditor`;

const EXPANDED_STORAGE_KEY = "studio:expandedFolders";
const SORT_STORAGE_KEY = "studio:sortMode";
const AUTOSAVE_STORAGE_KEY = "studio:autoSave";

let posts: StudioPost[] = [];
let folders: string[] = [];
let postsRoot = "";
let activePost: StudioPost | null = null;
let selectedEntry: { type: "file" | "folder"; path: string } | null = null;
let activeTags: string[] = [];
let isDirty = false;
let isSaving = false;
let isLoadingPost = false;
let isVditorReady = false;
let vditor: Vditor | null = null;
let autoSaveTimer: number | undefined;
let renamingTarget: { type: "file" | "folder"; path: string } | null = null;
let dragPayload: { type: "file" | "folder"; path: string } | null = null;

let sortMode: "name" | "date" =
  localStorage.getItem(SORT_STORAGE_KEY) === "date" ? "date" : "name";
let autoSaveEnabled = localStorage.getItem(AUTOSAVE_STORAGE_KEY) !== "false";

function loadExpandedFolders(): Set<string> {
  try {
    const raw = localStorage.getItem(EXPANDED_STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

const expandedFolders = loadExpandedFolders();

function saveExpandedFolders(): void {
  try {
    localStorage.setItem(
      EXPANDED_STORAGE_KEY,
      JSON.stringify([...expandedFolders])
    );
  } catch {}
}

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const postListEl = el<HTMLDivElement>("post-list");
const searchInput = el<HTMLInputElement>("post-search-input");
const clearSearchBtn = el<HTMLButtonElement>("clear-search-btn");
const searchHelpBtn = el<HTMLButtonElement>("search-help-btn");
const searchHelpPopover = el<HTMLDivElement>("search-help-popover");
const toggleSortBtn = el<HTMLButtonElement>("toggle-sort-btn");
const autoSaveToggle = el<HTMLInputElement>("auto-save-toggle");
const activeFilePathEl = el<HTMLSpanElement>("active-file-path");
const saveStatusEl = el<HTMLSpanElement>("save-status");
const previewBtn = el<HTMLAnchorElement>("preview-post-btn");
const draftPreviewHint = el<HTMLSpanElement>("draft-preview-hint");
const toastEl = el<HTMLDivElement>("studio-toast");
const contextMenuEl = el<HTMLDivElement>("studio-context-menu");
const contextSubmenuEl = el<HTMLDivElement>("studio-context-submenu");

const fmTitle = el<HTMLInputElement>("fm-title");
const fmPubDatetime = el<HTMLInputElement>("fm-pubDatetime");
const fmDescription = el<HTMLInputElement>("fm-description");
const fmDraft = el<HTMLInputElement>("fm-draft");
const fmFeatured = el<HTMLInputElement>("fm-featured");
const fmHideToc = el<HTMLInputElement>("fm-hideToc");
const fmAuthor = el<HTMLInputElement>("fm-author");
const fmModDatetime = el<HTMLInputElement>("fm-modDatetime");
const fmOgImage = el<HTMLInputElement>("fm-ogImage");
const fmCanonicalURL = el<HTMLInputElement>("fm-canonicalURL");
const fmHideEditPost = el<HTMLInputElement>("fm-hideEditPost");
const fmTagInput = el<HTMLInputElement>("fm-tag-input");
const tagsChipsEl = el<HTMLDivElement>("tags-chips");
const toggleImagesBtn = el<HTMLButtonElement>("toggle-images-btn");
const postImagesPanel = el<HTMLDivElement>("post-images-panel");
const postImagesList = el<HTMLDivElement>("post-images-list");
const cleanUnusedImagesBtn = el<HTMLButtonElement>("clean-unused-images-btn");
const cleanBrokenImagesBtn = el<HTMLButtonElement>("clean-broken-images-btn");

autoSaveToggle.checked = autoSaveEnabled;
toggleSortBtn.textContent = sortMode === "name" ? "名称" : "时间";

let toastTimer: number | undefined;
function showToast(message: string): void {
  toastEl.textContent = message;
  toastEl.classList.remove("opacity-0");
  toastEl.classList.add("opacity-100");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.classList.remove("opacity-100");
    toastEl.classList.add("opacity-0");
  }, 2600);
}

function setDirty(dirty: boolean, autoSaved = false): void {
  isDirty = dirty;
  window.clearTimeout(autoSaveTimer);
  if (dirty) {
    saveStatusEl.textContent = "● 未保存";
    saveStatusEl.className =
      "text-xs text-amber-500 font-medium whitespace-nowrap min-w-[78px] text-right";
    if (autoSaveEnabled && !isLoadingPost) {
      autoSaveTimer = window.setTimeout(() => {
        void runAutoSave();
      }, 1200);
    }
  } else {
    saveStatusEl.textContent = autoSaved ? "✓ 已自动保存" : "✓ 已保存";
    saveStatusEl.className =
      "text-xs text-emerald-500 whitespace-nowrap min-w-[78px] text-right";
  }
}

async function runAutoSave(): Promise<void> {
  if (!isDirty || !activePost || isSaving || !isVditorReady) return;
  if (!fmTitle.value.trim()) return;
  await saveCurrentPost({ silent: true, isAutoSave: true });
}

function formatNowLocal(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}+08:00`;
}

function isDarkTheme(): boolean {
  return document.documentElement.getAttribute("data-theme") === "dark";
}

function syncVditorTheme(): void {
  if (!vditor) return;
  const dark = isDarkTheme();
  vditor.setTheme(
    dark ? "dark" : "classic",
    dark ? "dark" : "light",
    dark ? "native" : "github"
  );
}

async function apiJson<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${apiBase}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("读取图片失败"));
      }
    };
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

function renderTagChips(): void {
  tagsChipsEl.innerHTML = "";
  activeTags.forEach((tag, index) => {
    const chip = document.createElement("span");
    chip.className =
      "bg-muted text-foreground inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px]";

    const label = document.createElement("span");
    label.textContent = tag;

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.textContent = "×";
    removeBtn.className = "text-muted-foreground hover:text-foreground ml-0.5";
    removeBtn.addEventListener("click", () => {
      activeTags.splice(index, 1);
      renderTagChips();
      setDirty(true);
    });

    chip.append(label, removeBtn);
    tagsChipsEl.append(chip);
  });
}

function addTagFromInput(): void {
  const raw = fmTagInput.value.replace(/,/g, "").trim();
  if (!raw) return;
  if (!activeTags.includes(raw)) {
    activeTags.push(raw);
    renderTagChips();
    setDirty(true);
  }
  fmTagInput.value = "";
}

function updatePreviewLink(): void {
  if (!activePost) {
    previewBtn.href = `${basePath}/`;
    draftPreviewHint.classList.add("hidden");
    return;
  }
  previewBtn.href = `${basePath}/posts/${activePost.slug}/`;
  if (fmDraft.checked) {
    draftPreviewHint.classList.remove("hidden");
  } else {
    draftPreviewHint.classList.add("hidden");
  }
}

function getParentFolder(relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  return idx === -1 ? "" : relPath.slice(0, idx);
}

function getBaseName(relPath: string): string {
  const name = relPath.split("/").pop() || relPath;
  return name.replace(/\.(md|mdx)$/i, "");
}

function expandAncestors(folderPath: string): void {
  if (!folderPath) return;
  const parts = folderPath.split("/");
  let acc = "";
  for (const part of parts) {
    acc = acc ? `${acc}/${part}` : part;
    expandedFolders.add(acc);
  }
  saveExpandedFolders();
}

function getActiveTargetFolder(): string {
  if (selectedEntry?.type === "folder") return selectedEntry.path;
  if (selectedEntry?.type === "file") {
    const rel = selectedEntry.path.replace(/^src\/content\/posts\//, "");
    return getParentFolder(rel);
  }
  if (activePost) return getParentFolder(activePost.relPath);
  return "";
}

// --- Tree Building ---

interface TreeNode {
  name: string;
  relPath: string;
  folders: TreeNode[];
  posts: StudioPost[];
}

function buildFolderTree(): TreeNode {
  const root: TreeNode = { name: "", relPath: "", folders: [], posts: [] };
  const folderMap = new Map<string, TreeNode>([["", root]]);

  const ensureFolder = (relPath: string): TreeNode => {
    if (folderMap.has(relPath)) return folderMap.get(relPath)!;
    const parentRel = getParentFolder(relPath);
    const parentNode = ensureFolder(parentRel);
    const node: TreeNode = {
      name: relPath.split("/").pop() || relPath,
      relPath,
      folders: [],
      posts: [],
    };
    parentNode.folders.push(node);
    folderMap.set(relPath, node);
    return node;
  };

  for (const folder of folders) {
    ensureFolder(folder);
  }

  for (const post of posts) {
    const parentRel = getParentFolder(post.relPath);
    ensureFolder(parentRel).posts.push(post);
  }

  const sortNode = (node: TreeNode): void => {
    node.folders.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    node.posts.sort((a, b) => {
      if (sortMode === "date") {
        const ta = Date.parse(a.frontmatter.pubDatetime) || 0;
        const tb = Date.parse(b.frontmatter.pubDatetime) || 0;
        return tb - ta;
      }
      const nameA = a.frontmatter.title || getBaseName(a.relPath);
      const nameB = b.frontmatter.title || getBaseName(b.relPath);
      return nameA.localeCompare(nameB, "zh-CN");
    });
    node.folders.forEach(sortNode);
  };

  sortNode(root);
  return root;
}

// --- SVG Icons ---

function svgIcon(pathD: string, className = "size-3.5 shrink-0"): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.9");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("class", className);
  svg.innerHTML = pathD;
  return svg;
}

const ICONS = {
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  folder:
    '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  folderOpen:
    '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
  file:
    '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  newNote:
    '<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4Z"/>',
  newFolder:
    '<path d="M12 10v6"/><path d="M9 13h6"/><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  copy:
    '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  move:
    '<path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2Z"/><path d="m12 11 3 3-3 3"/><path d="M9 14h6"/>',
  folderSearch:
    '<circle cx="11" cy="11" r="4"/><path d="m21 21-4.35-4.35"/><path d="M2 18V5a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v3"/>',
  clipboard:
    '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>',
  reveal:
    '<path d="M7 17 17 7"/><path d="M7 7h10v10"/>',
  rename:
    '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  trash:
    '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
};

// --- Inline Rename ---

function attachInlineRenameInput(
  container: HTMLElement,
  type: "file" | "folder",
  targetPath: string,
  initialValue: string
): void {
  const input = document.createElement("input");
  input.type = "text";
  input.value = initialValue;
  input.className =
    "border-accent bg-background text-foreground min-w-0 flex-1 rounded border px-1.5 py-0.5 text-xs outline-none";

  let finished = false;
  const finish = async (commit: boolean) => {
    if (finished) return;
    finished = true;
    const nextName = input.value.trim();
    renamingTarget = null;
    if (commit && nextName && nextName !== initialValue) {
      try {
        const res = await apiJson<{ oldPath: string; newPath: string }>(
          "/fs/rename",
          {
            method: "POST",
            body: JSON.stringify({
              type,
              path: targetPath,
              newName: nextName,
            }),
          }
        );
        await reloadTree(
          type === "file" ? res.newPath : undefined,
          type === "folder" ? { oldFolder: res.oldPath, newFolder: res.newPath } : undefined
        );
        showToast("已重命名");
        return;
      } catch (err) {
        showToast(err instanceof Error ? err.message : "重命名失败");
      }
    }
    renderSidebar();
  };

  input.addEventListener("keydown", e => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      void finish(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      void finish(false);
    }
  });
  input.addEventListener("blur", () => {
    void finish(true);
  });
  input.addEventListener("click", e => e.stopPropagation());

  container.append(input);
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

// --- Sidebar Rendering (Tree or Search Results) ---

function renderSidebar(): void {
  const query = searchInput.value.trim();
  clearSearchBtn.classList.toggle("hidden", !query);

  if (query) {
    renderSearchResults(query);
    return;
  }

  postListEl.innerHTML = "";
  const tree = buildFolderTree();

  if (tree.folders.length === 0 && tree.posts.length === 0) {
    const empty = document.createElement("div");
    empty.className = "text-muted-foreground px-2 py-6 text-center text-xs";
    empty.textContent = "暂无笔记，点击上方「新建笔记」或右键创建";
    postListEl.append(empty);
    return;
  }

  const renderFolder = (node: TreeNode, depth: number): void => {
    const isExpanded = expandedFolders.has(node.relPath);
    const isSelected =
      selectedEntry?.type === "folder" && selectedEntry.path === node.relPath;
    const isRenaming =
      renamingTarget?.type === "folder" && renamingTarget.path === node.relPath;

    const row = document.createElement("div");
    row.draggable = !isRenaming;
    row.style.paddingLeft = `${depth * 14 + 6}px`;
    row.className = [
      "group flex items-center gap-1.5 rounded px-1.5 py-1 text-xs cursor-pointer transition",
      isSelected ? "bg-accent/15 text-foreground" : "hover:bg-muted/70",
    ].join(" ");

    const chevron = svgIcon(
      isExpanded ? ICONS.chevronDown : ICONS.chevronRight,
      "size-3 shrink-0 text-muted-foreground"
    );
    const folderIcon = svgIcon(
      isExpanded ? ICONS.folderOpen : ICONS.folder,
      "size-3.5 shrink-0 text-amber-500/85"
    );
    row.append(chevron, folderIcon);

    if (isRenaming) {
      attachInlineRenameInput(row, "folder", node.relPath, node.name);
    } else {
      const label = document.createElement("span");
      label.className = "min-w-0 flex-1 truncate font-medium";
      label.textContent = node.name;
      row.append(label);
    }

    row.addEventListener("click", e => {
      e.stopPropagation();
      closeContextMenu();
      selectedEntry = { type: "folder", path: node.relPath };
      if (expandedFolders.has(node.relPath)) {
        expandedFolders.delete(node.relPath);
      } else {
        expandedFolders.add(node.relPath);
      }
      saveExpandedFolders();
      renderSidebar();
    });

    row.addEventListener("contextmenu", e => {
      e.preventDefault();
      e.stopPropagation();
      selectedEntry = { type: "folder", path: node.relPath };
      renderSidebar();
      openContextMenu("folder", node.relPath, e.clientX, e.clientY);
    });

    // Drag source
    row.addEventListener("dragstart", e => {
      e.stopPropagation();
      dragPayload = { type: "folder", path: node.relPath };
      e.dataTransfer?.setData("text/plain", node.relPath);
    });
    row.addEventListener("dragend", () => {
      dragPayload = null;
      document
        .querySelectorAll(".studio-drop-target")
        .forEach(n => n.classList.remove("studio-drop-target"));
    });

    // Drop target
    row.addEventListener("dragover", e => {
      if (!dragPayload) return;
      if (
        dragPayload.type === "folder" &&
        (dragPayload.path === node.relPath ||
          node.relPath.startsWith(`${dragPayload.path}/`))
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      row.classList.add("studio-drop-target");
    });
    row.addEventListener("dragleave", () => {
      row.classList.remove("studio-drop-target");
    });
    row.addEventListener("drop", async e => {
      e.preventDefault();
      e.stopPropagation();
      row.classList.remove("studio-drop-target");
      if (!dragPayload) return;
      const item = dragPayload;
      dragPayload = null;
      await performMove(item.type, item.path, node.relPath);
    });

    postListEl.append(row);

    if (isExpanded) {
      for (const childFolder of node.folders) {
        renderFolder(childFolder, depth + 1);
      }
      for (const childPost of node.posts) {
        renderFileRow(childPost, depth + 1);
      }
    }
  };

  const renderFileRow = (post: StudioPost, depth: number): void => {
    const isActive = activePost?.filePath === post.filePath;
    const isSelected =
      selectedEntry?.type === "file" && selectedEntry.path === post.filePath;
    const isRenaming =
      renamingTarget?.type === "file" && renamingTarget.path === post.filePath;
    const baseName = getBaseName(post.relPath);

    const row = document.createElement("div");
    row.draggable = !isRenaming;
    row.style.paddingLeft = `${depth * 14 + 20}px`;
    row.className = [
      "group flex items-center gap-1.5 rounded px-1.5 py-1 text-xs cursor-pointer transition",
      isActive
        ? "bg-accent/15 text-accent font-medium"
        : isSelected
          ? "bg-muted"
          : "hover:bg-muted/70",
    ].join(" ");

    const fileIcon = svgIcon(
      ICONS.file,
      isActive
        ? "size-3.5 shrink-0 text-accent"
        : "size-3.5 shrink-0 text-muted-foreground"
    );
    row.append(fileIcon);

    if (isRenaming) {
      attachInlineRenameInput(row, "file", post.filePath, baseName);
    } else {
      const textWrap = document.createElement("div");
      textWrap.className = "min-w-0 flex-1";

      const titleSpan = document.createElement("div");
      titleSpan.className = "truncate";
      titleSpan.textContent = post.frontmatter.title || baseName;
      textWrap.append(titleSpan);

      if (
        post.frontmatter.title &&
        post.frontmatter.title.trim() !== baseName
      ) {
        const subSpan = document.createElement("div");
        subSpan.className =
          "text-muted-foreground truncate font-mono text-[10px]";
        subSpan.textContent = post.relPath.split("/").pop() || baseName;
        textWrap.append(subSpan);
      }
      row.append(textWrap);

      const badges = document.createElement("span");
      badges.className = "flex shrink-0 items-center gap-1";
      if (post.frontmatter.draft) {
        const b = document.createElement("span");
        b.className =
          "rounded bg-amber-500/20 px-1 text-[10px] text-amber-500";
        b.textContent = "草稿";
        badges.append(b);
      }
      if (post.frontmatter.featured) {
        const b = document.createElement("span");
        b.className = "bg-accent/20 text-accent rounded px-1 text-[10px]";
        b.textContent = "精";
        badges.append(b);
      }
      if (badges.childElementCount > 0) {
        row.append(badges);
      }
    }

    row.addEventListener("click", async e => {
      e.stopPropagation();
      closeContextMenu();
      selectedEntry = { type: "file", path: post.filePath };
      if (activePost?.filePath !== post.filePath) {
        await switchToPost(post);
      } else {
        renderSidebar();
      }
    });

    row.addEventListener("dblclick", e => {
      e.stopPropagation();
      renamingTarget = { type: "file", path: post.filePath };
      renderSidebar();
    });

    row.addEventListener("contextmenu", e => {
      e.preventDefault();
      e.stopPropagation();
      selectedEntry = { type: "file", path: post.filePath };
      renderSidebar();
      openContextMenu("file", post.filePath, e.clientX, e.clientY);
    });

    row.addEventListener("dragstart", e => {
      e.stopPropagation();
      dragPayload = { type: "file", path: post.filePath };
      e.dataTransfer?.setData("text/plain", post.filePath);
    });
    row.addEventListener("dragend", () => {
      dragPayload = null;
      document
        .querySelectorAll(".studio-drop-target")
        .forEach(n => n.classList.remove("studio-drop-target"));
    });

    postListEl.append(row);
  };

  for (const folderNode of tree.folders) {
    renderFolder(folderNode, 0);
  }
  for (const post of tree.posts) {
    renderFileRow(post, 0);
  }
}

function renderSearchResults(query: string): void {
  const results = searchStudioPosts(posts, query);
  postListEl.innerHTML = "";

  const header = document.createElement("div");
  header.className =
    "text-muted-foreground flex items-center justify-between px-2 py-1 text-[11px]";
  header.textContent = `找到 ${results.length} 篇匹配笔记`;
  postListEl.append(header);

  if (results.length === 0) {
    const empty = document.createElement("div");
    empty.className = "text-muted-foreground px-2 py-6 text-center text-xs";
    empty.textContent = "没有匹配的笔记";
    postListEl.append(empty);
    return;
  }

  for (const { post, snippet } of results) {
    const isActive = activePost?.filePath === post.filePath;
    const item = document.createElement("div");
    item.className = [
      "cursor-pointer rounded px-2.5 py-2 text-xs transition border mb-1",
      isActive
        ? "border-accent bg-accent/10"
        : "border-transparent hover:bg-muted/70",
    ].join(" ");

    const titleEl = document.createElement("div");
    titleEl.className = "truncate font-medium";
    titleEl.textContent = post.frontmatter.title || getBaseName(post.relPath);
    item.append(titleEl);

    const pathEl = document.createElement("div");
    pathEl.className =
      "text-muted-foreground mt-0.5 truncate font-mono text-[10px]";
    pathEl.textContent = post.relPath;
    item.append(pathEl);

    if (snippet) {
      const snipEl = document.createElement("div");
      snipEl.className =
        "text-muted-foreground mt-1 line-clamp-2 text-[11px] opacity-85";
      snipEl.textContent = snippet;
      item.append(snipEl);
    }

    item.addEventListener("click", async () => {
      selectedEntry = { type: "file", path: post.filePath };
      if (activePost?.filePath !== post.filePath) {
        await switchToPost(post);
      }
    });

    item.addEventListener("contextmenu", e => {
      e.preventDefault();
      e.stopPropagation();
      selectedEntry = { type: "file", path: post.filePath };
      openContextMenu("file", post.filePath, e.clientX, e.clientY);
    });

    postListEl.append(item);
  }
}

// --- Post Selection & Saving ---

function collectFormFrontmatter(): Partial<StudioFrontmatter> {
  addTagFromInput();
  return {
    title: fmTitle.value,
    pubDatetime: fmPubDatetime.value,
    modDatetime: fmModDatetime.value.trim() || null,
    description: fmDescription.value,
    tags: [...activeTags],
    draft: fmDraft.checked,
    featured: fmFeatured.checked,
    hideToc: fmHideToc.checked,
    hideEditPost: fmHideEditPost.checked,
    author: fmAuthor.value,
    ogImage: fmOgImage.value,
    canonicalURL: fmCanonicalURL.value,
  };
}

async function switchToPost(post: StudioPost): Promise<void> {
  if (isDirty) {
    if (autoSaveEnabled && fmTitle.value.trim()) {
      const ok = await saveCurrentPost({ silent: true, isAutoSave: true });
      if (!ok) return;
    } else if (!window.confirm("当前文章有未保存修改，确定切换吗？")) {
      return;
    }
  }
  selectPost(post);
}

function selectPost(post: StudioPost, focusTitle = false): void {
  window.clearTimeout(autoSaveTimer);
  isLoadingPost = true;
  activePost = post;
  selectedEntry = { type: "file", path: post.filePath };
  activeFilePathEl.textContent = post.filePath;

  const parentFolder = getParentFolder(post.relPath);
  if (parentFolder) expandAncestors(parentFolder);

  const fm = post.frontmatter;
  fmTitle.value = fm.title;
  fmPubDatetime.value = fm.pubDatetime;
  fmDescription.value = fm.description;
  fmDraft.checked = fm.draft;
  fmFeatured.checked = fm.featured;
  fmHideToc.checked = fm.hideToc;
  fmHideEditPost.checked = fm.hideEditPost;
  fmAuthor.value = fm.author;
  fmModDatetime.value = fm.modDatetime ?? "";
  fmOgImage.value = fm.ogImage;
  fmCanonicalURL.value = fm.canonicalURL;

  activeTags = [...fm.tags];
  renderTagChips();
  updatePreviewLink();
  renderSidebar();
  void refreshPostImages();

  if (vditor && isVditorReady) {
    vditor.setValue(post.body);
  }
  el("studio-main").scrollTop = 0;
  setDirty(false);
  window.setTimeout(() => {
    isLoadingPost = false;
    if (focusTitle) {
      fmTitle.focus();
      fmTitle.select();
    }
  }, 60);
}

async function saveCurrentPost(options?: {
  silent?: boolean;
  isAutoSave?: boolean;
}): Promise<boolean> {
  if (!activePost || !vditor || !isVditorReady || isSaving) return false;
  const saveBtn = el<HTMLButtonElement>("save-post-btn");
  isSaving = true;
  window.clearTimeout(autoSaveTimer);

  try {
    saveStatusEl.textContent = "保存中...";
    saveStatusEl.className =
      "text-xs text-muted-foreground whitespace-nowrap min-w-[78px] text-right";
    saveBtn.disabled = true;

    const { post } = await apiJson<{ post: StudioPost }>("/posts/save", {
      method: "POST",
      body: JSON.stringify({
        filePath: activePost.filePath,
        frontmatter: collectFormFrontmatter(),
        body: vditor.getValue(),
      }),
    });

    const idx = posts.findIndex(p => p.filePath === post.filePath);
    if (idx >= 0) posts[idx] = post;
    activePost = post;
    setDirty(false, options?.isAutoSave);
    updatePreviewLink();
    void refreshPostImages();
    if (!renamingTarget) {
      renderSidebar();
    }
    if (!options?.silent) {
      showToast("已保存到本地文件");
      saveBtn.textContent = "✓ 已保存";
      window.setTimeout(() => {
        saveBtn.textContent = "保存 (Ctrl+S)";
      }, 1500);
    }
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "保存失败";
    saveStatusEl.textContent = "保存失败";
    saveStatusEl.className =
      "text-xs text-red-500 whitespace-nowrap min-w-[78px] text-right";
    showToast(msg);
    return false;
  } finally {
    isSaving = false;
    saveBtn.disabled = false;
  }
}

let lastBrokenLinks: string[] = [];
let lastUnusedRelativePaths: string[] = [];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function refreshPostImages(): Promise<void> {
  if (!activePost) {
    toggleImagesBtn.textContent = "图片管理";
    postImagesList.innerHTML = "";
    return;
  }
  try {
    const liveBody =
      vditor && isVditorReady ? vditor.getValue() : activePost.body;
    const data = await apiJson<StudioPostImages>("/posts/images", {
      method: "POST",
      body: JSON.stringify({
        postFilePath: activePost.filePath,
        body: liveBody,
      }),
    });

    lastBrokenLinks = data.brokenLinks;
    lastUnusedRelativePaths = data.files
      .filter(f => !f.referencedInBody)
      .map(f => f.relativePath);

    const total = data.files.length;
    const warnPart =
      data.brokenLinks.length > 0 ? ` · ⚠${data.brokenLinks.length}失效` : "";
    const unusedPart =
      lastUnusedRelativePaths.length > 0
        ? ` · ${lastUnusedRelativePaths.length}未引用`
        : "";
    toggleImagesBtn.textContent =
      total > 0 || data.brokenLinks.length > 0
        ? `图片管理 (${total}${unusedPart}${warnPart})`
        : "图片管理";

    cleanBrokenImagesBtn.classList.toggle(
      "hidden",
      data.brokenLinks.length === 0
    );
    cleanUnusedImagesBtn.classList.toggle(
      "hidden",
      lastUnusedRelativePaths.length === 0
    );

    postImagesList.innerHTML = "";
    if (data.files.length === 0 && data.brokenLinks.length === 0) {
      const empty = document.createElement("div");
      empty.className = "text-muted-foreground py-1 text-[11px]";
      empty.textContent = "当前文章暂无上传图片（可直接截图粘贴到编辑器中）";
      postImagesList.append(empty);
      return;
    }

    for (const file of data.files) {
      const card = document.createElement("div");
      card.className =
        "border-border bg-muted/20 flex items-center gap-2 rounded border p-1.5 text-[11px]";

      if (file.kind === "video") {
        const thumb = document.createElement("video");
        thumb.src = file.previewPath;
        thumb.muted = true;
        thumb.loop = true;
        thumb.autoplay = true;
        thumb.playsInline = true;
        thumb.className = "size-10 shrink-0 rounded object-cover";
        card.append(thumb);
      } else {
        const thumb = document.createElement("img");
        thumb.src = file.previewPath;
        thumb.alt = file.filename;
        thumb.className = "size-10 shrink-0 rounded object-cover";
        card.append(thumb);
      }

      const info = document.createElement("div");
      info.className = "min-w-0 max-w-[160px]";
      const nameEl = document.createElement("div");
      nameEl.className = "truncate font-mono text-[11px]";
      nameEl.title = file.filename;
      nameEl.textContent = file.filename;
      const metaEl = document.createElement("div");
      metaEl.className = "text-muted-foreground flex items-center gap-1.5 text-[10px]";
      const sizeSpan = document.createElement("span");
      sizeSpan.textContent = formatBytes(file.sizeBytes);
      const statusSpan = document.createElement("span");
      statusSpan.className = file.referencedInBody
        ? "text-emerald-500"
        : "text-amber-500";
      statusSpan.textContent = file.referencedInBody ? "使用中" : "未引用";
      metaEl.append(sizeSpan, statusSpan);
      info.append(nameEl, metaEl);

      const actions = document.createElement("div");
      actions.className = "flex shrink-0 items-center gap-1";

      if (!file.referencedInBody && vditor && isVditorReady) {
        const insertBtn = document.createElement("button");
        insertBtn.type = "button";
        insertBtn.className =
          "border-border hover:border-accent rounded border px-1.5 py-0.5 text-[10px]";
        insertBtn.textContent = "插入";
        insertBtn.addEventListener("click", () => {
          if (file.kind === "video") {
            vditor?.insertMD(
              `\n<video src="${file.relativePath}" autoplay loop muted playsinline></video>\n`
            );
          } else {
            vditor?.insertMD(`\n![image](${file.relativePath})\n`);
          }
          setDirty(true);
          void refreshPostImages();
        });
        actions.append(insertBtn);
      }

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className =
        "rounded border border-red-500/40 px-1.5 py-0.5 text-[10px] text-red-500 transition hover:bg-red-500 hover:text-white";
      delBtn.textContent = "删除";
      delBtn.addEventListener("click", () => {
        void safelyDeletePostImages([file.relativePath], file.filename);
      });
      actions.append(delBtn);

      card.append(info, actions);
      postImagesList.append(card);
    }

    for (const broken of data.brokenLinks) {
      const warnCard = document.createElement("div");
      warnCard.className =
        "flex items-center gap-2 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-500";
      const label = document.createElement("span");
      label.className = "max-w-[240px] truncate font-mono";
      label.textContent = `失效引用: ${broken}`;
      const fixBtn = document.createElement("button");
      fixBtn.type = "button";
      fixBtn.className =
        "rounded border border-amber-500/50 px-1.5 py-0.5 text-[10px] hover:bg-amber-500 hover:text-white";
      fixBtn.textContent = "移除";
      fixBtn.addEventListener("click", () => {
        void cleanBrokenImageLinks([broken]);
      });
      warnCard.append(label, fixBtn);
      postImagesList.append(warnCard);
    }
  } catch {}
}

async function safelyDeletePostImages(
  relativePaths: string[],
  label?: string
): Promise<void> {
  if (!activePost || relativePaths.length === 0) return;
  const confirmMsg = label
    ? `确定安全删除图片「${label}」吗？将先从正文中移除引用并保存文章，再清理磁盘文件。`
    : `确定安全清理 ${relativePaths.length} 个未引用图片吗？`;
  if (!window.confirm(confirmMsg)) return;

  try {
    const liveBody =
      vditor && isVditorReady ? vditor.getValue() : activePost.body;
    const { post } = await apiJson<{ post: StudioPost }>(
      "/posts/images/delete",
      {
        method: "POST",
        body: JSON.stringify({
          postFilePath: activePost.filePath,
          relativePaths,
          frontmatter: collectFormFrontmatter(),
          body: liveBody,
        }),
      }
    );
    const idx = posts.findIndex(p => p.filePath === post.filePath);
    if (idx >= 0) posts[idx] = post;
    activePost = post;
    isLoadingPost = true;
    if (vditor && isVditorReady) {
      vditor.setValue(post.body);
    }
    setDirty(false);
    window.setTimeout(() => {
      isLoadingPost = false;
    }, 60);
    await refreshPostImages();
    showToast("图片及正文引用已安全删除");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "删除图片失败");
  }
}

async function cleanBrokenImageLinks(relativePaths: string[]): Promise<void> {
  if (!activePost || relativePaths.length === 0) return;
  try {
    const liveBody =
      vditor && isVditorReady ? vditor.getValue() : activePost.body;
    const { post } = await apiJson<{ post: StudioPost }>(
      "/posts/images/clean-broken",
      {
        method: "POST",
        body: JSON.stringify({
          postFilePath: activePost.filePath,
          relativePaths,
          frontmatter: collectFormFrontmatter(),
          body: liveBody,
        }),
      }
    );
    const idx = posts.findIndex(p => p.filePath === post.filePath);
    if (idx >= 0) posts[idx] = post;
    activePost = post;
    isLoadingPost = true;
    if (vditor && isVditorReady) {
      vditor.setValue(post.body);
    }
    setDirty(false);
    window.setTimeout(() => {
      isLoadingPost = false;
    }, 60);
    await refreshPostImages();
    showToast("已移除失效图片引用");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "清理失败");
  }
}

// --- Tree Reload & File/Folder Operations ---

async function reloadTree(
  selectFilePath?: string,
  renamedFolder?: { oldFolder: string; newFolder: string }
): Promise<void> {
  const data = await apiJson<StudioTreeData>("/posts");
  posts = data.posts;
  folders = data.folders;
  postsRoot = data.postsRoot;

  if (renamedFolder) {
    const { oldFolder, newFolder } = renamedFolder;
    const updatedExpanded = new Set<string>();
    for (const f of expandedFolders) {
      if (f === oldFolder) {
        updatedExpanded.add(newFolder);
      } else if (f.startsWith(`${oldFolder}/`)) {
        updatedExpanded.add(`${newFolder}${f.slice(oldFolder.length)}`);
      } else {
        updatedExpanded.add(f);
      }
    }
    expandedFolders.clear();
    updatedExpanded.forEach(f => expandedFolders.add(f));
    saveExpandedFolders();

    if (activePost) {
      const oldPrefix = `src/content/posts/${oldFolder}/`;
      if (activePost.filePath.startsWith(oldPrefix)) {
        const nextPath = `src/content/posts/${newFolder}/${activePost.filePath.slice(oldPrefix.length)}`;
        selectFilePath = nextPath;
      }
    }
  }

  const targetPath = selectFilePath || activePost?.filePath;
  const found = targetPath
    ? posts.find(p => p.filePath === targetPath) ?? null
    : null;

  if (found) {
    if (found.filePath !== activePost?.filePath) {
      selectPost(found);
    } else {
      activePost = found;
      activeFilePathEl.textContent = found.filePath;
      updatePreviewLink();
      renderSidebar();
    }
  } else if (!activePost && posts[0]) {
    selectPost(posts[0]);
  } else {
    if (targetPath && !found) {
      activePost = posts[0] ?? null;
      if (activePost) {
        selectPost(activePost);
      } else {
        activeFilePathEl.textContent = "";
        if (vditor && isVditorReady) vditor.setValue("");
        setDirty(false);
        renderSidebar();
      }
    } else {
      renderSidebar();
    }
  }
}

async function createNoteInFolder(targetFolder: string): Promise<void> {
  if (isDirty && activePost && fmTitle.value.trim()) {
    await saveCurrentPost({ silent: true, isAutoSave: true });
  }
  try {
    const { post } = await apiJson<{ post: StudioPost }>("/posts/create", {
      method: "POST",
      body: JSON.stringify({ folder: targetFolder }),
    });
    if (targetFolder) expandAncestors(targetFolder);
    await reloadTree(post.filePath);
    const created = posts.find(p => p.filePath === post.filePath) ?? post;
    selectPost(created, true);
  } catch (err) {
    showToast(err instanceof Error ? err.message : "新建笔记失败");
  }
}

async function createFolderInParent(parentFolder: string): Promise<void> {
  try {
    const { folderPath } = await apiJson<{ folderPath: string }>(
      "/folders/create",
      {
        method: "POST",
        body: JSON.stringify({ parentFolder }),
      }
    );
    if (parentFolder) expandAncestors(parentFolder);
    selectedEntry = { type: "folder", path: folderPath };
    renamingTarget = { type: "folder", path: folderPath };
    await reloadTree();
  } catch (err) {
    showToast(err instanceof Error ? err.message : "新建文件夹失败");
  }
}

async function performDuplicate(
  type: "file" | "folder",
  targetPath: string
): Promise<void> {
  try {
    const { newPath } = await apiJson<{ newPath: string }>("/fs/duplicate", {
      method: "POST",
      body: JSON.stringify({ type, path: targetPath }),
    });
    await reloadTree(type === "file" ? newPath : undefined);
    showToast("已创建副本");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "创建副本失败");
  }
}

async function performMove(
  type: "file" | "folder",
  sourcePath: string,
  targetFolder: string
): Promise<void> {
  try {
    const res = await apiJson<{ oldPath: string; newPath: string }>("/fs/move", {
      method: "POST",
      body: JSON.stringify({ type, path: sourcePath, targetFolder }),
    });
    if (targetFolder) expandAncestors(targetFolder);
    await reloadTree(
      type === "file" ? res.newPath : undefined,
      type === "folder" ? { oldFolder: res.oldPath, newFolder: res.newPath } : undefined
    );
    showToast("移动成功");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "移动失败");
  }
}

async function performDelete(
  type: "file" | "folder",
  targetPath: string
): Promise<void> {
  const label =
    type === "folder"
      ? `文件夹「${targetPath}」及其内部全部内容`
      : `笔记「${targetPath}」`;
  if (!window.confirm(`确定删除${label}吗？此操作不可撤销。`)) {
    return;
  }
  try {
    await apiJson("/fs/delete", {
      method: "POST",
      body: JSON.stringify({ type, path: targetPath }),
    });
    if (
      type === "file" &&
      activePost?.filePath === targetPath
    ) {
      activePost = null;
    } else if (
      type === "folder" &&
      activePost?.relPath.startsWith(`${targetPath}/`)
    ) {
      activePost = null;
    }
    await reloadTree();
    showToast("已删除");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "删除失败");
  }
}

async function revealEntry(
  type: "file" | "folder" | "root",
  targetPath?: string
): Promise<void> {
  try {
    await apiJson("/fs/reveal", {
      method: "POST",
      body: JSON.stringify({ type, path: targetPath }),
    });
  } catch (err) {
    showToast(err instanceof Error ? err.message : "打开资源管理器失败");
  }
}

async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`已复制${label}`);
  } catch {
    showToast("复制失败，请检查浏览器剪贴板权限");
  }
}

// --- Move Modal ---

const moveModal = el<HTMLDivElement>("move-modal");
const moveModalTitle = el<HTMLHeadingElement>("move-modal-title");
const moveSearchInput = el<HTMLInputElement>("move-search-input");
const moveFolderList = el<HTMLDivElement>("move-folder-list");

let pendingMove: { type: "file" | "folder"; path: string } | null = null;

function openMoveModal(type: "file" | "folder", targetPath: string): void {
  pendingMove = { type, path: targetPath };
  moveModalTitle.textContent =
    type === "folder" ? "将文件夹移动到..." : "将文件移动到...";
  moveSearchInput.value = "";
  renderMoveFolderOptions();
  moveModal.classList.remove("hidden");
  moveModal.classList.add("flex");
  moveSearchInput.focus();
}

function closeMoveModal(): void {
  pendingMove = null;
  moveModal.classList.add("hidden");
  moveModal.classList.remove("flex");
}

function renderMoveFolderOptions(): void {
  if (!pendingMove) return;
  const keyword = moveSearchInput.value.trim().toLowerCase();
  const candidates = ["", ...folders].filter(f => {
    if (
      pendingMove?.type === "folder" &&
      (f === pendingMove.path || f.startsWith(`${pendingMove.path}/`))
    ) {
      return false;
    }
    const label = f || "/ (根目录)";
    return !keyword || label.toLowerCase().includes(keyword);
  });

  moveFolderList.innerHTML = "";
  if (candidates.length === 0) {
    const empty = document.createElement("div");
    empty.className = "text-muted-foreground py-4 text-center text-xs";
    empty.textContent = "没有匹配的文件夹";
    moveFolderList.append(empty);
    return;
  }

  for (const folder of candidates) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className =
      "hover:bg-muted flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-xs transition";
    btn.append(svgIcon(ICONS.folder, "size-3.5 text-amber-500/85"));
    const span = document.createElement("span");
    span.className = "truncate font-mono";
    span.textContent = folder || "/ (根目录 src/content/posts)";
    btn.append(span);
    btn.addEventListener("click", async () => {
      if (!pendingMove) return;
      const item = pendingMove;
      closeMoveModal();
      await performMove(item.type, item.path, folder);
    });
    moveFolderList.append(btn);
  }
}

// --- Obsidian-style Context Menu ---

interface ContextMenuItem {
  label: string;
  icon?: string;
  danger?: boolean;
  hasSubmenu?: boolean;
  onClick?: () => void;
  submenuItems?: { label: string; onClick: () => void }[];
}

type MenuEntry = ContextMenuItem | "separator";

function closeContextMenu(): void {
  contextMenuEl.classList.add("hidden");
  contextSubmenuEl.classList.add("hidden");
}

function showSubmenu(
  anchorBtn: HTMLElement,
  items: { label: string; onClick: () => void }[]
): void {
  contextSubmenuEl.innerHTML = "";
  for (const sub of items) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className =
      "hover:bg-muted flex w-full items-center px-3 py-1.5 text-left text-xs transition";
    btn.textContent = sub.label;
    btn.addEventListener("click", e => {
      e.stopPropagation();
      closeContextMenu();
      sub.onClick();
    });
    contextSubmenuEl.append(btn);
  }

  contextSubmenuEl.classList.remove("hidden");
  const rect = anchorBtn.getBoundingClientRect();
  const subRect = contextSubmenuEl.getBoundingClientRect();
  let left = rect.right + 4;
  if (left + subRect.width > window.innerWidth - 8) {
    left = rect.left - subRect.width - 4;
  }
  let top = rect.top - 4;
  if (top + subRect.height > window.innerHeight - 8) {
    top = window.innerHeight - subRect.height - 8;
  }
  contextSubmenuEl.style.left = `${Math.max(8, left)}px`;
  contextSubmenuEl.style.top = `${Math.max(8, top)}px`;
}

function openContextMenu(
  kind: "folder" | "file" | "root",
  targetPath: string,
  clientX: number,
  clientY: number
): void {
  contextSubmenuEl.classList.add("hidden");
  const items: MenuEntry[] = [];

  if (kind === "folder") {
    const absFolder = postsRoot
      ? `${postsRoot}\\${targetPath.replace(/\//g, "\\")}`
      : `src/content/posts/${targetPath}`;

    items.push(
      {
        label: "新建笔记",
        icon: ICONS.newNote,
        onClick: () => void createNoteInFolder(targetPath),
      },
      {
        label: "新建文件夹",
        icon: ICONS.newFolder,
        onClick: () => void createFolderInParent(targetPath),
      },
      "separator",
      {
        label: "创建副本",
        icon: ICONS.copy,
        onClick: () => void performDuplicate("folder", targetPath),
      },
      {
        label: "将文件夹移动到...",
        icon: ICONS.move,
        onClick: () => openMoveModal("folder", targetPath),
      },
      {
        label: "在文件夹中查找",
        icon: ICONS.folderSearch,
        onClick: () => {
          searchInput.value = `path:"${targetPath}/" `;
          renderSidebar();
          searchInput.focus();
        },
      },
      "separator",
      {
        label: "复制路径",
        icon: ICONS.clipboard,
        hasSubmenu: true,
        submenuItems: [
          {
            label: "复制相对路径",
            onClick: () =>
              void copyText(`src/content/posts/${targetPath}`, "相对路径"),
          },
          {
            label: "复制绝对路径",
            onClick: () => void copyText(absFolder, "绝对路径"),
          },
        ],
      },
      "separator",
      {
        label: "在系统资源管理器中显示",
        icon: ICONS.reveal,
        onClick: () => void revealEntry("folder", targetPath),
      },
      "separator",
      {
        label: "重命名",
        icon: ICONS.rename,
        onClick: () => {
          renamingTarget = { type: "folder", path: targetPath };
          renderSidebar();
        },
      },
      {
        label: "删除",
        icon: ICONS.trash,
        danger: true,
        onClick: () => void performDelete("folder", targetPath),
      }
    );
  } else if (kind === "file") {
    const post = posts.find(p => p.filePath === targetPath);
    const parentFolder = post ? getParentFolder(post.relPath) : "";
    const absFile = postsRoot && post
      ? `${postsRoot}\\${post.relPath.replace(/\//g, "\\")}`
      : targetPath;

    items.push(
      {
        label: "新建笔记",
        icon: ICONS.newNote,
        onClick: () => void createNoteInFolder(parentFolder),
      },
      {
        label: "新建文件夹",
        icon: ICONS.newFolder,
        onClick: () => void createFolderInParent(parentFolder),
      },
      "separator",
      {
        label: "创建副本",
        icon: ICONS.copy,
        onClick: () => void performDuplicate("file", targetPath),
      },
      {
        label: "将文件移动到...",
        icon: ICONS.move,
        onClick: () => openMoveModal("file", targetPath),
      },
      "separator",
      {
        label: "复制路径",
        icon: ICONS.clipboard,
        hasSubmenu: true,
        submenuItems: [
          {
            label: "复制相对路径",
            onClick: () => void copyText(targetPath, "相对路径"),
          },
          {
            label: "复制绝对路径",
            onClick: () => void copyText(absFile, "绝对路径"),
          },
          ...(post
            ? [
                {
                  label: "复制文章路由 (Slug)",
                  onClick: () =>
                    void copyText(
                      `${basePath}/posts/${post.slug}/`,
                      "文章链接"
                    ),
                },
              ]
            : []),
        ],
      },
      "separator",
      {
        label: "在系统资源管理器中显示",
        icon: ICONS.reveal,
        onClick: () => void revealEntry("file", targetPath),
      },
      "separator",
      {
        label: "重命名",
        icon: ICONS.rename,
        onClick: () => {
          renamingTarget = { type: "file", path: targetPath };
          renderSidebar();
        },
      },
      {
        label: "删除",
        icon: ICONS.trash,
        danger: true,
        onClick: () => void performDelete("file", targetPath),
      }
    );
  } else {
    items.push(
      {
        label: "新建笔记",
        icon: ICONS.newNote,
        onClick: () => void createNoteInFolder(""),
      },
      {
        label: "新建文件夹",
        icon: ICONS.newFolder,
        onClick: () => void createFolderInParent(""),
      },
      "separator",
      {
        label: "在系统资源管理器中显示",
        icon: ICONS.reveal,
        onClick: () => void revealEntry("root"),
      }
    );
  }

  contextMenuEl.innerHTML = "";
  for (const entry of items) {
    if (entry === "separator") {
      const sep = document.createElement("div");
      sep.className = "border-border my-1 border-t";
      contextMenuEl.append(sep);
      continue;
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = [
      "flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs transition",
      entry.danger
        ? "text-red-500 hover:bg-red-500/15"
        : "text-foreground hover:bg-muted",
    ].join(" ");

    const left = document.createElement("span");
    left.className = "flex items-center gap-2";
    if (entry.icon) {
      left.append(svgIcon(entry.icon, "size-3.5 shrink-0"));
    }
    const label = document.createElement("span");
    label.textContent = entry.label;
    left.append(label);
    btn.append(left);

    if (entry.hasSubmenu && entry.submenuItems) {
      btn.append(svgIcon(ICONS.chevronRight, "size-3 text-muted-foreground"));
      btn.addEventListener("mouseenter", () => {
        showSubmenu(btn, entry.submenuItems!);
      });
      btn.addEventListener("click", e => {
        e.stopPropagation();
        showSubmenu(btn, entry.submenuItems!);
      });
    } else {
      btn.addEventListener("mouseenter", () => {
        contextSubmenuEl.classList.add("hidden");
      });
      btn.addEventListener("click", e => {
        e.stopPropagation();
        closeContextMenu();
        entry.onClick?.();
      });
    }

    contextMenuEl.append(btn);
  }

  contextMenuEl.classList.remove("hidden");
  const rect = contextMenuEl.getBoundingClientRect();
  const left = Math.min(clientX, window.innerWidth - rect.width - 8);
  const top = Math.min(clientY, window.innerHeight - rect.height - 8);
  contextMenuEl.style.left = `${Math.max(8, left)}px`;
  contextMenuEl.style.top = `${Math.max(8, top)}px`;
}

// --- Vditor ---

function isVideoFile(file: File): boolean {
  return (
    file.type.startsWith("video/") ||
    /\.(mp4|webm|mov|m4v)$/i.test(file.name)
  );
}

async function uploadMediaFiles(files: File[]): Promise<string | null> {
  if (!activePost || !vditor) {
    return "请先选择或创建一篇文章";
  }
  const hasVideo = files.some(isVideoFile);
  // Some clipboard managers include a fallback image.png thumbnail alongside the copied video file
  const effectiveFiles = hasVideo
    ? files.filter(
        f =>
          isVideoFile(f) ||
          !(
            f.type === "image/png" &&
            /^image\.png$/i.test(f.name || "image.png")
          )
      )
    : files;

  for (const file of effectiveFiles) {
    try {
      showToast(`正在保存媒体 ${file.name}...`);
      const dataBase64 = await fileToBase64(file);
      const { kind, relativePath } = await apiJson<{
        kind: "image" | "video";
        relativePath: string;
      }>("/upload", {
        method: "POST",
        body: JSON.stringify({
          postFilePath: activePost.filePath,
          filename: file.name || "image.png",
          dataBase64,
        }),
      });
      if (kind === "video") {
        vditor.insertMD(
          `\n<video src="${relativePath}" autoplay loop muted playsinline></video>\n`
        );
        showToast("动图视频已保存至 public/media（支持自动循环播放）");
      } else {
        const alt = file.name.replace(/\.[^.]+$/, "") || "image";
        vditor.insertMD(`\n![${alt}](${relativePath})\n`);
        showToast("图片已保存至 src/assets/images（将自动压缩优化）");
      }
      setDirty(true);
      void refreshPostImages();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "媒体保存失败";
      showToast(msg);
      return msg;
    }
  }
  return null;
}

function initVditor(initialBody: string): void {
  isVditorReady = false;
  const dark = isDarkTheme();
  const container = el("vditor-container");
  container.addEventListener(
    "paste",
    e => {
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.some(isVideoFile)) {
        e.preventDefault();
        e.stopPropagation();
        void uploadMediaFiles(files);
      }
    },
    true
  );

  vditor = new Vditor("vditor-container", {
    height: "auto",
    minHeight: 520,
    mode: "wysiwyg",
    lang: "zh_CN",
    cdn: vditorCdn,
    value: initialBody,
    theme: dark ? "dark" : "classic",
    icon: "ant",
    placeholder:
      "开始写文章（支持所见即所得、$KaTeX$ 公式、表格、粘贴截图或 MP4 动图自动保存）...",
    cache: { enable: false },
    toolbarConfig: { pin: true },
    counter: { enable: true, type: "markdown" },
    outline: { enable: false, position: "right" },
    preview: {
      theme: { current: dark ? "dark" : "light" },
      hljs: { enable: true, style: dark ? "native" : "github" },
      math: { engine: "KaTeX", inlineDigit: true },
      markdown: { toc: true, mark: true, callout: true },
    },
    upload: {
      accept:
        "image/*,video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v",
      max: 50 * 1024 * 1024,
      handler: files =>
        uploadMediaFiles(files) as Promise<string> | Promise<null>,
    },
    input: value => {
      if (!isLoadingPost && value !== activePost?.body) {
        setDirty(true);
      }
    },
    after: () => {
      isVditorReady = true;
      isLoadingPost = true;
      if (activePost && vditor) {
        vditor.setValue(activePost.body);
      }
      setDirty(false);
      window.setTimeout(() => {
        isLoadingPost = false;
      }, 60);
    },
  });
}

// --- Events ---

function bindEvents(): void {
  const watchInputs = [
    fmTitle,
    fmPubDatetime,
    fmDescription,
    fmDraft,
    fmFeatured,
    fmHideToc,
    fmAuthor,
    fmModDatetime,
    fmOgImage,
    fmCanonicalURL,
    fmHideEditPost,
  ];
  for (const input of watchInputs) {
    input.addEventListener("input", () => {
      if (!isLoadingPost) setDirty(true);
      updatePreviewLink();
    });
    input.addEventListener("change", () => {
      if (!isLoadingPost) setDirty(true);
      updatePreviewLink();
    });
  }

  autoSaveToggle.addEventListener("change", () => {
    autoSaveEnabled = autoSaveToggle.checked;
    localStorage.setItem(AUTOSAVE_STORAGE_KEY, String(autoSaveEnabled));
    if (autoSaveEnabled && isDirty) {
      void runAutoSave();
    }
    showToast(autoSaveEnabled ? "已开启自动保存" : "已关闭自动保存");
  });

  fmTagInput.addEventListener("keydown", e => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      addTagFromInput();
    }
  });
  fmTagInput.addEventListener("blur", addTagFromInput);

  el("set-now-btn").addEventListener("click", () => {
    fmPubDatetime.value = formatNowLocal();
    setDirty(true);
  });
  el("set-mod-now-btn").addEventListener("click", () => {
    fmModDatetime.value = formatNowLocal();
    setDirty(true);
  });

  el("toggle-advanced-btn").addEventListener("click", () => {
    const panel = el("advanced-fields");
    const isHidden = panel.classList.contains("hidden");
    panel.classList.toggle("hidden", !isHidden);
    panel.classList.toggle("grid", isHidden);
  });

  toggleImagesBtn.addEventListener("click", () => {
    postImagesPanel.classList.toggle("hidden");
    if (!postImagesPanel.classList.contains("hidden")) {
      void refreshPostImages();
    }
  });
  el("refresh-images-btn").addEventListener("click", () => {
    void refreshPostImages();
  });
  cleanUnusedImagesBtn.addEventListener("click", () => {
    void safelyDeletePostImages(lastUnusedRelativePaths);
  });
  cleanBrokenImagesBtn.addEventListener("click", () => {
    void cleanBrokenImageLinks(lastBrokenLinks);
  });

  // Search & Sidebar controls
  searchInput.addEventListener("input", renderSidebar);
  clearSearchBtn.addEventListener("click", () => {
    searchInput.value = "";
    renderSidebar();
    searchInput.focus();
  });
  searchHelpBtn.addEventListener("click", () => {
    searchHelpPopover.classList.toggle("hidden");
  });

  toggleSortBtn.addEventListener("click", () => {
    sortMode = sortMode === "name" ? "date" : "name";
    localStorage.setItem(SORT_STORAGE_KEY, sortMode);
    toggleSortBtn.textContent = sortMode === "name" ? "名称" : "时间";
    renderSidebar();
  });

  el("toggle-collapse-btn").addEventListener("click", () => {
    if (expandedFolders.size > 0) {
      expandedFolders.clear();
    } else {
      folders.forEach(f => expandedFolders.add(f));
    }
    saveExpandedFolders();
    renderSidebar();
  });

  el("new-post-btn").addEventListener("click", () => {
    void createNoteInFolder(getActiveTargetFolder());
  });
  el("new-folder-btn").addEventListener("click", () => {
    void createFolderInParent(getActiveTargetFolder());
  });

  // Root area right-click & drop
  postListEl.addEventListener("contextmenu", e => {
    e.preventDefault();
    selectedEntry = null;
    renderSidebar();
    openContextMenu("root", "", e.clientX, e.clientY);
  });
  postListEl.addEventListener("click", () => {
    closeContextMenu();
    selectedEntry = null;
    renderSidebar();
  });
  postListEl.addEventListener("dragover", e => {
    if (!dragPayload) return;
    e.preventDefault();
    postListEl.classList.add("studio-drop-target");
  });
  postListEl.addEventListener("dragleave", e => {
    if (e.target === postListEl) {
      postListEl.classList.remove("studio-drop-target");
    }
  });
  postListEl.addEventListener("drop", async e => {
    postListEl.classList.remove("studio-drop-target");
    if (!dragPayload) return;
    e.preventDefault();
    const item = dragPayload;
    dragPayload = null;
    await performMove(item.type, item.path, "");
  });

  // Keyboard shortcuts on tree (F2 rename, Delete remove)
  postListEl.addEventListener("keydown", e => {
    if (renamingTarget) return;
    if (!selectedEntry) return;
    if (e.key === "F2") {
      e.preventDefault();
      renamingTarget = { ...selectedEntry };
      renderSidebar();
    } else if (e.key === "Delete") {
      e.preventDefault();
      void performDelete(selectedEntry.type, selectedEntry.path);
    }
  });

  // Close context menu on outside click / scroll / Escape
  document.addEventListener("click", e => {
    if (
      !contextMenuEl.contains(e.target as Node) &&
      !contextSubmenuEl.contains(e.target as Node)
    ) {
      closeContextMenu();
    }
  });
  postListEl.addEventListener("scroll", closeContextMenu);

  // Move modal events
  el("close-move-modal-btn").addEventListener("click", closeMoveModal);
  moveSearchInput.addEventListener("input", renderMoveFolderOptions);
  moveModal.addEventListener("click", e => {
    if (e.target === moveModal) closeMoveModal();
  });

  el("save-post-btn").addEventListener("click", () => {
    void saveCurrentPost();
  });

  el("theme-toggle-btn").addEventListener("click", () => {
    const next = isDarkTheme() ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    document.documentElement.classList.toggle("dark", next === "dark");
    localStorage.setItem("theme", next);
    syncVditorTheme();
  });

  previewBtn.addEventListener("click", async e => {
    if (isDirty) {
      e.preventDefault();
      const saved = await saveCurrentPost({ silent: true });
      if (saved && activePost) {
        window.open(`${basePath}/posts/${activePost.slug}/`, "_blank");
      }
    }
  });

  el("delete-post-btn").addEventListener("click", () => {
    if (!activePost) return;
    void performDelete("file", activePost.filePath);
  });

  // Publish Modal
  const pubModal = el("publish-modal");
  const branchLabel = el("git-branch-label");
  const statusList = el("git-status-list");
  const commitMsgInput = el<HTMLInputElement>("publish-commit-msg");
  const runCheckBox = el<HTMLInputElement>("publish-run-check");
  const logBox = el("publish-log-box");
  const confirmPubBtn = el<HTMLButtonElement>("confirm-publish-btn");

  const closePubModal = () => {
    pubModal.classList.add("hidden");
    pubModal.classList.remove("flex");
  };
  el("close-publish-modal-btn").addEventListener("click", closePubModal);
  el("cancel-publish-btn").addEventListener("click", closePubModal);

  el("open-publish-btn").addEventListener("click", async () => {
    if (isDirty) {
      const ok = await saveCurrentPost();
      if (!ok) return;
    }
    logBox.classList.add("hidden");
    logBox.textContent = "";
    pubModal.classList.remove("hidden");
    pubModal.classList.add("flex");
    commitMsgInput.value = activePost
      ? `docs: update ${activePost.slug}`
      : "docs: update blog posts";
    statusList.textContent = "正在检查 Git 状态...";

    try {
      const status = await apiJson<StudioGitStatus>("/git/status");
      branchLabel.textContent = `分支：${status.branch}`;
      statusList.textContent = status.clean
        ? "工作区干净（若本地有未推送提交，可直接推送）"
        : status.changes.join("\n");
    } catch (err) {
      statusList.textContent =
        err instanceof Error ? err.message : "读取 Git 状态失败";
    }
  });

  confirmPubBtn.addEventListener("click", async () => {
    confirmPubBtn.disabled = true;
    confirmPubBtn.textContent = "正在校验并推送...";
    logBox.classList.remove("hidden");
    logBox.textContent = "正在执行，请稍候（若开启 astro check 约需数秒）...";

    try {
      const { output } = await apiJson<{ output: string }>("/git/publish", {
        method: "POST",
        body: JSON.stringify({
          message: commitMsgInput.value.trim(),
          runCheck: runCheckBox.checked,
        }),
      });
      logBox.textContent = output || "推送成功！";
      showToast("已成功推送到 GitHub");
    } catch (err) {
      logBox.textContent =
        err instanceof Error ? `推送失败：\n${err.message}` : "推送失败";
      showToast("推送失败，请查看日志");
    } finally {
      confirmPubBtn.disabled = false;
      confirmPubBtn.textContent = "确认提交并推送";
    }
  });

  document.addEventListener(
    "keydown",
    e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void saveCurrentPost();
      } else if (e.key === "Escape") {
        closeContextMenu();
        closeMoveModal();
      }
    },
    true
  );

  window.addEventListener("beforeunload", e => {
    if (isDirty) {
      e.preventDefault();
    }
  });
}

async function bootstrap(): Promise<void> {
  bindEvents();
  try {
    await reloadTree();
    initVditor(activePost?.body ?? "");
  } catch (err) {
    showToast(err instanceof Error ? err.message : "加载文章列表失败");
    initVditor("");
  }
}

void bootstrap();
