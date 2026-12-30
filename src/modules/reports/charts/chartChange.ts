// How a chart goes from the figures it shows to new ones. Bars, lines and
// rings move from where they are, so a reader sees what a filter changed: a
// mark is found again by its series and its name. Nothing of the old chart
// stays behind: a series or an axis the new one lacks is taken away.
type Option = Record<string, unknown>;
type Series = Record<string, unknown>;

// The rest are drawn afresh: a block that may be zoomed, a flow, a calendar
// and a web with a second layout for narrow cards.
const MOVES = new Set(["bar", "line", "pie", "gauge", "heatmap", "scatter", "custom"]);
const REPLACED = ["series", "grid", "xAxis", "yAxis", "legend", "title", "tooltip", "visualMap"];

const seriesOf = (option: Option | null) => (option?.series ? [option.series].flat() : []) as Series[];
const canMove = (option: Option | null) => Boolean(option) && !option!.calendar && !option!.media && seriesOf(option).length > 0 && seriesOf(option).every(item => MOVES.has(String(item.type)));
const named = (option: Option): Option => ({ ...option, series: seriesOf(option).map((item, index) => ({ id: `${item.type}-${index}`, ...item })) });

export function chartChange(next: Option, drawn: Option | null) {
  if (!canMove(next) || !canMove(drawn)) return { option: canMove(next) ? named(next) : { ...next }, settings: { notMerge: true } };
  const before = new Map(seriesOf(named(drawn!)).map(item => [item.id, item]));
  const option = named(next);
  // A part the new series does not set (its labels, a guide line) would stay
  // from the old one, so it is cleared by name.
  option.series = seriesOf(option).map(item => ({ ...Object.fromEntries(Object.keys(before.get(item.id) || {}).filter(key => !(key in item)).map(key => [key, null])), ...item }));
  return { option, settings: { replaceMerge: REPLACED } };
}
