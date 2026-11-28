import type { IncomingMessage, ServerResponse } from "node:http";
import type { AstroIntegration } from "astro";
import {
  createStudioFolder,
  createStudioPost,
  deleteStudioEntry,
  deleteStudioPost,
  duplicateStudioEntry,
  getGitStatus,
  getVditorDistDir,
  listPostImages,
  listStudioTree,
  moveStudioEntry,
  publishToGitHub,
  removePostImageFiles,
  renameStudioEntry,
  revealInExplorer,
  saveStudioPost,
  saveUploadedImage,
  stripPostImagesAndSave,
  tryServeStaticFile,
} from "./server";
import type { StudioFrontmatter } from "./types";

interface StudioViteServer {
  moduleGraph?: {
    idToModuleMap: Map<string, { id: string | null; file: string | null }>;
    invalidateModule: (mod: never) => void;
  };
}

async function syncAstroAndInvalidate(
  server: StudioViteServer,
  refreshContent?: (options: Record<string, unknown>) => Promise<void>,
  hint?: string
): Promise<void> {
  if (refreshContent) {
    await refreshContent({});
  }
  const mods = server.moduleGraph?.idToModuleMap;
  if (!mods) return;
  for (const mod of mods.values()) {
    const id = mod.id || "";
    const file = mod.file || "";
    if (
      id.includes("content-assets") ||
      id.includes("content-modules") ||
      id.includes("astro:content") ||
      (hint && (id.includes(hint) || file.includes(hint)))
    ) {
      server.moduleGraph?.invalidateModule(mod as never);
    }
  }
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  if (!raw) return {} as T;
  return JSON.parse(raw) as T;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  data: unknown
): void {
  const payload = JSON.stringify(data);
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(payload);
}

/**
 * Local-only writing studio integration.
 * Completely inactive during `astro build` / `astro preview` / `astro sync`.
 */
