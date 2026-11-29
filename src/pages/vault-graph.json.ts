import type { APIRoute } from "astro";
import { getBacklinksForUrl, getVaultIndex } from "@/utils/obsidian/vaultIndex";
import { NOTE_STAGE_META } from "@/utils/entryMeta";

export const GET: APIRoute = () => {
  const index = getVaultIndex(true);

  const nodes = index.publishedEntries.map(entry => {
    const stageMeta = NOTE_STAGE_META[entry.stage];
    return {
      id: entry.url,
      title: entry.title,
      collection: entry.collection,
      stage: entry.stage,
      stageLabel: stageMeta.label,
      stageEmoji: stageMeta.emoji,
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
