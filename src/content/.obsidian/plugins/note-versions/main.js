"use strict";

const {
  Plugin,
  PluginSettingTab,
  Setting,
  Notice,
  Modal,
  TFile,
  TFolder,
  normalizePath,
} = require("obsidian");

const DEFAULT_SETTINGS = {
  versionFolderName: "版本存档",
  archiveRoot: "归档",
  insertBacklink: false,
  archivedNotes: {},
};

function isMarkdown(file) {
  return file instanceof TFile && file.extension.toLowerCase() === "md";
}

function isInsideLocalFolder(file, folder) {
  const pathParts = normalizePath(file.path).split("/").slice(0, -1);
  const folderParts = normalizePath(folder).split("/").filter(Boolean);
  if (folderParts.length === 0) return false;
  return pathParts.some((_, index) =>
    pathParts.slice(index, index + folderParts.length).join("/") === folderParts.join("/")
  );
}

function cleanFolderName(value, fallback) {
  const cleaned = String(value || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  return cleaned || fallback;
}

function isInsideRootFolder(file, folder) {
  const normalizedFile = normalizePath(file.path);
  const normalizedFolder = normalizePath(folder).replace(/\/$/, "");
  return normalizedFile === normalizedFolder || normalizedFile.startsWith(`${normalizedFolder}/`);
}

function migrateSettings(raw) {
  const saved = raw && typeof raw === "object" ? raw : {};
  const migrated = { ...DEFAULT_SETTINGS, ...saved };

  // Version 1 used full paths. The new structure is fixed: versions stay
  // beside the source collection and archived notes retain their path under
  // one root directory.
  if (!saved.versionFolderName || saved.versionsFolder === "Archive/Versions") {
    migrated.versionFolderName = DEFAULT_SETTINGS.versionFolderName;
  }
  if (!saved.archiveRoot || saved.archiveFolder === "Archive/Notes") {
    migrated.archiveRoot = DEFAULT_SETTINGS.archiveRoot;
  }
  migrated.versionFolderName = cleanFolderName(migrated.versionFolderName, DEFAULT_SETTINGS.versionFolderName);
  migrated.archiveRoot = cleanFolderName(migrated.archiveRoot, DEFAULT_SETTINGS.archiveRoot);
  migrated.archivedNotes = migrated.archivedNotes || {};
  delete migrated.versionsFolder;
  delete migrated.archiveFolder;
  delete migrated.versionPlacement;
  delete migrated.versionRoot;
  delete migrated.archivePlacement;
  delete migrated.archiveFolderName;
  return migrated;
}

function appendNewline(content) {
  if (!content) return "\n\n";
  return content.endsWith("\n\n") ? "" : content.endsWith("\n") ? "\n" : "\n\n";
}

class TextPromptModal extends Modal {
  constructor(app, title, description, placeholder, onSubmit) {
    super(app);
    this.title = title;
    this.description = description;
    this.placeholder = placeholder;
    this.onSubmit = onSubmit;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: this.title });
    if (this.description) contentEl.createEl("p", { text: this.description });

    const input = contentEl.createEl("input", {
      type: "text",
      placeholder: this.placeholder,
    });
    input.style.width = "100%";
    input.style.boxSizing = "border-box";
    input.addEventListener("keydown", event => {
      if (event.key === "Enter") {
        event.preventDefault();
        this.submit(input.value);
      }
    });

    const buttons = contentEl.createDiv({ cls: "modal-button-container" });
    const cancel = buttons.createEl("button", { text: "取消" });
    cancel.addEventListener("click", () => this.close());
    const save = buttons.createEl("button", { text: "保存版本", cls: "mod-cta" });
    save.addEventListener("click", () => this.submit(input.value));
    window.setTimeout(() => input.focus(), 0);
  }

  submit(value) {
    this.close();
    void this.onSubmit(value.trim());
  }

  onClose() {
    this.contentEl.empty();
  }
}