export function localStudio(): AstroIntegration {
  let isDevCommand = false;
  let rootDir = process.cwd();
  let basePath = "";

  return {
    name: "nullsky-local-studio",
    hooks: {
      "astro:config:setup": ({ command, config, injectRoute }) => {
        if (command !== "dev") return;
        isDevCommand = true;
        rootDir = decodeURIComponent(new URL(config.root).pathname).replace(
          /^\/([A-Za-z]:)/,
          "$1"
        );
        basePath = config.base.replace(/\/+$/, "");

        injectRoute({
          pattern: "/studio",
          entrypoint: "./src/studio/StudioPage.astro",
        });
      },

      "astro:server:setup": ({ server, refreshContent }) => {
        if (!isDevCommand) return;

        const vditorDistDir = getVditorDistDir();
        const assetsImagesDir = `${rootDir}/src/assets/images`;
        const vditorDistPrefix = "/__studio/vditor/dist/";
        const apiPrefix = "/__studio/api";

        server.middlewares.use(async (req, res, next) => {
          const url = req.url || "";
          const rawPathname = url.split("?")[0];
          const pathname =
            basePath && rawPathname.startsWith(basePath)
              ? rawPathname.slice(basePath.length) || "/"
              : rawPathname;

          // 1. Serve Vditor dist assets locally (offline-safe, zero CDN dependency)
          if (pathname.startsWith(vditorDistPrefix)) {
            const rel = pathname.slice(vditorDistPrefix.length);
            const file = await tryServeStaticFile(vditorDistDir, rel);
            if (file) {
              res.statusCode = 200;
              res.setHeader("Content-Type", file.contentType);
              res.end(file.content);
              return;
            }
          }

          // 2. Serve src/assets/images/ and public/media/ for Vditor previews
          if (pathname.startsWith("/assets/images/")) {
            const rel = pathname.slice("/assets/images/".length);
            const file = await tryServeStaticFile(assetsImagesDir, rel);
            if (file) {
              res.statusCode = 200;
              res.setHeader("Content-Type", file.contentType);
              res.end(file.content);
              return;
            }
          }

          if (pathname.startsWith("/media/")) {
            const rel = pathname.slice("/media/".length);
            const file = await tryServeStaticFile(
              `${rootDir}/public/media`,
              rel
            );
            if (file) {
              res.statusCode = 200;
              res.setHeader("Content-Type", file.contentType);
              res.end(file.content);
              return;
            }
          }

          // 3. Studio JSON API endpoints
          if (!pathname.startsWith(apiPrefix)) {
            next();
            return;
          }

          const route = pathname.slice(apiPrefix.length);
          try {
            if (req.method === "GET" && route === "/posts") {
              const tree = await listStudioTree(rootDir);
              sendJson(res, 200, tree);
              return;
            }

            if (req.method === "POST" && route === "/posts/save") {
              const body = await readJsonBody<{
                filePath: string;
                frontmatter: Partial<StudioFrontmatter>;
                body: string;
              }>(req);
              const post = await saveStudioPost(rootDir, body);
              await syncAstroAndInvalidate(server, refreshContent, post.relPath);
              sendJson(res, 200, { post });
              return;
            }

            if (req.method === "POST" && route === "/posts/images") {
              const body = await readJsonBody<{
                postFilePath: string;
                body?: string;
              }>(req);
              const result = await listPostImages(rootDir, {
                ...body,
                basePath,
              });
              sendJson(res, 200, result);
              return;
            }

            if (req.method === "POST" && route === "/posts/images/delete") {
              const body = await readJsonBody<{
                postFilePath: string;
                relativePaths: string[];
                frontmatter?: Partial<StudioFrontmatter>;
                body?: string;
              }>(req);
              const post = await stripPostImagesAndSave(rootDir, body);
              await syncAstroAndInvalidate(server, refreshContent, post.relPath);
              await removePostImageFiles(rootDir, {
                postFilePath: body.postFilePath,
                relativePaths: body.relativePaths,
              });
              sendJson(res, 200, { post });
              return;
            }

            if (req.method === "POST" && route === "/posts/images/clean-broken") {
              const body = await readJsonBody<{
                postFilePath: string;
                relativePaths: string[];
                frontmatter?: Partial<StudioFrontmatter>;
                body?: string;
              }>(req);
              const post = await stripPostImagesAndSave(rootDir, body);
              await syncAstroAndInvalidate(server, refreshContent, post.relPath);
              sendJson(res, 200, { post });
              return;
            }

            if (req.method === "POST" && route === "/posts/create") {
              const body = await readJsonBody<{
                folder?: string;
                name?: string;
                ext?: "md" | "mdx";
              }>(req);
              const post = await createStudioPost(rootDir, body);
              if (refreshContent) {
                await refreshContent({});
              }
              sendJson(res, 200, { post });
              return;
            }

            if (req.method === "POST" && route === "/posts/delete") {
              const body = await readJsonBody<{ filePath: string }>(req);
              await deleteStudioPost(rootDir, body.filePath);
              if (refreshContent) {
                await refreshContent({});
              }
              sendJson(res, 200, { ok: true });
              return;
            }

            if (req.method === "POST" && route === "/folders/create") {
              const body = await readJsonBody<{
                parentFolder?: string;
                name?: string;
              }>(req);
              const result = await createStudioFolder(rootDir, body);
              sendJson(res, 200, result);
              return;
            }

            if (req.method === "POST" && route === "/fs/rename") {
              const body = await readJsonBody<{
                type: "file" | "folder";
                path: string;
                newName: string;
              }>(req);
              const result = await renameStudioEntry(rootDir, body);
              if (refreshContent) {
                await refreshContent({});
              }
              sendJson(res, 200, result);
              return;
            }

            if (req.method === "POST" && route === "/fs/move") {
              const body = await readJsonBody<{
                type: "file" | "folder";
                path: string;
                targetFolder: string;
              }>(req);
              const result = await moveStudioEntry(rootDir, body);
              if (refreshContent) {
                await refreshContent({});
              }
              sendJson(res, 200, result);
              return;
            }

            if (req.method === "POST" && route === "/fs/duplicate") {
              const body = await readJsonBody<{
                type: "file" | "folder";
                path: string;
              }>(req);
              const result = await duplicateStudioEntry(rootDir, body);
              if (refreshContent) {
                await refreshContent({});
              }
              sendJson(res, 200, result);
              return;
            }

            if (req.method === "POST" && route === "/fs/delete") {
              const body = await readJsonBody<{
                type: "file" | "folder";
                path: string;
              }>(req);
              await deleteStudioEntry(rootDir, body);
              if (refreshContent) {
                await refreshContent({});
              }
              sendJson(res, 200, { ok: true });
              return;
            }

            if (req.method === "POST" && route === "/fs/reveal") {
              const body = await readJsonBody<{
                type: "file" | "folder" | "root";
                path?: string;
              }>(req);
              await revealInExplorer(rootDir, body);
              sendJson(res, 200, { ok: true });
              return;
            }

            if (req.method === "POST" && route === "/upload") {
              const body = await readJsonBody<{
                postFilePath: string;
                filename: string;
                dataBase64: string;
              }>(req);
              const result = await saveUploadedImage(rootDir, {
                ...body,
                basePath,
              });
              sendJson(res, 200, result);
              return;
            }

            if (req.method === "GET" && route === "/git/status") {
              const status = await getGitStatus(rootDir);
              sendJson(res, 200, status);
              return;
            }

            if (req.method === "POST" && route === "/git/publish") {
              const body = await readJsonBody<{
                message?: string;
                runCheck?: boolean;
              }>(req);
              const result = await publishToGitHub(rootDir, body);
              sendJson(res, 200, result);
              return;
            }

            sendJson(res, 404, { error: "未知接口" });
          } catch (err) {
            const message =
              err instanceof Error ? err.message : "操作失败，请检查输入";
            sendJson(res, 400, { error: message });
          }
        });
      },
    },
  };
}
