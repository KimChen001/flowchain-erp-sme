import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { splitKnowledgeContent } from './ai-knowledge-service.mjs'
import { documentNeed, documentSections, IMPORT_REFUSALS, importProblems, indexFailure } from '../../src/modules/ai-assistant/knowledgeText.ts'

const words = (count, from = 0) => Array.from({ length: count }, (_, index) => `word${index + from}`).join(' ')

test('a stored document reads as one text, without the words its passages repeat', async () => {
  const long = words(400)
  const chunks = await splitKnowledgeContent(`Opening line of the guide.\n\n# Returns\n\n${long}\n\n## Damaged goods\n\nReport them within seven days.`)
  assert.ok(chunks.filter((chunk) => chunk.heading === 'Returns').length > 1)
  const sections = documentSections(chunks)
  assert.deepEqual(sections.map((section) => section.heading), ['', 'Returns', 'Damaged goods'])
  assert.equal(sections[0].text, 'Opening line of the guide.')
  assert.equal(sections[1].text.replace(/\s+/g, ' '), long)
  assert.equal(sections[2].text, 'Report them within seven days.')
})

test('passages that repeat nothing keep a paragraph break, and two sections of one name stay apart', () => {
  assert.equal(documentSections([{ content: 'First paragraph.' }, { content: 'Second paragraph.' }])[0].text, 'First paragraph.\n\nSecond paragraph.')
  const twice = documentSections([{ content: '# Notes\n\nOne.', heading: 'Notes' }, { content: '# Notes\n\nTwo.', heading: 'Notes' }])
  assert.deepEqual(twice.map((section) => section.text), ['One.', 'Two.'])
})

test('a document is marked only when there is something to do about it', () => {
  const smart = { smartSearch: true }
  assert.equal(documentNeed({ indexStatus: 'semantic', indexAttemptStatus: 'ready' }, smart), null)
  assert.equal(documentNeed({ indexStatus: 'semantic', indexAttemptStatus: 'failed' }, smart), 'retry')
  assert.equal(documentNeed({ indexStatus: 'outdated' }, smart), 'update')
  assert.equal(documentNeed({ indexStatus: 'partial' }, smart), 'update')
  assert.equal(documentNeed({ indexStatus: 'keyword' }, smart), 'update')
  assert.equal(documentNeed({ indexStatus: 'keyword', indexAttemptStatus: 'processing' }, smart), 'indexing')
  assert.equal(documentNeed({ indexStatus: 'semantic' }, { smartSearch: true, working: true }), 'indexing')
  // Without a smart search service no document can be indexed.
  assert.equal(documentNeed({ indexStatus: 'keyword', indexAttemptStatus: 'failed' }, { smartSearch: false }), null)
})

test('an import says what is missing, and why the server refused it', () => {
  assert.deepEqual(Object.keys(importProblems({ title: ' ', content: 'short', file: false })), ['title', 'content'])
  assert.deepEqual(importProblems({ title: 'Guide', content: '', file: true }), {})
  assert.deepEqual(importProblems({ title: 'Guide', content: words(5), file: false }), {})
  const server = ['ai-knowledge-service.mjs', 'ai-knowledge-file-parser.mjs'].map((name) => readFileSync(new URL(name, import.meta.url), 'utf8')).join('\n')
  for (const [code, refusal] of Object.entries(IMPORT_REFUSALS)) {
    assert.ok(server.includes(`'${code}'`), code)
    assert.match(refusal.text[1], /[\u3400-\u9fff]/)
    assert.doesNotMatch(refusal.text[0], /[\u3400-\u9fff]/)
  }
  assert.notDeepEqual(indexFailure('KNOWLEDGE_QUOTA_EXCEEDED'), indexFailure('KNOWLEDGE_EMBEDDING_INVALID'))
  assert.deepEqual(indexFailure(undefined), indexFailure('anything else'))
})

test('the library opens nothing on top of itself', () => {
  const library = readFileSync(new URL('../../src/modules/ai-assistant/KnowledgeLibrary.tsx', import.meta.url), 'utf8')
  assert.equal(library.match(/<Modal\b/g).length, 1)
  assert.doesNotMatch(library, /role="dialog"|useConfirm|fixed inset/)
})
