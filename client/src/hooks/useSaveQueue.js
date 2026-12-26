import { useCallback, useRef } from "react";
import { useAuth } from "../context/AuthContext";

// Finish saves in input order, even when the user has moved to another
// screen. A queued save must never run under a newly selected account.
export function useSaveQueue() {
  const { isCurrentSession } = useAuth();
  const tail = useRef(Promise.resolve());
  return useCallback(work => {
    const task = tail.current.then(() => isCurrentSession() && work());
    tail.current = task.catch(() => {});
    return task;
  }, [isCurrentSession]);
}
