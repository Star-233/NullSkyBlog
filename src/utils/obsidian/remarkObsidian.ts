import {
  getVaultIndex,
  isImageExt,
  isVideoExt,
  resolveVaultMediaTarget,
  resolveVaultNoteTarget,
} from "./vaultIndex";
import { ENTRY_KIND_META } from "../entryMeta";

interface MdastNode {
  type: string;
  value?: string;
  url?: string;
  alt?: string | null;
  title?: string | null;
  children?: MdastNode[];
  data?: {
    hProperties?: Record<string, unknown>;
  };
}

interface VFileLike {
  history?: string[];
  path?: string;
}

const SKIP_NODE_TYPES = new Set(["code", "inlineCode", "html", "yaml", "toml"]);

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function slugifyHeadingAnchor(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~]/g, "");
}

function stripObsidianComments(text: string): string {
  return text.replace(/%%[\s\S]*?%%/g, "");
}

function renderMediaEmbedHtml(
  targetRef: string,
  modifiers: string[],
  currentFilePath?: string
): string | null {
  const index = getVaultIndex();
  const media = resolveVaultMediaTarget(targetRef, currentFilePath, index);
  const extMatch = /\.([a-z0-9]+)$/i.exec(targetRef.trim());
  const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : "";

  const isKnownMediaExt = isImageExt(ext) || isVideoExt(ext);
  if (!media && !isKnownMediaExt) return null;

  let width: string | null = null;
  let height: string | null = null;
  const altParts: string[] = [];

  for (const mod of modifiers) {
    const trimmed = mod.trim();
    if (!trimmed) continue;
    const dimMatch = /^(\d+)(?:x(\d+))?$/i.exec(trimmed);
    if (dimMatch) {
      width = dimMatch[1];
      height = dimMatch[2] ?? null;
    } else {
      altParts.push(trimmed);
    }
  }

  const src = media?.url ?? targetRef.trim();
  const alt = altParts.join(" | ") || media?.basename || targetRef.trim();
  const isVideo = media ? media.kind === "video" : isVideoExt(ext);

  if (isVideo) {
    const widthStyle = width ? ` style="width: ${Number(width)}px; max-width: 100%;"` : "";
    const caption = altParts.length
      ? `<figcaption>${escapeHtml(altParts.join(" "))}</figcaption>`
      : "";
    return `<figure class="obsidian-embed obsidian-video"><video src="${escapeHtml(src)}" autoplay loop muted playsinline controls preload="metadata"${widthStyle}></video>${caption}</figure>`;
  }

  if (!media) {
    return `<span class="obsidian-wikilink-unresolved" title="媒体文件未找到：${escapeHtml(targetRef)}">${escapeHtml(targetRef)}</span>`;
  }

  const widthAttr = width ? ` width="${Number(width)}"` : "";
  const heightAttr = height ? ` height="${Number(height)}"` : "";
  return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async"${widthAttr}${heightAttr} />`;
}

function renderNoteTransclusionHtml(
  rawTarget: string,
  modifiers: string[]
): string {
  const [noteRef, headingRef] = rawTarget.split("#");
  const target = resolveVaultNoteTarget(noteRef ?? "");

  if (!target) {
    const label = modifiers.filter(Boolean).join(" | ") || rawTarget;
    return `<span class="obsidian-wikilink-unresolved" title="嵌入笔记未找到或为草稿">${escapeHtml(label)}</span>`;
  }

  const kindMeta = ENTRY_KIND_META[target.collection];
  const anchor = headingRef ? `#${slugifyHeadingAnchor(headingRef)}` : "";
  const fullUrl = `${target.url}${anchor}`;
  const headingSuffix = headingRef ? ` § ${escapeHtml(headingRef)}` : "";
  const summary = target.description || target.excerpt;

  return `<aside class="obsidian-transclusion" data-wikilink-url="${escapeHtml(target.url)}"><div class="obsidian-transclusion-header"><a href="${escapeHtml(fullUrl)}" class="obsidian-wikilink font-semibold" data-wikilink-url="${escapeHtml(target.url)}">${escapeHtml(target.title)}${headingSuffix}</a><span class="obsidian-transclusion-stage">${kindMeta.emoji} ${escapeHtml(kindMeta.label)}</span></div>${summary ? `<p class="obsidian-transclusion-excerpt">${escapeHtml(summary)}</p>` : ""}</aside>`;
}

