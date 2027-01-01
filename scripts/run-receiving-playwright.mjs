import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'

const cli = join(resolve(import.meta.dirname, '..'), 'node_modules', 'playwright', 'cli.js')
const child = spawn(process.execPath, [cli, 'test', 'tests/browser/receiving-posting-workbench.spec.ts', 'tests/browser/procurement-pr-to-po.spec.ts', 'tests/browser/procurement-desktop-receiving.spec.ts', 'tests/browser/procurement-po-workflow-conflict.spec.ts', 'tests/browser/procurement-draft-order-edit.spec.ts', 'tests/browser/procurement-order-line-close.spec.ts', 'tests/browser/procurement-order-change.spec.ts', 'tests/browser/procurement-order-email.spec.ts', 'tests/browser/receiving-rejected-goods.spec.ts', 'tests/browser/open-purchase-order-import.spec.ts', 'tests/browser/request-order-bulk-steps.spec.ts', 'tests/browser/standing-instructions.spec.ts'], {
  stdio: 'inherit',
  env: { ...process.env, PLAYWRIGHT_RECEIVING_DB: 'true', PLAYWRIGHT_WORKERS: '1' },
})
child.once('exit', (code) => process.exit(code ?? 1))
