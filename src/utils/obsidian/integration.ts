import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AstroIntegration } from "astro";
import { getVaultIndex, setVaultBasePath } from "./vaultIndex";

const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4v": "video/mp4",
};

function serveMediaWithRange(
  absPath: string,
  req: IncomingMessage,
  res: ServerResponse
) {
  const stat = fs.statSync(absPath);
  const ext = path.extname(absPath).toLowerCase();
  const contentType = CONTENT_TYPE_BY_EXT[ext] ?? "application/octet-stream";
  const rangeHeader = req.headers.range;

  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
      if (start <= end && start < stat.size) {
        res.statusCode = 206;
        res.setHeader("Content-Type", contentType);
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
        res.setHeader("Content-Length", String(end - start + 1));
        fs.createReadStream(absPath, { start, end }).pipe(res);
        return;
      }
    }
  }

  res.statusCode = 200;
  res.setHeader("Content-Type", contentType);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Length", String(stat.size));
  fs.createReadStream(absPath).pipe(res);
}

/**
 * Serves vault attachments/media from `src/content/` under `<base>/vault-media/` in dev,
 * and copies them into `dist/vault-media/` during `astro build` so Obsidian `![[media]]`
 * embeds (images, GIFs, MP4 videos) work seamlessly without touching `src/assets/`.
 */
export function obsidianVaultIntegration(): AstroIntegration {
  let contentRoot = "";
  let basePrefix = "";

  return {
    name: "nullsky-obsidian-vault",
    hooks: {
      "astro:config:setup"({ config }) {
        contentRoot = path.resolve(process.cwd(), "src/content");
        const cleanBase = `/${config.base.replace(/^\/+|\/+$/g, "")}`;
        basePrefix = cleanBase === "/" ? "" : cleanBase;
        setVaultBasePath(config.base);
      },

      "astro:server:setup"({ server }) {
        const prefixes = basePrefix
          ? [`${basePrefix}/vault-media/`, "/vault-media/"]
          : ["/vault-media/"];
        server.middlewares.use((req, res, next) => {
          const urlPath = (req.url ?? "").split("?")[0] ?? "";
          const matchedPrefix = prefixes.find(p => urlPath.startsWith(p));
          if (!matchedPrefix) {
            next();
            return;
          }
          let relPath = urlPath.slice(matchedPrefix.length);
          try {
            relPath = decodeURIComponent(relPath);
          } catch {
            res.statusCode = 400;
            res.end("Bad request");
            return;
          }

          const absPath = path.resolve(contentRoot, relPath);
          if (
            !absPath.startsWith(contentRoot + path.sep) ||
            relPath.split("/").some(seg => seg.startsWith(".")) ||
            !fs.existsSync(absPath) ||
            !fs.statSync(absPath).isFile()
          ) {
            res.statusCode = 404;
            res.end("Not found");
            return;
          }

          serveMediaWithRange(absPath, req, res);
        });
      },

      "astro:build:done"({ dir }) {
        const snapshot = getVaultIndex(true);
        const outRoot = path.join(fileURLToPath(dir), "vault-media");

        for (const media of snapshot.mediaFiles) {
          if (!media.absPath.startsWith(contentRoot + path.sep)) continue;
          const destPath = path.join(outRoot, media.relFromContent);
          fs.mkdirSync(path.dirname(destPath), { recursive: true });
          fs.copyFileSync(media.absPath, destPath);
        }
      },
    },
  };
}
