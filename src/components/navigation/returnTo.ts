import { useLocation, useSearchParams } from "react-router";
import { useBackLabel } from "./backLabel";

// A link from one record to another says where its reader was (returnTo) and
// what that page is called (returnLabel), so the opened page's Back goes there.

/** The page the reader came from, when the link that opened this one said so. */
export function useCameFrom(): { to: string; label: string } | null {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const to = params.get("returnTo") || "";
  const label = params.get("returnLabel") || "";
  // Only a page of this app, and never the page itself.
  if (!to.startsWith("/app/") || !label || to.split("?")[0] === pathname) return null;
  return { to, label };
}

/** The query that makes the opened page's Back return to this page. */
export function useReturnQuery() {
  const { pathname, search } = useLocation();
  const backLabel = useBackLabel();
  return (label = "") => {
    const name = label || backLabel();
    return name ? `?${new URLSearchParams({ returnTo: `${pathname}${search}`, returnLabel: name })}` : "";
  };
}
