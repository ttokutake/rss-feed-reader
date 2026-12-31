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

// 表示を補うためだけに使い、初回のフィード取得は省略しない。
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
    // データが壊れている場合やストレージが使えない場合は読み飛ばす。
  }
}

export function clearLastList() {
  try {
    localStorage.removeItem(storageKey);
  } catch {
    // 購読キーの照合で、別の一覧への流用は引き続き防げる。
  }
}

export function saveLastList(key: string, page: ReaderPage) {
  try {
    const raw = JSON.stringify({ key, savedAt: Date.now(), page });
    if (raw.length <= maxLength) localStorage.setItem(storageKey, raw);
    else clearLastList();
  } catch {
    // このバックアップよりも購読一覧と前回の目印の保存を優先する。
    clearLastList();
  }
}
