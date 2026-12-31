import test from 'node:test'
import assert from 'node:assert/strict'
import { askedSteps, asksToReject, itemsNamedIn, leftOutItems, linesTheDateIsFor, saysNotToReject } from './asked-record-steps.mjs'

test('the step a question asks for is read from its own words, in both languages', () => {
  for (const [question, steps] of [
    ['Approve them all', ['approve']], ['等我批的采购申请，都拿出来让我批', ['approve']], ['Approve all the requests waiting for my approval', ['approve']],
    ['Turn the approved requests into purchase orders', ['create_po']], ['把批准的申请都转成采购订单', ['create_po']], ['已批准的都转成 PO', ['create_po']],
    ['Mark those orders as issued', ['issue']], ['把这几张都下达', ['issue']], ['Submit my drafts', ['submit']], ['草稿都提交了', ['submit']],
    ['Reject these, we have enough', ['reject']], ['这几张都驳回，库存还够', ['reject']], ['Approve them and turn them into purchase orders', ['approve', 'create_po']],
    // Asking about them is no step.
    ['都有哪些等我批的？', []], ['Show me the requests', []], ['Which requests are waiting for approval?', []],
  ]) assert.deepEqual(askedSteps(question), steps, question)
  // Two steps: those of the part that names the record.
  assert.deepEqual(askedSteps('Approve PR-0231 and PR-0241, reject PR-0250', ['PR-0241']), ['approve'])
  assert.deepEqual(askedSteps('PR-0231 批准，PR-0250 驳回', ['PR-0250']), ['reject'])
})

test('a rejection is asked for only when the question rejects the record and nothing else', () => {
  for (const question of ['Reject PR-0231', 'Turn it down, we have enough', '等我批的那张驳回，库存够了', 'Reject the request for LDM-002', 'Reject 0231']) assert.equal(asksToReject(question, ['PR-0231']), true, question)
  for (const question of ['Approve PR-0231', "Don't reject PR-0231", 'Instead of rejecting it, approve PR-0231', '别驳回 PR-0231', '不要拒绝 PR-0231', 'Reject PR-0234', 'Approve PR-0231 and reject PR-0234']) assert.equal(asksToReject(question, ['PR-0231']), false, question)
  assert.deepEqual(["Don't reject it", '先不驳回', 'Reject it', 'Show it'].map(saysNotToReject), [true, true, false, false])
})

const items = [{ sku: '22423', name: 'Regency Cakestand 3 Tier' }, { sku: '48138', name: 'Doormat Union Flag' }, { sku: '85123A', name: 'White Hanging Heart T-Light Holder' }, { sku: '20725', name: 'Lunch Bag Red Retrospot' }, { sku: '20724', name: 'Red Retrospot Charlotte Bag' }]

test('what the user leaves out is found by SKU or by the words of the name', () => {
  const out = (question) => { const { any, skus } = leftOutItems(question, items); return any ? [...skus] : null }
  for (const [question, skus] of [
    ['Order everything from Acme except the doormats', ['48138']], ['Order everything from Acme except 22423', ['22423']], ['除了 22423 以外 Acme 的都下单', ['22423']], ['Acme 该补的都下单，22423 不要', ['22423']],
    ['Order everything from Acme but not the cakestand', ['22423']], ['Order everything from Acme, skip the heart holders', ['85123a']], ['Order everything except the doormats and the charlotte bag', ['48138', '20724']],
    // Nothing answers to it: said, so the form ticks nothing by itself.
    ['Order everything from Acme except the teapots', []],
    // Nothing is left out.
    ['Order everything that is due from Acme', null], ['Order everything, no need to ask', null], ['Acme 该补的都下单，不用再问我', null], ['Acme 该补的都下单，别断货', null], ['Acme 和 Globex 分别下单', null],
  ]) assert.deepEqual(out(question), skus, question)
})

test('items are named by SKU or by the words of the name, the best answer to each', () => {
  assert.deepEqual([...itemsNamedIn('the charlotte bag on this order will only arrive on 8 January, please record it', items)], ['20724'])
  assert.deepEqual([...itemsNamedIn('22423 and the doormats are late', items)], ['22423', '48138'])
  assert.deepEqual([...itemsNamedIn('The supplier says this order will arrive on 8 January', items)], [])
})

