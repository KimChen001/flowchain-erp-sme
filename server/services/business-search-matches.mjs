import { MASTER_DATA_LIST_LIMIT } from '../repositories/db-master-data-repository.mjs'

const array = (value) => (Array.isArray(value) ? value : [])
const text = (value) => String(value ?? '').trim()

// The most documents of one kind a search reads beyond the context's lists.
export const SEARCH_DOCUMENTS_MAX = 50

// A number as typed, and with its parts joined by hyphens: "SO 202603 0226"
// finds SO-202603-0226, as the search over the lists does.
const spellings = (query) => [...new Set([query, query.replace(/[\s_/]+/g, '-')])]

const merged = (listed, found) => {
  const ids = new Set(array(listed).map((row) => text(row.id)))
  return [...array(listed), ...array(found).filter((row) => !ids.has(text(row.id)) && ids.add(text(row.id)))]
}

// The business read context holds the first items, suppliers and customers and
// the latest documents, so a search over it did not find an order, a customer
// or an item outside them. For each list that was cut (truncatedSubjects),
// this adds what the query can match: every master record, and the documents
// whose number, customer or title holds the query. The result is unscoped, as
// the context is: scopeBusinessContext still decides what the reader may see.
export async function withSearchMatches(context, query, { repositories, tenantId } = {}) {
  const search = text(query)
  const cut = new Set(array(context?.truncatedSubjects).map((entry) => entry?.subject))
  if (!search || !cut.size || !tenantId || !repositories) return context
  const { masterData, salesOrders, procurementRuntime } = repositories
  const readItems = typeof masterData?.listManagedItems === 'function' ? 'listManagedItems' : 'listItems'
  const every = (subject, method) => (cut.has(subject) && typeof masterData?.[method] === 'function' ? masterData[method]({ tenantId, limit: MASTER_DATA_LIST_LIMIT }) : [])
  const documents = async (wanted, read) => (wanted ? (await Promise.all(spellings(search).map(read))).flat() : [])
  const [items, suppliers, customers, orders, requests] = await Promise.all([
    every('items', readItems),
    every('suppliers', 'listSuppliers'),
    every('customers', 'listCustomers'),
    documents(cut.has('sales_orders') && typeof salesOrders?.listOrders === 'function', (q) => salesOrders.listOrders({ tenantId, q, limit: SEARCH_DOCUMENTS_MAX })),
    documents((cut.has('purchase_requests') || cut.has('rfqs')) && typeof procurementRuntime?.searchRequestsAndRfqs === 'function', (q) => procurementRuntime.searchRequestsAndRfqs({ tenantId, q, limit: SEARCH_DOCUMENTS_MAX })),
  ])
  return {
    ...context,
    items: merged(context.items, items),
    suppliers: merged(context.suppliers, suppliers),
    customers: merged(context.customers, customers),
    salesOrders: merged(context.salesOrders, orders),
    purchaseRequests: merged(context.purchaseRequests, requests.flatMap((found) => array(found.purchaseRequests))),
    rfqs: merged(context.rfqs, requests.flatMap((found) => array(found.rfqs))),
  }
}
