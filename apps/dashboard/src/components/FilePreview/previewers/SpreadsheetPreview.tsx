import { useEffect, useState, type ReactElement } from 'react';
import { Sheet } from 'lucide-react';
import { PreviewMessage, PreviewMeta, PreviewSkeletonView, usePreviewDownload } from '../chrome';
import type { PreviewerProps } from '../types';
import { DataGrid } from './grid/DataGrid';
import { MAX_COLUMNS, MAX_ROWS } from './spreadsheet/limits';
import SpreadsheetWorker from './spreadsheet/spreadsheet.worker?worker';
import type { SpreadsheetSheet, SpreadsheetWorkerResponse } from './spreadsheet/spreadsheet.worker';
import { Tabs, TabsList, TabsTrigger } from '@xyne/ui/components/tabs';

type Workbook =
  | { status: 'reading' }
  | { status: 'read'; sheets: SpreadsheetSheet[] }
  | { status: 'unreadable' };

/** A workbook as its sheets, one at a time, picked from the tabs along the bottom. */
export default function SpreadsheetPreview(props: PreviewerProps): ReactElement {
  const download = usePreviewDownload();
  const [workbook, setWorkbook] = useState<Workbook>({ status: 'reading' });
  const [sheetIndex, setSheetIndex] = useState(0);

  useEffect(() => {
    if (!props.content) return;
    let cancelled = false;
    const worker = new SpreadsheetWorker();
    setWorkbook({ status: 'reading' });
    setSheetIndex(0);
    worker.onmessage = (event: MessageEvent<SpreadsheetWorkerResponse>) => {
      if (cancelled) return;
      setWorkbook(
        event.data.ok ? { status: 'read', sheets: event.data.sheets } : { status: 'unreadable' },
      );
      worker.terminate();
    };
    worker.onerror = () => {
      if (!cancelled) setWorkbook({ status: 'unreadable' });
      worker.terminate();
    };
    void props.content.arrayBuffer().then(buffer => {
      if (!cancelled) worker.postMessage(buffer, [buffer]);
    });
    return () => {
      cancelled = true;
      worker.terminate();
    };
  }, [props.content]);

  if (workbook.status === 'reading') return <PreviewSkeletonView shape='grid' />;
  if (workbook.status === 'unreadable' || workbook.sheets.length === 0) {
    return (
      <PreviewMessage
        icon={<Sheet className='size-10 text-muted-foreground' />}
        title="Couldn't read this workbook"
        body='It may be damaged or password-protected. Download it to open it in a spreadsheet app.'
        actions={[
          { label: 'Download', onClick: download, primary: true, trackName: 'PreviewDownloaded' },
        ]}
      />
    );
  }

  const sheets = workbook.sheets;
  const sheet = sheets[Math.min(sheetIndex, sheets.length - 1)] ?? sheets[0];
  if (!sheet) return <PreviewSkeletonView shape='grid' />;
  const columns = sheet.rows.reduce((most, row) => Math.max(most, row.length), 0);

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <PreviewMeta>
        {sheets.length > 1 && `${sheets.length} sheets · `}
        {sheet.rows.length.toLocaleString()} {sheet.rows.length === 1 ? 'row' : 'rows'} ·{' '}
        {columns.toLocaleString()} {columns === 1 ? 'column' : 'columns'}
        {sheet.truncated &&
          ` · first ${MAX_ROWS.toLocaleString()} rows and ${MAX_COLUMNS.toLocaleString()} columns — download for all of it`}
      </PreviewMeta>
      <div className='min-h-0 flex-1'>
        {sheet.rows.length > 0 ? (
          <DataGrid key={sheet.name} rows={sheet.rows} columnWidths={sheet.columnWidths} />
        ) : (
          <div className='flex h-full items-center justify-center text-[13px] text-muted-foreground'>
            This sheet is empty
          </div>
        )}
      </div>
      {/* The sheets, along the bottom as a spreadsheet has them. */}
      <div className='flex h-9 shrink-0 items-center border-t border-border bg-muted/40 px-2'>
        <Tabs
          value={String(sheets.indexOf(sheet))}
          onValueChange={value => setSheetIndex(Number(value))}
          className='min-w-0'
        >
          <TabsList variant='enclosed' size='sm' aria-label='Sheets'>
            {sheets.map((each, index) => (
              <TabsTrigger
                key={`${index}-${each.name}`}
                value={String(index)}
                className='flex-none'
                data-track-category='FilePreview'
                data-track-name='PreviewSheetChanged'
              >
                {each.name}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
    </div>
  );
}
