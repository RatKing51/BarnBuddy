import { useEffect, useRef, useState } from "react";
import { Outlet, useLocation } from "react-router";
import { useAuth } from "../context/AuthContext";
import { API_URL } from "../config/env";
import { useLiveRefresh } from "../hooks/useLiveRefresh";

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
  const mounted = useRef(false);
  const applied = useRef(initialRevision);
  const [pending, setPending] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [editorKey, setEditorKey] = useState(0);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => { editedScope.current = null; }, [scope]);

  function apply(revision) {
    applied.current = revision;
    editedScope.current = null;
    setPending(null);
    setRefreshKey(key => key + 1);
    if (!preserveView) setEditorKey(key => key + 1);
    refreshBackendUser().catch(error => console.warn("Account refresh failed", error.message));
  }

  useLiveRefresh(async () => {
    try {
      const response = await authFetch(`${API_URL}/auth/account-revision`, { cache: "no-store" });
      if (!response.ok || !mounted.current) return;
      const { revision } = await response.json();
      if (region.current?.dataset.scope !== scope || document.visibilityState === "hidden" ||
          !Number.isInteger(revision) || revision === applied.current) return;
      if (region.current?.querySelector("dialog[open], [role='dialog'], [data-account-draft=true], [data-bulk-selection]") ||
          editedScope.current !== null ||
          region.current?.contains(document.activeElement) &&
          document.activeElement.matches("input, select, textarea, [contenteditable=true]")) {
        setPending(revision);
      } else {
        apply(revision);
      }
    } catch {
      // A disconnected phone keeps its current records and retries on reconnect.
    }
  });

  function markEditing(event) {
    if (!browsingHerd && !event.target.closest("[data-account-draft]")) editedScope.current = scope;
  }

  return (
    <div ref={region} data-scope={scope} className="contents" onInputCapture={markEditing} onChangeCapture={markEditing}>
      {pending !== null && <aside className="flex flex-wrap items-center justify-center gap-3 bg-slate-900 px-4 py-2 text-sm text-white print:hidden" aria-label="Account updates">
        <span role="status">Another session saved changes. Reloading replaces any unsaved edits.</span>
        <button className="rounded border border-slate-400 px-3 py-2" type="button" onClick={() => apply(pending)}>Reload saved data</button>
      </aside>}
      <Outlet key={editorKey} context={refreshKey} />
    </div>
  );
}
