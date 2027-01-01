import { expect, type Page, test } from "@playwright/test";
import { ordered, savedFeeds, withSavedFeeds } from "./subscriptions";

test.use({ viewport: { width: 390, height: 780 } });
test.beforeEach(async ({ page }) => {
  await withSavedFeeds(page, savedFeeds.slice(0, 2));
});
const key = "rss-feed-reader:list-head";
const label = "前回ここまで";
function headline(id: string) {
  return {
    id,
    summary: "記事の本文",
    league: "NBA" as const,
    title: `見出し ${id}`,
    publisher: "サンプル",
    publishedAt: "2026-12-09T02:00:00Z",
    url: `https://example.com/${id}`,
  };
}
const saved = (page: Page) =>
  page.evaluate((k) => localStorage.getItem(k), key);
async function expectBoundary(page: Page, id: string) {
  await expect(page.locator(".list-boundary")).toBeVisible();
  await expect(page.locator(".list-boundary")).toHaveText([label]);
  await expect(
    page.locator(
      `[data-article="${id}"] > .list-boundary:first-child + button`,
    ),
  ).toHaveText(`見出し ${id}`);
  await expect(page.getByRole("button", { name: /前回/ })).toHaveCount(0);
}

// 新着記事を先頭に追加しても、既存記事の日時は変えない。
function timeline(ids: string[]) {
  return { items: ids.map((id, i) => timed(id, ids.length - i)) };
}

test("remembers the list head across scrolling and article navigation, then advances on reload", async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("rss-feed-reader:list-position", "14"),
  );
  const ids = ["A", ...Array.from({ length: 18 }, (_, i) => String(i))];
  await page.route("**/api/feed", (route) =>
    route.fulfill({ json: timeline(ids) }),
  );
  await page.goto("/");
  await expect.poll(() => saved(page)).toBe("A");
  await expect(page.getByText(label)).toHaveCount(0);
  const firstTop = () =>
    page
      .locator("li")
      .first()
      .evaluate((el) => el.getBoundingClientRect().top);
  const initialTop = await firstTop();
  async function expectNaturalStart(id: string) {
    await expect(page.locator("li button").first()).toHaveText(`見出し ${id}`);
    expect(await page.evaluate(() => scrollY)).toBe(0);
    expect(await firstTop()).toBe(initialTop);
    await expect(page.getByText(label)).toBeInViewport();
  }
  async function openAndReturn() {
    const button = page.getByRole("button", { name: "見出し 14" });
    await button.scrollIntoViewIfNeeded();
    await button.click();
    await expect(page.getByText("記事の本文")).toBeVisible();
    await page.goBack();
    await expect(button).toBeAttached();
  }
  await openAndReturn();
  expect(await saved(page)).toBe("A");
  ids.unshift("X", "Y");
  await page.reload();
  await expectBoundary(page, "A");
  await expectNaturalStart("X");
  expect(await saved(page)).toBe("X");
  await openAndReturn();
  await expectBoundary(page, "A");
  ids.unshift("Z");
  await page.reload();
  await expectBoundary(page, "X");
  await expectNaturalStart("Z");
  await page.reload();
  await expect(page.getByText("見出し Z")).toBeVisible();
  await expect.poll(() => saved(page)).toBe("Z");
  await expect(page.locator(".refresh-indicator")).toBeHidden();
  await expectBoundary(page, "Z");
});

async function expectBottom(page: Page) {
  const nav = await page.getByRole("navigation").boundingBox();
  if (!nav) throw new Error("No navigation");
  await expect
    .poll(() =>
      page
        .locator('[data-article="A"]')
        .evaluate(
          (el, bottom) => Math.abs(el.getBoundingClientRect().bottom - bottom),
          nav.y,
        ),
    )
    .toBeLessThan(2);
}

