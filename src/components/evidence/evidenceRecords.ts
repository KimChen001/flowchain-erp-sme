// What the panel under an order lists, from the graph the server sends. No
// imports, so the Node tests read it as it is.

type EvidenceNode = { id: string; type: string; status?: string; riskLabel?: string };
type EvidenceSignal = { label?: string; affectedNodes?: string[] };

const ITEM_TYPES = ["item", "inventory_item"];
// A status is said when it tells the reader something: not that an item is active.
const stateOf = (node: EvidenceNode) => node.riskLabel || (ITEM_TYPES.includes(node.type) || node.type === "supplier" ? "" : node.status || "");

// The server's word for stock within a fifth above its safety stock
// (stockStatus, server/domain/inventory-read.mjs) is 异常, an exception, which
// it is not.
const STOCK_WORDS: Record<string, string> = { "异常": "接近安全库存" };

// A long order opens on its first lines; the rest are one click away. Folding
// one or two lines would cost more than it saves.
export const EVIDENCE_ROWS_SHOWN = 8;
export const foldsEvidence = (count: number) => count > EVIDENCE_ROWS_SHOWN + 2;

// One line a record. An item and its stock are one line, which opens the stock
// where the reader may see it. A warning about one item stands on that item's
// line, not above the list. What the order was shipped and invoiced with comes
// first, then the items at risk, then the rest in the order's own order.
export function evidenceRows<Node extends EvidenceNode, Signal extends EvidenceSignal>(graph: { anchor?: EvidenceNode; nodes?: Node[]; riskSignals?: Signal[] }) {
  const rows: Array<{ key: string; type: string; node: Node; state: string }> = [];
  const items = new Map<string, (typeof rows)[number]>();
  for (const node of graph.nodes || []) {
    if (node.type === graph.anchor?.type && node.id === graph.anchor?.id) continue;
    const isItem = ITEM_TYPES.includes(node.type);
    const drawn = isItem ? items.get(node.id) : undefined;
    if (drawn) {
      if (node.type === "inventory_item") drawn.node = node;
      drawn.state = drawn.state || stateOf(node);
      continue;
    }
    const row = { key: `${isItem ? "item" : node.type}-${node.id}`, type: isItem ? "item" : node.type, node, state: stateOf(node) };
    if (isItem) items.set(node.id, row);
    rows.push(row);
  }
  const signals = (graph.riskSignals || []).filter((signal) => {
    const row = signal.label && signal.affectedNodes?.length === 1 ? items.get(signal.affectedNodes[0]) : undefined;
    if (row) row.state = STOCK_WORDS[signal.label || ""] || signal.label || "";
    return !row;
  });
  const atRisk = (row: (typeof rows)[number]) => row.type === "item" && Boolean(row.state);
  const isItem = (row: (typeof rows)[number]) => row.type === "item";
  return { rows: [...rows.filter((row) => !isItem(row)), ...rows.filter(atRisk), ...rows.filter((row) => isItem(row) && !atRisk(row))], signals };
}
