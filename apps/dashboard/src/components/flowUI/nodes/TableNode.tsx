import React, { useContext, useState } from 'react';
import { CopyCopied, CopyDefault, GridTable } from '@xyne/icons';
import type { FlowComponent } from '@xyne/shared';
import { useCopyButton } from '../../../hooks/useCopyButton';
import { FlowContext } from '../FlowContext';
import { TextNode } from './TextNode';
import { CARD_ICON_BUTTON, CardHeader, CardShell } from './cardPrimitives';
import { InsideWidgetPreviewContext, WidgetPreview } from './WidgetPreview';
import { expandIntoPanel } from './panelExpand';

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

export const tableAsText = (rows: string[][]): string =>
  rows.map(row => row.map(cell => cell.replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n');

const TableGrid: React.FC<{
  headerRow: string[] | null;
  dataRows: string[][];
  align: (colIndex: number) => 'left' | 'center' | 'right';
}> = ({ headerRow, dataRows, align }) => (
  <table className='flow-card-table my-0 w-full min-w-full border-separate border-spacing-0 text-[13px] [&_tbody_tr:hover_td]:bg-foreground/4 [&_tbody_tr:last-child_td]:border-b-0'>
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
);

export const TableNode: React.FC<TableNodeProps> = ({ node }) => {
  const { copied, copy } = useCopyButton();
  const flow = useContext(FlowContext) ?? undefined;
  const conversationId = flow?.conversationId;
  const insidePreview = useContext(InsideWidgetPreviewContext);
  const [expanded, setExpanded] = useState(false);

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

  const headerRow = hasHeader ? (rows[0] ?? null) : null;
  const dataRows = hasHeader ? rows.slice(1) : rows;

  const align = (colIndex: number): 'left' | 'center' | 'right' =>
    columnAlignments[colIndex] ?? 'left';

  const rowCount = dataRows.length;
  const grid = <TableGrid headerRow={headerRow} dataRows={dataRows} align={align} />;
  const previewBody = <div className='overflow-auto rounded-xl border border-border'>{grid}</div>;
  const expand = (): void =>
    expandIntoPanel(
      flow,
      { nodeId: node.id, kind: 'table', title: 'Table', render: () => previewBody },
      () => setExpanded(true),
    );

  return (
    <CardShell style={node.style as React.CSSProperties | undefined} className='my-1'>
      <CardHeader
        className='border-b border-border px-4 py-2.5'
        icon={<GridTable size={16} aria-label='Table' />}
        title='Table'
        meta={`${rowCount} ${rowCount === 1 ? 'row' : 'rows'}`}
        actions={
          <button
            type='button'
            onClick={() => copy(tableAsText(rows))}
            aria-label={copied ? 'Copied' : 'Copy table'}
            className={CARD_ICON_BUTTON}
            data-track-category='TABLE_ARTIFACT'
            data-track-name='COPY_TABLE'
          >
            {copied ? (
              <CopyCopied size={16} className='shrink-0' />
            ) : (
              <CopyDefault size={16} className='shrink-0' />
            )}
          </button>
        }
        onExpand={insidePreview ? undefined : expand}
        expandAriaLabel='Expand table'
        trackCategory='TABLE_ARTIFACT'
        trackName='EXPAND_TABLE'
      />

      <div className='overflow-x-auto'>{grid}</div>

      <WidgetPreview
        open={expanded}
        onOpenChange={setExpanded}
        idPrefix='table-preview'
        label='Table'
        title='Table'
        description={`Table with ${rowCount} ${rowCount === 1 ? 'row' : 'rows'}`}
        conversationId={conversationId ?? undefined}
        tracking={{ category: 'TABLE_ARTIFACT', closeName: 'CLOSE_TABLE_PREVIEW' }}
      >
        {previewBody}
      </WidgetPreview>
    </CardShell>
  );
};
