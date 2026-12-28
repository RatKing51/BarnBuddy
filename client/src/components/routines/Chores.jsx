import { useEffect, useState } from "react";
import { Link } from "react-router";
import { getFfaProjects } from "../../api/ffaProjects";
import { formatDate, periods, todaysTasks, toggle, weekdays } from "../../utils/routines";
import { Audience, Field, Amount, Modal, Times } from "./Controls";
import ChoreSheets from "./ChoreSheets";
import { MobileIcon } from "../MobileDashboard";

function ChoreEditor({ row, animals, day, close, save, busy, saveError }) {
  const [d, set] = useState(() => ({
    title: "", amount: "", notes: "", scope: "barn", times: ["Morning"],
    repeat: "daily", days: [new Date(day).getUTCDay()], on: day, ...row.details,
    animalIds: (row.details?.animalIds || []).filter(id => animals.some(a => a.id === id)),
  }));
  const update = change => set({ ...d, ...change });
  const invalid = d.scope === "selected" && !d.animalIds.length || d.repeat === "weekly" && !d.days.length;
  async function submit(e) {
    e.preventDefault();
    if (await save(row.id ? "put" : "post", row.id ? "/" + row.id : "",
      { kind: "chore", details: d, record_version: row.record_version }, "Chore saved.")) close();
  }
  async function remove() {
    if (window.confirm("Remove this chore from your routine? Saved SAE entries will stay in your journal.") &&
      await save("delete", "/" + row.id, { record_version: row.record_version }, "Chore removed.")) close();
  }
  return <Modal title={row.id ? "Edit chore" : "Add chore"} close={close}>
    <form className="rt-stack" onSubmit={submit}>
      <Field required label="Chore" placeholder="e.g. Refill water troughs" maxLength={120} value={d.title} onChange={title => update({ title })} />
      <Audience animals={animals} details={d} update={update} />
      <fieldset><legend>How often?</legend>
        <div className="rt-choices">
          {[["daily", "Every day"], ["weekly", "Choose days"], ["once", "One time"]].map(([repeat, label]) =>
            <button className="bb-action" key={repeat} type="button" aria-pressed={d.repeat === repeat}
              onClick={() => update({ repeat })}>{label}</button>)}
        </div>
      </fieldset>
      {d.repeat === "weekly" && <fieldset><legend>Repeat on</legend><div className="rt-choices">
        {weekdays.map((name, i) => <button key={name} type="button" className="bb-action" aria-pressed={d.days.includes(i)}
          onClick={() => update({ days: toggle(d.days, i) })}>{name}</button>)}
      </div></fieldset>}
      {d.repeat === "once" && <Field label="Date" required type="date" value={d.on} onChange={on => update({ on })} />}
      <Times details={d} update={update} />
      <Field as="textarea" label="Instructions (optional)" maxLength={1500} rows={3} value={d.notes} onChange={notes => update({ notes })} />
      {saveError && <p role="alert" className="rt-warning">{saveError}</p>}
      <div className="rt-bar">
        {row.id && <button type="button" className="bb-text-link rt-danger" disabled={busy} onClick={remove}>Delete chore</button>}
        <button className="bb-action bb-action-primary rt-end" disabled={invalid || busy || !d.title.trim()}>Save chore</button>
      </div>
    </form>
  </Modal>;
}

function Labor({ task, close, save, busy, day, saveError }) {
  const [projects, setProjects] = useState(null);
  const [project, select] = useState("");
  const [minutes, setMinutes] = useState("");
  const [title, setTitle] = useState(task.title);
  const [error, setError] = useState(false);
  useEffect(() => {
    getFfaProjects().then(({ data }) => {
      const valid = data.filter(p => p.status === "active" && p.start_date.slice(0, 10) <= day &&
        (!p.end_date || p.end_date.slice(0, 10) >= day));
      setProjects(valid);
      select(valid[0]?.id || "");
    }).catch(() => setError(true));
  }, [day]);
  async function submit(e) {
    e.preventDefault();
    if (await save("post", "/" + task.id + "/labor", { record_version: task.record_version, slot: task.slot, project, minutes, title },
      "Time added to your SAE journal.")) close();
  }
  return <Modal title="Log SAE time" close={close}>
    {error ? <p role="alert">Couldn’t load FFA projects. Close and try again.</p> :
      !projects ? <p>Loading projects…</p> : !projects.length ?
        <p>You’ll need an active project that covers today. <Link className="bb-text-link" to="/dashboard/ffa-projects">Open FFA Projects</Link></p> :
        <form className="rt-stack" onSubmit={submit}>
          <Field as="select" label="SAE project" value={project} onChange={select}>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</Field>
          <Field required label="Journal activity" maxLength={160} value={title} onChange={setTitle} />
          <Amount label="Minutes worked" min="1" step="1" max="1440" value={minutes} onChange={setMinutes} />
          <p className="rt-muted">This counts toward project hours. If you share this project, your advisor can see the journal entry. Unchecking the chore keeps the entry.</p>
          {saveError && <p role="alert" className="rt-warning">{saveError}</p>}
          <button className="bb-action bb-action-primary" disabled={busy || !title.trim()}>Add to journal</button>
        </form>}
  </Modal>;
}

