import React from "react";
import { Link } from "react-router";
import { ChevronRight } from "lucide-react";
import { A } from "./index";

// Places to go, one line each: a name, what it is about, and at most one short
// fact on the right. The whole line is the link, so it needs no "Open" button,
// and three places take three lines, not three cards (owner 12/26: no empty
// cards). Styled with Today's list (theme.css .fc-task).
export type LinkListItem = {
  key: string;
  to: string;
  title: React.ReactNode;
  detail?: React.ReactNode;
  icon?: React.ElementType;
  // A coloured dot in place of an icon.
  dot?: string;
  end?: React.ReactNode;
  kind?: string;
};

export function LinkList({ items, testId }: { items: LinkListItem[]; testId?: string }) {
  return (
    <ul className="fc-task-list" data-testid={testId}>
      {items.map(({ key, to, title, detail, icon: Icon, dot, end, kind }) => (
        <li key={key} className="fc-task" data-kind={kind}>
          <Link to={to} className={`fc-link-line !no-underline${Icon ? " fc-link-icon-line" : ""}`} style={{ color: A.label }}>
            {Icon ? <span className="fc-link-icon" aria-hidden="true"><Icon size={16} /></span> : <span className="fc-link-dot" style={{ background: dot || A.gray3 }} aria-hidden="true" />}
            <span className="min-w-0">
              <span className="block text-[13px] font-semibold leading-5">{title}</span>
              {detail && <span className="block text-[12px] leading-[18px] sm:truncate" style={{ color: A.sub }}>{detail}</span>}
            </span>
            {end ? <span className="whitespace-nowrap text-[12px] leading-[18px] tabular-nums">{end}</span> : <span />}
            <ChevronRight size={16} className="fc-link-go" aria-hidden="true" />
          </Link>
        </li>
      ))}
    </ul>
  );
}
