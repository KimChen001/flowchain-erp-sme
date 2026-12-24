import assert from 'node:assert/strict'
import test from 'node:test'
import { placeLabels } from '../../src/modules/reports/charts/labelPlacement.ts'

const bounds = { left: 0, top: 0, right: 500, bottom: 300 }
const height = 12
const boxOf = (spot, width) => {
  const left = spot.align === 'left' ? spot.x : spot.align === 'right' ? spot.x - width : spot.x - width / 2
  return { left, right: left + width, top: spot.y - height / 2, bottom: spot.y + height / 2 }
}
const apart = (a, b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top

test('a name goes above its bubble, and below when there is no room above', () => {
  assert.deepEqual(placeLabels([{ x: 250, y: 150, radius: 10, labelWidth: 80, labelHeight: height }], bounds), [{ x: 250, y: 130, align: 'center' }])
  assert.deepEqual(placeLabels([{ x: 250, y: 12, radius: 10, labelWidth: 80, labelHeight: height }], bounds), [{ x: 250, y: 32, align: 'center' }])
})

test('names never cover a bubble, another name or the edge of the plot', () => {
  // Suppliers with much the same spend, all close to 100% on time.
  const bubbles = [30, 60, 72, 118, 240, 480].map((x, index) => ({ x, y: index === 3 ? 60 : 30, radius: 14, labelWidth: 100, labelHeight: height }))
  const spots = placeLabels(bubbles, bounds)
  const boxes = spots.flatMap((spot, index) => spot ? [boxOf(spot, bubbles[index].labelWidth)] : [])
  assert.ok(boxes.length >= 3)
  boxes.forEach((box, index) => {
    assert.ok(box.left >= bounds.left && box.right <= bounds.right && box.top >= bounds.top && box.bottom <= bounds.bottom)
    boxes.slice(index + 1).forEach((other) => assert.ok(apart(box, other)))
    bubbles.forEach((bubble) => assert.ok(apart(box, { left: bubble.x - 14, right: bubble.x + 14, top: bubble.y - 14, bottom: bubble.y + 14 })))
  })
})

test('a name is left out rather than set nearer to another bubble', () => {
  // The first name fits only to the right, where it would sit by the second bubble.
  const bubbles = [{ x: 12, y: 150, radius: 10, labelWidth: 100, labelHeight: height }, { x: 80, y: 120, radius: 10, labelWidth: 40, labelHeight: height }]
  const [first] = placeLabels(bubbles, { ...bounds, top: 100, bottom: 170 })
  assert.equal(first, null)
})

test('a name with no free spot is left out', () => {
  assert.deepEqual(placeLabels([{ x: 20, y: 20, radius: 15, labelWidth: 90, labelHeight: height }], { left: 0, top: 0, right: 40, bottom: 40 }), [null])
})