class ConfirmArchiveModal extends Modal {
  constructor(app, file, destination, onConfirm) {
    super(app);
    this.file = file;
    this.destination = destination;
    this.onConfirm = onConfirm;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: "归档笔记" });
    contentEl.createEl("p", { text: `将「${this.file.basename}」移动到：` });
    contentEl.createEl("p", { text: this.destination });
    contentEl.createEl("p", { text: "可以从归档位置恢复到原路径。" });

    const buttons = contentEl.createDiv({ cls: "modal-button-container" });
    const cancel = buttons.createEl("button", { text: "取消" });
    cancel.addEventListener("click", () => this.close());
    const confirm = buttons.createEl("button", { text: "归档笔记", cls: "mod-warning" });
    confirm.addEventListener("click", () => {
      this.close();
      void this.onConfirm();
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

class NoteVersionsSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("h2", { text: "笔记版本与归档" });

    containerEl.createEl("h3", { text: "版本保存" });
    new Setting(containerEl)
      .setName("版本存档文件夹名")
      .setDesc("在原笔记所在的内容区创建，例如 observations/版本存档/笔记 v1.md。")
      .addText(text => text
        .setValue(this.plugin.settings.versionFolderName)
        .onChange(async value => {
          this.plugin.settings.versionFolderName = cleanFolderName(value, DEFAULT_SETTINGS.versionFolderName);
          await this.plugin.saveSettings();
        }));

    containerEl.createEl("h3", { text: "笔记归档" });
    new Setting(containerEl)
      .setName("归档根目录")
      .setDesc("相对于 Vault 根目录，并保留原笔记路径，例如归档/posts/文章.md。")
      .addText(text => text
        .setValue(this.plugin.settings.archiveRoot)
        .onChange(async value => {
          this.plugin.settings.archiveRoot = cleanFolderName(value, DEFAULT_SETTINGS.archiveRoot);
          await this.plugin.saveSettings();
        }));

    containerEl.createEl("h3", { text: "其他" });
    new Setting(containerEl)
      .setName("保存版本后插入回看链接")
      .setDesc("在原笔记末尾添加指向快照的链接。")
      .addToggle(toggle => toggle
        .setValue(this.plugin.settings.insertBacklink)
        .onChange(async value => {
          this.plugin.settings.insertBacklink = value;
          await this.plugin.saveSettings();
        }));
  }
}

