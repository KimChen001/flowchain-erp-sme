import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// UI self-check 12/20: on a 1024 px window the Reorder list page scrolled
// sideways by 31 px. The screen-reader-only "Below suggestion" labels in the
// table are absolutely positioned; with no positioned box around the table's
// scroll area they were placed against the page, past the window's edge. The
// scroll area is now the positioned box, so it clips them.

const page = readFileSync(new URL('../../src/modules/inventory/ReorderListPage.tsx', import.meta.url), 'utf8')

test('the reorder table scroll area is the positioned box for its screen-reader labels', () => {
  assert.match(page, /className="sr-only" data-testid="reorder-below-suggestion"/)
  assert.match(page, /<div className="relative overflow-x-auto">\s*<table className="w-full min-w-\[1240px\] text-xs">/)
  // No other horizontal scroll area on the page leaves the labels loose.
  assert.equal(page.match(/className="overflow-x-auto"/g), null)
})
