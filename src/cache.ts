type Entry<T> = { savedAt: number; value: T; scope?: string };
type Listener<T> = (value: T, state: "cached" | "updated" | "stale") => void;
const prefix = "rss-feed-reader:v9:";
const pending = new Map<string, Promise<unknown>>();

function read<T>(key: string): Entry<T> | undefined {
  try {
    const entry = JSON.parse(sessionStorage.getItem(prefix + key) ?? "null");
    if (entry && Number.isFinite(entry.savedAt) && "value" in entry)
      return entry;
  } catch {
    // ストレージが使えない場合や、古い形式のデータが残っている場合がある。
  }
}

export async function loadCached<T>(
  key: string,
  ttl: number,
  fetchValue: () => Promise<T>,
  publish: Listener<T>,
  canCache: (value: T) => boolean = () => true,
  forceRefresh = false,
  scope?: string,
): Promise<void> {
  // キーごとに保存先は1つとし、別のスナップショットのページは再利用しない。
  const entry = read<T>(key);
  const cached = entry?.scope === scope ? entry : undefined;
  const age = cached ? Date.now() - cached.savedAt : Infinity;
  const fresh = !forceRefresh && age >= 0 && age < ttl;
  if (cached) publish(cached.value, fresh ? "cached" : "stale");
  if (fresh) return;

  const requestKey = JSON.stringify([key, scope]);
  let request = pending.get(requestKey) as Promise<T> | undefined;
  if (!request) {
    request = Promise.resolve()
      .then(fetchValue)
      .then((value) => {
        if (canCache(value)) {
          try {
            sessionStorage.setItem(
              prefix + key,
              JSON.stringify({ savedAt: Date.now(), value, scope }),
            );
          } catch {
            // ストレージが満杯でも無効でも、記事は読めるようにする。
          }
        }
        return value;
      })
      .finally(() => pending.delete(requestKey));
    pending.set(requestKey, request);
  }

  publish(await request, "updated");
}
