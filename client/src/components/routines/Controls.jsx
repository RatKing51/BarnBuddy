import { useEffect, useRef } from "react";
import { MobileIcon } from "../MobileDashboard";
import { getAnimalDisplayName } from "../../utils/animalLabel";
import { periods, toggle } from "../../utils/routines";

export function Modal({ title, close, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const element = ref.current;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog className="rt-dialog" ref={ref} onCancel={e => { e.preventDefault(); close(); }} aria-labelledby="rt-title">
      <header className="rt-bar">
        <h2 id="rt-title">{title}</h2>
        <button type="button" className="bb-action" aria-label="Close" onClick={close}><MobileIcon name="close" /></button>
      </header>
      {children}
    </dialog>
  );
}

export function Field({ label, value, onChange, children, as = "input", ...props }) {
  const Tag = as;
  return <label className="rt-field">{label}
    <Tag className="bb-field" value={value ?? ""} onChange={e => onChange(e.target.value)} {...props}>{children}</Tag>
  </label>;
}

export function Amount({ label, ...props }) {
  return <Field label={label} type="number" required step="0.01" min="0.01" max="99999999.99" inputMode="decimal" {...props} />;
}

export function Times({ details, update, feed = false }) {
  const times = details.times;
  return (
    <fieldset>
      <legend>{feed ? "Feeding times" : "Time of day"} · Select one or more</legend>
      <div className="rt-choices">
        {periods.slice(0, feed ? 4 : 5).map(time =>
          <button key={time} className="bb-action" type="button" aria-pressed={times.includes(time)} onClick={() => {
            const next = time === "Anytime" ? [time] : toggle(times.filter(t => t !== "Anytime"), time);
            if (next.length) update({ times: next });
          }}>{time}</button>)}
      </div>
    </fieldset>
  );
}

export function Audience({ animals, details, update, feed = false }) {
  const d = details;
  return <>
    <div className="rt-pair">
      <Field as="select" label={feed ? "Animals to feed" : "Applies to"} value={d.scope} onChange={scope => update({ scope })}>
        {!feed && <option value="barn">Barn chore</option>}
        <option value="herd">Whole herd ({animals.length} active)</option>
        <option value="selected">Choose animals</option>
        {feed && <option value="count">Enter a head count</option>}
      </Field>
      {feed && d.scope === "count" && <Amount label="Head count" min="1" max="100000" step="1" value={d.count} onChange={count => update({ count })} />}
      {feed && <Amount label={"Per animal per feeding (" + d.unit + ")"} max="99999" placeholder="Amount" value={d.amount} onChange={amount => update({ amount })} />}
      {!feed && <Field label="Amount (optional)" maxLength={100} value={d.amount} onChange={amount => update({ amount })} placeholder="e.g. 1 scoop each" />}
    </div>
    {d.scope === "selected" && <fieldset>
      <legend>Choose animals {feed && "· Set individual amounts if needed"}</legend>
      <div className="rt-pick">
        {!animals.length && <p>No active animals in this herd.</p>}
        {animals.map(animal => {
          const selected = d.animalIds.includes(animal.id);
          const name = [getAnimalDisplayName(animal), animal.name && animal.tag_id].filter(Boolean).join(" · ");
          return <div key={animal.id} className="rt-bar">
            <label className="rt-check"><input type="checkbox" checked={selected}
              onChange={() => update({ animalIds: toggle(d.animalIds, animal.id) })} />{name}</label>
            {selected && feed && <input className="bb-field" aria-label={name + " per feeding in " + d.unit}
              type="number" min="0.01" max="99999" step="0.01" placeholder={(d.amount || "0") + " " + d.unit}
              value={d.overrides[animal.id] ?? ""} onChange={e => update({ overrides: { ...d.overrides, [animal.id]: e.target.value } })} />}
          </div>;
        })}
      </div>
    </fieldset>}
  </>;
}
