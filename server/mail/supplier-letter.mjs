import { escapeHtml } from './sign-in-email.mjs'

// How an email to a supplier looks: the message as it was written, then what
// is recorded, in plain tables that a mail program and a phone can show.

const cell = 'padding:8px 10px;border-bottom:1px solid #e5e5ea;vertical-align:top;'
const side = (column) => (column.number ? 'text-align:right;white-space:nowrap;' : 'text-align:left;')

export const letterText = (value) => escapeHtml(value).replace(/\n/g, '<br>')

// facts: pairs of label and value.
export const letterFacts = (facts) => `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px;border-collapse:collapse;font-size:14px;">
${facts.map(([label, value]) => `<tr><td style="padding:2px 16px 2px 0;color:#6e6e73;vertical-align:top;">${escapeHtml(label)}</td><td style="padding:2px 0;">${escapeHtml(value)}</td></tr>`).join('\n')}
</table>`

// columns: { label, number, of(row) }. Wider than a phone, it scrolls in place.
export const letterTable = (columns, rows) => `<div style="overflow-x:auto;"><table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;font-size:13px;">
<thead><tr>${columns.map((column) => `<th style="${cell}${side(column)}color:#6e6e73;font-weight:600;">${escapeHtml(column.label)}</th>`).join('')}</tr></thead>
<tbody>
${rows.map((row) => `<tr>${columns.map((column) => `<td style="${cell}${side(column)}">${escapeHtml(column.of(row))}</td>`).join('')}</tr>`).join('\n')}
</tbody>
</table></div>`

// The whole email. title: what the record under the message is called; body:
// the HTML under it.
export const letterPage = ({ language, title, heading = title, message, body }) => `<!doctype html>
<html lang="${language === 'zh-CN' ? 'zh-CN' : 'en-US'}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:24px;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;color:#1d1d1f;">
<div style="max-width:760px;">
<p style="margin:0 0 24px;">${letterText(message)}</p>
<h1 style="margin:0 0 4px;padding-top:20px;border-top:1px solid #d2d2d7;font-size:20px;line-height:1.3;">${escapeHtml(heading)}</h1>
${body}
</div>
</body>
</html>`
