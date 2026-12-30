import { useMemo } from "react";
import { useI18n } from "../../i18n/I18n";
import { statusCodeLabel } from "../../i18n/statusLabels";
import { workspaceCopy } from "../../i18n/workspaceCopy";
import { apiErrorText } from "../../lib/apiErrorText";
import { STOCK_REFUSALS } from "./stockRefusals";
// Display copy for the inventory workbench (inventoryOperationsCopyMaps.ts).
import { chinese, chineseCodes, english, englishCodes } from "./inventoryOperationsCopyMaps";

function translate(language: string, label: string, vars: Record<string, string | number> = {}): string {
  const text = language === "en-US" ? english[label] || workspaceCopy(label, language) : chinese[label] || label;
  return Object.entries(vars).reduce((out, [name, value]) => out.replaceAll(`{${name}}`, String(value)), text);
}

// Reason codes whose wording on this page differs from the shared status
// labels: the movement type "opening_balance" reads "Opening balance"
// elsewhere, while the adjustment reason reads "Opening stock".
const ownCodes = new Set(["opening_balance"]);

// Reason and status codes shown as labels; the code itself is what is stored.
function codeLabel(language: string, code: string): string {
  if (ownCodes.has(code)) return (language === "en-US" ? englishCodes[code] : chinese[code]) || code;
  return statusCodeLabel(code, language) || (language === "en-US" ? englishCodes[code] : chineseCodes[code] || chinese[code]) || code;
}

// Reads the active language so the page re-renders when it changes (the
// workspace language arrives after the first render).
export function useInventoryOperationsCopy() {
  const { language } = useI18n();
  return useMemo(() => ({
    copy: (label: string, vars?: Record<string, string | number>) => translate(language, label, vars),
    inventoryCodeLabel: (code: string) => codeLabel(language, code),
    // Why a plan is refused, in the active language, or undefined.
    issueText: (code?: string) => (code ? STOCK_REFUSALS[code]?.[language === "en-US" ? 0 : 1] : undefined),
    // What a failed request shows: this page's words for the server's code,
    // then the shared message for its kind (signed out, no access), then the
    // caller's fallback, never the server's English.
    errorText: (reason: unknown, fallback: string) =>
      apiErrorText(reason, language, [translate("en-US", fallback), translate("zh-CN", fallback)], STOCK_REFUSALS),
  }), [language]);
}
