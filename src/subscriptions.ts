import { newsSnapshot } from "../server/news-page";

import {
  BrowserNetworkError,
  cbsFeed,
  type FeedResult,
  feedUrl,
  readFeed,
} from "./feed";
import { clearLastList } from "./last-list";
import { clearMarker } from "./list-boundary";
import { NEWS_TTL, type News } from "./news";

export type Subscription = { url: string; title: string };
export const storageKey = "rss-feed-reader:subscriptions:v1";
export const maxFeeds = 20;

export function subscriptions(): Subscription[] {
  try {
    // A saved empty array also takes priority over pre-rename subscriptions.
    const raw =
      localStorage.getItem(storageKey) ??
      localStorage.getItem("basketball-news:subscriptions:v1");
    if (raw === null) return [];
    const data: unknown = JSON.parse(raw);
    if (
      Array.isArray(data) &&
      data.length <= maxFeeds &&
      data.every(
        (f) =>
          typeof f?.title === "string" &&
          f.title.length <= 100 &&
          feedUrl(f.url) === f.url,
      ) &&
      new Set(data.map((f) => f.url)).size === data.length
    )
      return data;
  } catch {
    // Never infer subscriptions from missing or unreadable storage.
  }
  return [];
}

const recent = new Map<string, { time: number; result: FeedResult }>();

export async function subscribe(url: string) {
  const { title } = await loadFeed(url, true);
  return { url, title };
}

async function loadFeed(url: string, refresh = false) {
  const saved = recent.get(url);
  if (!refresh && saved && Date.now() - saved.time < NEWS_TTL)
    return saved.result;
  recent.delete(url);
  const result = await readFeed(url).catch(
    async (error): Promise<FeedResult> => {
      // The browser cannot distinguish CORS from some connection failures.
      // Never relay a readable HTTP denial, invalid XML, timeout or offline request.
      if (
        !(error instanceof BrowserNetworkError) ||
        url === cbsFeed ||
        globalThis.navigator?.onLine === false
      )
        throw error;
      const response = await fetch("/api/feed", {
        method: "POST",
        mode: "same-origin",
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json", "X-RSS-Relay": "1" },
        body: JSON.stringify({ feed: url }),
        signal: AbortSignal.timeout(12000),
      });
      if (response.status !== 200 || response.redirected)
        throw new Error("Unavailable");
      return response.json();
    },
  );
  if (recent.size >= maxFeeds)
    recent.delete(recent.keys().next().value as string);
  recent.set(url, { result, time: Date.now() });
  return result;
}

async function combined(feeds: Subscription[], retry: boolean): Promise<News> {
  const items: News["items"] = [];
  const unavailable: string[] = [];
  let index = 0;
  async function next() {
    while (index < feeds.length) {
      const feed = feeds[index++];
      try {
        items.push(...(await loadFeed(feed.url, retry)).items);
      } catch {
        unavailable.push(feed.url);
      }
    }
  }
  await Promise.all([next(), next(), next()]);
  if (unavailable.length === feeds.length) throw new Error("Feeds unavailable");
  return { items, unavailable };
}

export function subscriptionKey(feeds: Subscription[]) {
  return JSON.stringify(feeds.map((f) => f.url).sort());
}

export function createReader(feeds: Subscription[]) {
  let snapshot:
    | Promise<ReturnType<typeof newsSnapshot> & { snapshotId: string }>
    | undefined;
  return {
    key: subscriptionKey(feeds),
    async load(after?: string, retry = false, parentId?: string) {
      // Only the first page can start a refresh, including retries from below.
      if (!after)
        snapshot = combined(feeds, retry).then((news) => ({
          ...newsSnapshot(news.items, news.unavailable),
          snapshotId: crypto.randomUUID(),
        }));
      const current = await snapshot;
      if (!current || (after && current.snapshotId !== parentId))
        throw new Error("Matching list unavailable");
      const { items, page, snapshotId } = current;
      return { ordered: items, page: { ...page(after), snapshotId } };
    },
  };
}

export function saveSubscriptions(feeds: Subscription[]) {
  localStorage.setItem(storageKey, JSON.stringify(feeds));
  clearLastList();
  clearMarker();
  for (const url of recent.keys())
    if (!feeds.some((f) => f.url === url)) recent.delete(url);
}
