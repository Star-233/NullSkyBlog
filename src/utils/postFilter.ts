import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
import config from "@/config";
import { resolveTimezone } from "./resolveTimezone";
import {
  getEntryDates,
  isEntryDraft,
  type VaultCollectionEntry,
} from "./entryMeta";

dayjs.extend(utc);
dayjs.extend(timezone);

/**
 * Determines whether a post or evergreen note is eligible to be listed/rendered.
 *
 * - Excludes drafts (`draft: true` or `publish: false`) always
 * - In production, excludes entries whose `pubDatetime` falls on a later calendar
 *   day than the build date, both read in the site (or per-entry) timezone
 * - In dev, always shows non-draft entries to make authoring easier
 */
export function postFilter(entry: VaultCollectionEntry) {
  if (isEntryDraft(entry)) return false;
  if (import.meta.env.DEV) return true;

  const { pubDatetime } = getEntryDates(entry);
  const tz = resolveTimezone(entry.data.timezone ?? config.site.timezone);
  const publishDay = dayjs(pubDatetime).tz(tz).startOf("day");
  const buildDay = dayjs().tz(tz).startOf("day");

  return !publishDay.isAfter(buildDay);
}
