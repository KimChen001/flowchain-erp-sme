import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router";

/** What a form's "Save and post" opens the saved document with. */
export const POST_ON_ARRIVAL = { state: { postNow: true } };

/**
 * Asks about posting as soon as a document opened that way can be posted.
 * Once: the wish is taken off the page's history entry first, so a reload or
 * Back does not ask again.
 */
export function usePostOnArrival(ready: boolean, ask: () => void) {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  const asked = useRef(false);
  const wanted = Boolean((state as { postNow?: boolean } | null)?.postNow);
  useEffect(() => {
    if (!wanted) asked.current = false;
    if (!wanted || !ready || asked.current) return;
    asked.current = true;
    navigate({ pathname, search, hash }, { replace: true, state: null });
    ask();
  }, [wanted, ready]);
}
