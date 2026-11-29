import { postFilter } from "./postFilter";
import { slugifyStr } from "./slugify";
import type { VaultCollectionEntry } from "./entryMeta";

type Tag = {
  tag: string;
  tagName: string;
};

/**
 * Builds a de-duplicated, sorted tag list from posts and/or notes.
 */
export function getUniqueTags(entries: VaultCollectionEntry[]) {
  const tags: Tag[] = entries
    .filter(postFilter)
    .flatMap(entry => entry.data.tags)
    .map(tag => ({ tag: slugifyStr(tag), tagName: tag }))
    .filter(
      (value, index, self) =>
        self.findIndex(tag => tag.tag === value.tag) === index
    )
    .sort((tagA, tagB) => tagA.tag.localeCompare(tagB.tag));
  return tags;
}
