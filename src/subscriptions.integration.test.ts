import { afterEach, expect, test, vi } from "vitest";
import { createReader, subscribe } from "./subscriptions";

afterEach(() => vi.unstubAllGlobals());

test("never relays offline requests, explicit timeouts, HTTP denials or invalid direct documents", async () => {
  for (const failure of [
    new DOMException("timed out", "TimeoutError"),
    new Response(null, { status: 403 }),
    new Response(null, { status: 429 }),
    new Response("<html/>", { headers: { "content-type": "text/xml" } }),
    new TypeError("offline"),
  ]) {
    vi.stubGlobal("navigator", { onLine: !(failure instanceof TypeError) });
    const fetch = vi.fn(async () => {
      if (failure instanceof Response) return failure;
      throw failure;
    });
    vi.stubGlobal("fetch", fetch);
    await expect(subscribe("https://feeds.example.org/feed")).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  }
});

const link = (id: string) => `https://news.example.org/${id}`;

function rss(name: string) {
  const items = Array.from(
    { length: 10 },
    (_, i) =>
      `<item><title>${name}${i}</title><link>${link(name + i)}</link></item>`,
  );
  // Two feeds share a dated story. The newer copy comes from b.
  const day = name === "a" ? "01" : "02";
  if (name === "a" || name === "b")
    items.push(
      `<item><title>${name}</title><link>${link("0")}</link><pubDate>2025-01-${day}T00:00:00Z</pubDate></item>`,
    );
  return new Response(`<rss><channel>${items.join("")}</channel></rss>`, {
    headers: { "Content-Type": "application/rss+xml" },
  });
}

// Four feeds exceed the three concurrent readers. Exercise every outage pattern.
const feeds = ["a", "b", "c", "d"].map((title) => ({
  title,
  url: `https://feeds.example.org/${title}`,
}));
for (let mask = 0; mask < 2 ** feeds.length; mask++) {
  const active = feeds.filter((_, i) => mask & (1 << i)).map((f) => f.title);
  test(`paginates the unique union of successful feeds: ${active.join("") || "none"}`, async () => {
    const failed = feeds
      .filter((f) => !active.includes(f.title))
      .map((f) => f.url);
    const fetch = vi.fn(async (url: string) => {
      const feed = feeds.find((f) => f.url === url);
      if (!feed || failed.includes(url))
        return new Response(null, { status: 503 });
      return rss(feed.title);
    });
    vi.stubGlobal("fetch", fetch);
    const reader = createReader(feeds);
    const first = reader.load(undefined, true);
    if (!active.length) {
      await expect(first).rejects.toThrow("Feeds unavailable");
    } else {
      // The shared story comes first, then undated IDs in descending order.
      const expected = [...active]
        .reverse()
        .flatMap((name) => [..."9876543210"].map((n) => name + n));
      const shared = ["b", "a"].find((name) => active.includes(name));
      const { ordered, page } = await first;
      if (shared) {
        expected.unshift("0");
        expect(ordered[0].title).toBe(shared);
      }
      expect(ordered.map((item) => item.url)).toEqual(expected.map(link));
      let current = page;
      for (let start = 0; start < expected.length; start += 20) {
        expect(current.items).toEqual(ordered.slice(start, start + 20));
        expect([...current.unavailable].sort()).toEqual(failed);
        expect(Boolean(current.nextCursor)).toBe(start + 20 < expected.length);
        if (!current.nextCursor) break;
        current = (
          await reader.load(current.nextCursor, false, page.snapshotId)
        ).page;
      }
    }
    expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual(
      feeds.map((f) => f.url),
    );
  });
}
