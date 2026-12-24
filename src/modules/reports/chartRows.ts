// The report grid is 12 columns wide. Each chart asks for a width, and this
// settles the widths row by row, in the order given, so that no row ends with
// an empty space: a hidden chart, or one that a workspace has no data for,
// would otherwise leave one.
//
// The next chart joins the row when it fits, or when it fits by giving up at
// most two columns and keeping five. A row that is still short is widened, its
// narrowest chart first.
const COLUMNS = 12;
const GIVE_UP = 2;
const NARROWEST = 5;

export function fillChartRows(wanted: number[]): number[] {
  const spans: number[] = [];
  for (let start = 0; start < wanted.length;) {
    const row = [Math.min(COLUMNS, wanted[start])];
    let left = COLUMNS - row[0];
    for (let next = start + 1; next < wanted.length && left > 0; next += 1) {
      const width = Math.min(wanted[next], left);
      const givenUp = wanted[next] - width;
      if (givenUp && (givenUp > GIVE_UP || width < NARROWEST)) break;
      row.push(width);
      left -= width;
    }
    for (; left > 0; left -= 1) row[row.indexOf(Math.min(...row))] += 1;
    spans.push(...row);
    start += row.length;
  }
  return spans;
}
