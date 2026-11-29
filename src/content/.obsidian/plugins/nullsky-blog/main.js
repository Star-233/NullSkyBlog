"use strict";

const {
  Plugin,
  PluginSettingTab,
  Setting,
  Notice,
  Modal,
  TFile,
} = require("obsidian");
const path = require("path");
const http = require("http");
const https = require("https");
const { execFile, spawn } = require("child_process");

const DEFAULT_SETTINGS = {
  devServerUrl: "http://localhost:4321/NullSkyBlog",
  repoRootOverride: "",
  autoStartDevServer: true,
  defaultPushScope: "content",
  pullBeforePush: true,
};

const STAGE_ORDER = ["seedling", "budding", "evergreen"];
const STAGE_LABELS = {
  seedling: "🌱 种子",
  budding: "🌿 培育中",
  evergreen: "🌲 常青",
};

function formatShanghaiNow(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const get = type => parts.find(p => p.type === type)?.value || "00";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")}T${hour}:${get("minute")}:${get("second")}+08:00`;
}

function githubSlugCompat(segment) {
  return String(segment || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]+/gu, "")
    .replace(/ /g, "-");
}

function slugifyFolderCompat(segment) {
  const words = String(segment || "").match(/\p{L}+|\p{N}+/gu);
  if (!words) return "";
  return words.map(w => w.toLowerCase()).join("-");
}

function resolveEntryInfo(filePath, frontmatterSlug) {
  const normalized = String(filePath || "").replace(/\\/g, "/");
  let collection = null;
  let rel = "";

  if (normalized.startsWith("posts/")) {
    collection = "posts";
    rel = normalized.slice("posts/".length);
  } else if (normalized.startsWith("notes/")) {
    collection = "notes";
    rel = normalized.slice("notes/".length);
  } else {
    return null;
  }

  const noExt = rel.replace(/\.(md|mdx)$/i, "");
  const segments = noExt.split("/").filter(Boolean);
  const folderSegments = segments
    .slice(0, -1)
    .filter(seg => !seg.startsWith("_"))
    .map(seg => slugifyFolderCompat(seg) || seg);
  const fileSegmentRaw = segments[segments.length - 1] || "";
  const fileSlug =
    (typeof frontmatterSlug === "string" && frontmatterSlug.trim()) ||
    githubSlugCompat(fileSegmentRaw) ||
    fileSegmentRaw;
  const encodedSegments = [...folderSegments, fileSlug].map(seg =>
    encodeURIComponent(seg)
  );
  return {
    collection,
    routePath: `${collection}/${encodedSegments.join("/")}`,
  };
}

function pingUrl(targetUrl, timeoutMs = 1200) {
  return new Promise(resolve => {
    try {
      const parsed = new URL(targetUrl);
      const client = parsed.protocol === "https:" ? https : http;
      const req = client.request(
        parsed,
        { method: "HEAD", timeout: timeoutMs },
        res => {
          res.resume();
          resolve(res.statusCode >= 200 && res.statusCode < 500);
        }
      );
      req.on("error", () => resolve(false));
      req.on("timeout", () => {
        req.destroy();
        resolve(false);
      });
      req.end();
    } catch {
      resolve(false);
    }
  });
}

function openExternalUrl(url) {
  if (process.platform === "win32") {
    execFile("cmd", ["/c", "start", "", url], { windowsHide: true });
  } else if (process.platform === "darwin") {
    execFile("open", [url]);
  } else {
    execFile("xdg-open", [url]);
  }
}

function runCommand(bin, args, cwd, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      {
        cwd,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error((stderr || stdout || err.message).trim()));
          return;
        }
        resolve({
          stdout: options.preserveLeading ? stdout.trimEnd() : stdout.trim(),
          stderr: stderr.trim(),
        });
      }
    );
  });
}

function parsePorcelainLinePath(line) {
  const withoutStatus = String(line || "").replace(/^\s*[MADRCU?!]{1,2}\s+/, "");
  const clean = withoutStatus.replace(/^"(.*)"$/, "$1");
  return clean.replace(/\\/g, "/");
}

