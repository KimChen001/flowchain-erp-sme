import test from 'node:test'
import assert from 'node:assert/strict'
import { askedSteps, asksToReject, itemsNamedIn, leftOutItems, saysNotToReject } from './asked-record-steps.mjs'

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
