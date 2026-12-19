import { describe, expect, it } from 'vitest'
import { formatShanghaiDateTime } from './shanghai-time'

describe('Asia/Shanghai display time', () => {
  it('formats UTC timestamps in UTC+8 with an explicit offset', () => {
    expect(formatShanghaiDateTime('2026-11-23T00:00:00.000Z')).toBe('2026-11-23 08:00 UTC+8')
    expect(formatShanghaiDateTime('2026-11-23T16:05:00.000Z')).toBe('2026-11-24 00:05 UTC+8')
  })

  it('supports a compact form and preserves invalid input for honest diagnostics', () => {
    expect(formatShanghaiDateTime('2026-11-23T00:00:00.000Z', { withOffsetLabel: false })).toBe('2026-11-23 08:00')
    expect(formatShanghaiDateTime('not-a-timestamp')).toBe('not-a-timestamp')
  })
})