function isContentStatusLine(line) {
  const filePath = parsePorcelainLinePath(line);
  return (
    filePath === "src/content" ||
    filePath.startsWith("src/content/") ||
    filePath.includes("-> src/content/") ||
    filePath.includes('-> "src/content/')
  );
}

class GitPublishModal extends Modal {
  constructor(app, plugin, gitState, initialMessage) {
    super(app);
    this.plugin = plugin;
    this.gitState = gitState;
    this.pushScope =
      gitState.contentLines.length > 0 || gitState.otherLines.length === 0
        ? plugin.settings.defaultPushScope || "content"
        : "all";
    this.pullBeforePush = Boolean(plugin.settings.pullBeforePush);
    this.message = initialMessage;
    this.isRunning = false;
  }

  getActiveLines() {
    return this.pushScope === "all" ? this.gitState.allLines : this.gitState.contentLines;
  }

  renderDynamicSection() {
    if (!this.statusMetaEl || !this.previewEl || !this.hintEl || !this.submitBtn) {
      return;
    }

    const { branch, upstream, ahead, behind, contentLines, otherLines } = this.gitState;
    const activeLines = this.getActiveLines();

    const syncParts = [`分支：${branch || "HEAD"}`];
    if (upstream) {
      syncParts.push(`远端：${upstream}`);
    } else {
      syncParts.push("未绑定上游分支（将自动 push -u）");
    }
    if (ahead > 0) syncParts.push(`本地待推提交：${ahead}`);
    if (behind > 0) syncParts.push(`远端新增提交：${behind}`);
    this.statusMetaEl.setText(syncParts.join(" · "));

    if (activeLines.length > 0) {
      this.previewEl.setText(activeLines.join("\n"));
    } else if (ahead > 0) {
      this.previewEl.setText(
        `当前范围无未提交文件，但本地有 ${ahead} 个未推送的 commit，可直接推送到远端。`
      );
    } else {
      this.previewEl.setText("当前所选范围内暂无未提交改动，且无待推送提交。");
    }

    if (this.pushScope === "content" && otherLines.length > 0) {
      this.hintEl.style.display = "block";
      this.hintEl.setText(
        `提示：除 src/content 外，仓库还有 ${otherLines.length} 项代码/配置改动未包含在本次提交中；如需同步博客代码到线上，可将范围切换为“整个博客仓库”。`
      );
    } else {
      this.hintEl.style.display = "none";
      this.hintEl.setText("");
    }

    if (this.commitInputEl) {
      const needsCommit = activeLines.length > 0;
      this.commitInputEl.inputEl.disabled = !needsCommit || this.isRunning;
      this.commitInputEl.inputEl.placeholder = needsCommit
        ? "输入提交说明..."
        : "仅推送已有提交，无需填写 Commit message";
    }

    const canPush = activeLines.length > 0 || ahead > 0;
    this.submitBtn.setDisabled(!canPush || this.isRunning);
    if (!this.isRunning) {
      if (activeLines.length > 0) {
        this.submitBtn.setButtonText("提交并推送");
      } else if (ahead > 0) {
        this.submitBtn.setButtonText(`推送 ${ahead} 个未推送提交`);
      } else {
        this.submitBtn.setButtonText("暂无待推送内容");
      }
    }
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h3", { text: "提交并推送到 NullSkyBlog" });

    this.statusMetaEl = contentEl.createEl("p");
    this.statusMetaEl.style.fontSize = "12px";
    this.statusMetaEl.style.color = "var(--text-muted)";
    this.statusMetaEl.style.marginTop = "4px";
    this.statusMetaEl.style.marginBottom = "8px";

    new Setting(contentEl)
      .setName("提交范围")
      .setDesc("平时写笔记/文章选仅内容目录；更新博客主题或配置时选整个仓库")
      .addDropdown(dd => {
        dd.addOption("content", `仅内容目录 src/content (${this.gitState.contentLines.length})`);
        dd.addOption("all", `整个博客仓库 (${this.gitState.allLines.length})`);
        dd.setValue(this.pushScope);
        dd.onChange(val => {
          this.pushScope = val;
          this.renderDynamicSection();
        });
      });

    this.previewEl = contentEl.createEl("pre");
    this.previewEl.style.maxHeight = "180px";
    this.previewEl.style.overflow = "auto";
    this.previewEl.style.padding = "8px";
    this.previewEl.style.borderRadius = "6px";
    this.previewEl.style.background = "var(--background-secondary)";
    this.previewEl.style.fontSize = "12px";
    this.previewEl.style.userSelect = "text";

    this.hintEl = contentEl.createEl("p");
    this.hintEl.style.fontSize = "12px";
    this.hintEl.style.color = "var(--text-warning, #d97706)";
    this.hintEl.style.marginTop = "6px";
    this.hintEl.style.marginBottom = "8px";

    this.commitInputEl = null;
    new Setting(contentEl).setName("提交说明 (Commit message)").addText(text => {
      this.commitInputEl = text;
      text.setValue(this.message).onChange(val => {
        this.message = val;
      });
      text.inputEl.style.width = "100%";
    });

    new Setting(contentEl)
      .setName("推送前同步远端更新")
      .setDesc("执行 git pull --rebase --autostash，避免远端领先导致 push 被拒")
      .addToggle(toggle =>
        toggle.setValue(this.pullBeforePush).onChange(val => {
          this.pullBeforePush = val;
        })
      );

    this.errorEl = contentEl.createEl("pre");
    this.errorEl.style.display = "none";
    this.errorEl.style.maxHeight = "140px";
    this.errorEl.style.overflow = "auto";
    this.errorEl.style.padding = "8px";
    this.errorEl.style.borderRadius = "6px";
    this.errorEl.style.background = "rgba(220, 38, 38, 0.12)";
    this.errorEl.style.color = "var(--text-error, #ef4444)";
    this.errorEl.style.fontSize = "12px";
    this.errorEl.style.whiteSpace = "pre-wrap";
    this.errorEl.style.userSelect = "text";

    new Setting(contentEl)
      .addButton(btn =>
        btn.setButtonText("取消").onClick(() => {
          if (!this.isRunning) this.close();
        })
      )
      .addButton(btn => {
        this.submitBtn = btn;
        btn.setCta().onClick(async () => {
          if (this.isRunning) return;
          const msg = (this.message || "").trim() || "content: update vault";
          this.isRunning = true;
          this.errorEl.style.display = "none";
          this.errorEl.setText("");
          this.renderDynamicSection();
          btn.setButtonText("正在执行...");
          try {
            await this.plugin.commitAndPush({
              message: msg,
              scope: this.pushScope,
              pullBeforePush: this.pullBeforePush,
              onStep: stepText => btn.setButtonText(stepText),
            });
            await this.plugin.refreshGitBadge();
            this.close();
          } catch (err) {
            this.isRunning = false;
            this.errorEl.style.display = "block";
            this.errorEl.setText(`推送失败：\n${err.message}`);
            this.renderDynamicSection();
            new Notice(`推送失败：${err.message}`, 7000);
          }
        });
      });

    this.renderDynamicSection();
    setTimeout(() => {
      if (this.getActiveLines().length > 0) {
        this.commitInputEl?.inputEl?.focus();
      }
    }, 20);
  }

