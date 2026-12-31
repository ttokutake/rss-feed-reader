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

// 日時が欠けている場合や、形式が不正な場合、未来を指す場合は境界の推定に使わない。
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
    // 旧版では記事 ID だけを保存していた。
  }
}

export function clearMarker() {
  try {
    localStorage.removeItem(markerKey);
  } catch {
    // 購読キーが異なる記録は照合時に除外される。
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

// 同じ URL の記事が毎日再配信されることがあるため、まず保存した配信時刻を比較する。
// ID は同時刻の記事の順序を決める場合と、旧形式の目印を復元する場合だけ使う。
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
  // 未来の日時など、saveHead が保存を見送った日時をキャッシュから再利用しない。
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
  if (!saved && !time)
    time =
      last?.items.find((item) => item.id === boundary)?.publishedAt ??
      items.find((item) => item.id === boundary)?.publishedAt;
  return locateBoundary(boundary, time, items, complete);
}

export function locateBoundary(
  boundary: string | null | undefined,
  time: unknown,
  items: Headline[],
  complete: boolean,
) {
  if (!boundary) return {};
  if (!validTime(time)) return { boundary };
  const result = { boundary, boundaryTime: time };
  const match = items.find((item) => item.id === boundary);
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

  // 次回のために元の目印を残し、位置が変わった ID の記事には目印を表示しない。
  return match ? { ...result, boundaryHidden: true } : result;
}
