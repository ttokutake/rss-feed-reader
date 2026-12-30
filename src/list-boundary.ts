import { cursor, firstAfter } from "../server/news-page";
import type { ReaderPage } from "./last-list";
import type { Headline } from "./news";

const headKey = "rss-feed-reader:list-head";
const markerKey = "rss-feed-reader:list-time:v1";

export function readHead() {
  try {
    return (
      localStorage.getItem(headKey) ??
      localStorage.getItem("basketball-news:list-head")
    );
  } catch {
    return null;
  }
}

// A missing, malformed or future date can never justify a day/time estimate.
function validTime(time: unknown): time is string {
  if (typeof time !== "string" || time.length !== 24) return false;
  const ms = Date.parse(time);
  return ms > 0 && ms <= Date.now() && new Date(ms).toISOString() === time;
}

function readMarker(key: string, id: string) {
  try {
    const record = JSON.parse(localStorage.getItem(markerKey) ?? "null");
    if (record?.key === key && record.id === id)
      return {
        publishedAt: record.publishedAt as unknown,
        boundary: typeof record.boundary === "string" ? record.boundary : null,
        boundaryTime: record.boundaryTime as unknown,
      };
  } catch {
    // Older readers only store the article ID.
  }
}

export function clearMarker() {
  try {
    localStorage.removeItem(markerKey);
  } catch {
    // A different subscription key never matches.
  }
}

export function saveHead(key: string, page: ReaderPage) {
  const { id, publishedAt } = page.items[0];
  localStorage.setItem(headKey, id);
  try {
    localStorage.setItem(
      markerKey,
      JSON.stringify({
        key,
        id,
        publishedAt: validTime(publishedAt) ? publishedAt : undefined,
        boundary: page.boundary,
        boundaryTime: page.boundaryTime,
      }),
    );
  } catch {
    clearMarker();
  }
}

// The same URL can be republished every day. Compare the saved publication
// time first and use the ID only to break ties or recover a legacy marker.
export function listBoundary(
  key: string,
  previous: string | null,
  last: ReaderPage | undefined,
  items: Headline[],
  complete: boolean,
  reload = false,
) {
  if (!previous || !items.length) return {};
  const saved = readMarker(key, previous);
  const matchingPage = last?.items[0]?.id === previous ? last : undefined;
  // Do not reuse a cached date that saveHead rejected (e.g. a future date).
  const headTime = saved
    ? saved.publishedAt
    : matchingPage?.items[0].publishedAt;
  const keepBoundary =
    !(reload && complete) &&
    items[0].id === previous &&
    (!validTime(headTime) || items[0].publishedAt === headTime);
  const boundary = keepBoundary ? (saved ?? matchingPage)?.boundary : previous;
  if (!boundary) return {};

  let time = keepBoundary ? (saved ?? matchingPage)?.boundaryTime : headTime;
  const match = items.find((item) => item.id === boundary);
  if (!saved && !time)
    time =
      last?.items.find((item) => item.id === boundary)?.publishedAt ??
      match?.publishedAt;
  if (!validTime(time)) return { boundary };
  const result = { boundary, boundaryTime: time };
  if (match?.publishedAt === time) return result;

  const point = cursor({ id: boundary, publishedAt: time });
  const index = firstAfter(items, point);
  if (
    complete &&
    index > 0 &&
    validTime(items[index - 1].publishedAt) &&
    validTime(items[index].publishedAt)
  )
    return { ...result, approximate: items[index].id };

  // Keep the original marker for a later visit, but never show the moved ID.
  return match ? { ...result, boundaryHidden: true } : result;
}
