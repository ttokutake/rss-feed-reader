import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { newsSnapshot } from "../server/news-page";
import { lastList, saveLastList } from "./last-list";
import { listBoundary, readHead, saveHead } from "./list-boundary";
import { saveSubscriptions, storageKey, subscriptions } from "./subscriptions";

const article = {
  id: "a",
  title: "A",
  publisher: "Feed",
  publishedAt: "",
  url: "https://example.org/a",
  summary: "Text",
};
const page = {
  items: [article],
  snapshotId: "one",
  unavailable: [],
  boundary: "older",
};
const storage = new Map<string, string>();
beforeEach(() => {
  storage.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
    removeItem: (k: string) => storage.delete(k),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const oldKey = "basketball-news:subscriptions:v1";
const feeds = [{ url: "https://example.com/feed", title: "ニュース" }];
const openReader = () => subscriptions({ migrate: true });

test("旧購読のコピーは一度だけで、保存済みの一覧と境界を消さない", () => {
  storage.set(oldKey, JSON.stringify(feeds));
  saveHead("first", page);
  saveLastList("first", page);
  const before = new Map(storage);
  const write = vi.spyOn(localStorage, "setItem");
  expect(openReader()).toEqual(feeds);
  expect(openReader()).toEqual(feeds);
  expect(write).toHaveBeenCalledTimes(1);
  expect(storage).toEqual(before.set(storageKey, JSON.stringify(feeds)));
});

test("空や破損を含め、現行キーがあれば上書きしない", () => {
  storage.set(oldKey, JSON.stringify(feeds));
  const current = [{ ...feeds[0], title: "変更済み" }];
  for (const [raw, expected] of [
    ["[]", []],
    ["{", []],
    [JSON.stringify(current), current],
  ] as const) {
    storage.set(storageKey, raw);
    expect(openReader()).toEqual(expected);
    expect(storage.get(storageKey)).toBe(raw);
  }
});

test("不正な旧購読はコピーせず、空の旧購読は引き継ぐ", () => {
  for (const raw of ["{", JSON.stringify([...feeds, ...feeds])]) {
    storage.set(oldKey, raw);
    expect(openReader()).toEqual([]);
    expect(storage.has(storageKey)).toBe(false);
  }
  storage.set(oldKey, "[]");
  expect(openReader()).toEqual([]);
  expect(storage.get(storageKey)).toBe("[]");
});

test("コピーできなくても旧購読を返し、境界保存時の照合では再試行しない", () => {
  storage.set(oldKey, JSON.stringify(feeds));
  const write = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  expect(openReader()).toEqual(feeds);
  expect(subscriptions()).toEqual(feeds);
  expect(write).toHaveBeenCalledTimes(1);
  expect(storage.has(storageKey)).toBe(false);
  expect(storage.get(oldKey)).toBe(JSON.stringify(feeds));
});

test("keeps one last list for up to a day, only for the same subscriptions", () => {
  vi.useFakeTimers();
  saveLastList("first", page);
  saveLastList("other", page);
  expect(storage.size).toBe(1);
  expect(lastList("first")).toBeUndefined();
  vi.advanceTimersByTime(3600000);
  expect(lastList("other")).toEqual(page);
  vi.advanceTimersByTime(23 * 3600000);
  expect(lastList("other")).toBeUndefined();
  expect(storage.size).toBe(0);
  saveLastList("first", page);
  saveSubscriptions([]);
  expect(lastList("first")).toBeUndefined();
});

test("ignores unsafe, oversized or unavailable backups", () => {
  for (const changes of [
    { url: "javascript:alert(1)" },
    { thumbnailUrl: "https://127.0.0.1/x" },
    { summary: "x".repeat(256 * 1024) },
  ]) {
    saveLastList("first", { ...page, items: [{ ...article, ...changes }] });
    expect(lastList("first")).toBeUndefined();
  }
  vi.stubGlobal("localStorage", undefined);
  saveLastList("first", page);
  expect(lastList("first")).toBeUndefined();
});

const time = "2025-03-01T00:00:00.000Z";
function entry(id: string, publishedAt = time) {
  return { ...article, id, publishedAt, url: `https://example.org/${id}` };
}
const prior = { items: [entry("b")], unavailable: [] };
const around = [
  entry("new", "2025-03-02T00:00:00.000Z"),
  entry("c"),
  entry("a"),
  entry("undated", ""),
];
function locate(items: typeof around, key = "feed", complete = true) {
  return listBoundary(
    key,
    readHead(),
    undefined,
    newsSnapshot(items, []).items,
    complete,
  );
}

test("uses the same time and ID order after deduplication and keeps the original point", () => {
  saveHead("feed", prior);
  const estimate = locate([...around].reverse());
  expect(estimate).toMatchObject({
    boundary: "b",
    boundaryTime: time,
    approximate: "a",
  });
  saveHead("feed", { items: around, unavailable: [], ...estimate });
  const late = entry("late", "2025-02-28T20:00:00.000Z");
  expect(
    locate([around[0], late, entry("old", "2025-02-28T19:00:00.000Z")]),
  ).toMatchObject({ approximate: "late" });
  expect(locate([...around, entry("b", "2025-02-01T00:00:00.000Z")])).toEqual({
    boundary: "b",
    boundaryTime: time,
    approximate: "a",
  });
  expect(
    locate([
      ...around,
      { ...entry("b", "2025-02-01T00:00:00.000Z"), url: around[0].url },
    ]),
  ).toMatchObject({ approximate: "a" });
});

test("requires both sides, reliable dates, the same subscription set and all feeds", () => {
  saveHead("feed", prior);
  for (const items of [
    [],
    around.slice(0, 2),
    around.slice(2),
    [around[0], around[3]],
    [entry("future", "2999-01-01T00:00:00.000Z"), around[2]],
  ]) {
    expect(locate(items)).not.toHaveProperty("approximate");
  }
  expect(locate(around, "elsewhere")).not.toHaveProperty("approximate");
  expect(locate(around, "feed", false)).not.toHaveProperty("approximate");
  for (const moved of [
    "",
    "invalid",
    "2999-01-01T00:00:00.000Z",
    around[0].publishedAt,
  ]) {
    expect(locate([...around, entry("b", moved)], "feed", false)).toEqual({
      boundary: "b",
      boundaryTime: time,
      boundaryHidden: true,
    });
  }
  saveSubscriptions([]);
  expect(locate(around)).not.toHaveProperty("approximate");
  for (const invalid of [
    "",
    "invalid",
    "2025-02-30T00:00:00.000Z",
    "2999-01-01T00:00:00.000Z",
  ]) {
    saveHead("feed", { ...prior, items: [entry("b", invalid)] });
    expect(locate(around)).not.toHaveProperty("approximate");
  }
});

test("a date rejected as future at save time stays untrusted after reload", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2025-02-28T23:00:00Z"));
  saveHead("feed", prior);
  vi.setSystemTime(new Date("2025-03-01T01:00:00Z"));
  expect(
    listBoundary("feed", readHead(), prior, around.slice(1), true),
  ).toEqual({
    boundary: "b",
  });
});

test("upgrades an ID only from the matching article, ignoring corrupt or mismatched metadata", () => {
  storage.set("basketball-news:list-head", "b");
  expect(locate(around)).toEqual({ boundary: "b" });
  expect(listBoundary("feed", readHead(), prior, around, true)).toMatchObject({
    approximate: "a",
  });
  storage.set("rss-feed-reader:list-time:v1", "{");
  expect(locate(around)).toEqual({ boundary: "b" });
  saveHead("feed", prior);
  storage.set("rss-feed-reader:list-head", "bb");
  expect(locate(around)).toEqual({ boundary: "bb" });
  vi.stubGlobal("localStorage", {
    ...localStorage,
    setItem: (k: string, v: string) => {
      if (k.endsWith(":list-time:v1")) throw Error("quota");
      storage.set(k, v);
    },
  });
  saveHead("feed", prior);
  expect(readHead()).toBe("b");
  expect(locate(around)).toEqual({ boundary: "b" });
});

test("republishing a URL cannot move the saved time or invent a missing boundary", () => {
  saveHead("feed", prior);
  const reissue = entry("b", "2025-03-03T00:00:00.000Z");
  const recent = [reissue, around[0]];
  for (const items of [
    recent,
    [...recent, around[3]],
    [entry("b", "2025-02-01T00:00:00.000Z")],
  ]) {
    expect(locate(items)).toEqual({
      boundary: "b",
      boundaryTime: time,
      boundaryHidden: true,
    });
  }
  // 遅れて届いた記事によって、次回の表示時に元の配信時刻を前後の記事で挟めることがある。
  saveHead("feed", { items: recent, unavailable: [], ...locate(recent) });
  const dated = [...recent, around[1], around[2]];
  expect(locate(dated)).toEqual({
    boundary: "b",
    boundaryTime: time,
    approximate: "a",
  });
  expect(listBoundary("feed", "b", undefined, dated, true, true)).toEqual({
    boundary: "b",
    boundaryTime: reissue.publishedAt,
  });
});
