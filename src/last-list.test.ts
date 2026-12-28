import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { lastList, saveLastList } from "./last-list";
import { saveSubscriptions } from "./subscriptions";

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