// The second review of 2026-12-31, in its own words.
test('a rejection said against, asked for in other words, or not asked for at all', () => {
  const two = ['PR-0231']
  for (const question of ['Don’t reject PR-0231, we have enough budget', '不要把这两张驳回，我们还需要', '别把 PR-0231 驳回了，我们还需要', "I don't think we should reject these two, we still need them", "We shouldn't reject it", "There's no reason to reject it", '不该驳回', '不应该驳回', '无需驳回']) {
    assert.equal(asksToReject(question, two), false, question)
    assert.equal(saysNotToReject(question), true, question)
  }
  for (const question of ['Turn these two requests down, we have enough', 'Deny these two requests, we have enough', "Don't forget to reject these two, we have enough", '能不能驳回这两张？库存还够', 'Turn PR-0231 down, we have enough', "Reject it, there's an issue with the price", '价格不对，驳回', '这张不合格，驳回']) {
    assert.equal(asksToReject(question, two), true, question)
    assert.equal(saysNotToReject(question), false, question)
  }
  for (const [question, steps] of [['Demand is declining, show me the requests waiting for me', []], ['为什么这两张被退回了？', []], ['Why was PR-0231 rejected?', []], ['把这三张都提交审批', ['submit']]]) assert.deepEqual(askedSteps(question), steps, question)
})

const stock = [{ sku: '22423', name: 'REGENCY CAKESTAND 3 TIER' }, { sku: '48138', name: 'DOORMAT UNION FLAG' }, { sku: '22086', name: "PAPER CHAIN KIT 50'S CHRISTMAS" }, { sku: '47566', name: 'PARTY BUNTING' }, { sku: '23240', name: 'SET OF 4 KNICK KNACK TINS DOILEY SUITCASE' }]

test('an item is left out in many words, and a shortage or a turn of phrase leaves nothing out', () => {
  for (const [question, skus, things = []] of [
    ['Order everything from Acme but the cakestand', ['22423']], ['Order everything from Acme but leave the doormats out', ['48138']], ['Order everything from Acme, don’t order the doormats', ['48138']],
    ['Acme 该补的都下单，22423 就不用了', ['22423']], ['除了 22423，48138，Acme 该补的都下单', ['22423', '48138']], ['Order everything except the cake stands', ['22423']], ['Order everything except the suitcases', ['23240']],
    ['Order everything except the doormats and the cake stands', ['48138', '22423']], ['Order everything except the doormats and the teapots', ['48138'], [['teapot']]],
    ['Order everything from Acme, we have no cakestands left', []], ['Acme 该补的都下单，22423 别再断货了', []], ['Order everything from Acme without delay', []], ['Acme 该补的都下单，别漏了', []], ["Order everything, you don't need to ask me again", []], ['Order everything, no exceptions', []], ['都下单，不用走审批', []],
  ]) { const out = leftOutItems(question, stock); assert.deepEqual([[...out.skus], out.things], [skus, things], question) }
})

test('a new date is for the lines the user names, not for those they say keep theirs, and a chance word names none', () => {
  const lines = (question) => { const said = linesTheDateIsFor(question, stock, 'Globex Party Supplies'); return said && Object.fromEntries(Object.entries(said).map(([key, skus]) => [key, [...skus]])) }
  for (const question of ['The cakestand on PO-202612-0018 now comes 8 January, all the other lines stay as they are', '22423 要 1 月 8 日才到，其他的都不变', 'the cakestand will not be here until 8 January']) assert.deepEqual(lines(question), { only: ['22423'] }, question)
  for (const question of ['Everything on PO-18 except the cakestand will arrive 8 January', 'The cakestand is on time, the rest of PO-18 comes 8 January']) assert.deepEqual(lines(question), { stay: ['22423'] }, question)
  for (const question of ['Globex Party Supplies says PO-18 will arrive on 8 January', 'Because of Christmas PO-18 will only arrive on 8 January', 'The whole order, cakestand included, comes 8 January', 'This order comes on 8 January']) assert.equal(lines(question), null, question)
})
