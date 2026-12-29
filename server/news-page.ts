import type { Headline, News } from "../src/news.ts";

export function cursor(item: Pick<Headline, "id" | "publishedAt">) {
  return `${item.publishedAt}/${item.id}`;
}

export function firstAfter(items: Headline[], point: string) {
  return items.findIndex((item) => cursor(item) < point);
}

export function newsSnapshot(items: Headline[], unavailable: string[]) {
  const urls = new Set<string>();
  const sorted = [...items]
    .sort((left, right) => {
      const a = cursor(left);
      const b = cursor(right);
      return a === b ? 0 : a > b ? -1 : 1;
    })
    .filter((item) => {
      if (urls.has(item.url)) return false;
      urls.add(item.url);
      return true;
    });
  return {
    items: sorted,
    page(after?: string, pageSize = 20): News {
      const start = after ? firstAfter(sorted, after) : 0;
      const page = start < 0 ? [] : sorted.slice(start, start + pageSize);
      const last = page.at(-1);
      return {
        items: page,
        unavailable,
        nextCursor:
          last && start + pageSize < sorted.length ? cursor(last) : undefined,
      };
    },
  };
}
