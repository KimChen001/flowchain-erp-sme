import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const page = read('src/modules/sales/OutboundWorkbench.tsx')
const hook = read('src/modules/sales/useLivePreview.ts')
const orderPage = page.slice(page.indexOf('function OrderDetail('), page.indexOf('function ShipmentDetail('))
const shipmentPage = page.slice(page.indexOf('function ShipmentDetail('))

test('no sales action asks for a Preview click before it can run', () => {
  assert.doesNotMatch(page, /testId="(?:outbound-preview|shipment-preview|cancel-order-preview-button)"/)
  assert.doesNotMatch(page, /say\("Preview", "预览"\)|Preview first/)
  assert.doesNotMatch(page, /Technical details/)
})

test('the action runs only on what the server allows now', () => {
  for (const [name, source] of [['order', orderPage], ['shipment', shipmentPage]]) {
    // The answer to what the dialog holds is read before anything is saved.
    const execute = source.slice(source.indexOf('async function execute()'))
    const read = execute.indexOf('await live.read()'), refused = execute.indexOf('if (!plan?.allowed) return;'), save = execute.indexOf('idempotencyKey: intentKey')
    assert.ok(read > 0 && read < refused && refused < save, name)
    // A double click sends it once.
    assert.match(execute, /inFlight\.current\) return;[\s\S]*inFlight\.current = true;/, name)
    // A change made elsewhere is read again before the next try.
    assert.match(execute, /e\.status === 409\) \{\s*await refresh\(\);\s*live\.forget\(\);/, name)
    assert.match(source, /refused = live\.current && live\.preview\?\.allowed === false/, name)
  }
})

test('a button is not greyed out for a missing field: the field says what is missing', () => {
  assert.doesNotMatch(page, /disabled=\{!(?:preview|cancelPreview|live\.preview)\?\.allowed/)
  for (const words of ['Choose an order line.', 'Choose where the stock is.', 'Choose a reservation.', 'Enter a quantity above 0.', 'Enter why the stock is released.', 'Enter why the order is cancelled.']) assert.ok(orderPage.includes(words), words)
  assert.match(orderPage, /focusFirstInvalid\(dialogRef\.current\)/)
  assert.match(shipmentPage, /focusFirstInvalid\(dialogRef\.current\)/)
})

test('the stand-in reason is for the preview only; the action sends what the person wrote', () => {
  assert.equal(page.match(/REASON_TO_COME/g).length, 3)
  assert.match(orderPage, /\.\.\.asking!\.body, reason: REASON_TO_COME/)
  assert.match(shipmentPage, /\$\{intent\}-preview`, \{\s*method: "POST",\s*body: JSON\.stringify\(intent === "post" \? \{\} : \{ reason: REASON_TO_COME \}\)/)
  assert.equal(page.match(/reason: reason\.trim\(\)/g).length, 2)
})

test('a change made elsewhere is said without asking for a refresh or a preview', () => {
  // The page has read the record again by then.
  assert.doesNotMatch(page + read('src/modules/sales/outboundCopy.ts'), /重新预览|preview again/)
})

test('an answer about something else is never taken for the present one', () => {
  // The question holds the record, its version and what is about to be done.
  assert.match(orderPage, /\[id, data\.order\.version, asking\]/)
  assert.match(shipmentPage, /\[id, data\.shipment\.version, intent\]/)
  assert.match(hook, /const asked = question \? JSON\.stringify\(question\) : "";/)
  assert.match(hook, /if \(answer && answer\.asked === asked\) return answer\.value;/)
  assert.match(hook, /if \(latest\.current === asked\) \{\s*setAnswer/)
})
