import { useLocation } from "react-router";
import ReturnAuthorizationDetail from "./returns/ReturnAuthorizationDetail";
import ReturnCreate from "./returns/ReturnCreate";
import { QuarantineList, ReturnList } from "./returns/ReturnLists";
import ReturnPostingDetail from "./returns/ReturnPostingDetail";
import ReturnRequestDetail from "./returns/ReturnRequestDetail";

// The page of each address under Inventory › Returns and Quarantined stock.
export default function ReturnQuarantineWorkbench() {
  const { pathname, search } = useLocation();
  if (pathname === "/app/inventory/quarantine") return <QuarantineList />;
  // A new source is a new form, not the old one with its quantities.
  if (pathname === "/app/inventory/returns/requests/new") return <ReturnCreate key={search} />;
  const [, kind, id] = /^\/app\/inventory\/returns\/(requests|authorizations|postings)(?:\/([^/]+))?$/.exec(pathname) || [];
  const record = id ? decodeURIComponent(id) : "";
  if (kind === "authorizations") return record ? <ReturnAuthorizationDetail key={record} id={record} /> : <ReturnList key={kind} kind="authorizations" />;
  if (kind === "postings") return record ? <ReturnPostingDetail key={record} id={record} /> : <ReturnList key={kind} kind="postings" />;
  return record ? <ReturnRequestDetail key={record} id={record} /> : <ReturnList key="requests" kind="requests" />;
}
