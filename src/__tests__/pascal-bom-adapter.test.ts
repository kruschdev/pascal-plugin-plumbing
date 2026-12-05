import { describe, expect, test } from 'bun:test'
import { toPlumbingPascalBom, type PlumbingBomResult } from '../ipc/pricing'

describe('pascal-plugin-plumbing BOM adapter regressions', () => {
  test('uses word-boundary matching so CPVC supply pipe maps to 22 11 16 rather than DWV PVC', () => {
    const bom: PlumbingBomResult = {
      lines: [
        {
          category: 'Pipe & Tubing',
          item: '3/4" CPVC Hot/Cold Water Supply Pipe',
          unit: 'lf',
          quantity: 100,
          unitMaterialUsd: 1.5,
          materialUsd: 150,
          laborHours: 5,
          laborUsd: 600,
          totalUsd: 750,
        },
        {
          category: 'Pipe & Tubing',
          item: '3" Schedule 40 PVC DWV Drain Pipe',
          unit: 'lf',
          quantity: 40,
          unitMaterialUsd: 3.25,
          materialUsd: 130,
          laborHours: 4,
          laborUsd: 480,
          totalUsd: 610,
        },
      ],
      subtotalMaterialUsd: 280,
      markupUsd: 0,
      taxUsd: 0,
      subtotalLaborUsd: 1080,
      totalLaborHours: 9,
      grandTotalUsd: 1360,
    }

    const frag = toPlumbingPascalBom(bom)
    expect(frag.lines[0]?.classification.csiMasterFormat).toBe('22 11 16')
    expect(frag.lines[1]?.classification.csiMasterFormat).toBe('22 13 16')
    expect(frag.lines[0]?.cost.laborRateUsd).toBe(125)

    // Fixture rough-in carrier/flange lines stay rough-in without allowance dedupeKey
    const roughFrag = toPlumbingPascalBom({
      ...bom,
      lines: [
        {
          category: 'Fixtures',
          item: 'Wall-Hung Water Closet Rough-In Carrier',
          unit: 'ea',
          quantity: 1,
          unitMaterialUsd: 180,
          materialUsd: 180,
          laborHours: 2,
          laborUsd: 250,
          totalUsd: 430,
        },
      ],
    })
    expect(roughFrag.lines[0]?.provenance.costScope).toBe('rough-in')
    expect(roughFrag.lines[0]?.provenance.dedupeKey).toBeUndefined()
  })
})
