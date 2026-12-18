import React from 'react';
import type { FlowComponent } from '@xyne/shared';
import { TextNode } from './TextNode';

interface TableNodeProps {
  node: FlowComponent;
  children?: React.ReactNode;
}

/**
 * Render a table cell string through TextNode's inline mrkdwn parser.
 * `inline` keeps cell text literal — without it "8. Amazon" was parsed as a
 * one-item ordered list and every row rendered as "1.".
 */
const CellContent: React.FC<{ content: string }> = ({ content }) => (
  <TextNode node={{ id: '', type: 'text', props: { content } }} inline />
);

export const TableNode: React.FC<TableNodeProps> = ({ node }) => {
  const props = node.props as
    | {
        rows?: string[][];
        hasHeader?: boolean;
        columnAlignments?: Array<'left' | 'center' | 'right'>;
      }
    | undefined;

  const rows = props?.rows ?? [];
  const hasHeader = props?.hasHeader ?? false;
  const columnAlignments = props?.columnAlignments ?? [];

  if (!rows.length) return null;

  const headerRow = hasHeader ? rows[0] : null;
  const dataRows = hasHeader ? rows.slice(1) : rows;

  const align = (colIndex: number): 'left' | 'center' | 'right' =>
    columnAlignments[colIndex] ?? 'left';

  return (
    <div
      className='flow-artifact-wide my-1 w-full max-w-[720px] overflow-x-auto'
      style={node.style as React.CSSProperties | undefined}
    >
      <table className='my-0 w-full min-w-full border-separate border-spacing-0 overflow-hidden rounded-xl border border-border text-[13px] [&_tbody_tr:hover_td]:bg-foreground/4 [&_tbody_tr:last-child_td]:border-b-0'>
        {headerRow && (
          <thead>
            <tr>
              {headerRow.map((cell, i) => (
                <th
                  key={i}
                  className='whitespace-nowrap border-b border-border bg-muted px-4 py-2.5 text-left font-medium tracking-[0.2px] text-foreground/60'
                  style={{ textAlign: align(i) }}
                >
                  <CellContent content={cell} />
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {dataRows.map((row, ri) => (
            <tr key={ri}>
              {row.map((cell, ci) => (
                <td
                  key={ci}
                  className='whitespace-nowrap border-b border-border px-4 py-2.5 text-foreground/80'
                  style={{ textAlign: align(ci) }}
                >
                  <CellContent content={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
