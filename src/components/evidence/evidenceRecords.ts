// What the panel under an order lists, from the graph the server sends. No
// imports, so the Node tests read it as it is.

type EvidenceNode = { id: string; type: string; status?: string; riskLabel?: string };
type EvidenceSignal = { affectedNodes?: string[] };

const ITEM_TYPES = ["item", "inventory_item"];
// A status is said when it tells the reader something: not that an item is active.
const stateOf = (node: EvidenceNode) => node.riskLabel || (ITEM_TYPES.includes(node.type) || node.type === "supplier" ? "" : node.status || "");

// A long order opens on its first lines; the rest are one click away. Folding
// one or two lines would cost more than it saves.
export const EVIDENCE_ROWS_SHOWN = 8;
export const foldsEvidence = (count: number) => count > EVIDENCE_ROWS_SHOWN + 2;

// One line a record. An item and its stock are one line, which opens the stock
// where the reader may see it. What is at risk comes first, and the rest keep
// the order's own order. A warning a line already shows is not said again.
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
  const atRisk = (row: (typeof rows)[number]) => Boolean(row.type === "item" && row.state);
  const said = new Set(rows.filter(atRisk).map((row) => row.node.id));
  return {
    rows: [...rows.filter(atRisk), ...rows.filter((row) => !atRisk(row))],
    signals: (graph.riskSignals || []).filter((signal) => !signal.affectedNodes?.length || !signal.affectedNodes.every((id) => said.has(id))),
  };
}
