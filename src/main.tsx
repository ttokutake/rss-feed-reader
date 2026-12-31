import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { loadCached } from "./cache";
import { FeedManager } from "./FeedManager";
import { lastList, type ReaderPage, saveLastList } from "./last-list";
import {
  listBoundary,
  locateBoundary,
  readHead,
  saveHead,
} from "./list-boundary";
import { type Headline, NEWS_TTL, type News } from "./news";
import {
  createReader,
  type Subscription,
  subscriptionKey,
  subscriptions,
} from "./subscriptions";
import {
  LanguageControl,
  TranslatedText,
  TranslationProvider,
  useTranslationAvailable,
} from "./translation";
import "./style.css";

// タブの切り替えや記事への移動の前に、初回のナビゲーション情報を記録する。
const [navigation] = performance.getEntriesByType("navigation");
const listReload =
  (navigation as PerformanceNavigationTiming | undefined)?.type === "reload" &&
  !("wasDiscarded" in document && document.wasDiscarded) &&
  document.visibilityState === "visible" &&
  location.hash !== "#feeds" &&
  !historyArticle();

type ViewBoundary = Pick<ReaderPage, "boundary" | "boundaryTime">;

function useNews(
  scope: string,
  retained: ViewBoundary | undefined,
  load: (retry: boolean) => Promise<{ page: ReaderPage; ordered: Headline[] }>,
  snapshotId?: string,
  previous: string | null = null,
  after?: string,
) {
  const refreshOnMount = !after && !retained;
  const key = `${scope}|${after ?? ""}`;
  const [value, setValue] = useState(() =>
    refreshOnMount ? lastList(key) : undefined,
  );
  const [status, setStatus] = useState<
    "loading" | "updating" | "ready" | "error"
  >(value ? "updating" : "loading");
  const [attempt, setAttempt] = useState(0);

  const headlines = useRef<HTMLUListElement>(null);
  const anchor = useRef<{ row: Element; top: number } | undefined>(undefined);
  useLayoutEffect(() => {
    const saved = anchor.current;
    anchor.current = undefined;
    if (
      value &&
      (status === "ready" || status === "error") &&
      saved?.row.isConnected
    )
      window.scrollBy(0, saved.row.getBoundingClientRect().top - saved.top);
  }, [value, status]);

  const refresh = useRef(refreshOnMount);
  const cached = useRef(value);
  const initial = useRef({ previous, retained });
  useLayoutEffect(() => {
    let active = true;
    function keepPosition() {
      if (!refresh.current || window.scrollY <= 0 || !headlines.current) return;
      const row =
        Array.from(headlines.current.children).find(
          (item) => item.getBoundingClientRect().bottom > 0,
        ) ?? headlines.current;
      anchor.current = { row, top: row.getBoundingClientRect().top };
    }
    loadCached<ReaderPage>(
      key,
      NEWS_TTL,
      async () => {
        const { page, ordered } = await load(attempt > 0);
        if (after) return page;
        const { previous, retained } = initial.current;
        const complete = isComplete(page);
        const marker = retained
          ? locateBoundary(
              retained.boundary,
              retained.boundaryTime,
              ordered,
              complete,
            )
          : listBoundary(
              scope,
              previous,
              cached.current,
              ordered,
              complete,
              listReload && attempt === 0,
            );
        return { ...page, ...marker };
      },
      (data, state) => {
        if (!active || (state === "stale" && !data.items.length)) return;
        if (state === "stale") cached.current = data;
        if (state === "updated") keepPosition();
        setValue(data);
        setStatus(state === "stale" ? "updating" : "ready");
      },
      isComplete,
      refresh.current || attempt > 0,
      snapshotId,
    ).catch(() => {
      if (active) {
        keepPosition();
        setStatus("error");
      }
    });
    return () => {
      active = false;
    };
  }, [key, scope, attempt, load, snapshotId, after]);

  return {
    headlines,
    value,
    status,
    retrying: attempt > 0 && (status === "loading" || status === "updating"),
    retry: () => {
      setStatus(value ? "updating" : "loading");
      setAttempt(attempt + 1);
    },
  };
}