module.exports = class NoteVersions extends Plugin {
  async onload() {
    this.settings = migrateSettings(await this.loadData());
    await this.saveSettings();

    this.addSettingTab(new NoteVersionsSettingTab(this.app, this));

    this.addCommand({
      id: "save-note-version",
      name: "保存笔记版本",
      icon: "archive",
      editorCheckCallback: (checking, editor, context) => {
        if (!this.canSaveVersion(context.file)) return false;
        if (!checking) this.promptSaveVersion(context.file, editor);
        return true;
      },
    });

    this.addCommand({
      id: "archive-note",
      name: "归档当前笔记",
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        if (!this.canArchive(file)) return false;
        if (!checking) this.confirmArchive(file);
        return true;
      },
    });

    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (!isMarkdown(file)) return;
      if (this.canSaveVersion(file)) {
        menu.addItem(item => item
          .setTitle("保存笔记版本")
          .setIcon("archive")
          .onClick(() => this.promptSaveVersion(file)));
      }
      if (this.settings.archivedNotes[file.path]) {
        menu.addItem(item => item
          .setTitle("恢复归档笔记")
          .setIcon("undo")
          .onClick(() => void this.restore(file)));
      } else if (this.canArchive(file)) {
        menu.addItem(item => item
          .setTitle("归档笔记")
          .setIcon("archive-restore")
          .onClick(() => this.confirmArchive(file)));
      }
    }));

    this.registerEvent(this.app.workspace.on("editor-menu", (menu, editor, view) => {
      const file = view?.file;
      if (!this.canSaveVersion(file)) return;
      menu.addItem(item => item
        .setTitle("保存笔记版本")
        .setIcon("archive")
        .onClick(() => this.promptSaveVersion(file, editor)));
    }));
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  isVersionFile(file) {
    return isMarkdown(file) && isInsideLocalFolder(file, this.settings.versionFolderName);
  }

  canSaveVersion(file) {
    return isMarkdown(file) && !this.isVersionFile(file) &&
      !isInsideRootFolder(file, this.settings.archiveRoot) && !this.settings.archivedNotes[file.path];
  }

  canArchive(file) {
    if (!isMarkdown(file) || this.settings.archivedNotes[file.path] || this.isVersionFile(file)) return false;
    return !isInsideRootFolder(file, this.settings.archiveRoot);
  }

  promptSaveVersion(file, editor) {
    const active = this.app.workspace.activeEditor;
    const sourceEditor = editor || (active?.file?.path === file.path ? active.editor : null);
    const capturedContent = sourceEditor && active?.file?.path === file.path
      ? sourceEditor.getValue()
      : null;
    new TextPromptModal(
      this.app,
      "保存笔记版本",
      `将保存「${file.basename}」的当前内容。备注可留空。`,
      "版本说明（可选）",
      note => this.saveVersion(file, capturedContent, note)
    ).open();
  }

  async ensureFolder(folderPath) {
    const normalized = normalizePath(folderPath).replace(/\/$/, "");
    let current = "";
    for (const part of normalized.split("/").filter(Boolean)) {
      current = current ? `${current}/${part}` : part;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (existing) {
        if (!(existing instanceof TFolder)) throw new Error(`存档路径中有同名文件：${current}`);
      } else {
        await this.app.vault.createFolder(current);
      }
    }
    return normalized;
  }

  getVersionFolder(file) {
    const parent = file.parent?.path;
    return parent
      ? `${parent}/${this.settings.versionFolderName}`
      : this.settings.versionFolderName;
  }

  async getNextVersion(file) {
    const relativeFolder = this.getVersionFolder(file);
    await this.ensureFolder(relativeFolder);
    let max = 0;
    const prefix = `${file.basename} v`;
    const candidates = [this.app.vault.getAbstractFileByPath(relativeFolder)];

    for (const candidate of candidates) {
      if (!(candidate instanceof TFolder)) continue;
      for (const child of candidate.children) {
        if (!(child instanceof TFile) || !child.name.startsWith(prefix)) continue;
        const match = /^(\d+)(?: - .*)?\.md$/i.exec(child.name.slice(prefix.length));
        if (match) max = Math.max(max, Number(match[1]));
      }
    }
    return { folder: relativeFolder, version: max + 1 };
  }

  async saveVersion(file, capturedContent, note) {
    if (!this.canSaveVersion(file)) {
      new Notice("这篇笔记不能保存版本。");
      return;
    }

    try {
      const content = capturedContent ?? await this.app.vault.read(file);
      const { folder, version } = await this.getNextVersion(file);
      const suffix = note ? ` - ${note.replace(/[\\/:*?"<>|]/g, "-")}` : "";
      const destination = normalizePath(`${folder}/${file.basename} v${version}${suffix}.md`);
      const snapshot = await this.app.vault.create(destination, content);

      if (this.settings.insertBacklink) {
        const link = this.app.fileManager.generateMarkdownLink(snapshot, file.path, undefined, `查看 v${version}`);
        const appendLink = value => `${value}${appendNewline(value)}${link}\n`;
        const current = this.app.workspace.activeEditor;
        if (current?.file?.path === file.path && current.editor) {
          const value = current.editor.getValue();
          current.editor.replaceRange(`${appendNewline(value)}${link}\n`, {
            line: current.editor.lastLine(),
            ch: current.editor.getLine(current.editor.lastLine()).length,
          });
        } else {
          await this.app.vault.process(file, appendLink);
        }
      }

      new Notice(`已保存 v${version}：${snapshot.path}`);
    } catch (error) {
      console.error("Note Versions: save version failed", error);
      new Notice(`保存版本失败：${error.message}`);
    }
  }

  getArchivePath(file) {
    return normalizePath(`${this.settings.archiveRoot}/${file.path}`);
  }

  confirmArchive(file) {
    if (!this.canArchive(file)) return;
    const destination = this.getArchivePath(file);
    new ConfirmArchiveModal(this.app, file, destination, () => this.archive(file, destination)).open();
  }

  async archive(file, destination) {
    if (!this.canArchive(file)) return;
    const originalPath = file.path;
    try {
      if (this.app.vault.getAbstractFileByPath(destination)) {
        throw new Error(`目标已存在：${destination}`);
      }
      await this.ensureFolder(destination.split("/").slice(0, -1).join("/"));
      await this.app.fileManager.renameFile(file, destination);
      this.settings.archivedNotes[destination] = originalPath;
      await this.saveSettings();
      new Notice(`已归档：${destination}`);
    } catch (error) {
      console.error("Note Versions: archive failed", error);
      new Notice(`归档失败：${error.message}`);
    }
  }

  async restore(file) {
    const archivedPath = file.path;
    const originalPath = this.settings.archivedNotes[archivedPath];
    if (!originalPath) {
      new Notice("找不到这篇笔记的原始位置记录。");
      return;
    }
    try {
      if (this.app.vault.getAbstractFileByPath(originalPath)) {
        throw new Error(`原路径已有文件：${originalPath}`);
      }
      await this.ensureFolder(originalPath.split("/").slice(0, -1).join("/"));
      await this.app.fileManager.renameFile(file, originalPath);
      delete this.settings.archivedNotes[archivedPath];
      await this.saveSettings();
      new Notice(`已恢复：${originalPath}`);
    } catch (error) {
      console.error("Note Versions: restore failed", error);
      new Notice(`恢复失败：${error.message}`);
    }
  }
};
