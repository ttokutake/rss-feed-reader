import type { Source } from "./rss";

// 従来の記事 ID、カテゴリ、表示名の維持専用。中継の許可リストには使わない。
export const sources: readonly Source[] = [
  {
    id: "basketballking-b-league",
    league: "Bリーグ",
    publisher: "バスケットボールキング",
    feedUrl: "https://basketballking.jp/feed",
    articleOrigin: "https://basketballking.jp",
    articlePathPrefix: "/news/",
    categories: ["Bリーグ", "B.PREMIER", "B.ONE", "B.NEXT"],
  },
  {
    id: "basketballking-nba",
    league: "NBA",
    publisher: "バスケットボールキング",
    feedUrl: "https://basketballking.jp/news/world/nba/feed",
    articleOrigin: "https://basketballking.jp",
    articlePathPrefix: "/news/",
  },
  {
    id: "basket-count",
    league: "Bリーグ",
    publisher: "バスケット・カウント",
    feedUrl: "https://basket-count.com/category/b-league/feed",
    articleOrigin: "https://basket-count.com",
    articlePathPrefix: "/article/detail/",
  },
  {
    id: "basket-count-nba",
    league: "NBA",
    publisher: "バスケット・カウント",
    feedUrl: "https://basket-count.com/category/nba-nba/feed",
    articleOrigin: "https://basket-count.com",
    articlePathPrefix: "/article/detail/",
  },
];