test("starts at the previous head and scrolls up toward the newest article", async ({
  page,
}) => {
  await page.addInitScript((k) => localStorage.setItem(k, "A"), key);
  const ids = [
    ...Array.from({ length: 12 }, (_, i) => String(i)),
    "A",
    "older",
  ];
  await page.route("**/api/feed", (route) =>
    route.fulfill({ json: ordered(ids.map(headline)) }),
  );
  await page.goto("/");
  await expectBoundary(page, "A");
  await expectBottom(page);
  await expect(page.getByText("見出し 11")).toBeInViewport();
  const older = await page.locator('[data-article="older"]').boundingBox();
  const nav = await page.getByRole("navigation").boundingBox();
  expect(older?.y).toBeGreaterThanOrEqual((nav?.y ?? 780) - 1);
  await page.mouse.wheel(0, -2500);
  await expect(page.getByText("見出し 0", { exact: true })).toBeInViewport();
  expect(await saved(page)).toBe("0");
  await page.getByRole("button", { name: "見出し 0", exact: true }).click();
  await expect(page.getByText("記事の本文")).toBeVisible();
  await page.goBack();
  await expectBoundary(page, "A");
  await expect(page.getByText("見出し 0", { exact: true })).toBeInViewport();
});

for (const interrupt of [false, true]) {
  test(
    interrupt
      ? "cancels pending alignment on manual scroll"
      : "loads the second page from the same snapshot for alignment",
    async ({ page }) => {
      await page.addInitScript((k) => localStorage.setItem(k, "A"), key);
      const ids = [...Array.from({ length: 21 }, (_, i) => String(i)), "A"];
      let requests = 0;
      await page.route("**/api/feed", (route) => {
        requests++;
        return route.fulfill({ json: ordered(ids.map(headline)) });
      });
      await page.goto("/");
      if (interrupt) {
        // ユーザーがスクロールするまで、キャッシュした1ページ目を表示しておく。
        await expectBoundary(page, "A");
        await expectBottom(page);
        expect(requests).toBe(2);
        requests = 0;
        let release = () => {};
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route("**/api/feed", async (route) => {
          await gate;
          await route.fallback();
        });
        await page.reload();
        await expect(page.locator("li")).toHaveCount(20);
        await page.mouse.wheel(0, 350);
        await expect
          .poll(() => page.evaluate(() => scrollY))
          .toBeGreaterThan(0);
        const anchor = page.getByRole("button", {
          name: "見出し 4",
          exact: true,
        });
        await expect(anchor).toBeInViewport();
        const top = () =>
          anchor.evaluate((el) => el.getBoundingClientRect().top);
        const before = await top();
        release();
        await expect.poll(() => saved(page)).toBe("0");
        await expect(page.locator("li")).toHaveCount(20);
        await expect.poll(top).toBe(before);
        await page.mouse.wheel(0, 10000);
        await expectBoundary(page, "A");
        await expect(
          page.getByText("見出し 0", { exact: true }),
        ).not.toBeInViewport();
      } else {
        await expectBoundary(page, "A");
        await expectBottom(page);
      }
      expect(requests).toBe(2);
      expect(await saved(page)).toBe("0");
    },
  );
}

test("stops after three pages and still marks a later match on manual pagination", async ({
  page,
}) => {
  await page.addInitScript((k) => localStorage.setItem(k, "A"), key);
  let requests = 0;
  await page.route("**/api/feed", (route) => {
    requests++;
    const start =
      route.request().postDataJSON().feed === savedFeeds[0].url ? 0 : 30;
    const items = Array.from({ length: 30 }, (_, i) =>
      headline(String(start + i)),
    );
    if (start) items.push(headline("A"));
    const data = ordered(items);
    if (start)
      for (const item of data.items)
        item.publishedAt = item.publishedAt.replace("12-09", "12-08");
    return route.fulfill({ json: data });
  });
  await page.goto("/");
  await expect(page.locator("li")).toHaveCount(60);
  await expect(page.getByText("見出し 0", { exact: true })).toBeInViewport();
  await page.mouse.wheel(0, 10000);
  await expectBoundary(page, "A");
  expect(requests).toBe(2);
  expect(await saved(page)).toBe("0");
});

test("keeps the last complete head through failures, empty lists and partial results", async ({
  page,
}) => {
  await page.addInitScript((k) => {
    if (!localStorage.getItem(k)) localStorage.setItem(k, "A");
  }, key);
  let attempt = 1;
  await page.route("**/api/feed", (route) => {
    if (
      attempt === 1 ||
      (attempt === 3 &&
        route.request().postDataJSON().feed === savedFeeds[0].url)
    )
      return route.fulfill({ status: 502 });
    return route.fulfill({
      json: ordered(attempt === 2 ? [] : [headline("X"), headline("A")]),
    });
  });
  await page.goto("/");
  await expect(page.getByText(/取得できませんでした/)).toBeVisible();
  expect(await saved(page)).toBe("A");
  attempt++;
  await page.getByRole("button", { name: "再試行" }).click();
  await expect(page.getByText("表示できる記事はありません。")).toBeVisible();
  expect(await saved(page)).toBe("A");
  attempt++;
  await page.reload();
  await expect(page.getByText(/取得できなかった配信元/)).toBeVisible();
  await expectBoundary(page, "A");
  expect(await saved(page)).toBe("A");
  attempt++;
  await page.getByRole("button", { name: "再試行" }).click();
  await expectBoundary(page, "A");
  await expect.poll(() => saved(page)).toBe("X");
});

