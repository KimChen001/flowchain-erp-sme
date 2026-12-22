// The rows of an import in the requests they are sent in: up to `size` rows
// each, in the file's order. Rows with the same group (the lines of one
// purchase order) always travel together, because an order is created whole.
export function importChunks<Row>(rows: Row[], size: number, groupOf: (row: Row) => string = () => ""): Row[][] {
  const groups = new Map<string, Row[]>();
  const units: Row[][] = [];
  for (const row of rows) {
    const key = groupOf(row);
    const group = key ? groups.get(key) : undefined;
    if (group) group.push(row);
    else {
      const unit = [row];
      if (key) groups.set(key, unit);
      units.push(unit);
    }
  }
  const chunks: Row[][] = [];
  for (const unit of units) {
    const last = chunks[chunks.length - 1];
    if (last && last.length + unit.length <= size) last.push(...unit);
    else chunks.push([...unit]);
  }
  return chunks;
}
