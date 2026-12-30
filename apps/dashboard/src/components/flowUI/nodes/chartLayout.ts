export const BAR_LABEL_ROOM_PX = 16;

export interface SeriesRow {
  x: string;
  y: number;
  series?: string | undefined;
}

const SINGLE_SERIES_KEY = 'value';

export function pivotSeries(rows: ReadonlyArray<SeriesRow>): {
  data: Array<Record<string, string | number>>;
  names: string[];
} {
  const names: string[] = [];
  const byX = new Map<string, Record<string, string | number>>();
  for (const row of rows) {
    const name = row.series ?? SINGLE_SERIES_KEY;
    if (!names.includes(name)) names.push(name);
    const existing = byX.get(row.x) ?? { x: row.x };
    existing[name] = row.y;
    byX.set(row.x, existing);
  }
  return { data: [...byX.values()], names };
}

export function barLabelPadding(values: ReadonlyArray<number>): { top: number; bottom: number } {
  const hasNegative = values.some(value => value < 0);
  const hasNonNegative = values.some(value => value >= 0);
  return {
    top: hasNonNegative ? BAR_LABEL_ROOM_PX : 0,
    bottom: hasNegative ? BAR_LABEL_ROOM_PX : 0,
  };
}

export function compactValue(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}m`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(value);
}
