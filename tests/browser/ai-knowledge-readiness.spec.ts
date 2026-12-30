import { test, expect, type Page } from '@playwright/test';

async function openAssistant(page: Page) {
  const response = await page.request.post('/api/auth/login', { data: { email: 'admin@example.com', name: 'Admin', company: 'Demo' } });
  expect(response.ok()).toBeTruthy();
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('flowchain:auth-token', token);
    localStorage.setItem('flowchain:current-user', JSON.stringify(user));
  }, await response.json());
  await page.route('**/api/me/localization', route => route.fulfill({ json: { effectiveLanguage: 'en-US', languagePreference: 'en-US', defaultLanguage: 'en-US', locale: 'en-US', timezone: 'America/New_York' } }));
  await page.goto('/app/overview/risks');
  await page.getByTestId('ai-assistant-toggle').click();
  // No search-mode select: the server picks records or documents from the question.
  await expect(page.getByTestId('ai-assistant-panel')).toBeVisible();
  await expect(page.getByTestId('ai-query-mode')).toHaveCount(0);
}

// The knowledge library sits behind the panel's "More" menu.
async function openLibrary(page: Page) {
  await page.getByTestId('ai-more-menu').click();
  await page.getByTestId('ai-knowledge-library').click();
}

test('library marks a document whose index failed, and retries it in place', async ({ page }) => {
  let failed = true;
  await page.route('**/api/ai-runtime/knowledge', route => route.fulfill({ json: {
    canManage: true, capabilities: { embeddingConfigured: true, model: 'test-v1', dimensions: 2, vectorStorage: 'local_vectors' },
    items: [{ id: 'guide', title: 'Product guide', _count: { chunks: 2 }, indexStatus: failed ? 'keyword' : 'semantic', indexedChunks: failed ? 0 : 2, indexAttemptStatus: failed ? 'failed' : 'ready', indexAttemptError: failed ? 'KNOWLEDGE_EMBEDDING_UNAVAILABLE' : null, embeddingModel: failed ? null : 'test-v1', embeddingDimensions: failed ? null : 2 }],
  } }));
  let finish!: () => void;
  const held = new Promise<void>(resolve => { finish = resolve; });
  await page.route('**/api/ai-runtime/knowledge/guide/reindex', async route => { await held; failed = false; await route.fulfill({ json: { indexStatus: 'semantic' } }); });
  await openAssistant(page);
  await openLibrary(page);
  const library = page.getByTestId('knowledge-library');
  const row = library.getByTestId('knowledge-document-row');
  await expect(row).toContainText('Indexing did not finish.');
  await row.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(row).toContainText('Indexing…');
  await expect(row.getByTestId('knowledge-reindex')).toHaveCount(0);
  finish();
  // Nothing to do about it any more: who can read it, and no mark.
  await expect(row).toContainText('Everyone in the workspace');
  await expect(row.getByTestId('knowledge-reindex')).toHaveCount(0);
  await expect(library).not.toContainText(/[\u3400-\u9fff]/);
});

test('one dialog reads, archives and imports a document', async ({ page }) => {
  let items = [{ id: 'guide', title: 'Product guide', requiredPermission: null as string | null, createdAt: '2026-11-20T18:00:00Z', _count: { chunks: 2 }, indexStatus: 'keyword' }];
  const imports: Array<Record<string, unknown>> = [];
  await page.route('**/api/ai-runtime/knowledge', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { canManage: true, capabilities: { embeddingConfigured: false, generationConfigured: true }, items } });
    imports.push(route.request().postDataJSON());
    items = [{ ...items[0], id: 'new', title: String(imports.at(-1)?.title) }, ...items];
    return route.fulfill({ status: 201, json: items[0] });
  });
  await page.route('**/api/ai-runtime/knowledge/import', route => route.fulfill({ status: 400, json: { code: 'KNOWLEDGE_FILE_EMPTY', error: 'server words' } }));
  await page.route('**/api/ai-runtime/knowledge/guide', route => {
    if (route.request().method() === 'DELETE') { items = items.filter(item => item.id !== 'guide'); return route.fulfill({ json: { archived: true } }); }
    return route.fulfill({ json: { title: 'Product guide', chunks: [
      { id: 'c1', position: 0, heading: 'Returns', content: '# Returns\n\nReport damaged goods within seven days.' },
      { id: 'c2', position: 1, heading: 'Returns', content: 'Report damaged goods within seven days. Keep the packing.' },
    ] } });
  });
  await openAssistant(page);
  await openLibrary(page);
  const library = page.getByTestId('knowledge-library');
  const row = library.getByTestId('knowledge-document-row');
  // Without a smart search service no document is marked; one line says so.
  await expect(library.getByTestId('knowledge-search-note')).toContainText('Documents are found by their words.');
  await expect(row.getByTestId('knowledge-reindex')).toHaveCount(0);

  // The whole row opens the document, in the same dialog, as one text.
  await row.click({ position: { x: 400, y: 20 } });
  await expect(library.getByRole('dialog')).toHaveCount(1);
  await expect(row).toHaveCount(0);
  const text = library.getByTestId('knowledge-document');
  await expect(text.getByRole('heading', { name: 'Returns' })).toBeVisible();
  await expect(text).toContainText('Report damaged goods within seven days. Keep the packing.');
  expect((await text.innerText()).match(/Report damaged goods/g)).toHaveLength(1);
  await library.getByTestId('knowledge-back').click();
  await expect(row.getByRole('button', { name: 'Product guide' })).toBeFocused();

  // Import: what is missing is said under its field, a refused file under the file.
  await library.getByTestId('knowledge-import-open').click();
  await library.getByTestId('knowledge-import').click();
  await expect(library).toContainText('Choose a file, or paste at least 20 characters.');
  await expect(library).toContainText('Enter a title.');
  await library.getByTestId('knowledge-file').setInputFiles({ name: 'Scanned handbook.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
  await expect(library.getByTestId('knowledge-title')).toHaveValue('Scanned handbook');
  await library.getByTestId('knowledge-import').click();
  await expect(library).toContainText('No readable text in this file.');
  await expect(library).not.toContainText('server words');
  await library.getByRole('button', { name: 'Remove' }).click();
  await library.getByTestId('knowledge-content').fill('Orders are packed by hand and leave on Fridays.');
  // Escape on a form with words in it keeps them.
  await page.keyboard.press('Escape');
  await expect(row).toHaveCount(1);
  await library.getByTestId('knowledge-import-open').click();
  await expect(library.getByTestId('knowledge-content')).toHaveValue('Orders are packed by hand and leave on Fridays.');
  await library.getByTestId('knowledge-import').click();
  await expect(row).toHaveCount(2);
  expect(imports).toEqual([{ title: 'Scanned handbook', language: 'en-US', requiredPermission: null, content: 'Orders are packed by hand and leave on Fridays.' }]);

  // Archive asks once more in the same dialog.
  await row.getByRole('button', { name: 'Product guide' }).click();
  await library.getByTestId('knowledge-archive').click();
  await expect(library.getByRole('dialog')).toHaveCount(1);
  await library.getByRole('button', { name: 'Keep it' }).click();
  await library.getByTestId('knowledge-archive').click();
  await library.getByTestId('knowledge-archive-confirm').click();
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Scanned handbook');
  await page.keyboard.press('Escape');
  await expect(library).toHaveCount(0);
});