test("aligns a partial list on page two without advancing the saved head", async ({
  page,
}) => {
  let partial = false;
  await page.route("**/api/feed", (route) => {
    if (route.request().postDataJSON().feed === savedFeeds[0].url)
      return route.fulfill(partial ? { status: 502 } : { json: ordered([]) });
    const ids = partial
      ? [...Array.from({ length: 21 }, (_, i) => String(i)), "A", "older"]
      : ["A", "older"];
    return route.fulfill({ json: timeline(ids) });
  });
  await page.goto("/");
  await expect.poll(() => saved(page)).toBe("A");
  partial = true;
  await page.reload();
  await expectBoundary(page, "A");
  await expectBottom(page);
  expect(await saved(page)).toBe("A");
  await page.locator('[data-article="A"] button').click();
  await expect(page.getByText("記事の本文")).toBeVisible();
  await page.goBack();
  await expectBottom(page);
  await expectBoundary(page, "A");
  expect(await saved(page)).toBe("A");
});

test("waits for the missing feed instead of marking a substitute on retry", async ({
  page,
}) => {
  await page.addInitScript((k) => localStorage.setItem(k, "A"), key);
  let offline = true;
  await page.route("**/api/feed", (route) => {
    const missing = route.request().postDataJSON().feed === savedFeeds[0].url;
    if (missing && offline) return route.fulfill({ status: 502 });
    const items = ordered([headline("X"), headline("A"), headline("older")]);
    return route.fulfill({
      json: {
        ...items,
        items: items.items.filter((item) => (item.id === "A") === missing),
      },
    });
  });
  await page.goto("/");
  await expect(page.getByText("見出し older")).toBeVisible();
  await expect(page.getByText(label)).toHaveCount(0);
  expect(await saved(page)).toBe("A");
  offline = false;
  await page.getByRole("button", { name: "再試行" }).click();
  await expectBoundary(page, "A");
  expect(await saved(page)).toBe("X");
});

async function singleHeadline(page: Page) {
  await page.route("**/api/feed", (route) =>
    route.fulfill({ json: ordered([headline("new")]) }),
  );
}

test("does not substitute another article when the previous head is gone", async ({
  page,
}) => {
  await singleHeadline(page);
  await page.addInitScript((k) => localStorage.setItem(k, "gone"), key);
  await page.goto("/");
  await expect.poll(() => saved(page)).toBe("new");
  await expect(page.getByText(label)).toHaveCount(0);
});

test("shows subscribed headlines even when saving the list head fails", async ({
  page,
}) => {
  await singleHeadline(page);
  await page.addInitScript((head) => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, value) {
      if (k === head) throw new Error("blocked");
      original.call(this, k, value);
    };
  }, key);
  await page.goto("/");
  await expect(page.getByText("見出し new")).toBeVisible();
  await expect(page.getByText(label)).toHaveCount(0);
});

test("paginates the current refresh even when the cursor is unchanged", async ({
  page,
}) => {
  let phase = "initial";
  let direct = 0;
  let relay = 0;
  page.on("request", (request) => {
    if (savedFeeds.some((feed) => request.url() === feed.url)) direct++;
  });
  const first = Array.from({ length: 24 }, (_, i) => headline(String(i)));
  await page.route("**/api/feed", (route) => {
    relay++;
    const second = route.request().postDataJSON().feed === savedFeeds[1].url;
    if (phase === "offline" || (second && phase === "partial"))
      return route.fulfill({ status: 502 });
    const { items } = ordered([...first, headline(phase)]);
    return route.fulfill({
      json: { items: second ? items.slice(24) : items.slice(0, 24) },
    });
  });

  async function checkPages(last?: string) {
    expect([direct, relay]).toEqual([2, 2]);
    direct = relay = 0;
    const cards = page.locator("[data-article]");
    await page.mouse.wheel(0, 10000);
    const expected = last ? [...first, headline(last)] : first;
    await expect(cards.locator("button")).toHaveText(
      expected.map((item) => item.title),
    );
    await cards.last().scrollIntoViewIfNeeded();
    await expect(cards.last()).toBeInViewport();
    expect([direct, relay]).toEqual([0, 0]);
    expect(await saved(page)).toBe("0");
  }

  await page.goto("/");
  await expect.poll(() => saved(page)).toBe("0");
  await checkPages("initial");
  phase = "partial";
  await page.reload();
  await expect(page.getByText("取得できなかった配信元")).toBeVisible();
  await checkPages();
  phase = "recovered";
  await page.getByRole("button", { name: "再試行" }).click();
  await expect(page.locator(".news-notice")).toHaveCount(0);
  await checkPages("recovered");
  phase = "offline";
  await page.reload();
  await expect(page.getByText("前回の記事を表示しています")).toBeVisible();
  await checkPages("recovered");
});

