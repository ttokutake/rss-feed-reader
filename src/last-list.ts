import type { Headline, News } from "./news";
import { webUrl } from "./web-url";

export type ReaderPage = News & {
  snapshotId?: string;
  boundary?: string | null;
  boundaryTime?: string;
  boundaryHidden?: boolean;
  approximate?: string;
};

const storageKey = "rss-feed-reader:last-list:v1";
const maxAge = 24 * 60 * 60_000;
const maxLength = 256 * 1024;

function valid(item: Headline) {
  return (
    typeof item.id === "string" &&
    typeof item.title === "string" &&
    typeof item.publisher === "string" &&
    typeof item.publishedAt === "string" &&
    (!item.publishedAt || Number.isFinite(Date.parse(item.publishedAt))) &&
    (item.summary === undefined || typeof item.summary === "string") &&
    webUrl(item.url).href === item.url &&
    (item.thumbnailUrl === undefined ||
      webUrl(item.thumbnailUrl, undefined, 2048).href === item.thumbnailUrl)
  );
}

// Only a display fallback. It must never satisfy the initial feed request.
export function lastList(key: string): ReaderPage | undefined {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw || raw.length > maxLength) return;
    const { key: savedKey, savedAt, page } = JSON.parse(raw);
    const age = Date.now() - savedAt;
    if (age >= maxAge) localStorage.removeItem(storageKey);
    if (
      key === savedKey &&
      age >= 0 &&
      age < maxAge &&
      typeof page.snapshotId === "string" &&
      (page.boundary == null || typeof page.boundary === "string") &&
      (page.approximate === undefined ||
        typeof page.approximate === "string") &&
      (page.boundaryHidden === undefined ||
        typeof page.boundaryHidden === "boolean") &&
      (page.boundaryTime === undefined ||
        typeof page.boundaryTime === "string") &&
      (page.nextCursor === undefined || typeof page.nextCursor === "string") &&
      Array.isArray(page.unavailable) &&
      !page.unavailable.length &&
      Array.isArray(page.items) &&
      page.items.length &&
      page.items.length <= 20 &&
      page.items.every(valid)
    )
      return page;
  } catch {
    // Ignore corrupt entries and unavailable storage.
  }
}

export function clearLastList() {
  try {
    localStorage.removeItem(storageKey);
  } catch {
    // The subscription key still prevents cross-list reuse.
  }
}

export function saveLastList(key: string, page: ReaderPage) {
  try {
    const raw = JSON.stringify({ key, savedAt: Date.now(), page });
    if (raw.length <= maxLength) localStorage.setItem(storageKey, raw);
    else clearLastList();
  } catch {
    // Give the subscription list and reading marker priority over this backup.
    clearLastList();
  }
}
