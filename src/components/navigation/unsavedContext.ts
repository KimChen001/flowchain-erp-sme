import { createContext } from "react";

// `form`: a form with an action bar. Its page may keep the path and open it
// with ?new=1, so any other address leaves it.
// `askHere`: a dialog over the page. It asks in its own footer when the page
// is about to change (Back, a link), never with a second dialog on top.
export type DirtyRegistration = {
  key: string;
  label: string;
  form?: boolean;
  onSave?: () => void | Promise<void>;
  askHere?: (answer: { stay: () => void; leave: () => void }) => void;
};

export type UnsavedContextValue = {
  register: (entry: DirtyRegistration) => () => void;
  // Asks before a form is closed without a change of address; true to go on.
  ask: () => Promise<boolean>;
};

// Apart from its provider, so the shared Modal can read it: the provider's own
// dialog is built from components/ui.
export const UnsavedContext = createContext<UnsavedContextValue | null>(null);
