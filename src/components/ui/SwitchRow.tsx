import { useId, type ReactNode } from "react";

// A setting that is on or off: its name, one line on what it does, and a
// switch that takes effect as it is moved. Nothing to save afterwards.
const track = "relative h-6 w-10 shrink-0 cursor-pointer appearance-none rounded-full bg-slate-400 transition-colors duration-200 checked:bg-blue-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600";
const knob = "before:absolute before:left-0.5 before:top-0.5 before:h-5 before:w-5 before:rounded-full before:bg-white before:shadow-sm before:transition-transform before:duration-200 before:content-[''] checked:before:translate-x-4";

export function SwitchRow({ title, under, on, onChange, busy, problem, fixed, testId }: {
  title: ReactNode;
  under?: ReactNode;
  on: boolean;
  onChange: (on: boolean) => void;
  /** The last move is still being saved; another one waits for it. */
  busy?: boolean;
  problem?: string;
  /** Said in place of the switch where there is nothing to switch. */
  fixed?: string;
  testId?: string;
}) {
  const id = useId();
  const Line = fixed === undefined ? "label" : "div";
  return <li className="border-t border-slate-100 first:border-t-0">
    <Line className={`flex min-h-14 items-center gap-4 px-5 py-2.5 ${fixed === undefined ? "cursor-pointer" : ""}`}>
      <span className="min-w-0 flex-1">
        <span id={`${id}-title`} className="block text-sm font-medium text-slate-900">{title}</span>
        {under ? <span id={`${id}-under`} className="mt-0.5 block text-xs text-slate-500">{under}</span> : null}
      </span>
      {fixed !== undefined ? <span className="shrink-0 text-sm text-slate-600">{fixed}</span> : <input type="checkbox" role="switch" data-testid={testId} className={`${track} ${knob}`} checked={on} aria-busy={busy || undefined}
        aria-labelledby={`${id}-title`} aria-describedby={under ? `${id}-under` : undefined}
        onChange={event => { if (!busy) onChange(event.target.checked); }} />}
    </Line>
    {problem ? <p role="alert" className="px-5 pb-3 text-sm text-rose-700">{problem}</p> : null}
  </li>;
}
