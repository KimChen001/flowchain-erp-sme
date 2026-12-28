import React from "react";
import { AnimatePresence, MotionConfig, motion, useReducedMotionConfig } from "motion/react";
import { LoadingList, LoadingRecord } from "../ui/loading";

// Motion across the app is quiet and short: content fades in with a small
// rise, the active section tab slides, and dialogs scale in. With the
// system's "reduce motion" setting on, transforms and layout animations are
// switched off (MotionConfig reducedMotion="user"); the CSS keyframes in
// theme.css are switched off by a prefers-reduced-motion rule.

const EASE = [0.2, 0.8, 0.2, 1] as const;

export function AppMotion({ children }: { children: React.ReactNode }) {
  return <MotionConfig reducedMotion="user" transition={{ duration: 0.18, ease: EASE }}>{children}</MotionConfig>;
}

// The page content under the module header, keyed by the route path by its
// parent: each page fades in and rises 6px. It never animates out, so a
// navigation is not delayed. At rest it carries no transform (and no
// will-change), so dialogs inside it stay fixed to the viewport. With reduced
// motion it only fades: MotionConfig would snap the rise away a frame after
// mount, but the page would still mount 6px low, so it starts in place.
export function PageTransition({ children }: { children: React.ReactNode }) {
  const reduceMotion = useReducedMotionConfig();
  return (
    <motion.div
      data-testid="page-transition"
      initial={{ opacity: 0, y: reduceMotion ? 0 : 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18, ease: EASE }}
    >
      {children}
    </motion.div>
  );
}

// Content that replaces a loading skeleton fades in instead of popping.
export function FadeIn({ children }: { children: React.ReactNode }) {
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15, ease: EASE }}>
      {children}
    </motion.div>
  );
}

// What stands in while the page itself is on its way: a record or a list.
export function PageSkeleton({ record, label }: { record: boolean; label: string }) {
  return record ? <LoadingRecord label={label} /> : <LoadingList label={label} />;
}

// What opens below a row: it grows from nothing and closes the same way, so the
// eye sees where it came from. Closed, it is not in the page.
export function Reveal({ open, children }: { open: boolean; children: React.ReactNode }) {
  // Opened again while still closing, it starts afresh: without this the
  // closing content comes back, a cancelled form with what was typed in it.
  const [last, setLast] = React.useState({ open, opening: 0 });
  if (last.open !== open) setLast({ open, opening: last.opening + (open ? 1 : 0) });
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div className="overflow-hidden" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.22, ease: EASE }}>
          <React.Fragment key={last.opening}>{children}</React.Fragment>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
