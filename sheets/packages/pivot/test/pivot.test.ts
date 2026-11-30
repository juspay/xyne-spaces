import { describe, expect, it } from 'vitest'
import { computePivot, distinctValues, keyOf } from '../src/compute'

const data = [
  ['Region', 'Product', 'Qty', 'Price'],
  ['East', 'Apple', 3, 1.5],
  ['West', 'Apple', 5, 1.5],
  ['East', 'Pear', 2, 2],
  ['East', 'Apple', 1, 1.5],
  ['West', 'Plum', 4, 3],
  [null, null, null, null],
]

describe('computePivot', () => {
  it('groups by one row field', () => {
    expect(computePivot(data, { rows: [0], cols: [], values: [{ field: 2, agg: 'sum' }] }).cells).toEqual([
      ['Region', 'Sum of Qty'],
      ['East', 6],
      ['West', 9],
      ['Grand Total', 15],
    ])
  })
  it('crosses rows with columns and totals both ways', () => {
    const r = computePivot(data, { rows: [0], cols: [1], values: [{ field: 2, agg: 'sum' }] })
    expect(r.cells).toEqual([
      ['Region', 'Apple', 'Pear', 'Plum', 'Grand Total'],
      ['East', 4, 2, null, 6],
      ['West', 5, null, 4, 9],
      ['Grand Total', 9, 2, 4, 15],
    ])
    expect(r).toMatchObject({ headerRows: 1, headerCols: 1 })
  })
  it('supports several values and nested row fields', () => {
    const r = computePivot(data, { rows: [0, 1], cols: [], values: [{ field: 2, agg: 'sum' }, { field: 3, agg: 'average' }, { field: 1, agg: 'counta' }] })
    expect(r.cells).toEqual([
      ['Region', 'Product', 'Sum of Qty', 'Average of Price', 'Count of Product'],
      ['East', 'Apple', 4, 1.5, 2],
      [null, 'Pear', 2, 2, 1],
      ['West', 'Apple', 5, 1.5, 1],
      [null, 'Plum', 4, 3, 1],
      ['Grand Total', null, 15, 1.9, 5],
    ])
  })
  it('stacks values under column groups', () => {
    const r = computePivot(data, { rows: [0], cols: [1], values: [{ field: 2, agg: 'min' }, { field: 2, agg: 'max' }], totals: false })
    expect(r.cells).toEqual([
      [null, 'Apple', null, 'Pear', null, 'Plum', null],
      ['Region', 'Min of Qty', 'Max of Qty', 'Min of Qty', 'Max of Qty', 'Min of Qty', 'Max of Qty'],
      ['East', 1, 3, 2, 2, null, null],
      ['West', 5, 5, null, null, 4, 4],
    ])
  })
  it('filters records', () => {
    const r = computePivot(data, { rows: [1], cols: [], values: [{ field: 2, agg: 'sum' }], filters: [{ field: 0, exclude: [keyOf('West')] }] })
    expect(r.cells).toEqual([
      ['Product', 'Sum of Qty'],
      ['Apple', 4],
      ['Pear', 2],
      ['Grand Total', 6],
    ])
  })
  it('handles values without row fields, and the empty spec', () => {
    expect(computePivot(data, { rows: [], cols: [], values: [{ field: 2, agg: 'sum' }] }).cells).toEqual([
      [null, 'Sum of Qty'],
      ['Total', 15],
    ])
    expect(computePivot(data, { rows: [], cols: [], values: [] }).cells).toHaveLength(1)
  })
  it('groups case-insensitively, keeps types apart, and surfaces errors', () => {
    const r = computePivot([['k', 'v'], ['a', 1], ['A', 2], [1, 3], ['1', 4], ['a', { error: '#DIV/0!' }]], { rows: [0], cols: [], values: [{ field: 1, agg: 'sum' }], totals: false })
    expect(r.cells).toEqual([
      ['k', 'Sum of v'],
      [1, 3],
      ['1', 4],
      ['a', { error: '#DIV/0!' }],
    ])
  })
  it('lists distinct values for filters', () => {
    expect(distinctValues(data, 0).map((d) => d.value)).toEqual(['East', 'West', null])
  })
  it('aggregates 200,000 records quickly', () => {
    const big: (string | number)[][] = [['a', 'b', 'n']]
    for (let i = 0; i < 200_000; i++) big.push([`g${i % 50}`, `h${i % 7}`, i])
    const t = performance.now()
    const r = computePivot(big, { rows: [0], cols: [1], values: [{ field: 2, agg: 'sum' }] })
    expect(r.cells).toHaveLength(52)
    expect(performance.now() - t).toBeLessThan(1500)
  })
})
