import type { ReactNode } from 'react';
import { openExternalUrl } from '../lib/format';

interface MarkdownPreviewProps {
  content: string;
}

type BlockNode =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'ul'; items: Array<{ text: string; indent: number }> }
  | { type: 'ol'; items: Array<{ text: string; indent: number }> }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'code'; lang: string; code: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'hr' };

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return false;
  return cells.every((cell) => /^:?-{2,}:?$/.test(cell.trim()));
}

function splitTableRow(line: string): string[] {
  const stripped = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return stripped.split('|').map((c) => c.trim());
}

function parseMarkdownBlocks(raw: string): BlockNode[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = trimmed.match(/^```([\w-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing ```
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Heading (# .. ####)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1]!.length,
        text: headingMatch[2]!.trim(),
      });
      i += 1;
      continue;
    }

    // GFM Table (header row + separator row)
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1] ?? '')
    ) {
      const headers = splitTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowLine = lines[i]!.trim();
        if (!rowLine || !rowLine.includes('|')) break;
        rows.push(splitTableRow(rowLine));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // Unordered list
    const ulMatch = line.match(/^(\s*)[-*+]\s+(.+)$/);
    if (ulMatch) {
      const items: Array<{ text: string; indent: number }> = [];
      while (i < lines.length) {
        const m = lines[i]!.match(/^(\s*)[-*+]\s+(.+)$/);
        if (!m) break;
        items.push({ indent: Math.floor(m[1]!.length / 2), text: m[2]! });
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Ordered list
    const olMatch = line.match(/^(\s*)\d+\.\s+(.+)$/);
    if (olMatch) {
      const items: Array<{ text: string; indent: number }> = [];
      while (i < lines.length) {
        const m = lines[i]!.match(/^(\s*)\d+\.\s+(.+)$/);
        if (!m) break;
        items.push({ indent: Math.floor(m[1]!.length / 2), text: m[2]! });
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Paragraph (join consecutive non-special lines)
    const paraLines: string[] = [trimmed];
    i += 1;
    while (i < lines.length) {
      const next = lines[i]!;
      const nextTrim = next.trim();
      if (
        !nextTrim ||
        nextTrim.startsWith('#') ||
        nextTrim.startsWith('```') ||
        nextTrim.startsWith('>') ||
        /^(\s*)[-*+]\s+/.test(next) ||
        /^(\s*)\d+\.\s+/.test(next) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(nextTrim) ||
        (nextTrim.includes('|') &&
          i + 1 < lines.length &&
          isTableSeparator(lines[i + 1] ?? ''))
      ) {
        break;
      }
      paraLines.push(nextTrim);
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
  }

  return blocks;
}

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Match inline code, links, bold, italic
  const tokenRegex =
    /(`[^`]+`|\[[^\]]+\]\((https?:\/\/[^\s)]+)\)|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={keyIdx++}
          className="font-mono-num rounded border border-white/[0.08] bg-[#101319] px-1.5 py-[1px] text-[12px] text-emerald-300"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={keyIdx++} className="font-semibold text-[#f3f5fa]">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={keyIdx++} className="italic text-[#cfd5e2]">
          {token.slice(1, -1)}
        </em>,
      );
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
      if (linkMatch) {
        const label = linkMatch[1]!;
        const href = linkMatch[2]!;
        nodes.push(
          <a
            key={keyIdx++}
            href={href}
            onClick={(e) => {
              e.preventDefault();
              openExternalUrl(href);
            }}
            className="text-sky-400 underline decoration-sky-400/40 underline-offset-2 hover:text-sky-300"
          >
            {label}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    }

    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

export function MarkdownPreview({ content }: MarkdownPreviewProps) {
  const blocks = parseMarkdownBlocks(content);

  if (blocks.length === 0) {
    return (
      <p className="text-[13px] text-[#7c8599]">暂无内容。</p>
    );
  }

  return (
    <article className="space-y-3 text-[13px] leading-relaxed text-[#d4d9e5]">
      {blocks.map((block, idx) => {
        switch (block.type) {
          case 'heading': {
            if (block.level === 1) {
              return (
                <h1
                  key={idx}
                  className="border-b border-white/[0.08] pb-2 text-[17px] font-semibold tracking-tight text-[#f3f5fa]"
                >
                  {renderInline(block.text)}
                </h1>
              );
            }
            if (block.level === 2) {
              return (
                <h2
                  key={idx}
                  className="pt-2 text-[14.5px] font-semibold tracking-tight text-[#edf0f7]"
                >
                  {renderInline(block.text)}
                </h2>
              );
            }
            if (block.level === 3) {
              return (
                <h3
                  key={idx}
                  className="pt-1 text-[13.5px] font-semibold text-[#d4d9e5]"
                >
                  {renderInline(block.text)}
                </h3>
              );
            }
            return (
              <h4 key={idx} className="text-[12.5px] font-semibold text-[#b5bece]">
                {renderInline(block.text)}
              </h4>
            );
          }

          case 'paragraph':
            return (
              <p key={idx} className="text-[13px] leading-6 text-[#cfd5e2]">
                {renderInline(block.text)}
              </p>
            );

          case 'ul':
            return (
              <ul key={idx} className="space-y-1.5 pl-4">
                {block.items.map((item, itemIdx) => (
                  <li
                    key={itemIdx}
                    style={{ marginLeft: item.indent > 0 ? `${Math.min(item.indent, 3) * 14}px` : undefined }}
                    className="list-disc text-[13px] leading-6 text-[#d4d9e5] marker:text-[#667085]"
                  >
                    {renderInline(item.text)}
                  </li>
                ))}
              </ul>
            );

          case 'ol':
            return (
              <ol key={idx} className="space-y-1.5 pl-5">
                {block.items.map((item, itemIdx) => (
                  <li
                    key={itemIdx}
                    style={{ marginLeft: item.indent > 0 ? `${Math.min(item.indent, 3) * 14}px` : undefined }}
                    className="list-decimal text-[13px] leading-6 text-[#d4d9e5] marker:font-mono-num marker:text-[#7c8599]"
                  >
                    {renderInline(item.text)}
                  </li>
                ))}
              </ol>
            );

          case 'blockquote':
            return (
              <blockquote
                key={idx}
                className="space-y-1 rounded-r-md border-l-2 border-emerald-500/45 bg-white/[0.025] py-1.5 pr-3 pl-3 text-[12.5px] text-[#a7b0c2]"
              >
                {block.lines.map((line, lIdx) => (
                  <p key={lIdx}>{renderInline(line)}</p>
                ))}
              </blockquote>
            );

          case 'code':
            return (
              <pre
                key={idx}
                className="overflow-x-auto rounded-lg border border-white/[0.08] bg-[#101319] p-3 font-mono-num text-[12px] leading-5 text-[#cfd5e2]"
              >
                <code>{block.code}</code>
              </pre>
            );

          case 'table':
            return (
              <div
                key={idx}
                className="overflow-x-auto rounded-lg border border-white/[0.08]"
              >
                <table className="w-full border-collapse text-left text-[12px]">
                  <thead className="bg-[#101319] text-[#98a2b3]">
                    <tr>
                      {block.headers.map((header, hIdx) => (
                        <th
                          key={hIdx}
                          className="border-b border-white/[0.08] px-3 py-2 font-medium"
                        >
                          {renderInline(header)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05] bg-[#15181f]/60">
                    {block.rows.map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-white/[0.02]">
                        {block.headers.map((_, cIdx) => (
                          <td key={cIdx} className="px-3 py-1.5 text-[#d4d9e5]">
                            {renderInline(row[cIdx] ?? '')}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );

          case 'hr':
            return <hr key={idx} className="border-white/[0.08]" />;
        }
      })}
    </article>
  );
}
