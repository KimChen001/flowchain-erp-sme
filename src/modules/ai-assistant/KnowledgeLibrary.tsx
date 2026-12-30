import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, FileUp } from 'lucide-react';
import { ApiError, apiJson } from '../../lib/api-client';
import { apiErrorText } from '../../lib/apiErrorText';
import { useI18n } from '../../i18n/I18n';
import { FadeIn } from '../../components/motion/Motion';
import { Field, inputStyle, Modal } from '../../components/ui';
import { FieldError, focusFirstInvalid } from '../../components/ui/formLayout';
import { listButtonClass, rowActionClass } from '../../components/ui/listLayout';
import { LoadingLines } from '../../components/ui/loading';
import { documentNeed, documentSections, IMPORT_REFUSALS, importProblems, indexFailure, type DocumentNeed, type ImportField } from './knowledgeText';

const endpoint = '/api/ai-runtime/knowledge';
const FILE_TYPES = '.txt,.md,.markdown,.pdf,.docx,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const LOAD_FAILED = ['Could not load the knowledge library. Try again.', '知识库加载失败，请重试。'] as const;
const READERS = [
  ['', 'Everyone in the workspace', '工作区全部成员'],
  ['finance.payable.read', 'Payables readers', '应付账款阅读者'],
  ['procurement.purchase_order.read', 'Purchase order readers', '采购订单阅读者'],
] as const;

type Source = { id: string; title: string; requiredPermission?: string | null; createdAt?: string; indexStatus: 'semantic' | 'partial' | 'keyword' | 'outdated'; indexAttemptStatus?: string; indexAttemptError?: string };
type Capabilities = { embeddingConfigured: boolean; generationConfigured?: boolean };
type Library = { items: Source[]; canManage: boolean; capabilities?: Capabilities };
type SourceText = { title: string; chunks: Array<{ id: string; position: number; content: string; heading?: string | null }> };
type PendingFile = { fileName: string; contentBase64: string };
type View = { at: 'list' } | { at: 'import' } | { at: 'document'; id: string };