type ListRequest = Pick<ReturnType<typeof useNews>, "retry" | "retrying">;

function RequestStatus({
  news,
  list,
  feeds,
  first,
}: {
  news: ReturnType<typeof useNews>;
  list: ListRequest;
  feeds: Subscription[];
  first: boolean;
}) {
  const { status, value } = news;
  const retrying = list.retrying && (first || status === "error");
  const empty = first && !value?.items.length;
  const failed = first && status === "ready" ? value?.unavailable : undefined;
  if (status === "ready" && !failed?.length)
    return empty ? <p>表示できる記事はありません。</p> : null;

  if (first && !empty && status === "updating" && !retrying)
    return (
      <div className="news-announcement" role="status">
        記事を更新中…
      </div>
    );

  const notice = retrying || status === "error" || Boolean(failed?.length);
  let message = status === "loading" ? "読み込み中…" : "更新中…";
  let detail = "";
  if (failed?.length) {
    message = "取得できなかった配信元";
    if (failed.length > 1) message += `（${failed.length}件）`;
    detail = failed
      .map((url) => feeds.find((feed) => feed.url === url)?.title || url)
      .join("、");
  } else if (status === "error" && !retrying) {
    if (empty) {
      message = "記事を取得できませんでした";
      detail = "しばらくしてからもう一度お試しください。";
    } else if (value?.items.length) {
      message = "記事を更新できませんでした";
      detail = "前回の記事を表示しています";
    } else {
      message = "続きを取得できませんでした";
    }
  }

  return (
    <div
      className={
        notice ? (empty ? "empty news-notice" : "news-notice") : undefined
      }
    >
      <div role="status" aria-atomic="true">
        {notice ? <strong>{message}</strong> : <p>{message}</p>}
        {detail && (
          <span className="news-detail" title={detail}>
            {detail}
          </span>
        )}
      </div>
      {notice && (
        <button
          type="button"
          className="news-retry"
          aria-disabled={retrying}
          onClick={retrying ? undefined : list.retry}
        >
          再試行
        </button>
      )}
    </div>
  );
}

const date = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  dateStyle: "medium",
  timeStyle: "short",
});

function Metadata({ item }: { item: Headline }) {
  return (
    <p className="metadata">
      {item.publisher}{" "}
      {item.publishedAt && (
        <time dateTime={item.publishedAt}>
          {date.format(new Date(item.publishedAt))}
        </time>
      )}
    </p>
  );
}

function ArticleImage({ url }: { url?: string }) {
  const [failed, setFailed] = useState(false);
  if (!url || failed)
    return <span aria-hidden="true" className="article-image no-image" />;
  return (
    <img
      className="article-image"
      loading="lazy"
      src={url}
      alt=""
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

function HeadlineThumbnail({ url }: { url?: string }) {
  const slot = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = slot.current;
    if (!element || !url) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && entry.intersectionRatio > 0) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.01 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [url]);

  if (!url || failed)
    return <span aria-hidden="true" className="headline-thumbnail no-image" />;
  return (
    <span className="headline-thumbnail" ref={slot} aria-hidden="true">
      {visible && (
        <img
          src={url}
          loading="lazy"
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      )}
    </span>
  );
}

