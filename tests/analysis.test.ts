import { describe, expect, test } from 'bun:test'
import { buildChartScan, evaluateChart, normalizeCandles } from '../src/analysis'
import { DEMO_CHARTS } from '../src/demo-data'
import type { LastCall } from '../src/types'

function demoScan(key: 'buy' | 'sell' | 'wait') {
  return buildChartScan(DEMO_CHARTS[key].bars)
}

function previous(decision: LastCall['decision']): LastCall {
  return { decision, confidence: 70, createdAt: '2026-12-30T12:00:00.000Z' }
}

describe('chart evaluation engine', () => {
  test('confirms the bullish demo chart with an engulfing pattern', () => {
    const result = evaluateChart(demoScan('buy'))
    expect(result.decision).toBe('BUY')
    expect(result.confidence).toBeGreaterThanOrEqual(55)
    expect(result.score).toBeGreaterThan(22)
    expect(result.scan.usedBars).toBe(25)
    expect(result.scan.greenBars + result.scan.redBars).toBe(25)
    const pattern = result.votes.find((vote) => vote.id === 'pattern')!
    expect(pattern.title).toBe('Bullish engulfing')
    expect(pattern.side).toBe('buy')
    expect(pattern.score).toBe(88)
    expect(result.votes.find((vote) => vote.id === 'risk')!.title).toBe('Late entry')
    expect(result.flags.some((flag) => flag.tone === 'caution' && flag.text.includes('Location warning'))).toBe(true)
    expect(result.reason).toContain('point higher')
    expect(result.headline).toBe('Buy setup confirmed.')
  })

  test('confirms the bearish demo chart as a mirror of the buy setup', () => {
    const result = evaluateChart(demoScan('sell'))
    expect(result.decision).toBe('SELL')
    expect(result.confidence).toBe(evaluateChart(demoScan('buy')).confidence)
    expect(result.score).toBeLessThan(-22)
    expect(result.votes.find((vote) => vote.id === 'pattern')!.title).toBe('Bearish engulfing')
    expect(result.scan.redBars).toBeGreaterThan(result.scan.greenBars)
    expect(result.reason).toContain('point lower')
  })

  test('returns WAIT for the sideways doji chart', () => {
    const result = evaluateChart(demoScan('wait'))
    expect(result.decision).toBe('WAIT')
    expect(result.score).toBe(0)
    expect(result.votes.find((vote) => vote.id === 'pattern')!.title).toBe('Doji')
    expect(result.confidence).toBeGreaterThanOrEqual(55)
    expect(result.flags.some((flag) => flag.text.includes('doji'))).toBe(true)
    expect(result.headline).toBe('The edge is too thin.')
    expect(result.reason).toContain('no clear lean')
  })

  test('reports a changed call only when the previous call was different', () => {
    const scan = demoScan('buy')
    const changed = evaluateChart(scan, previous('WAIT'))
    expect(changed.changed).toBe(true)
    expect(changed.previous?.decision).toBe('WAIT')

    const same = evaluateChart(scan, previous('BUY'))
    expect(same.changed).toBe(false)

    const first = evaluateChart(scan, null)
    expect(first.changed).toBe(false)
    expect(first.previous).toBeNull()
  })

  test('uses every bot vote with fixed weights and a consistent aggregate score', () => {
    const result = evaluateChart(demoScan('buy'))
    expect(result.votes.map((vote) => vote.id)).toEqual(['trend', 'momentum', 'pattern', 'risk'])
    const weights = { trend: 0.3, momentum: 0.25, pattern: 0.25, risk: 0.2 }
    const manual = result.votes.reduce((sum, vote) => sum + vote.score * weights[vote.id], 0)
    expect(result.score).toBeCloseTo(Math.round(manual * 10) / 10, 5)
    expect(result.votes.every((vote) => Number.isInteger(vote.score))).toBe(true)
  })

  test('lower confidence when only a few bars are available', () => {
    const full = evaluateChart(demoScan('buy'))
    const shortScan = buildChartScan(DEMO_CHARTS.buy.bars.slice(-5))
    const short = evaluateChart(shortScan)
    expect(short.scan.usedBars).toBe(5)
    expect(short.confidence).toBeLessThan(full.confidence)
    expect(short.flags.some((flag) => flag.text.includes('Only 5 bars'))).toBe(true)
  })

  test('finds patterns from hand-built candles', () => {
    // Doji: tiny body, clear range, flat context.
    const candles = normalizeCandles([
      { open: 100, high: 101, low: 99, close: 100.2 },
      { open: 100.2, high: 101, low: 99.5, close: 99.8 },
      { open: 99.8, high: 100.6, low: 99.2, close: 100.4 },
      { open: 100.4, high: 101, low: 100, close: 100.42 },
    ])
    const wait = evaluateChart(buildChartScan(candles))
    expect(wait.votes.find((vote) => vote.id === 'pattern')!.title).toBe('Doji')
    expect(wait.decision).toBe('WAIT')
  })

  test('marks truncated scans and keeps only the latest 25 bars', () => {
    const bars = Array.from({ length: 30 }, (_, index) => ({
      open: 100 + index,
      high: 101 + index,
      low: 99 + index,
      close: 100.5 + index,
    }))
    const scan = buildChartScan(bars)
    expect(scan.usedBars).toBe(25)
    expect(scan.totalDetected).toBe(30)
    expect(scan.wasTruncated).toBe(true)
    expect(scan.candles[0].index).toBe(0)
    expect(scan.candles[24].index).toBe(24)
  })
})
