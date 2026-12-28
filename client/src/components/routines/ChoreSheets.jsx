import { useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import api from "../../api/axios";
import { formatDate, addDays, weekdays } from "../../utils/routines";
import { Field, Modal } from "./Controls";

function Sheets({ result }) {
  const { days, rows, sitter, name } = result;
  return <div className="rt-paper">
    {Array.from({ length: Math.ceil(days.length / 7) }, (_, page) => {
      const start = page * 7;
      const week = days.slice(start, start + 7);
      return <article key={start}>
        <header><strong>BarnBuddy.</strong> {name}</header>
        <h2>{sitter ? "Farm sitter instructions" : "Chore sheet"}</h2>
        <p>{formatDate(week[0])}{week.length > 1 && " – " + formatDate(week.at(-1))}</p>
        {sitter?.contact && <p><strong>Emergency contact</strong><br />{sitter.contact}</p>}
        {sitter?.notes && <p><strong>While we’re away</strong><br />{sitter.notes}</p>}
        <table>
          <thead><tr><th>Chore and instructions</th>{week.map(day =>
            <th key={day}>{weekdays[new Date(day).getUTCDay()]}<br />{Number(day.slice(-2))}</th>)}</tr></thead>
          <tbody>{rows.filter(r => r.due.slice(start, start + 7).some(Boolean)).map((r, i) =>
            <tr key={i}><td><strong>{r.slot} · {r.title}{r.amount && " — " + r.amount}</strong>
              <br />{r.herd} · {r.target}{r.notes && <><br />{r.notes}</>}</td>
              {week.map((day, index) => <td key={day}>{r.due[start + index] ? <span className="rt-box" /> : "–"}</td>)}
            </tr>)}
            <tr><td>Initials</td>{week.map(day => <td key={day} />)}</tr>
          </tbody>
        </table>
        <footer>Notes</footer>
      </article>;
    })}
  </div>;
}

export default function ChoreSheets({ mode, premium, path, day, herd, close }) {
  const [form, set] = useState({ mode, first: day, last: addDays(day, 6), contact: "", notes: "", all: false });
  const [result, show] = useState(null);
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const vacation = mode === "vacation";
  const title = vacation ? "Vacation Mode" : "Print chore sheet";
  async function preview(e) {
    e.preventDefault();
    wait(true);
    fail("");
    try {
      const { data } = await api.post(path + "/sheet", form);
      if (!data.rows.length) fail("No chores scheduled for these dates. Try another range or add a chore.");
      else show(data);
    } catch (err) {
      fail(err.response?.data?.error || "Couldn’t prepare your sheet. Try again.");
    } finally { wait(false); }
  }
  return <Modal title={title} close={close}>
    {vacation && !premium ? <div className="rt-stack">
      <p>Premium turns your routine into dated farm sitter instructions, including feed amounts, emergency contacts and notes for every herd.</p>
      <Link className="bb-action bb-action-primary" to="/pricing">View Premium</Link>
    </div> : result ? <>
      <div className="rt-bar">
        <button className="bb-text-link" onClick={() => show(null)}>Back to options</button>
        <button className="bb-action bb-action-primary" onClick={() => window.print()}>Print</button>
      </div>
      <div className="rt-paper-preview"><Sheets result={result} /></div>
      {createPortal(<div className="rt-print"><Sheets result={result} /></div>, document.body)}
    </> : <form className="rt-stack" onSubmit={preview}>
      {vacation ? <>
        <p>Print up to 90 days of scheduled chores and linked feedings for your farm sitter. Contact details and notes are used for this printout only.</p>
        <Field as="select" label="Include" value={form.all ? "all" : "current"} onChange={v => set({ ...form, all: v === "all" })}>
          <option value="current">{herd.name}</option><option value="all">All herds</option>
        </Field>
      </> : <div className="rt-choices">
        {["day", "week"].map(key => <button key={key} className="bb-action" type="button" aria-pressed={key === form.mode}
          onClick={() => set({ ...form, mode: key })}>{key === "day" ? "One day" : "One week"}</button>)}
      </div>}
      <div className="rt-pair">
        <Field label={form.mode === "day" ? "Date" : "First day"} type="date" required value={form.first}
          onChange={first => set({ ...form, first, last: form.last < first ? first : form.last })} />
        {vacation && <Field label="Last day" type="date" required min={form.first} value={form.last}
          onChange={last => set({ ...form, last })} />}
      </div>
      {vacation && <>
        <Field label="Emergency contact" placeholder="Name and phone number" maxLength={300} value={form.contact} onChange={contact => set({ ...form, contact })} />
        <Field as="textarea" label="Instructions for your sitter" rows={5} placeholder="Where to find feed, who to call, gate instructions…"
          maxLength={3000} value={form.notes} onChange={notes => set({ ...form, notes })} />
      </>}
      {error && <p role="alert" className="rt-warning">{error}</p>}
      <button className="bb-action bb-action-primary" disabled={busy}>{busy ? "Preparing…" : "Preview sheet"}</button>
    </form>}
  </Modal>;
}