  onClose() {
    this.contentEl.empty();
  }
}

class NullSkyBlogSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "NullSkyBlog 适配设置" });

    new Setting(containerEl)
      .setName("本地预览地址")
      .setDesc("Astro dev 服务地址（含 base 路径，例如 http://localhost:4321/NullSkyBlog）")
      .addText(text =>
        text
          .setPlaceholder(DEFAULT_SETTINGS.devServerUrl)
          .setValue(this.plugin.settings.devServerUrl)
          .onChange(async val => {
            this.plugin.settings.devServerUrl = val.trim() || DEFAULT_SETTINGS.devServerUrl;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("预览时自动启动本地服务")
      .setDesc("若本地 pnpm dev 尚未启动，点击预览时自动在后台拉起并打开浏览器")
      .addToggle(toggle =>
        toggle
          .setValue(this.plugin.settings.autoStartDevServer)
          .onChange(async val => {
            this.plugin.settings.autoStartDevServer = val;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("默认 Git 提交范围")
      .setDesc("每次打开推送弹窗时默认选择的提交范围（可在弹窗中临时切换）")
      .addDropdown(dd =>
        dd
          .addOption("content", "仅内容目录 (src/content)")
          .addOption("all", "整个博客仓库")
          .setValue(this.plugin.settings.defaultPushScope || "content")
          .onChange(async val => {
            this.plugin.settings.defaultPushScope = val;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("默认推送前先同步远端 (pull --rebase)")
      .setDesc("推送前自动拉取远端新提交，减少冲突失败")
      .addToggle(toggle =>
        toggle
          .setValue(Boolean(this.plugin.settings.pullBeforePush))
          .onChange(async val => {
            this.plugin.settings.pullBeforePush = val;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("博客仓库根目录（可选覆盖）")
      .setDesc(
        `留空则自动根据当前 Vault 向上两级定位（当前：${this.plugin.getRepoRoot()}）`
      )
      .addText(text =>
        text
          .setPlaceholder("留空自动识别")
          .setValue(this.plugin.settings.repoRootOverride)
          .onChange(async val => {
            this.plugin.settings.repoRootOverride = val.trim();
            await this.plugin.saveSettings();
          })
      );
  }
}

module.exports = class NullSkyBlogPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.devChild = null;
    this.gitBadgeTimer = null;

    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.style.cursor = "pointer";
    this.statusBarEl.setAttribute("title", "点击在浏览器预览当前博客页面");
    this.statusBarEl.addEventListener("click", () => {
      this.previewActiveFile();
    });

    this.pushStatusBarEl = this.addStatusBarItem();
    this.pushStatusBarEl.style.cursor = "pointer";
    this.pushStatusBarEl.setAttribute("title", "点击打开 Git 提交并推送弹窗");
    this.pushStatusBarEl.addEventListener("click", () => {
      this.openGitPublishModal();
    });

    this.addRibbonIcon("globe", "在 NullSkyBlog 中预览当前笔记", () => {
      this.previewActiveFile();
    });

    this.addRibbonIcon("upload", "Git 提交并推送到博客仓库", () => {
      this.openGitPublishModal();
    });

    this.addCommand({
      id: "preview-in-blog",
      name: "在博客中预览当前笔记",
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        if (!(file instanceof TFile) || !resolveEntryInfo(file.path)) {
          return false;
        }
        if (!checking) this.previewActiveFile();
        return true;
      },
    });

    this.addCommand({
      id: "open-notes-garden",
      name: "在浏览器打开常青笔记总览 (/notes)",
      callback: () => {
        const base = this.settings.devServerUrl.replace(/\/+$/, "");
        this.openUrlEnsuringServer(`${base}/notes`);
      },
    });

    this.addCommand({
      id: "start-dev-server",
      name: "启动本地 Astro 预览服务 (pnpm dev)",
      callback: () => this.ensureDevServer(true),
    });

    this.addCommand({
      id: "cycle-evergreen-stage",
      name: "切换常青笔记成熟度 (🌱 种子 → 🌿 培育中 → 🌲 常青)",
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        if (!(file instanceof TFile) || !file.path.startsWith("notes/")) {
          return false;
        }
        if (!checking) this.cycleStage(file);
        return true;
      },
    });

    this.addCommand({
      id: "toggle-draft",
      name: "切换草稿 / 发布状态 (draft)",
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        if (!(file instanceof TFile) || !resolveEntryInfo(file.path)) {
          return false;
        }
        if (!checking) this.toggleDraft(file);
        return true;
      },
    });

    this.addCommand({
      id: "touch-mod-datetime",
      name: "更新修改时间 (modDatetime)",
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        if (!(file instanceof TFile) || !resolveEntryInfo(file.path)) {
          return false;
        }
        if (!checking) this.touchModDatetime(file);
        return true;
      },
    });

    this.addCommand({
      id: "git-publish",
      name: "Git 提交并推送到博客仓库",
      callback: () => this.openGitPublishModal(),
    });

    this.addSettingTab(new NullSkyBlogSettingTab(this.app, this));

    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () => this.refreshStatusBar())
    );
    this.registerEvent(
      this.app.metadataCache.on("changed", file => {
        const active = this.app.workspace.getActiveFile();
        if (active && file && active.path === file.path) {
          this.refreshStatusBar();
        }
      })
    );
    this.registerEvent(
      this.app.vault.on("modify", () => this.scheduleGitBadgeRefresh())
    );
    this.registerEvent(
      this.app.vault.on("create", () => this.scheduleGitBadgeRefresh())
    );
    this.registerEvent(
      this.app.vault.on("delete", () => this.scheduleGitBadgeRefresh())
    );
    this.registerEvent(
      this.app.vault.on("rename", () => this.scheduleGitBadgeRefresh())
    );

    this.refreshStatusBar();
    this.refreshGitBadge();
  }

  onunload() {
    if (this.gitBadgeTimer) {
      clearTimeout(this.gitBadgeTimer);
      this.gitBadgeTimer = null;
    }
    if (this.devChild && !this.devChild.killed) {
      this.devChild.kill();
      this.devChild = null;
    }
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  getRepoRoot() {
    if (this.settings.repoRootOverride) {
      return this.settings.repoRootOverride;
    }
    const basePath = this.app.vault.adapter?.basePath;
    if (basePath) {
      return path.resolve(basePath, "..", "..");
    }
    return process.cwd();
  }

  refreshStatusBar() {
    if (!this.statusBarEl) return;
    const file = this.app.workspace.getActiveFile();
    if (!(file instanceof TFile)) {
      this.statusBarEl.setText("");
      return;
    }
    const info = resolveEntryInfo(file.path);
    if (!info) {
      this.statusBarEl.setText("Vault");
      return;
    }

    const cache = this.app.metadataCache.getFileCache(file);
    const fm = cache?.frontmatter || {};
    const isDraft = Boolean(fm.draft) || fm.publish === false;
    const statusText = isDraft ? "草稿" : "公开";

    if (info.collection === "notes") {
      const stage = STAGE_ORDER.includes(fm.stage) ? fm.stage : "seedling";
      this.statusBarEl.setText(`${STAGE_LABELS[stage]} · ${statusText}`);
    } else {
      this.statusBarEl.setText(`📄 博客 · ${statusText}`);
    }
  }

  async ensureDevServer(notifyIfRunning = false) {
    const baseUrl = this.settings.devServerUrl.replace(/\/+$/, "");
    if (await pingUrl(`${baseUrl}/`)) {
      if (notifyIfRunning) {
        new Notice("本地预览服务已在运行中");
      }
      return true;
    }

    const repoRoot = this.getRepoRoot();
    new Notice("正在启动 pnpm dev 本地预览服务，请稍候...");

    const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
    const child = spawn(pnpmCmd, ["dev"], {
      cwd: repoRoot,
      shell: process.platform === "win32",
      windowsHide: true,
      stdio: "ignore",
      detached: true,
    });
    child.unref();
    this.devChild = child;

    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 1000));
      if (await pingUrl(`${baseUrl}/`, 900)) {
        new Notice("本地预览服务已就绪！");
        return true;
      }
    }

    new Notice("等待预览服务启动超时，请检查仓库中 pnpm dev 是否报错", 6000);
    return false;
  }

  async openUrlEnsuringServer(targetUrl) {
    const baseUrl = this.settings.devServerUrl.replace(/\/+$/, "");
    const running = await pingUrl(`${baseUrl}/`);
    if (!running) {
      if (!this.settings.autoStartDevServer) {
        new Notice("本地预览服务未启动，请先运行 pnpm dev 或开启自动启动", 5000);
        return;
      }
      const ok = await this.ensureDevServer(false);
      if (!ok) return;
    }
    openExternalUrl(targetUrl);
  }

  async previewActiveFile() {
    const file = this.app.workspace.getActiveFile();
    const baseUrl = this.settings.devServerUrl.replace(/\/+$/, "");
    if (!(file instanceof TFile)) {
      await this.openUrlEnsuringServer(`${baseUrl}/`);
      return;
    }
    const cache = this.app.metadataCache.getFileCache(file);
    const fm = cache?.frontmatter || {};
    const info = resolveEntryInfo(file.path, fm.slug);
    if (!info) {
      new Notice("当前文件不在 posts/ 或 notes/ 目录内，打开博客首页");
      await this.openUrlEnsuringServer(`${baseUrl}/`);
      return;
    }
    if (fm.draft === true || fm.publish === false) {
      new Notice("提示：该笔记目前为草稿状态，页面将返回 404，需先取消 draft", 4500);
    }
    await this.openUrlEnsuringServer(`${baseUrl}/${info.routePath}`);
  }

  async cycleStage(file) {
    let nextStage = "seedling";
    await this.app.fileManager.processFrontMatter(file, fm => {
      const current = STAGE_ORDER.includes(fm.stage) ? fm.stage : "seedling";
      nextStage = STAGE_ORDER[(STAGE_ORDER.indexOf(current) + 1) % STAGE_ORDER.length];
      fm.stage = nextStage;
      if (!fm.pubDatetime && !fm.created) {
        fm.pubDatetime = formatShanghaiNow();
      }
      fm.modDatetime = formatShanghaiNow();
    });
    this.refreshStatusBar();
    new Notice(`已切换阶段为：${STAGE_LABELS[nextStage]}`);
  }

  async toggleDraft(file) {
    let nextDraft = false;
    await this.app.fileManager.processFrontMatter(file, fm => {
      const wasDraft = Boolean(fm.draft) || fm.publish === false;
      nextDraft = !wasDraft;
      fm.draft = nextDraft;
      if ("publish" in fm) delete fm.publish;
      if (!fm.pubDatetime && !fm.created) {
        fm.pubDatetime = formatShanghaiNow();
      }
    });
    this.refreshStatusBar();
    new Notice(nextDraft ? "已设为草稿（不会发布到线上）" : "已设为公开可发布");
  }

  async touchModDatetime(file) {
    const now = formatShanghaiNow();
    await this.app.fileManager.processFrontMatter(file, fm => {
      if (!fm.pubDatetime && !fm.created) {
        fm.pubDatetime = now;
      }
      fm.modDatetime = now;
    });
    new Notice(`已更新 modDatetime：${now}`);
  }

  scheduleGitBadgeRefresh() {
    if (this.gitBadgeTimer) {
      clearTimeout(this.gitBadgeTimer);
    }
    this.gitBadgeTimer = setTimeout(() => {
      this.gitBadgeTimer = null;
      this.refreshGitBadge();
    }, 1500);
  }

  async inspectGitState() {
    const repoRoot = this.getRepoRoot();
    const { stdout: statusRaw } = await runCommand(
      "git",
      ["-c", "core.quotepath=false", "status", "--porcelain", "-uall"],
      repoRoot,
      { preserveLeading: true }
    );
    const allLines = statusRaw
      ? statusRaw.split(/\r?\n/).filter(Boolean)
      : [];
    const contentLines = allLines.filter(isContentStatusLine);
    const otherLines = allLines.filter(line => !isContentStatusLine(line));

    let branch = "main";
    try {
      const { stdout } = await runCommand(
        "git",
        ["rev-parse", "--abbrev-ref", "HEAD"],
        repoRoot
      );
      if (stdout) branch = stdout;
    } catch {
      // ignore
    }

    let remote = "origin";
    try {
      const { stdout } = await runCommand("git", ["remote"], repoRoot);
      const remotes = stdout.split(/\r?\n/).filter(Boolean);
      if (remotes.includes("origin")) {
        remote = "origin";
      } else if (remotes.length > 0) {
        remote = remotes[0];
      }
    } catch {
      // ignore
    }

    let upstream = "";
    try {
      const { stdout } = await runCommand(
        "git",
        ["rev-parse", "--abbrev-ref", "@{u}"],
        repoRoot
      );
      upstream = stdout;
    } catch {
      upstream = "";
    }

    let compareRef = upstream;
    if (!compareRef && branch && branch !== "HEAD") {
      try {
        await runCommand(
          "git",
          ["rev-parse", "--verify", "--quiet", `${remote}/${branch}`],
          repoRoot
        );
        compareRef = `${remote}/${branch}`;
      } catch {
        compareRef = "";
      }
    }

    let ahead = 0;
    let behind = 0;
    if (compareRef) {
      try {
        const { stdout } = await runCommand(
          "git",
          ["rev-list", "--left-right", "--count", `${compareRef}...HEAD`],
          repoRoot
        );
        const [behindStr, aheadStr] = stdout.split(/\s+/);
        behind = Number.parseInt(behindStr || "0", 10) || 0;
        ahead = Number.parseInt(aheadStr || "0", 10) || 0;
      } catch {
        ahead = 0;
        behind = 0;
      }
    }

    return {
      repoRoot,
      branch,
      remote,
      upstream,
      compareRef,
      ahead,
      behind,
      allLines,
      contentLines,
      otherLines,
    };
  }

  async refreshGitBadge() {
    if (!this.pushStatusBarEl) return;
    try {
      const state = await this.inspectGitState();
      const dirtyCount = state.allLines.length;
      const pendingCount = dirtyCount + state.ahead;
      if (pendingCount > 0) {
        this.pushStatusBarEl.setText(`⬆ 推送 (${pendingCount})`);
        this.pushStatusBarEl.setAttribute(
          "title",
          `点击提交并推送（内容改动 ${state.contentLines.length}，仓库其他改动 ${state.otherLines.length}，未推送提交 ${state.ahead}）`
        );
      } else {
        this.pushStatusBarEl.setText("⬆ 推送");
        this.pushStatusBarEl.setAttribute("title", "当前工作区干净，点击检查或推送到博客仓库");
      }
    } catch {
      this.pushStatusBarEl.setText("⬆ 推送");
    }
  }

  async openGitPublishModal() {
    try {
      const state = await this.inspectGitState();
      this.refreshGitBadge();
      if (state.allLines.length === 0 && state.ahead === 0 && state.behind === 0) {
        new Notice("当前仓库与远端已同步，没有需要提交或推送的内容");
        return;
      }
      const active = this.app.workspace.getActiveFile();
      const defaultMsg = active
        ? `content: update ${active.basename}`
        : `content: update vault notes`;
      new GitPublishModal(this.app, this, state, defaultMsg).open();
    } catch (err) {
      new Notice(`读取 Git 状态失败：${err.message}`, 6000);
    }
  }

  async commitAndPush({ message, scope = "content", pullBeforePush = true, onStep }) {
    const state = await this.inspectGitState();
    const { repoRoot, branch, remote, upstream, compareRef } = state;

    if (scope === "all") {
      onStep?.("正在暂存全部改动...");
      await runCommand("git", ["add", "-A"], repoRoot);
    } else {
      onStep?.("正在暂存内容改动...");
      await runCommand("git", ["add", "--", "src/content"], repoRoot);
    }

    const { stdout: staged } = await runCommand(
      "git",
      ["diff", "--cached", "--name-only"],
      repoRoot
    );
    if (staged) {
      onStep?.("正在提交...");
      await runCommand("git", ["commit", "-m", message], repoRoot);
    }

    if (pullBeforePush && compareRef) {
      onStep?.("正在同步远端更新...");
      if (upstream) {
        await runCommand("git", ["pull", "--rebase", "--autostash"], repoRoot);
      } else {
        await runCommand(
          "git",
          ["pull", "--rebase", "--autostash", remote, branch],
          repoRoot
        );
      }
    }

    onStep?.("正在推送到远端...");
    if (upstream) {
      await runCommand("git", ["push"], repoRoot);
    } else {
      await runCommand("git", ["push", "-u", remote, branch], repoRoot);
    }

    new Notice("已成功提交并推送到远程仓库！");
  }
};
