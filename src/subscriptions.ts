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

export function subscriptions({ migrate = false } = {}): Subscription[] {
  try {
    // 保存済みの配列が空でも、改名前の購読情報より優先する。
    const current = localStorage.getItem(storageKey);
    const raw =
      current ?? localStorage.getItem("basketball-news:subscriptions:v1");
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
    ) {
      if (migrate && current === null) {
        // 購読の編集とは違い、一覧や境界を消さずに検証済みの配列だけをコピーする。
        try {
          if (localStorage.getItem(storageKey) === null)
            localStorage.setItem(storageKey, raw);
        } catch {
          // 保存できない場合も旧キーの購読を表示する。
        }
      }
      return data;
    }
  } catch {
    // 保存データがない場合や読み取れない場合は、購読先を推測しない。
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
      // ブラウザでは CORS による拒否と一部の接続失敗を区別できない。
      // HTTP の拒否応答を読めた場合や、XML 不正、タイムアウト、オフラインの場合は中継しない。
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
      // 続きのページで再試行した場合も、一覧の更新は必ず1ページ目から始める。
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
