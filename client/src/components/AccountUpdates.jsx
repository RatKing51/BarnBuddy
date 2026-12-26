import { useEffect, useRef, useState } from "react";
import { Outlet, useLocation } from "react-router";
import { useAuth } from "../context/AuthContext";
import { API_URL } from "../config/env";
import { useLiveRefresh } from "../hooks/useLiveRefresh";
import { ACCOUNT_CHANGE, RECORD_CONFLICT } from "../api/axios";

export default function AccountUpdates({ initialRevision }) {
  const { authFetch, refreshBackendUser } = useAuth();
  const location = useLocation();
  const pathname = location.pathname.replace(/\/$/, "");
  const { search } = location;
  const params = new URLSearchParams(search);
  const view = params.get("view") || "general";
  const browsingHerd = pathname === "/dashboard/animals" || pathname === "/dashboard" && view === "general";
  const preserveView = browsingHerd || pathname === "/dashboard/ffa-projects";
  const scope = [pathname, view, params.get("herd"), params.get("record")].join("|");
  const region = useRef(null);
  const editedScope = useRef(null);
  const applied = useRef(initialRevision ?? 0);
  const editCount = useRef(0);
  const reloadCount = useRef(0);
  const [pending, setPending] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [reloadFailed, setReloadFailed] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [editorKey, setEditorKey] = useState(0);

  useEffect(() => {
    function handleConflict() {
      editedScope.current = scope;
      setPending(true);
    }
    window.addEventListener(RECORD_CONFLICT, handleConflict);
    return () => window.removeEventListener(RECORD_CONFLICT, handleConflict);
  }, [scope]);

  useEffect(() => { editedScope.current = null; }, [scope]);

  function currentView() {
    return region.current?.dataset.scope === scope && document.visibilityState !== "hidden";
  }

  function hasDraft() {
    return editedScope.current === scope ||
      region.current?.querySelector("dialog[open], [role='dialog'], [data-account-draft=true], [data-bulk-selection]") ||
      (region.current?.contains(document.activeElement) &&
       document.activeElement.matches("input, select, textarea, [contenteditable=true]"));
  }

  async function apply(revision, manual = false) {
    const edits = editCount.current;
    const reloads = reloadCount.current;
    const mayApply = () => {
      if (!currentView() || reloads !== reloadCount.current) return false;
      // A user may start typing while /auth/me is in flight.
      if (editCount.current !== edits || (!manual && hasDraft())) {
        setPending(true);
        return false;
      }
      return true;
    };
    if (!mayApply()) return;
    const data = await refreshBackendUser({ mayApply, signal: AbortSignal.timeout(15_000) });
    if (!data || !mayApply()) return;

    applied.current = data.user.accountRevision ?? revision;
    editedScope.current = null;
    setPending(false);
    setReloadFailed(false);
    setRefreshKey(key => key + 1);
    if (!preserveView) setEditorKey(key => key + 1);
  }

  async function reload() {
    reloadCount.current++;
    setReloading(true);
    try {
      await apply(applied.current, true);
    } catch {
      setReloadFailed(true);
    } finally {
      setReloading(false);
    }
  }

  useLiveRefresh(async () => {
    const reloads = reloadCount.current;
    try {
      const response = await authFetch(`${API_URL}/auth/account-revision`, {
        cache: "no-store", signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) return;
      const { revision } = await response.json();
      if (!currentView() || reloads !== reloadCount.current || !Number.isSafeInteger(revision) || revision <= applied.current) return;
      await apply(revision);
    } catch {
      // Don't advance the revision on failure. Retry on the next poll or reconnect.
    }
  }, { enabled: !reloading, wakeEvent: ACCOUNT_CHANGE });

  function markEditing(event) {
    editCount.current++;
    if (!browsingHerd && !event.target.closest("[data-account-draft]")) editedScope.current = scope;
  }

  return (
    <div ref={region} data-scope={scope} className="contents" onInputCapture={markEditing} onChangeCapture={markEditing}>
      {pending && <aside className="flex flex-wrap items-center justify-center gap-3 bg-slate-900 px-4 py-2 text-sm text-white print:hidden" aria-label="Account updates">
        <span role="status">{reloadFailed ? "Couldn’t reload. Your edits are still here. Try again." : "Another session saved changes. Reloading replaces any unsaved edits."}</span>
        <button className="rounded border border-slate-400 px-3 py-2" type="button" disabled={reloading}
          onMouseDown={event => event.preventDefault()} onClick={reload}>
          {reloading ? "Reloading…" : "Reload saved data"}
        </button>
      </aside>}
      <Outlet key={editorKey} context={refreshKey} />
    </div>
  );
}
