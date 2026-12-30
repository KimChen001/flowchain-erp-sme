import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { refusalText, refusalWords } from '../../src/lib/refusalText.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))
const read = (path) => readFileSync(join(root, path), 'utf8')
const files = (dir) => readdirSync(dir).flatMap((name) => { const path = join(dir, name); return statSync(path).isDirectory() ? files(path) : [path] })
const app = files(join(root, 'src')).filter((path) => /\.tsx?$/.test(path)).map((path) => readFileSync(path, 'utf8')).join('\n')
const chinese = /[\u4e00-\u9fff]/

test('every reason a finance or sales step is refused has Chinese words', () => {
  // A code a page names has that page's own words; the rest are in refusalText.ts.
  const policies = ['operational-finance-policy', 'operational-finance-o2c-policy', 'operational-finance-command-service', 'operational-finance-o2c-command-service', 'payment-record-command-service', 'outbound-transaction-policy', 'outbound-posting-command-service']
  // Sent only for a request no screen makes.
  const notFromAScreen = new Set(['FINANCE_VERSION_INVALID', 'FINANCE_COMMAND_INVALID', 'MATCH_EXCEPTION_DECISION_INVALID', 'PAYMENT_OBLIGATION_TYPE_INVALID', 'CUSTOMER_CREDIT_PRICING_SOURCE_INVALID', 'SUPPLIER_CREDIT_PRICING_SOURCE_INVALID', 'RESERVATION_VALIDATION_FAILED'])
  const missing = []
  for (const name of policies) {
    for (const [, code] of read(`server/domain/${name}.mjs`).matchAll(/(?:code:\s*|fail\(\s*|issue\(\s*|policyError\(\s*)["']([A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+)["']/g)) {
      const words = refusalWords(code, 'zh-CN')
      if (words) assert.match(words, chinese, code)
      else if (!notFromAScreen.has(code) && !app.includes(code)) missing.push(`${name}: ${code}`)
    }
  }
  assert.deepEqual([...new Set(missing)], [])
})

test('Chinese never shows the server\'s English, and English keeps a sentence that names a figure', () => {
  const unknown = { code: 'SOMETHING_NEW', message: 'Something new happened.' }
  assert.equal(refusalText(unknown, 'zh-CN'), '暂时无法执行，请刷新后重试。（代码：SOMETHING_NEW）')
  assert.equal(refusalText(unknown, 'en-US'), 'Something new happened.')
  assert.equal(refusalText({}, 'zh-CN'), '暂时无法执行，请刷新后重试。')
  const price = { code: 'SUPPLIER_CREDIT_PRICE_EXCEEDS_INVOICE', message: 'Credit memo line 1 unit price is above the price of 2.55.' }
  assert.equal(refusalText(price, 'en-US'), price.message)
  assert.equal(refusalText(price, 'zh-CN'), '有明细的单价高于发票上的单价。')
  // A developer's sentence is replaced in English too.
  assert.equal(refusalText({ code: 'FINANCE_CONCURRENCY_CONFLICT', message: 'Operational finance facts changed concurrently. Reload and retry.' }, 'en-US'), 'This record was changed by someone else. Refresh and try again.')
  assert.doesNotMatch(refusalText({ code: 'THREE_WAY_MATCH_SOURCE_INVALID', message: 'x' }, 'en-US'), /authoritative/)
  // A code named like a property of every object has no words.
  assert.equal(refusalWords('constructor', 'zh-CN'), undefined)
})

test('the pages that show a refusal use the shared words', () => {
  for (const path of ['finance/FinanceControls', 'finance/SupplierInvoiceScreens', 'finance/CreditScreens', 'finance/PaymentRecords', 'finance/OperationalFinanceO2cWorkbench', 'receiving/ReceivingPostingWorkbench', 'sales/OutboundWorkbench']) {
    const page = read(`src/modules/${path}.tsx`)
    assert.match(page, /refusalText\(/, path)
    // No "or else the server's message", whatever the language.
    assert.doesNotMatch(page, /\|\| issue\??\.message(?! \|\||\w)/, path)
    assert.doesNotMatch(page, /push\(issue\.message/, path)
  }
})

test('a refused payment does not also say what would be left after it', () => {
  assert.match(read('src/modules/finance/PaymentRecords.tsx'), /\{after && !problems\.form\.length && \(/)
})
