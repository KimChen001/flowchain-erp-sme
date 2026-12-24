// Finds a free spot for each name beside its bubble: above, below, right or
// left, in that order. A name that would cover a bubble, another name or the
// plot's edge in every spot, or that would sit nearer to another bubble, is
// left out; pointing at the bubble still names it.

export type Bubble = { x: number; y: number; radius: number; labelWidth: number; labelHeight: number };
export type Box = { left: number; top: number; right: number; bottom: number };
export type Placed = { x: number; y: number; align: "left" | "center" | "right" } | null;

const GAP = 4;
const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const distance = (x: number, y: number, item: Bubble) => Math.hypot(item.x - x, item.y - y);

export function placeLabels(bubbles: Bubble[], bounds: Box): Placed[] {
  const taken: Box[] = bubbles.map(item => ({ left: item.x - item.radius, right: item.x + item.radius, top: item.y - item.radius, bottom: item.y + item.radius }));
  return bubbles.map(item => {
    const half = item.labelHeight / 2;
    const above = item.y - item.radius - GAP - half;
    const below = item.y + item.radius + GAP + half;
    // Centred on the bubble first, then a quarter of the name to one side.
    const shift = item.labelWidth / 4;
    const spots: Array<NonNullable<Placed>> = [
      { x: item.x, y: above, align: "center" },
      { x: item.x, y: below, align: "center" },
      { x: item.x + item.radius + GAP, y: item.y, align: "left" },
      { x: item.x - item.radius - GAP, y: item.y, align: "right" },
      { x: item.x + shift, y: above, align: "center" },
      { x: item.x - shift, y: above, align: "center" },
      { x: item.x + shift, y: below, align: "center" },
      { x: item.x - shift, y: below, align: "center" },
    ];
    for (const spot of spots) {
      const left = spot.align === "left" ? spot.x : spot.align === "right" ? spot.x - item.labelWidth : spot.x - item.labelWidth / 2;
      const box = { left, right: left + item.labelWidth, top: spot.y - half, bottom: spot.y + half };
      if (box.left < bounds.left || box.right > bounds.right || box.top < bounds.top || box.bottom > bounds.bottom) continue;
      if (taken.some(other => overlaps(box, other))) continue;
      const middle = left + item.labelWidth / 2;
      if (bubbles.some(other => other !== item && distance(middle, spot.y, other) < distance(middle, spot.y, item))) continue;
      taken.push(box);
      return spot;
    }
    return null;
  });
}
