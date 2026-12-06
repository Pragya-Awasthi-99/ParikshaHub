import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation } from 'react-router-dom';

export const LOADING_DELAY_MS = 100;

type ActivityListener = (delta: number) => void;
const activityListeners = new Set<ActivityListener>();
let activeTrackedRequests = 0;

export function notifyTrackedRequestStart(): () => void {
  activeTrackedRequests += 1;
  for (const listener of activityListeners) {
    listener(1);
  }
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    activeTrackedRequests = Math.max(0, activeTrackedRequests - 1);
    for (const listener of activityListeners) {
      listener(-1);
    }
  };
}

/**
 * Returns true only once `pending` remains true past `delayMs` (100ms default).
 * Sub-100ms operations never trigger visible loading indicators.
 */
export function useDelayedPending(pending: boolean, delayMs = LOADING_DELAY_MS): boolean {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!pending) {
      setVisible(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setVisible(true);
    }, delayMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [pending, delayMs]);

  return visible;
}

/**
 * Manages abortable async fetches with request-sequence ordering,
 * initial-vs-refresh separation, and unmount cleanup.
 */
export function useAbortableLoader() {
  const controllerRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controllerRef.current?.abort();
    };
  }, []);

  const begin = useCallback(() => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    seqRef.current += 1;
    const seq = seqRef.current;
    return {
      signal: controller.signal,
      isCurrent: () => mountedRef.current && seqRef.current === seq && !controller.signal.aborted,
    };
  }, []);

  const cancel = useCallback(() => {
    seqRef.current += 1;
    controllerRef.current?.abort();
  }, []);

  return useMemo(() => ({ begin, cancel }), [begin, cancel]);
}

interface LoadingContextValue {
  pendingCount: number;
  visible: boolean;
  startPending: () => () => void;
}

const LoadingContext = createContext<LoadingContextValue>({
  pendingCount: 0,
  visible: false,
  startPending: () => () => undefined,
});

export function LoadingProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const [manualCount, setManualCount] = useState(0);
  const [networkCount, setNetworkCount] = useState(() => activeTrackedRequests);
  const [routeTransitioning, setRouteTransitioning] = useState(false);
  const prevPathRef = useRef(`${location.pathname}${location.search}`);

  useEffect(() => {
    const listener: ActivityListener = () => {
      setNetworkCount(activeTrackedRequests);
    };
    activityListeners.add(listener);
    setNetworkCount(activeTrackedRequests);
    return () => {
      activityListeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    const nextPath = `${location.pathname}${location.search}`;
    if (prevPathRef.current === nextPath) return;
    prevPathRef.current = nextPath;
    // Brief navigation pending window; only displays bar if network or transition exceeds 100ms
    setRouteTransitioning(true);
    const done = window.setTimeout(() => {
      setRouteTransitioning(false);
    }, 180);
    return () => {
      window.clearTimeout(done);
    };
  }, [location.pathname, location.search]);

  const startPending = useCallback(() => {
    setManualCount((c) => c + 1);
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      setManualCount((c) => Math.max(0, c - 1));
    };
  }, []);

  const totalPending = manualCount + networkCount + (routeTransitioning ? 1 : 0);
  const visible = useDelayedPending(totalPending > 0, LOADING_DELAY_MS);

  const value = useMemo<LoadingContextValue>(
    () => ({ pendingCount: totalPending, visible, startPending }),
    [totalPending, visible, startPending],
  );

  return (
    <LoadingContext.Provider value={value}>
      {visible && (
        <div
          className="ph-top-progress"
          role="progressbar"
          aria-label="Loading requested content"
          aria-valuetext="Loading"
        >
          <div className="ph-top-progress-bar" />
        </div>
      )}
      {children}
    </LoadingContext.Provider>
  );
}

export function useGlobalLoading(): LoadingContextValue {
  return useContext(LoadingContext);
}
