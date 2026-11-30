import { defineCollection, type SchemaContext } from "astro:content";
import { z } from "astro/zod";
import { glob } from "astro/loaders";
import config from "@/config";
import { BLOG_PATH, NOTES_PATH, WIP_PATH } from "@/utils/vaultPaths";

export { BLOG_PATH, NOTES_PATH, WIP_PATH };

const stringArraySchema = z
  .union([z.array(z.coerce.string()), z.coerce.string()])
  .nullable()
  .optional()
  .transform(val => {
    if (!val) return [];
    const items = Array.isArray(val) ? val : val.split(",");
    return items.map(item => item.trim()).filter(Boolean);
  });

const PLACEHOLDER_RE = /^(?:\{\{.*\}\}|<%.*%>)$/;

const optionalDateSchema = z.preprocess(val => {
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? undefined : val;
  }
  if (typeof val === "string" || typeof val === "number") {
    const trimmed = String(val).trim();
    if (!trimmed || PLACEHOLDER_RE.test(trimmed)) return undefined;
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
  }
  return undefined;
}, z.date().optional());

const baseContentSchema = ({ image }: SchemaContext) =>
  z.object({
    author: z.string().default(config.site.author),
    pubDatetime: optionalDateSchema,
    created: optionalDateSchema,
    date: optionalDateSchema,
    modDatetime: optionalDateSchema.nullable(),
    updated: optionalDateSchema.nullable(),
    title: z
      .string()
      .nullable()
      .optional()
      .transform(t => {
        const trimmed = t?.trim();
        if (!trimmed || PLACEHOLDER_RE.test(trimmed)) return undefined;
        return trimmed;
      }),
    featured: z.boolean().optional(),
    draft: z.boolean().optional(),
    publish: z.boolean().optional(),
    tags: stringArraySchema,
    aliases: stringArraySchema,
    ogImage: image().or(z.string()).optional(),
    description: z
      .string()
      .nullable()
      .optional()
      .transform(d => d ?? ""),
    canonicalURL: z.string().optional(),
    hideEditPost: z.boolean().optional(),
    hideToc: z.boolean().optional(),
    // An empty value means "not set", so the site timezone applies.
    timezone: z
      .string()
      .optional()
      .transform(tz => tz || undefined),
  });

const posts = defineCollection({
  loader: glob({ pattern: "**/[^_.]*.{md,mdx}", base: `./${BLOG_PATH}` }),
  schema: ({ image }) => baseContentSchema({ image }),
});

const notes = defineCollection({
  loader: glob({ pattern: "**/[^_.]*.{md,mdx}", base: `./${NOTES_PATH}` }),
  schema: ({ image }) => baseContentSchema({ image }),
});

const wip = defineCollection({
  loader: glob({ pattern: "**/[^_.]*.{md,mdx}", base: `./${WIP_PATH}` }),
  schema: ({ image }) => baseContentSchema({ image }),
});

const pages = defineCollection({
  loader: glob({ pattern: "**/[^_.]*.{md,mdx}", base: "./src/content/pages" }),
  schema: z.object({
    title: z.string(),
    description: z.string().optional(),
    ogImage: z.string().optional(),
    canonicalURL: z.string().optional(),
  }),
});

export const collections = { posts, notes, wip, pages };
