// What the knowledge library says about a document. No imports, so tests run
// it under Node.

type Pair = readonly [english: string, chinese: string];

// Long text is stored in passages that repeat the end of the one before, and a
// section's first passage starts with its Markdown heading line. A person reads
// the document as one text: the repeated words once, each heading above its
// own section.
const SHORTEST_REPEAT = 8;
const LONGEST_REPEAT = 400;

function withoutRepeat(before: string, next: string) {
  for (let length = Math.min(before.length, next.length, LONGEST_REPEAT); length >= SHORTEST_REPEAT; length -= 1) {
    if (before.endsWith(next.slice(0, length))) return { joined: true, text: next.slice(length) };
  }
  return { joined: false, text: next };
}

export function documentSections(chunks: Array<{ content: string; heading?: string | null }>) {
  const sections: Array<{ path: string; heading: string; text: string }> = [];
  for (const { content, heading } of chunks) {
    const path = heading || "";
    const last = sections[sections.length - 1];
    const title = path ? /^ {0,3}#{1,3}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*(?:\n|$)/.exec(content) : null;
    if (last && last.path === path && !title) {
      const { joined, text } = withoutRepeat(last.text, content);
      last.text += joined || !last.text ? text : `\n\n${text}`;
      continue;
    }
    sections.push({ path, heading: title ? title[1] : path.split(" › ").pop() || "", text: (title ? content.slice(title[0].length) : content).trim() });
  }
  return sections;
}

// What a document needs from the administrator, if anything. Without a smart
// search service every document is found by its words, which is no fault of
// the document, so nothing is asked.
export type DocumentNeed = "indexing" | "retry" | "update" | null;

export function documentNeed(item: { indexStatus: string; indexAttemptStatus?: string | null }, { smartSearch, working = false }: { smartSearch: boolean; working?: boolean }): DocumentNeed {
  if (working || item.indexAttemptStatus === "processing") return "indexing";
  if (!smartSearch) return null;
  if (item.indexAttemptStatus === "failed") return "retry";
  return item.indexStatus === "semantic" ? null : "update";
}

const FAILURES: Record<string, Pair> = {
  KNOWLEDGE_QUOTA_EXCEEDED: ["The search service has used up its quota. Check its billing, then retry.", "检索服务的额度已用完，请检查账单后重试。"],
  KNOWLEDGE_CREDENTIALS_INVALID: ["The search service rejected its access key. Update the key on the server, then retry.", "检索服务拒绝了访问密钥，请在服务器上更新后重试。"],
  interrupted: ["Indexing was interrupted.", "索引中途中断。"],
};
const FAILED: Pair = ["Indexing did not finish.", "索引没有完成。"];

export const indexFailure = (code?: string | null): Pair => FAILURES[code || ""] || FAILED;

// Why an import was refused, under the field it is about.
export type ImportField = "file" | "title" | "content" | "readers";

export const IMPORT_REFUSALS: Record<string, { field: ImportField; text: Pair }> = {
  KNOWLEDGE_CONTENT_TOO_LONG: { field: "file", text: ["The text is longer than 100,000 characters. Split the document.", "文字超过 100,000 个字符，请拆分后再导入。"] },
  KNOWLEDGE_DOCX_TOO_LARGE: { field: "file", text: ["This Word file is too large. Split it or remove large images.", "这个 Word 文件太大，请拆分或删去大图片。"] },
  KNOWLEDGE_FILE_EMPTY: { field: "file", text: ["No readable text in this file. A scanned PDF has to be turned into text first.", "文件里没有可读的文字。扫描的 PDF 需要先转成文字。"] },
  KNOWLEDGE_FILE_INVALID: { field: "file", text: ["This file is not a valid PDF or Word document.", "这不是有效的 PDF 或 Word 文件。"] },
  KNOWLEDGE_FILE_PARSE_FAILED: { field: "file", text: ["The file could not be read. Check that it is not damaged or password protected.", "无法读取文件，请检查文件是否损坏或设有密码。"] },
  KNOWLEDGE_FILE_SIZE_INVALID: { field: "file", text: ["Files can be up to 5 MB. Split the document.", "文件不能超过 5 MB，请拆分后再导入。"] },
  KNOWLEDGE_FILE_TYPE_NOT_ALLOWED: { field: "file", text: ["Choose a TXT, Markdown, PDF or Word file.", "请选择 TXT、Markdown、PDF 或 Word 文件。"] },
  KNOWLEDGE_PDF_PAGE_LIMIT: { field: "file", text: ["PDF files can have up to 100 pages. Split the document.", "PDF 不能超过 100 页，请拆分后再导入。"] },
  KNOWLEDGE_AUDIENCE_DENIED: { field: "readers", text: ["Choose a group you belong to.", "请选择你所在的阅读范围。"] },
};

// What is missing before anything is sent.
export function importProblems({ title, content, file }: { title: string; content: string; file: boolean }): Partial<Record<ImportField, Pair>> {
  return {
    ...(title.trim() ? {} : { title: ["Enter a title.", "请填写标题。"] as const }),
    ...(file || content.trim().length >= 20 ? {} : { content: ["Choose a file, or paste at least 20 characters.", "请选择文件，或粘贴至少 20 个字符。"] as const }),
  };
}