// One dialog: the documents, one of them to read, or the import form. Each
// takes the place of the one before, so nothing opens on top of the dialog.
export function KnowledgeLibrary({ onClose }: { onClose: () => void }) {
  const { language, locale, timezone } = useI18n();
  const say = (english: string, chinese: string) => (language === 'zh-CN' ? chinese : english);
  const sayPair = (pair: readonly [string, string]) => say(pair[0], pair[1]);
  // A failed request in the interface language, never the server's own words.
  const failed = (reason: unknown, fallback: readonly [string, string]) => apiErrorText(reason, language, fallback);
  const [library, setLibrary] = useState<Library | null>(null);
  const [view, setView] = useState<View>({ at: 'list' });
  const [text, setText] = useState<SourceText | null>(null);
  const [workingId, setWorkingId] = useState<string | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [file, setFile] = useState<PendingFile | null>(null);
  const [readers, setReaders] = useState('');
  const [problems, setProblems] = useState<Partial<Record<ImportField, readonly [string, string]>>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const opened = useRef('');
  const items = library?.items || [];
  const canManage = Boolean(library?.canManage);
  const smartSearch = Boolean(library?.capabilities?.embeddingConfigured);
  const open = view.at === 'document' ? items.find(item => item.id === view.id) : undefined;

  const refresh = useCallback(async () => { setLibrary(await apiJson<Library>(endpoint)); }, []);
  useEffect(() => { refresh().catch(e => setError(failed(e, LOAD_FAILED))); }, []);
  const processing = items.some(item => item.indexAttemptStatus === 'processing');
  useEffect(() => {
    if (!processing && !busy) return;
    const timer = window.setInterval(() => refresh().catch(() => {}), 2000);
    return () => window.clearInterval(timer);
  }, [processing, busy, refresh]);

  const reading = view.at === 'document' ? view.id : '';
  useEffect(() => {
    setText(null);
    if (!reading) return;
    const controller = new AbortController();
    apiJson<SourceText>(`${endpoint}/${encodeURIComponent(reading)}`, { signal: controller.signal }).then(setText)
      .catch(e => { if (!controller.signal.aborted) setError(failed(e, ['Could not load the document. Try again.', '资料加载失败，请重试。'])); });
    return () => controller.abort();
  }, [reading]);

  // Another view starts at its top with the keyboard in it; back in the list,
  // on the document that was open.
  function go(next: View) {
    if (view.at === 'document') opened.current = view.id;
    setError(''); setArchiving(false); setProblems({}); setView(next);
    requestAnimationFrame(() => {
      const root = body.current;
      root?.closest('.fc-body')?.scrollTo({ top: 0 });
      const row = next.at === 'list' && opened.current ? root?.querySelector<HTMLElement>(`[data-document="${CSS.escape(opened.current)}"]`) : null;
      (row || root?.querySelector<HTMLElement>('[data-view-start]'))?.focus();
    });
  }

  // Escape, the backdrop or × on a form with something in it goes back to the
  // list and keeps the words; the import form shows them again.
  const typed = Boolean(content.trim() || file || title.trim());
  const close = () => (view.at === 'import' && typed ? go({ at: 'list' }) : onClose());

  function choose(chosen: File | undefined) {
    if (!chosen) return;
    const refuse = (code: string) => { setFile(null); setProblems(now => ({ ...now, file: IMPORT_REFUSALS[code].text })); };
    if (chosen.size > 5 * 1024 * 1024) { refuse('KNOWLEDGE_FILE_SIZE_INVALID'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result || '');
      setFile({ fileName: chosen.name, contentBase64: value.slice(value.indexOf(',') + 1) });
      setTitle(now => now || chosen.name.replace(/\.[^.]+$/, ''));
      setContent(''); setProblems({});
    };
    reader.onerror = () => refuse('KNOWLEDGE_FILE_PARSE_FAILED');
    reader.readAsDataURL(chosen);
  }

  async function save() {
    const missing = importProblems({ title, content, file: Boolean(file) });
    setProblems(missing); setError('');
    if (Object.keys(missing).length) { focusFirstInvalid(body.current); return; }
    setBusy(true);
    try {
      const sent = { title, language, requiredPermission: readers || null, ...(file || { content }) };
      await apiJson(file ? `${endpoint}/import` : endpoint, { method: 'POST', body: JSON.stringify(sent) });
      setTitle(''); setContent(''); setFile(null); setReaders('');
      await refresh().catch(() => {});
      opened.current = ''; go({ at: 'list' });
    } catch (e) {
      const refusal = e instanceof ApiError && e.code ? IMPORT_REFUSALS[e.code] : undefined;
      if (refusal) setProblems({ [refusal.field]: refusal.text });
      else setError(failed(e, ['Could not import the document. Check it and try again.', '资料导入失败，请检查后重试。']));
    } finally { setBusy(false); }
  }

  async function reindex(id: string) {
    setBusy(true); setWorkingId(id); setError('');
    try { await apiJson(`${endpoint}/${encodeURIComponent(id)}/reindex`, { method: 'POST' }); }
    catch (e) { setError(failed(e, ['Could not index the document. Try again.', '建立索引失败，请重试。'])); }
    finally { await refresh().catch(() => {}); setBusy(false); setWorkingId(null); }
  }

  async function archive(id: string) {
    setBusy(true); setError('');
    try { await apiJson(`${endpoint}/${encodeURIComponent(id)}`, { method: 'DELETE' }); await refresh().catch(() => {}); opened.current = ''; go({ at: 'list' }); }
    catch (e) { setError(failed(e, ['Could not archive the document. Try again.', '归档失败，请重试。'])); }
    finally { setBusy(false); }
  }

  const needOf = (item: Source): DocumentNeed => (canManage ? documentNeed(item, { smartSearch, working: workingId === item.id }) : null);
  // The line under the title: who reads it and since when, or what is wrong.
  const underTitle = (need: DocumentNeed, item: Source) => need === 'retry' ? <span className="text-red-600">{sayPair(indexFailure(item.indexAttemptError))}</span>
    : need === 'update' ? say('Found by its words only until the index is updated.', '更新索引前，只能按原词找到。')
      : need === 'indexing' ? say('Indexing…', '正在建立索引…') : facts(item);
  const needButton = (need: DocumentNeed, item: Source) => need === 'retry' || need === 'update'
    ? <button type="button" disabled={busy} data-testid="knowledge-reindex" onClick={() => reindex(item.id)} className={`${rowActionClass.neutral} relative z-10 disabled:opacity-50`}>{need === 'retry' ? say('Retry', '重试') : say('Update index', '更新索引')}</button>
    : null;
  const readersOf = (item: Source) => { const row = READERS.find(([code]) => code === (item.requiredPermission || '')); return row ? say(row[1], row[2]) : ''; };
  const day = (value?: string) => { const date = new Date(value || ''); return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: timezone }).format(date) : ''; };
  const facts = (item: Source) => [readersOf(item), item.createdAt ? say(`Added ${day(item.createdAt)}`, `${day(item.createdAt)} 导入`) : ''].filter(Boolean).join(' · ');
  const backButton = <button type="button" data-testid="knowledge-back" onClick={() => go({ at: 'list' })} className={`${listButtonClass.outline} mr-auto`}><ChevronLeft size={15} aria-hidden="true" />{say('All documents', '全部资料')}</button>;

  const footer = view.at === 'import' ? <>
    {backButton}
    <button type="button" data-testid="knowledge-import" disabled={busy} onClick={save} className={listButtonClass.primary}>{busy ? say('Importing…', '正在导入…') : say('Import', '导入')}</button>
  </> : view.at === 'document' ? archiving ? <>
    <p className="mr-auto text-[13px] text-slate-700">{say('Archive this document? The assistant will stop using it.', '归档这份资料？助手将不再使用它。')}</p>
    <button type="button" autoFocus onClick={() => setArchiving(false)} className={listButtonClass.outline}>{say('Keep it', '保留')}</button>
    <button type="button" data-testid="knowledge-archive-confirm" disabled={busy} onClick={() => archive(view.id)} className={listButtonClass.danger}>{say('Archive', '归档')}</button>
  </> : <>
    {backButton}
    {canManage && open && <button type="button" data-testid="knowledge-archive" disabled={busy || needOf(open) === 'indexing'} onClick={() => setArchiving(true)} className={listButtonClass.outline}>{say('Archive', '归档')}</button>}
  </> : canManage ? <button type="button" data-testid="knowledge-import-open" onClick={() => go({ at: 'import' })} className={listButtonClass.primary}>{say('Import a document', '导入资料')}</button> : undefined;

  const notes = canManage && library?.capabilities ? [
    smartSearch ? '' : say('Documents are found by their words. Searching by meaning is not set up on this server.', '目前按原词查找资料，服务器还没有设置按意思检索。'),
    library.capabilities.generationConfigured === false ? say('No answer model is set up, so answers quote the documents.', '还没有设置回答模型，回答会直接引用资料原文。') : '',
  ].filter(Boolean) : [];

  return <div data-testid="knowledge-library" className="relative z-[80]">
    <Modal open form={view.at === 'import'} onClose={close} title={view.at === 'import' ? say('Import a document', '导入资料') : say('Knowledge library', '公司知识库')} width={640} footer={footer}>
      <div ref={body}>
        {error && <p role="alert" className="mb-4 text-[13px] text-red-600">{error}</p>}
        <FadeIn key={view.at === 'document' ? view.id : view.at}>
          {view.at === 'list' ? <>
            {!library && !error && <LoadingLines lines={4} />}
            {library && !items.length && <p className="py-6 text-center text-[13px] text-slate-600">{canManage ? say('Import a product guide or a handbook, and the assistant can answer from it.', '导入产品说明或公司手册后，助手就能据此回答。') : say('No documents yet.', '还没有资料。')}</p>}
            {items.length > 0 && <ul className="-mx-3 -my-2">{items.map(item => {
              const need = needOf(item);
              return <li key={item.id} data-testid="knowledge-document-row" className="relative flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg px-3 py-3 transition-colors hover:bg-slate-50">
                <div className="min-w-0 flex-1 basis-60">
                  <button type="button" data-document={item.id} onClick={() => go({ at: 'document', id: item.id })} className="block max-w-full break-words text-left text-[14px] font-medium text-slate-900 after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-blue-500">{item.title}</button>
                  <p className="mt-0.5 text-[12px] leading-[18px] text-slate-500">{underTitle(need, item)}</p>
                </div>
                {needButton(need, item)}
              </li>;
            })}</ul>}
            {notes.length > 0 && <p data-testid="knowledge-search-note" className="mt-5 text-[12px] leading-[18px] text-slate-500">{notes.join(' ')}</p>}
          </> : view.at === 'document' ? <article data-testid="knowledge-document">
            <h3 tabIndex={-1} data-view-start className="break-words text-[17px] font-semibold leading-6 text-slate-900 outline-none">{text?.title || open?.title}</h3>
            {open && facts(open) && <p className="mt-1 text-[12px] leading-[18px] text-slate-500">{facts(open)}</p>}
            {!text && !error && <LoadingLines lines={6} className="mt-5" />}
            {text && documentSections(text.chunks).map((section, index) => <section key={index} className="mt-5">
              {section.heading && <h4 className="mb-1.5 text-[14px] font-semibold text-slate-900">{section.heading}</h4>}
              <p className="whitespace-pre-wrap break-words text-[14px] leading-6 text-slate-700">{section.text}</p>
            </section>)}
          </article> : <div className="space-y-5">
            <div>
              <p className="mb-1.5 text-[13px] font-semibold leading-5 text-slate-600">{say('File', '文件')}</p>
              <div className="flex flex-wrap items-center gap-3">
                <label className={`${listButtonClass.outline} cursor-pointer focus-within:ring-2 focus-within:ring-blue-500`}>
                  <FileUp size={15} aria-hidden="true" />{file ? say('Choose another', '换一个文件') : say('Choose a file', '选择文件')}
                  <input type="file" data-view-start data-testid="knowledge-file" accept={FILE_TYPES} className="sr-only" aria-describedby={problems.file ? 'knowledge-file-error' : undefined} aria-invalid={problems.file ? true : undefined} onChange={e => { choose(e.target.files?.[0]); e.target.value = ''; }} />
                </label>
                {file ? <span className="min-w-0 break-all text-[13px] text-slate-700">{file.fileName}</span> : <span className="text-[12px] text-slate-500">{say('TXT, Markdown, PDF or Word, up to 5 MB', 'TXT、Markdown、PDF 或 Word，不超过 5 MB')}</span>}
                {file && <button type="button" onClick={() => setFile(null)} className="text-[13px] font-medium text-blue-600 hover:underline max-sm:min-h-9">{say('Remove', '移除')}</button>}
              </div>
              {problems.file && <FieldError id="knowledge-file-error">{sayPair(problems.file)}</FieldError>}
            </div>
            {!file && <Field label={say('Or paste the text', '或粘贴文字')} error={problems.content && sayPair(problems.content)}>
              <textarea data-testid="knowledge-content" value={content} maxLength={100000} rows={6} onChange={e => { setContent(e.target.value); setProblems(({ content: _, file: __, ...rest }) => rest); }} style={inputStyle} />
            </Field>}
            <Field label={say('Title', '标题')} required error={problems.title && sayPair(problems.title)}>
              <input data-testid="knowledge-title" value={title} maxLength={160} onChange={e => { setTitle(e.target.value); setProblems(({ title: _, ...rest }) => rest); }} style={inputStyle} />
            </Field>
            <Field label={say('Who can read it', '谁可以看')} error={problems.readers && sayPair(problems.readers)}>
              <select value={readers} onChange={e => { setReaders(e.target.value); setProblems(({ readers: _, ...rest }) => rest); }} style={inputStyle}>{READERS.map(([code, english, chinese]) => <option key={code} value={code}>{say(english, chinese)}</option>)}</select>
            </Field>
          </div>}
        </FadeIn>
      </div>
    </Modal>
  </div>;
}
