import type { APIRoute } from "astro";
import { getBacklinksForUrl, getVaultIndex } from "@/utils/obsidian/vaultIndex";
import { ENTRY_KIND_META } from "@/utils/entryMeta";

export const GET: APIRoute = () => {
  const index = getVaultIndex(true);

  const nodes = index.publishedEntries.map(entry => {
    const kindMeta = ENTRY_KIND_META[entry.collection];
    return {
      id: entry.url,
      title: entry.title,
      collection: entry.collection,
      kindLabel: kindMeta.label,
      kindEmoji: kindMeta.emoji,
      tags: entry.tags,
      summary: entry.description || entry.excerpt,
      backlinkCount: getBacklinksForUrl(entry.url).length,
    };
  });

  const edges: Array<{ source: string; target: string }> = [];
  for (const [targetUrl, backlinks] of index.backlinksByUrl.entries()) {
    for (const item of backlinks) {
      edges.push({
        source: item.sourceUrl,
        target: targetUrl,
      });
    }
  }

  return new Response(JSON.stringify({ nodes, edges }), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
    },
  });
};
