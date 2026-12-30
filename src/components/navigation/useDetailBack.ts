import { useLocation, useNavigate } from "react-router";
import { useI18n } from "../../i18n/I18n";
import { useCameFrom } from "./returnTo";
import { listAddress } from "./usePlaceMemory";

// The Back control of a workbench detail (an item, a supplier). On the
// detail's own address it leaves that address: to the page the record was
// opened from when the link says so (returnTo, with its returnLabel), else to
// the list as it was left. Opened inside the list, it only closes the detail.
export function useDetailBack(listPath: string, listLabel: readonly [string, string], close: () => void) {
  const location = useLocation();
  const navigate = useNavigate();
  const cameFrom = useCameFrom();
  const { language } = useI18n();
  const onDetailRoute = location.pathname.startsWith(`${listPath}/`);
  const label = cameFrom?.label || listLabel[language === "en-US" ? 0 : 1];
  const back = () => {
    close();
    if (cameFrom || onDetailRoute) navigate(cameFrom?.to || listAddress(listPath));
  };
  return { label, back };
}
