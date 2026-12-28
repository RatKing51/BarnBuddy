import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { toast } from "react-toastify";
import api from "../../api/axios";
import { getTodayDate } from "../../utils/date";
import HerdFeedRecords from "../HerdFeedRecords";
import { MobileIcon } from "../MobileDashboard";
import Chores from "./Chores";
import FeedPlanner from "./FeedPlanner";
import "../../styles/routines.css";

function useRoutines(path, overview) {
  const [version, reload] = useState(0);
  const [day, setDay] = useState(getTodayDate);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState("");
  useEffect(() => {
    const tick = () => setDay(getTodayDate());
    const timer = setInterval(tick, 30000);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, []);
  useEffect(() => {
    let active = true;
    api.get(path, { params: { day, overview } }).then(res => {
      if (!active) return;
      setData(res.data);
      setError("");
    }).catch(() => {
      if (active) setError("Couldn’t load your routine.");
    }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [path, day, version, overview]);
  async function save(method, suffix, payload, message) {
    if (busy) return false;
    setSaveError("");
    setBusy(true);
    if (suffix.endsWith("/check")) {
      const routine_id = Number(suffix.split("/")[1]);
      const other = data.checks.filter(c => c.routine_id !== routine_id || c.slot !== payload.slot);
      const previous = data.checks.find(c => c.routine_id === routine_id && c.slot === payload.slot);
      setData({ ...data, checks: [...other, { ...previous, routine_id, slot: payload.slot, done: payload.done }] });
    }
    try {
      const { data: result } = await api.request({ method, url: path + suffix, data: { ...payload, day } });
      if (result.short) toast.warn("Marked complete. There was less feed in inventory than planned. Check your stock.");
      else if (message) toast.success(message);
      reload(v => v + 1);
      return true;
    } catch (err) {
      setData(data);
      setBusy(false);
      const reason = err.response?.data?.error || "Couldn’t save. Please try again.";
      if (document.querySelector(".rt-dialog[open]")) setSaveError(reason);
      else toast.error(reason);
      return false;
    }
  }
  return { data: data?.day === day ? data : null, day, path, save, error, busy, saveError,
    clearError: () => setSaveError(""), retry: () => reload(v => v + 1) };
}

function Routines({ herd, animals, view, premium, viewPath, reminders }) {
  const context = useRoutines("/routines/" + herd.id, view === "overview");
  const { data, day, error, retry } = context;
  if (view === "overview") {
    if (!data?.total || error) return null;
    const { done, total } = data;
    return <Link className="rt-overview bb-record-panel" to={viewPath("chores")}>
      <MobileIcon name="check" /><strong>Today’s chores</strong>
      <progress value={done} max={total} aria-label="Chores complete" />
      <span>{done} of {total} done</span><MobileIcon name="next" />
    </Link>;
  }
  if (error) return <p role="alert">{error} <button className="bb-text-link" onClick={retry}>Try again</button></p>;
  if (!data) return <p role="status" className="bb-work-muted">Loading {view === "feed" ? "feed plans" : "chores"}…</p>;
  const Component = view === "feed" ? FeedPlanner : Chores;
  return <Component key={day} {...context} herd={herd} premium={premium} viewPath={viewPath} reminders={reminders}
    animals={animals.filter(a => !["archived", "deceased"].includes(a.status))} />;
}

export default function RoutineWorkspace({ view, herd, animals, premium, reminders, viewPath }) {
  const [params, setParams] = useSearchParams();
  const planner = params.get("section") === "planner";
  if (!herd) return null;
  if (view === "feed" && !premium) return <HerdFeedRecords selectedHerd={herd} isPremium={false} />;
  const content = <Routines key={herd.id + "-" + premium} view={view} herd={herd} animals={animals}
    premium={premium} reminders={reminders} viewPath={viewPath} />;
  if (view === "overview") return content;
  return <div className="rt" data-account-draft={view === "chores" ? "false" : undefined}>
    {view === "feed" ? <>
      <nav className="rt-tabs" aria-label="Feed sections">
        {["Feed records", "Feed planner"].map((label, index) =>
          <button className="bb-work-tab" key={label} aria-pressed={planner === Boolean(index)}
            onClick={() => setParams(current => {
              if (index) current.set("section", "planner");
              else current.delete("section");
              return current;
            })}>{label}</button>)}
      </nav>
      {planner ? content : <HerdFeedRecords selectedHerd={herd} isPremium automaticReminders={reminders} />}
    </> : content}
  </div>;
}
