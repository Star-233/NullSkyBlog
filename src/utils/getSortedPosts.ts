import { postFilter } from "./postFilter";
import { getEntryDates, type VaultCollectionEntry } from "./entryMeta";

/**
 * Returns entries that are eligible to be shown to users, sorted by “last updated”
 * descending (uses `modDatetime` when present, otherwise `pubDatetime`).
 */
export function getSortedPosts<T extends VaultCollectionEntry>(entries: T[]): T[] {
  return entries.filter(postFilter).sort((a, b) => {
    const datesA = getEntryDates(a);
    const datesB = getEntryDates(b);
    return (
      Math.floor((datesB.modDatetime ?? datesB.pubDatetime).getTime() / 1000) -
      Math.floor((datesA.modDatetime ?? datesA.pubDatetime).getTime() / 1000)
    );
  });
}