function transformTextSegment(
  text: string,
  currentFilePath?: string
): MdastNode[] {
  const tokenRe = /!\[\[([^[\]]+?)\]\]|\[\[([^[\]]+?)\]\]|==([^=\n](?:.*?[^=\n])?)==/g;
  const nodes: MdastNode[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(tokenRe)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      nodes.push({ type: "text", value: text.slice(lastIndex, idx) });
    }

    if (match[1] !== undefined) {
      // ![[Embed]]
      const parts = match[1].split("|");
      const rawTarget = (parts[0] ?? "").trim();
      const modifiers = parts.slice(1);
      const mediaHtml = renderMediaEmbedHtml(
        rawTarget,
        modifiers,
        currentFilePath
      );
      nodes.push({
        type: "html",
        value: mediaHtml ?? renderNoteTransclusionHtml(rawTarget, modifiers),
      });
    } else if (match[2] !== undefined) {
      // [[Wikilink]]
      const [rawTarget = "", ...aliasParts] = match[2].split("|");
      const [noteRef = "", headingRef = ""] = rawTarget.split("#");
      const alias = aliasParts.join("|").trim();
      const anchor = headingRef.trim()
        ? `#${slugifyHeadingAnchor(headingRef)}`
        : "";

      if (!noteRef.trim() && anchor) {
        const display = alias || headingRef.trim();
        nodes.push({
          type: "link",
          url: anchor,
          children: [{ type: "text", value: display }],
        });
      } else {
        const target = resolveVaultNoteTarget(noteRef);
        const display =
          alias ||
          (headingRef.trim()
            ? `${target?.title ?? noteRef.trim()} > ${headingRef.trim()}`
            : target?.title ?? noteRef.trim());

        if (target) {
          nodes.push({
            type: "link",
            url: `${target.url}${anchor}`,
            data: {
              hProperties: {
                className: ["obsidian-wikilink"],
                "data-wikilink-url": target.url,
              },
            },
            children: [{ type: "text", value: display }],
          });
        } else {
          nodes.push({
            type: "html",
            value: `<span class="obsidian-wikilink-unresolved" title="笔记尚未创建或未发布">${escapeHtml(display)}</span>`,
          });
        }
      }
    } else if (match[3] !== undefined) {
      // ==Highlight==
      nodes.push({
        type: "html",
        value: `<mark class="obsidian-highlight">${escapeHtml(match[3])}</mark>`,
      });
    }

    lastIndex = idx + match[0].length;
  }

  if (lastIndex < text.length) {
    nodes.push({ type: "text", value: text.slice(lastIndex) });
  }

  return nodes;
}

function transformNodeChildren(
  node: MdastNode,
  currentFilePath?: string
): void {
  if (!Array.isArray(node.children) || SKIP_NODE_TYPES.has(node.type)) return;

  const nextChildren: MdastNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string") {
      const noComment = stripObsidianComments(child.value);
      if (!noComment) continue;
      const expanded = transformTextSegment(noComment, currentFilePath);
      nextChildren.push(...expanded);
      continue;
    }

    if (child.type === "image" && typeof child.url === "string") {
      const url = child.url.trim();
      const isRemoteOrRoot =
        /^(https?:|data:|\/)/i.test(url) || url.includes("assets/images/");
      if (!isRemoteOrRoot) {
        const media = resolveVaultMediaTarget(url, currentFilePath);
        if (media) {
          if (media.kind === "video") {
            const alt = child.alt?.trim() || "";
            const caption = alt ? `<figcaption>${escapeHtml(alt)}</figcaption>` : "";
            nextChildren.push({
              type: "html",
              value: `<figure class="obsidian-embed obsidian-video"><video src="${escapeHtml(media.url)}" autoplay loop muted playsinline controls preload="metadata"></video>${caption}</figure>`,
            });
            continue;
          }
          child.url = media.url;
        }
      } else if (isVideoExt(url.split("?")[0]?.match(/\.[^.]+$/)?.[0] ?? "")) {
        const alt = child.alt?.trim() || "";
        const caption = alt ? `<figcaption>${escapeHtml(alt)}</figcaption>` : "";
        nextChildren.push({
          type: "html",
          value: `<figure class="obsidian-embed obsidian-video"><video src="${escapeHtml(url)}" autoplay loop muted playsinline controls preload="metadata"></video>${caption}</figure>`,
        });
        continue;
      }
    }

    transformNodeChildren(child, currentFilePath);
    nextChildren.push(child);
  }

  node.children = nextChildren;
}

export function remarkObsidian() {
  return (tree: MdastNode, file: VFileLike) => {
    const filePath = file?.history?.[0] ?? file?.path;
    // Also strip multi-line %% comment %% blocks spanning across paragraph nodes
    if (Array.isArray(tree.children)) {
      let inCommentBlock = false;
      const filteredRootChildren: MdastNode[] = [];
      for (const child of tree.children) {
        if (
          child.type === "paragraph" &&
          Array.isArray(child.children) &&
          child.children.length === 1 &&
          child.children[0].type === "text" &&
          typeof child.children[0].value === "string"
        ) {
          const val = child.children[0].value.trim();
          if (val.startsWith("%%") && val.endsWith("%%") && val.length >= 4) {
            continue;
          }
          if (val === "%%" || (val.startsWith("%%") && !val.slice(2).includes("%%"))) {
            inCommentBlock = !inCommentBlock;
            continue;
          }
          if (inCommentBlock && val.endsWith("%%")) {
            inCommentBlock = false;
            continue;
          }
        }
        if (inCommentBlock) continue;
        filteredRootChildren.push(child);
      }
      tree.children = filteredRootChildren;
    }

    transformNodeChildren(tree, filePath);
  };
}
