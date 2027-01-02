/** Loaded picture faces by id: a value, `false` once it failed, or nothing yet. A failure is kept until retried, so a
 *  remount (or the 10 pm clock) neither flashes Upright nor asks again. */
export function createFaceStore<K extends string, V>(loader: (id: K) => Promise<V>) {
  const done = new Map<K, V | false>();
  const pending = new Set<K>();
  const listeners = new Set<() => void>();
  const tell = () => listeners.forEach((l) => l());
  const put = (id: K, value: V | false) => {
    pending.delete(id);
    done.set(id, value);
    tell();
  };
  const load = (id: K) => {
    if (done.has(id) || pending.has(id)) return;
    pending.add(id);
    loader(id).then((value) => put(id, value), () => put(id, false));
  };
  return {
    get: (id: K) => done.get(id),
    load,
    /** The face threw while drawing. */
    fail: (id: K) => put(id, false),
    retry(id: K) {
      if (done.get(id) !== false) return;
      done.delete(id);
      tell();
      load(id);
    },
    subscribe(onChange: () => void) {
      listeners.add(onChange);
      return () => void listeners.delete(onChange);
    },
  };
}