function schedule(d) {
  const recurrence = d.repeat === "daily" ? "Every day" : d.repeat === "once" ? formatDate(d.on) : d.days.map(i => weekdays[i]).join(", ");
  return recurrence + " · " + d.times.join(", ");
}

function PeriodIcon({ slot }) {
  const paths = {
    Morning: "M2 17h20M5 21h14M6 17a6 6 0 0 1 12 0M12 7V3M3 9l2 2m16-2-2 2",
    Afternoon: "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1",
    Evening: "M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z",
    Night: "m12 3 2.7 5.5 6.3.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.4l6.3-.9Z",
  };
  return paths[slot] ? <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[slot]} /></svg> : <MobileIcon name="clock" />;
}

export default function Chores(props) {
  const { data, viewPath, premium, save, busy } = props;
  const [tab, setTab] = useState("Today");
  const [editing, edit] = useState(null);
  const [labor, log] = useState(null);
  const [sheet, print] = useState(null);
  const tasks = todaysTasks(data);
  const done = tasks.filter(t => t.check?.done).length;
  const routine = data.routines.filter(r => r.kind === "chore" || r.details.linked);
  const planner = viewPath("feed") + "&section=planner";
  const editor = r => r.kind === "feed" ? <Link className="bb-text-link" to={planner}>Feed plan</Link> :
    <button className="bb-text-link" aria-label={"Edit " + r.title} onClick={() => edit(r)}>Edit</button>;

  return <>
    <div className="rt-bar">
      <nav className="rt-tabs" aria-label="Chore views">
        {["Today", "My routine"].map(label => <button key={label} className="bb-work-tab" aria-pressed={tab === label} onClick={() => setTab(label)}>{label}</button>)}
      </nav>
      <div className="rt-actions">
        <button className="bb-action" onClick={() => print("day")}>Print sheet</button>
        <button className="bb-action" onClick={() => print("vacation")}>Vacation Mode{!premium && " · Premium"}</button>
        <button className="bb-action bb-action-primary" onClick={() => edit({})}><MobileIcon name="add" />Add chore</button>
      </div>
    </div>
    {tab === "Today" && Boolean(tasks.length) && <section className="bb-record-panel rt-list">
      <div className="rt-progress">
        <div className="rt-bar"><h2>Today’s chores</h2><span role="status">{done === tasks.length ? "All done" : done + " of " + tasks.length + " done"}</span></div>
        <progress value={done} max={tasks.length} aria-label="Chores complete" />
      </div>
      {periods.map(slot => {
        const group = tasks.filter(r => r.slot === slot);
        if (!group.length) return null;
        return <section key={slot}>
          <h3><PeriodIcon slot={slot} />{slot}</h3>
          {group.map(r => <div className="rt-task" key={r.id}>
            <label className="rt-check">
              <input type="checkbox" disabled={busy} checked={Boolean(r.check?.done)}
                onChange={e => save("put", "/" + r.id + "/check", {
                  record_version: r.record_version, slot, perMeal: r.perMeal, done: e.target.checked,
                })} />
              <span><strong>{r.title}</strong>{r.amount && <b>{r.amount}</b>}
                <span className="rt-muted">{r.target}</span>
                {r.details.notes && <span className="rt-note">{r.details.notes}</span>}
              </span>
            </label>
            <div className="rt-actions">
              {premium && (r.check?.duration_minutes ? <span className="rt-muted">{r.check.duration_minutes} min logged</span> :
                r.check?.done && <button className="bb-text-link" onClick={() => log(r)}>Log SAE time</button>)}
              {editor(r)}
            </div>
          </div>)}
        </section>;
      })}
    </section>}
    {tab === "My routine" && Boolean(routine.length) && <section className="bb-record-panel rt-list">
      {routine.map(r => <div className="rt-task" key={r.id}>
        <div><strong>{r.title}</strong>{r.amount && <b>{r.amount}</b>}<p>{schedule(r.details)}</p><p className="rt-muted">{r.target}</p>
          {(r.paused || r.missing > 0) && <p className="rt-warning">{r.paused ? "Paused. No active animals." : "Some animals are no longer active in this herd."}</p>}</div>
        {editor(r)}
      </div>)}
    </section>}
    {(!routine.length || tab === "Today" && !tasks.length) && <section className="bb-record-panel rt-empty">
      <MobileIcon name="bulk" />
      <h2>{routine.length ? "Nothing scheduled for today" : "Set up your barn routine"}</h2>
      <p>{routine.length ? "Check your routine for upcoming chores." : "Add a daily task, pick certain weekdays or plan a one-time chore. Each day starts with a fresh checklist."}</p>
      <button className="bb-text-link" onClick={() => routine.length ? setTab("My routine") : edit({})}>{routine.length ? "View my routine" : "Add your first chore"}</button>
    </section>}
    {premium && <p className="rt-muted">To schedule feedings and track stock automatically, <Link className="bb-text-link" to={planner}>open Feed planner</Link>.</p>}
    {editing && <ChoreEditor row={editing} {...props} close={() => { edit(null); props.clearError(); }} />}
    {labor && <Labor task={labor} {...props} close={() => { log(null); props.clearError(); }} />}
    {sheet && <ChoreSheets mode={sheet} {...props} close={() => print(null)} />}
  </>;
}
