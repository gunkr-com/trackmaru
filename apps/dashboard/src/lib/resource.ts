// One request per input set: loading → ready | error, with reload. A response for earlier inputs (or after
// unmount) is ignored, so a slow old request never replaces the current screen (DSH-m04 live guard pattern).
import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react';

/** loading.stale = the last ready value while a reload runs (undefined on the first load or after new inputs). */
export type ResourceState<T> = { kind: 'loading'; stale?: T } | { kind: 'error'; error: unknown } | { kind: 'ready'; value: T };

export function useResource<T>(fetcher: () => Promise<T>, deps: DependencyList): { state: ResourceState<T>; reload: () => void } {
  const [state, setState] = useState<ResourceState<T>>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the caller's deps define when to refetch
  const run = useCallback(fetcher, deps);

  // Inputs changed → drop the old value (it belongs to other inputs); same inputs reloaded → keep it as stale.
  const lastRun = useRef(run);
  useEffect(() => {
    let live = true;
    const sameInputs = lastRun.current === run;
    lastRun.current = run;
    setState((prev) => ({ kind: 'loading', stale: sameInputs && prev.kind === 'ready' ? prev.value : sameInputs && prev.kind === 'loading' ? prev.stale : undefined }));
    run().then(
      (value) => {
        if (live) setState({ kind: 'ready', value });
      },
      (error: unknown) => {
        if (live) setState({ kind: 'error', error });
      },
    );
    return () => {
      live = false;
    };
  }, [run, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, reload };
}
