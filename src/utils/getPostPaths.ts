import { getRelativeLocaleUrl } from "astro:i18n";
import config from "@/config";
import { getEntrySlugPath, type VaultCollectionName } from "./vaultPaths";

export type { VaultCollectionName };

export function getEntrySlug(
  collection: VaultCollectionName,
  id: string,
  filePath: string | undefined
): string {
  return `/${getEntrySlugPath(collection, id, filePath)}`;
}

export function getEntryUrl(
  collection: VaultCollectionName,
  id: string,
  filePath: string | undefined,
  locale: string | undefined = config.site.lang
): string {
  const routePrefix = collection;
  return getRelativeLocaleUrl(
    locale,
    `${routePrefix}/${getEntrySlugPath(collection, id, filePath)}`
  );
}

/**
 * Returns the slug-only path for use as a route param in `getStaticPaths`.
 * No base prefix, no locale — Astro handles those at a higher level.
 * e.g. `/examples/my-post`
 */
export function getPostSlug(id: string, filePath: string | undefined): string {
  return getEntrySlug("posts", id, filePath);
}

/**
 * Returns a fully navigable URL for use in `<a href>` and RSS links.
 * Applies both locale routing and the configured Astro base via
 * `getRelativeLocaleUrl`.
 * e.g. `/posts/my-post` or `/en/posts/my-post`
 */
export function getPostUrl(
  id: string,
  filePath: string | undefined,
  locale: string | undefined = config.site.lang
): string {
  return getEntryUrl("posts", id, filePath, locale);
}

export function getNoteSlug(id: string, filePath: string | undefined): string {
  return getEntrySlug("notes", id, filePath);
}

export function getNoteUrl(
  id: string,
  filePath: string | undefined,
  locale: string | undefined = config.site.lang
): string {
  return getEntryUrl("notes", id, filePath, locale);
}

export function getWipSlug(id: string, filePath: string | undefined): string {
  return getEntrySlug("wip", id, filePath);
}

export function getWipUrl(
  id: string,
  filePath: string | undefined,
  locale: string | undefined = config.site.lang
): string {
  return getEntryUrl("wip", id, filePath, locale);
}