function ArticleView({ item }: { item: Headline }) {
  const [showOriginal, setShowOriginal] = useState(false);
  const canTranslate = useTranslationAvailable() && item.language === "en";
  const translate = canTranslate && !showOriginal;
  const paragraphs = item.summary?.split("\n").filter(Boolean) ?? [];
  return (
    <article>
      <h2>
        <TranslatedText text={item.title} enabled={translate} />
      </h2>
      {item.language === "en" && (
        <LanguageControl
          article
          original={showOriginal}
          onChange={setShowOriginal}
        />
      )}
      <Metadata item={item} />
      {paragraphs.length > 0 && (
        <p className="metadata">RSS配信分を表示しています。</p>
      )}
      <ArticleImage key={item.thumbnailUrl} url={item.thumbnailUrl} />
      {!paragraphs.length && <p>本文は配信元でご覧ください。</p>}
      {paragraphs.map((paragraph, index, paragraphs) => (
        <p
          key={
            paragraph +
            ":" +
            paragraphs.slice(0, index).filter((text) => text === paragraph)
              .length
          }
        >
          <TranslatedText text={paragraph} enabled={translate} />
        </p>
      ))}
      <footer>
        <a href={item.url} rel="noreferrer">
          配信元で記事を読む <span aria-hidden="true">↗</span>
        </a>
      </footer>
    </article>
  );
}

const isComplete = (news: News) =>
  news.items.length > 0 && news.unavailable.length === 0;

// 初回の読み込みは先頭ページを含めて3ページまでに制限する。
const initialPages = 3;
type Alignment = {
  preview: { current: { row: HTMLElement; bottom: number } | undefined };
  remaining: number;
  stop: () => void;
};

function useInitialAlignment() {
  // 破棄されたタブがバックグラウンドで再読み込みされると、表示領域のサイズがゼロのことがある。
  const [ready, setReady] = useState(() => window.innerHeight > 0);
  const [active, setActive] = useState(true);
  const preview = useRef<{ row: HTMLElement; bottom: number } | undefined>(
    undefined,
  );
  const stop = useCallback(() => setActive(false), []);
  useLayoutEffect(() => {
    if (!active) return;
    if (!ready) {
      const wake = () => setReady(window.innerHeight > 0);
      window.addEventListener("resize", wake);
      wake();
      return () => window.removeEventListener("resize", wake);
    }
    const controller = new AbortController();
    const options = { passive: true, signal: controller.signal };
    for (const event of ["wheel", "touchmove", "pointerdown"]) {
      window.addEventListener(event, stop, options);
    }
    window.addEventListener(
      "scroll",
      () => {
        // 操作部の読み込み中も、ブラウザのスクロールアンカリングでプレビューの位置が保たれることがある。
        const saved = preview.current;
        // プレビューの差し替えに伴うスクロールイベントが、2ページ目や3ページ目の描画中に届くことがある。
        if (saved && !saved.row.isConnected) return;
        if (
          !saved ||
          Math.abs(saved.row.getBoundingClientRect().bottom - saved.bottom) > 1
        )
          stop();
      },
      options,
    );
    window.addEventListener(
      "keydown",
      (event) => {
        if (
          [
            "ArrowUp",
            "ArrowDown",
            "PageUp",
            "PageDown",
            "Home",
            "End",
            " ",
          ].includes(event.key)
        )
          stop();
      },
      options,
    );
    return () => controller.abort();
  }, [active, ready, stop]);
  return active && ready
    ? { preview, remaining: initialPages, stop }
    : undefined;
}

