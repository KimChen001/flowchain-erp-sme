import { useEffect, useState } from "react";
import { A, Card, SectionHeader } from "../ui";
import { useI18n } from "../../i18n/I18n";
import { fetchMasterDataSnapshot, type MasterDataSnapshot } from "../../modules/master-data/api";
import { partiesOnTerm } from "../../modules/master-data/paymentTermUse";
import { BusinessEntityLink } from "./BusinessEntityLink";

const NAMES_SHOWN = 12;
const NOTHING: MasterDataSnapshot = { items: [], suppliers: [], customers: [], warehouses: [], taxCodes: [], paymentTerms: [] };

// On a payment term's page: the suppliers and customers it applies to. A side
// nobody uses is left out, and so is the card while it cannot be read.
export function PaymentTermUsers({ code, name }: { code: string; name?: string }) {
  const { language, formatNumber } = useI18n();
  const say = (english: string, chinese: string) => (language === "zh-CN" ? chinese : english);
  const [data, setData] = useState<MasterDataSnapshot | null>(null);
  useEffect(() => {
    let active = true;
    fetchMasterDataSnapshot(NOTHING).then((snapshot) => { if (active) setData(snapshot); }).catch(() => {});
    return () => { active = false; };
  }, []);
  if (!data) return null;
  const sides = [
    { type: "supplier" as const, title: say("Suppliers", "供应商"), parties: partiesOnTerm({ code, name }, data.suppliers) },
    { type: "customer" as const, title: say("Customers", "客户"), parties: partiesOnTerm({ code, name }, data.customers) },
  ].filter((side) => side.parties.length > 0);
  return (
    <>
      {sides.map(({ type, title, parties }) => (
        <Card key={type} className="p-5" data-testid={`payment-term-${type}s`}>
          <SectionHeader title={title} right={<span className="text-xs tabular-nums" style={{ color: A.sub }}>{formatNumber(parties.length)}</span>} />
          <ul className="grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2">
            {parties.slice(0, NAMES_SHOWN).map((party) => (
              <li key={party.code} className="min-w-0 truncate"><BusinessEntityLink entityType={type} entityId={party.code} returnLabel={name || code}>{party.name || party.code}</BusinessEntityLink></li>
            ))}
          </ul>
          {parties.length > NAMES_SHOWN && <p className="mt-3 text-xs" style={{ color: A.sub }}>{say(`and ${formatNumber(parties.length - NAMES_SHOWN)} more`, `另有 ${formatNumber(parties.length - NAMES_SHOWN)} 家`)}</p>}
        </Card>
      ))}
    </>
  );
}
