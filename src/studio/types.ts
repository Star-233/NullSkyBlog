export interface StudioFrontmatter {
  title: string;
  author: string;
  pubDatetime: string;
  modDatetime: string | null;
  featured: boolean;
  draft: boolean;
  tags: string[];
  description: string;
  ogImage: string;
  canonicalURL: string;
  hideEditPost: boolean;
  hideToc: boolean;
  timezone: string;
}

export interface StudioPost {
  /** Path relative to repo root, using forward slashes, e.g. src/content/posts/hello-world.md */
  filePath: string;
  /** Path relative to src/content/posts, e.g. hello-world.md or notes/my-post.md */
  relPath: string;
  /** Route slug matching getPostSlug logic, e.g. hello-world or notes/my-post */
  slug: string;
  frontmatter: StudioFrontmatter;
  body: string;
}

export interface StudioTreeData {
  posts: StudioPost[];
  /** Folder paths relative to src/content/posts, e.g. ["notes", "notes/2026"] */
  folders: string[];
  /** Absolute path to src/content/posts */
  postsRoot: string;
}

export interface StudioImageFile {
  kind: "image" | "video";
  filename: string;
  relativePath: string;
  previewPath: string;
  sizeBytes: number;
  referencedInBody: boolean;
}

export interface StudioPostImages {
  files: StudioImageFile[];
  brokenLinks: string[];
}

export interface StudioGitStatus {
  branch: string;
  changes: string[];
  clean: boolean;
}