function NextNewsPage({
  list,
  alignment,
  previous,
  after,
  snapshotId,
  open,
  translate,
}: {
  alignment?: Alignment;
  previous: string | null;
  list: ListRequest;
  after: string;
  snapshotId?: string;
  open: (item: Headline) => void;
  translate: boolean;
}) {
  const marker = useRef<HTMLDivElement>(null);
  const [load, setLoad] = useState(false);
  const preload = Boolean(alignment);
  useEffect(() => {
    if (preload) setLoad(true);
  }, [preload]);
  useEffect(() => {
    const element = marker.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && entry.intersectionRatio > 0) {
          setLoad(true);
          observer.disconnect();
        }
      },
      { threshold: 0.01 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return load ? (
    <NewsView
      list={list}
      alignment={alignment}
      previous={previous}
      snapshotId={snapshotId}
      after={after}
      open={open}
      translate={translate}
    />
  ) : (
    <div ref={marker} className="news-page-marker" aria-hidden="true" />
  );
}

const ReaderContext = createContext<{
  reader: ReturnType<typeof createReader>;
  feeds: Subscription[];
  onFailures: (failures: string[]) => void;
} | null>(null);

function NewsView({
  list,
  alignment,
  previous,
  onHead,
  retained,
  after,
  snapshotId,
  open,
  translate,
}: {
  alignment?: Alignment;
  previous: string | null;
  list?: ListRequest;
  onHead?: (page: ReaderPage) => void;
  retained?: ViewBoundary;
  after?: string;
  snapshotId?: string;
  open: (item: Headline) => void;
  translate: boolean;
}) {
  const context = useContext(ReaderContext);
  if (!context) throw new Error("Missing reader");
  const { reader, onFailures, feeds } = context;
  const load = useMemo(
    () => (retry: boolean) => reader.load(after, retry, snapshotId),
    [reader, after, snapshotId],
  );
  const news = useNews(reader.key, retained, load, snapshotId, previous, after);
  useEffect(() => {
    if (after) return;
    if (news.status === "error") onFailures(feeds.map((f) => f.url));
    else if (news.status === "ready" && news.value)
      onFailures(news.value.unavailable);
  }, [after, onFailures, news.status, news.value, feeds]);
  const next = news.value?.nextCursor;
  const items = news.value?.items;
  const head = news.status === "ready" ? items?.[0]?.id : undefined;
  const save =
    head && news.value && isComplete(news.value) ? onHead : undefined;
  useLayoutEffect(() => {
    if (news.value && save) save(news.value);
  }, [news.value, save]);
  const boundary =
    after || !previous
      ? previous
      : news.value?.boundaryHidden
        ? null
        : (news.value?.approximate ??
          news.value?.boundary ??
          (items?.[0]?.id === previous ? null : previous));
  const found = boundary && items?.some((item) => item.id === boundary);
  const card = useRef<HTMLLIElement>(null);
  const stop = alignment?.stop;
  const preview = alignment?.preview;
  useLayoutEffect(() => {
    if (
      preview &&
      !after &&
      news.status === "updating" &&
      found &&
      card.current
    ) {
      card.current.scrollIntoView({ block: "end", behavior: "instant" });
      preview.current = {
        row: card.current,
        bottom: card.current.getBoundingClientRect().bottom,
      };
    }
  }, [preview, after, news.status, found]);
  const canContinue = Boolean(next && alignment && alignment.remaining > 1);
  useLayoutEffect(() => {
    if (!stop || news.status === "loading" || news.status === "updating")
      return;
    if (save) return;
    if (!head || !boundary) {
      stop();
      return;
    }
    if (found && card.current) {
      card.current.scrollIntoView({ block: "end", behavior: "instant" });
      stop();
    } else if (!canContinue) {
      if (preview?.current) window.scrollTo(0, 0);
      stop();
    }
  }, [stop, news.status, head, save, boundary, canContinue, found, preview]);

  return (
    <>
      <RequestStatus
        news={news}
        list={list ?? news}
        feeds={feeds}
        first={!after}
      />
      <ul
        ref={news.headlines}
        className="headlines"
        aria-busy={!after && news.status === "updating"}
      >
        {items?.map((item) => (
          <li
            key={item.id}
            ref={item.id === boundary ? card : undefined}
            data-article={item.id}
          >
            {item.id === boundary && (
              <div className="list-boundary">前回ここまで</div>
            )}
            <button type="button" onClick={() => open(item)}>
              <HeadlineThumbnail
                key={item.thumbnailUrl}
                url={item.thumbnailUrl}
              />
              <span>
                <TranslatedText
                  text={item.title}
                  enabled={translate && item.language === "en"}
                />
              </span>
            </button>
            <Metadata item={item} />
          </li>
        ))}
      </ul>
      {next && (
        <NextNewsPage
          list={list ?? news}
          alignment={
            alignment && canContinue && head && boundary && !found
              ? { ...alignment, remaining: alignment.remaining - 1 }
              : undefined
          }
          previous={found ? null : boundary}
          snapshotId={news.value?.snapshotId}
          after={next}
          open={open}
          translate={translate}
        />
      )}
    </>
  );
}

function historyArticle(): Headline | undefined {
  return history.state?.rssFeedArticle ?? history.state?.basketballArticle;
}

function App() {
  const alignment = useInitialAlignment();
  const [feeds, setFeeds] = useState(subscriptions);
  const [failed, setFailed] = useState<string[]>([]);
  const [manage, setManage] = useState(() => location.hash === "#feeds");
  const reader = useMemo(() => createReader(feeds), [feeds]);
  // 一部の取得に失敗しても境界は復元できるが、境界を進めるのは全件取得に成功したときだけ。
  const [previous, setPrevious] = useState(readHead);
  // 管理タブから戻ったときは、次回用に保存した先頭ではなく、表示中の境界を使う。
  const [retained, setRetained] = useState<ViewBoundary>();
  function rememberHead(page: ReaderPage) {
    try {
      // 別のタブが先に保存した先頭記事や購読先の組み合わせが異なる場合は上書きしない。
      if (
        readHead() === previous &&
        subscriptionKey(subscriptions()) === reader.key
      ) {
        saveHead(reader.key, page);
        saveLastList(`${reader.key}|`, page);
      }
      setRetained({ boundary: page.boundary, boundaryTime: page.boundaryTime });
    } catch {
      setRetained({});
    }
  }
  const canTranslate = useTranslationAvailable();
  const [showOriginal, setShowOriginal] = useState(false);
  const [article, setArticle] = useState(historyArticle);

  useEffect(() => {
    const restore = () => {
      setArticle(historyArticle());
      setManage(location.hash === "#feeds");
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  const listPosition = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (article) window.scrollTo(0, 0);
    else if (listPosition.current !== undefined) {
      window.scrollTo(0, listPosition.current);
      listPosition.current = undefined;
    }
  }, [article]);

  function openArticle(item: Headline) {
    listPosition.current = window.scrollY;
    alignment?.stop();
    history.pushState({ rssFeedArticle: item }, "");
    setArticle(item);
  }

  return (
    <main>
      {article && <ArticleView key={article.id} item={article} />}
      <div hidden={Boolean(article)}>
        <header className="reader-header">
          <nav aria-label="メイン">
            <a href="#news" aria-current={!manage ? "page" : undefined}>
              <span className="refresh-indicator" aria-hidden="true" />
              記事一覧
            </a>
            <a href="#feeds" aria-current={manage ? "page" : undefined}>
              フィード管理
            </a>
          </nav>
          {!manage && feeds.length > 0 && (
            <LanguageControl
              original={showOriginal}
              onChange={setShowOriginal}
            />
          )}
        </header>
        {manage ? (
          <FeedManager
            feeds={feeds}
            failed={failed}
            onChange={(next) => {
              alignment?.stop();
              setFeeds(next);
              setPrevious(readHead());
              setRetained(undefined);
              setFailed((current) =>
                current.filter((url) => next.some((f) => f.url === url)),
              );
            }}
          />
        ) : feeds.length === 0 ? (
          <section className="empty">
            <h2>購読中のフィードはありません</h2>
            <p>読みたいRSS・AtomのURLを追加すると、ここに記事が並びます。</p>
            <a href="#feeds">フィード管理を開く</a>
          </section>
        ) : (
          <ReaderContext.Provider
            value={{ reader, feeds, onFailures: setFailed }}
          >
            <NewsView
              key={reader.key}
              onHead={retained ? undefined : rememberHead}
              retained={retained}
              alignment={alignment}
              previous={retained ? (retained.boundary ?? null) : previous}
              open={openArticle}
              translate={canTranslate && !showOriginal}
            />
          </ReaderContext.Provider>
        )}
      </div>
    </main>
  );
}

history.scrollRestoration = "manual";
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <TranslationProvider>
      <App />
    </TranslationProvider>,
  );