test("retrying an uncached continuation refreshes the entire list", async ({
  page,
}) => {
  const ids = Array.from({ length: 25 }, (_, i) => String(i));
  const corrected = [...ids.slice(0, 19), ...ids.slice(20), "19"];
  let phase = "initial";
  let requests = 0;
  await page.route("**/api/feed", (route) => {
    requests++;
    if (phase === "offline") return route.fulfill({ status: 502 });
    const second = route.request().postDataJSON().feed === savedFeeds[1].url;
    const { items } = ordered(ids.map(headline));
    // 並べ替えると、元の1ページ目の末尾の記事が全記事の最後に移る。
    if (phase === "recovered") items[19].publishedAt = "2026-12-08T00:00:00Z";
    return route.fulfill({
      json: { items: second ? items.slice(24) : items.slice(0, 24) },
    });
  });
  const cards = page.locator("[data-article]");
  await page.goto("/");
  await expect.poll(() => saved(page)).toBe("0");
  await expect(cards).toHaveCount(20);
  phase = "offline";
  await page.reload();
  await expect(page.getByText("前回の記事を表示しています")).toBeVisible();
  await page.mouse.wheel(0, 10000);
  const retry = page
    .locator(".news-notice")
    .filter({ hasText: "続きを取得できませんでした" })
    .getByRole("button", { name: "再試行" });
  await retry.scrollIntoViewIfNeeded();
  expect(requests).toBe(4);
  const top = () =>
    page
      .locator('[data-article="17"]')
      .evaluate((el) => el.getBoundingClientRect().top);
  const before = await top();
  phase = "recovered";
  await retry.click();
  const titles = corrected.map((id) => headline(id).title);
  await expect(cards.locator("button")).toHaveText(titles);
  await expect(page.locator(".news-notice")).toHaveCount(0);
  expect(Math.abs((await top()) - before)).toBeLessThan(1);
  expect(requests).toBe(6);
  expect(await saved(page)).toBe("0");

  // 保存済みの2ページはどちらも復旧後の同じ一覧に属していること。
  phase = "offline";
  await page.reload();
  await expect(page.getByText("前回の記事を表示しています")).toBeVisible();
  await page.mouse.wheel(0, 10000);
  await expect(cards.locator("button")).toHaveText(titles);
  expect(requests).toBe(8);
});

