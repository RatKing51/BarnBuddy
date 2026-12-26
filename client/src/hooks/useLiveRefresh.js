import { useEffect, useRef } from "react";

export const LIVE_REFRESH_INTERVAL_MS = 10_000;

export function useLiveRefresh(
  refresh,
  { enabled = true, intervalMs = LIVE_REFRESH_INTERVAL_MS, wakeEvent } = {}
) {
  const refreshRef = useRef(refresh);

  useEffect(() => {
    refreshRef.current = refresh;
  }, [refresh]);

  useEffect(() => {
    if (!enabled) return undefined;

    let inFlight = false;
    let cancelled = false;
    let queued = false;

    async function runRefresh() {
      if (cancelled || document.visibilityState === "hidden") return;
      if (inFlight) {
        queued = true;
        return;
      }
      inFlight = true;
      try {
        await refreshRef.current?.();
      } finally {
        inFlight = false;
        if (queued && !cancelled) {
          queued = false;
          runRefresh();
        }
      }
    }

    function handleVisibilityChange() {
      if (document.visibilityState === "visible") runRefresh();
    }

    const timer = window.setInterval(runRefresh, Math.max(5_000, intervalMs));
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", runRefresh);
    window.addEventListener("online", runRefresh);
    window.addEventListener("pageshow", runRefresh);
    if (wakeEvent) window.addEventListener(wakeEvent, runRefresh);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", runRefresh);
      window.removeEventListener("online", runRefresh);
      window.removeEventListener("pageshow", runRefresh);
      if (wakeEvent) window.removeEventListener(wakeEvent, runRefresh);
    };
  }, [enabled, intervalMs, wakeEvent]);
}
