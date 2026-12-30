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

// Search the whole ordered snapshot first. A corrected date may move the ID
// to a later page. Never turn an incomplete fetch into an estimated boundary.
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
  const keepBoundary = items[0].id === previous && !(reload && complete);
  const matchingPage = last?.items[0]?.id === previous ? last : undefined;
  const boundary = keepBoundary ? (saved ?? matchingPage)?.boundary : previous;
  if (!boundary) return {};
  const exact = items.find((item) => item.id === boundary);
  let time = keepBoundary ? saved?.boundaryTime : saved?.publishedAt;
  if (exact) time = exact.publishedAt;
  // Only upgrade a bare ID. A known marker with no time rejected that date.
  else if (!saved)
    time = last?.items.find((item) => item.id === boundary)?.publishedAt;
  if (!validTime(time)) return { boundary };
  const result = { boundary, boundaryTime: time };
  if (exact || !complete) return result;

  const point = cursor({ id: boundary, publishedAt: time });
  const index = firstAfter(items, point);
  if (
    index <= 0 ||
    !validTime(items[index - 1].publishedAt) ||
    !validTime(items[index].publishedAt)
  )
    return result;
  return { ...result, approximate: items[index].id };
}