test("restores the saved boundary if the expired list fails to refresh after suspension", async ({
  page,
}) => {
  const ids = [
    ...Array.from({ length: 12 }, (_, i) => String(i)),
    "A",
    "older",
  ];
  let requests = 0;
  let resume!: () => void;
  const pending = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await page.clock.setFixedTime(new Date("2026-12-09T04:00:00Z"));
  await page.addInitScript((k) => {
    if (!localStorage.getItem(k)) localStorage.setItem(k, "A");
  }, key);
  await page.route("**/api/feed", async (route) => {
    requests++;
    if (requests <= 2)
      return route.fulfill({ json: ordered(ids.map(headline)) });
    await pending;
    return route.fulfill({ status: 502 });
  });
  await page.goto("/");
  await expectBottom(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Page.setWebLifecycleState", { state: "frozen" });
  await cdp.send("Page.setWebLifecycleState", { state: "active" });
  await page.clock.setFixedTime(new Date("2026-12-09T05:00:00Z"));
  await expectBottom(page);
  expect(requests).toBe(2);
  await page.reload();
  await expect(page.locator(".refresh-indicator")).toBeVisible();
  await expect(page.getByText(label)).toBeHidden();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  resume();
  await expect(page.getByText("前回の記事を表示しています")).toBeVisible();
  await expectBoundary(page, "A");
  await expectBottom(page);
  expect(await saved(page)).toBe("0");
  expect(requests).toBe(4);
  // 空の応答で、端末に保存した直近の有効な一覧を上書きしない。
  await page.route(
    "**/api/feed",
    (route) => route.fulfill({ json: ordered([]) }),
    { times: 2 },
  );
  await page.reload();
  await expect(page.getByText("表示できる記事はありません。")).toBeVisible();
  await page.reload();
  await expect(page.getByText("前回の記事を表示しています")).toBeVisible();
  await expectBoundary(page, "A");
});

test("reopens a closed tab with the last complete list and respects manual scrolling during refresh", async ({
  page,
  context,
}) => {
  const ids = [
    ...Array.from({ length: 12 }, (_, i) => String(i)),
    "A",
    "older",
  ];
  await page.addInitScript((k) => localStorage.setItem(k, "A"), key);
  await page.route("**/api/feed", (route) =>
    route.fulfill({ json: timeline(ids) }),
  );
  await page.goto("/");
  await expectBottom(page);
  await page.close();
  const reopened = await context.newPage();
  for (const feed of savedFeeds.slice(0, 2))
    await reopened.route(feed.url, (route) => route.abort());
  let requests = 0;
  let resume!: () => void;
  const pending = new Promise<void>((resolve) => {
    resume = resolve;
  });
  await reopened.route("**/api/feed", async (route) => {
    requests++;
    await pending;
    return route.fulfill({ json: timeline(["new", ...ids]) });
  });
  await reopened.goto("/");
  await expect(reopened.locator(".refresh-indicator")).toBeVisible();
  await expect(reopened.getByText(label)).toBeHidden();
  expect(await reopened.evaluate(() => scrollY)).toBe(0);
  const top = () =>
    reopened
      .locator('[data-article="7"]')
      .evaluate((el) => el.getBoundingClientRect().top);
  await reopened.mouse.wheel(0, 420);
  await expect(reopened.locator('[data-article="7"]')).toBeInViewport();
  const before = await top();
  resume();
  await expect.poll(() => saved(reopened)).toBe("new");
  await expectBoundary(reopened, "0");
  expect(Math.abs((await top()) - before)).toBeLessThan(1);
  expect(requests).toBe(2);
});

test("a reload advances to the unchanged head only after all feeds succeed", async ({
  page,
}) => {
  const ids = [...Array.from({ length: 12 }, (_, i) => String(i)), "A"];
  let partial = false;
  let requests = 0;
  await page.addInitScript((k) => {
    if (!localStorage.getItem(k)) localStorage.setItem(k, "A");
  }, key);
  await page.route("**/api/feed", (route) => {
    requests++;
    if (partial && route.request().postDataJSON().feed === savedFeeds[1].url)
      return route.fulfill({ status: 502 });
    return route.fulfill({ json: ordered(ids.map(headline)) });
  });
  await page.goto("/");
  await expectBottom(page);
  partial = true;
  await page.reload();
  await expect(page.getByText("取得できなかった配信元")).toBeVisible();
  await expectBoundary(page, "A");
  partial = false;
  // キャッシュ上の境界は13件目。更新中にそこへ移動してから先頭に戻ってはいけない。
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/feed", async (route) => {
    await pending;
    await route.fallback();
  });
  const first = page.locator("li button").first();
  const offset = () =>
    first.evaluate(
      (button) =>
        button.getBoundingClientRect().top -
        (button.closest("li")?.getBoundingClientRect().top ?? 0),
    );
  await page.reload();
  await expect(first).toHaveText("見出し 0");
  await expect(page.locator(".refresh-indicator")).toBeVisible();
  await expect(page.getByText(label)).toBeHidden();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  const before = await offset();
  release();
  await expectBoundary(page, "0");
  expect(await offset()).toBe(before);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await page.reload();
  await expect(page.locator(".refresh-indicator")).toBeHidden();
  await expectBoundary(page, "0");
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  expect(requests).toBe(8);
});

