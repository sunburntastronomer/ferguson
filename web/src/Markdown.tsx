import type { ReactNode } from 'react';

// Small, safe renderer for the vault-style notes stored in the record. It builds React
// elements only (no raw HTML), and covers what those notes use: headings, tables, lists,
// bold/italic, rules, and Obsidian [[links]], which are shown as plain text.

const INLINE = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`|\[\[[^\]]+\]\]|\[[^\]]+\]\([^)]+\))/g;

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <b key={i}>{inline(part.slice(2, -2))}</b>;
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={i}>{part.slice(1, -1)}</code>;
    if (part.startsWith('[[') && part.endsWith(']]')) {
      const [target, label] = part.slice(2, -2).split('|');
      return <span key={i}>{label ?? target.split('/').pop()}</span>;
    }
    const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (link) return <span key={i}>{link[1]}</span>;
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) return <i key={i}>{inline(part.slice(1, -1))}</i>;
    return part;
  });
}

function cells(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

export function splitFrontmatter(src: string): { meta: [string, string][]; body: string } {
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  if (lines[0]?.trim() !== '---') return { meta: [], body: lines.join('\n') };
  const end = lines.indexOf('---', 1);
  if (end < 0) return { meta: [], body: lines.join('\n') };
  const meta: [string, string][] = [];
  for (const l of lines.slice(1, end)) {
    const m = l.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (m) meta.push([m[1], m[2].replace(/^"|"$/g, '').replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, '$2')]);
    else if (meta.length && l.trim().startsWith('-')) meta[meta.length - 1][1] += (meta[meta.length - 1][1] ? ', ' : '') + l.trim().slice(1).trim();
  }
  return { meta, body: lines.slice(end + 1).join('\n') };
}

export function Markdown({ source }: { source: string }) {
  const { meta, body } = splitFrontmatter(source);
  const lines = body.split('\n');
  const out: ReactNode[] = [];
  let i = 0, key = 0;
  while (i < lines.length) {
    const line = lines[i];
    const t = line.trim();
    if (!t) { i++; continue; }
    const h = t.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const level = Math.min(h[1].length + 1, 5);
      const Tag = `h${level}` as 'h2';
      out.push(<Tag key={key++}>{inline(h[2])}</Tag>); i++; continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) { out.push(<hr key={key++} />); i++; continue; }
    if (t.startsWith('|')) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) { rows.push(cells(lines[i])); i++; }
      const hasHead = rows.length > 1 && rows[1].every((c) => /^:?-{2,}:?$/.test(c));
      const head = hasHead ? rows[0] : null;
      const bodyRows = hasHead ? rows.slice(2) : rows;
      out.push(
        <table className="list md-table" key={key++}>
          {head && <thead><tr>{head.map((c, j) => <th key={j}>{inline(c)}</th>)}</tr></thead>}
          <tbody>{bodyRows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k}>{inline(c)}</td>)}</tr>)}</tbody>
        </table>,
      );
      continue;
    }
    if (/^([-*+]|\d+[.)])\s+/.test(t)) {
      const ordered = /^\d/.test(t);
      const items: ReactNode[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        items.push(<li key={items.length}>{inline(lines[i].replace(/^\s*([-*+]|\d+[.)])\s+/, ''))}</li>); i++;
      }
      out.push(ordered ? <ol key={key++}>{items}</ol> : <ul key={key++}>{items}</ul>);
      continue;
    }
    if (t.startsWith('>')) {
      const q: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) { q.push(lines[i].trim().replace(/^>\s?/, '')); i++; }
      out.push(<blockquote key={key++}>{inline(q.join(' '))}</blockquote>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\||>|([-*+]|\d+[.)])\s|-{3,}$)/.test(lines[i].trim())) { para.push(lines[i].trim()); i++; }
    if (!para.length) { para.push(t); i++; }
    out.push(<p key={key++}>{para.flatMap((l, j) => (j ? [<br key={`b${j}`} />, ...inline(l)] : inline(l)))}</p>);
  }
  return (
    <div className="md">
      {meta.length > 0 && (
        <details className="md-meta">
          <summary>Note properties</summary>
          <table className="list"><tbody>{meta.map(([k, v]) => <tr key={k}><td className="muted">{k}</td><td>{v}</td></tr>)}</tbody></table>
        </details>
      )}
      {out}
    </div>
  );
}

export function decodeBase64Utf8(data: string): string {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}
