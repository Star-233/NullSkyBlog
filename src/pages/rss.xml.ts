import rss from "@astrojs/rss";
import { getCollection } from "astro:content";
import { getSortedPosts } from "@/utils/getSortedPosts";
import { getPostUrl } from "@/utils/getPostPaths";
import { getEntryDates, getEntryTitle } from "@/utils/entryMeta";
import config from "@/config";

export async function GET() {
  const posts = await getCollection("posts");
  const sortedPosts = getSortedPosts(posts);

  return rss({
    title: config.site.title,
    description: config.site.description,
    site: new URL(import.meta.env.BASE_URL, config.site.url).href,
    items: sortedPosts.map(post => {
      const { pubDatetime, modDatetime } = getEntryDates(post);
      return {
        link: getPostUrl(post.id, post.filePath, config.site.lang),
        title: getEntryTitle(post),
        description: post.data.description || "",
        pubDate: new Date(modDatetime ?? pubDatetime),
      };
    }),
  });
}