test("keeps the boundary on a discarded tab restore, then aligns a new one on page three", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-09T04:00:00Z"));
  await page.addInitScript((k) => {
    if (!localStorage.getItem(k)) localStorage.setItem(k, "A");
  }, key);
  const ids = [
    ...Array.from({ length: 12 }, (_, i) => String(i)),
    "A",
    "older",
  ];
  let requests = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/feed", async (route) => {
    if (++requests > 2) await gate;
    const second = route.request().postDataJSON().feed === savedFeeds[1].url;
    const { items } = timeline(ids);
    return route.fulfill({
      json: { items: items.filter((_, i) => i % 2 === Number(second)) },
    });
  });
  await page.goto("/");
  await expectBottom(page);
  const firstTop = () =>
    page
      .locator("[data-article]")
      .first()
      .evaluate((row) => row.getBoundingClientRect().top + scrollY);
  const before = await firstTop();
  await page.addInitScript(() => {
    if (sessionStorage.getItem("restored")) return;
    sessionStorage.setItem("restored", "yes");
    Object.defineProperty(document, "wasDiscarded", { value: true });
  });
  await page.clock.setFixedTime(new Date("2026-12-09T06:00:00Z"));
  await page.reload();
  const tab = page.getByRole("link", { name: "記事一覧", exact: true });
  await expect(tab.locator(".refresh-indicator")).toBeInViewport();
  await expect(page.getByText("記事を更新中…")).toHaveRole("status");
  expect(await firstTop()).toBe(before);
  await expect(page.getByText(label)).toBeHidden();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  release();
  await expect(page.locator(".refresh-indicator")).toBeHidden();
  await expectBoundary(page, "A");
  await expectBottom(page);
  expect(await saved(page)).toBe("0");

  ids.unshift(...Array.from({ length: 48 }, (_, i) => `new-${i}`));
  await page.clock.setFixedTime(new Date("2026-12-09T10:00:00Z"));
  // プレビュー行の削除後、次のページの描画前に、レイアウト変更に伴う
  // 未処理のスクロールイベントを発火させる。ホイール、タッチ、キーボードの入力はない。
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('[data-article="new-0"]')) return;
      observer.disconnect();
      window.dispatchEvent(new Event("scroll"));
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  await expect.poll(() => saved(page)).toBe("new-0");
  await expectBoundary(page, "0");
  await expect(page.getByText(label)).toBeInViewport();
  await expect(page.locator("[data-article]")).toHaveCount(60);
  expect(requests).toBe(6);
});

const timed = (id: string, seconds = 0) => ({
  ...headline(id),
  publishedAt: new Date(Date.UTC(2025, 2, 1, 0, 0, seconds)).toISOString(),
});

test("uses a cached ID-only head for a tie only after a missing feed recovers", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 730 });
  let phase = 0;
  let requests = 0;
  await page.route("**/api/feed", (route) => {
    requests++;
    if (
      phase === 1 &&
      route.request().postDataJSON().feed === savedFeeds[0].url
    )
      return route.fulfill({ status: 502 });
    const items = phase
      ? [
          timed("new", 1),
          timed("c"),
          timed("a"),
          { ...headline("undated"), publishedAt: "" },
        ]
      : [timed("b")];
    return route.fulfill({ json: { items } });
  });
  await page.goto("/");
  await expect.poll(() => saved(page)).toBe("b");
  // 時刻の記録を導入する前の v9 の一覧と、ID だけの先頭記事の記録。
  await page.evaluate(() =>
    localStorage.removeItem("rss-feed-reader:list-time:v1"),
  );
  phase = 1;
  await page.reload();
  await expect(page.getByText("取得できなかった配信元")).toBeVisible();
  await expect(page.locator(".list-boundary")).toHaveCount(0);
  expect(await saved(page)).toBe("b");
  phase = 2;
  await page.getByRole("button", { name: "再試行" }).click();
  await expectBoundary(page, "a");
  await expect(page.getByText(label)).toBeInViewport();
  expect(requests).toBe(6);
});

test("keeps the saved time beyond 24 hours even if the ID reappears on a later page", async ({
  page,
  context,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-09T04:00:00Z"));
  await page.route("**/api/feed", (route) =>
    route.fulfill({ json: { items: [timed("b")] } }),
  );
  await page.goto("/");
  await expect.poll(() => saved(page)).toBe("b");
  await page.close();
  const reopened = await context.newPage();
  await reopened.clock.setFixedTime(new Date("2026-12-10T05:00:00Z"));
  for (const feed of savedFeeds.slice(0, 2))
    await reopened.route(feed.url, (route) => route.abort());
  let requests = 0;
  const items = Array.from({ length: 46 }, (_, i) =>
    timed(i === 20 ? "A" : String(i), i < 20 ? 20 - i : 19 - i),
  );
  await reopened.route("**/api/feed", (route) => {
    requests++;
    const second = route.request().postDataJSON().feed === savedFeeds[1].url;
    return route.fulfill({
      json: { items: items.filter((_, i) => i % 2 === Number(second)) },
    });
  });
  await reopened.goto("/");
  await expectBoundary(reopened, "A");
  await expectBottom(reopened);
  expect(requests).toBe(2);
  items.push(timed("b", -100));
  await reopened.goto("/?revisit");
  await expect(reopened.locator(".refresh-indicator")).toBeHidden();
  await expectBoundary(reopened, "A");
  await expectBottom(reopened);
  expect(requests).toBe(4);
});

test("a daily reissue with the same URL cannot move yesterday's boundary", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 730 });
  let requests = 0;
  let partial = false;
  const items = [timed("wiretap"), timed("old", -60)];
  const savedTime = () =>
    page.evaluate(
      () =>
        JSON.parse(
          localStorage.getItem("rss-feed-reader:list-time:v1") ?? "null",
        )?.publishedAt,
    );
  await page.route("**/api/feed", (route) => {
    requests++;
    if (partial && route.request().postDataJSON().feed === savedFeeds[1].url)
      return route.fulfill({ status: 502 });
    return route.fulfill({ json: { items } });
  });
  await page.goto("/");
  await expect.poll(savedTime).toBe(timed("wiretap").publishedAt);
  items[0] = timed("wiretap", 86400);
  items.push(timed("new", 3600));
  partial = true;
  await page.reload();
  await expect(page.getByText("取得できなかった配信元")).toBeVisible();
  await expect(page.locator(".list-boundary")).toHaveCount(0);
  expect(await savedTime()).toBe(timed("wiretap").publishedAt);
  partial = false;
  await page.getByRole("button", { name: "再試行" }).click();
  await expectBoundary(page, "old");
  expect(await savedTime()).toBe(items[0].publishedAt);
  await page.goto("/?revisit");
  await expect(page.locator(".refresh-indicator")).toBeHidden();
  await expectBoundary(page, "old");
  await page.reload();
  await expectBoundary(page, "wiretap");
  items[0] = timed("wiretap", 172800);
  await page.reload();
  await expectBoundary(page, "new");
  expect(requests).toBe(12);
});

test("keeps the displayed boundary on feed tab refreshes until a real reload", async ({
  page,
}) => {
  let requests = 0;
  const items = [timed("wiretap"), timed("old", -60)];
  await page.route("**/api/feed", (route) => {
    requests++;
    return route.fulfill({ json: { items } });
  });
  await page.goto("/");
  await expect.poll(() => saved(page)).toBe("wiretap");
  await page.reload();
  await expectBoundary(page, "wiretap");
  const marker = () =>
    page.evaluate(() => localStorage.getItem("rss-feed-reader:list-time:v1"));
  const original = await marker();
  const start = await page.evaluate(() => Date.now());

  async function switchTabs(minutes: number, expected: number) {
    await page.getByRole("link", { name: "フィード管理" }).click();
    await expect(page.getByRole("textbox")).toBeVisible();
    await page.evaluate(
      (now) => {
        Date.now = () => now;
      },
      start + minutes * 60_000,
    );
    await page.getByRole("link", { name: "記事一覧" }).click();
    await expect(page.locator('.headlines[aria-busy="false"]')).toBeVisible();
    expect(requests).toBe(expected);
    expect(await marker()).toBe(original);
  }

  await switchTabs(1, 4);
  await expectBoundary(page, "wiretap");
  await switchTabs(16, 6);
  await expectBoundary(page, "wiretap");
  items.unshift(timed("new", 60));
  await switchTabs(32, 8);
  await expectBoundary(page, "wiretap");
  items[1] = timed("wiretap", 86400);
  await switchTabs(48, 10);
  await expectBoundary(page, "old");
  await switchTabs(49, 10);
  await expectBoundary(page, "old");
  await page.reload();
  await expect.poll(marker).not.toBe(original);
  await expectBoundary(page, "old");
  await page.reload();
  await expectBoundary(page, "wiretap");
  expect(requests).toBe(14);
});
