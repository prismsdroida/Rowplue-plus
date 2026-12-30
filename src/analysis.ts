import type {
  BotId,
  BotVote,
  Candle,
  ChartEvaluation,
  ChartFlag,
  ChartScan,
  LastCall,
  RawCandle,
  Side,
  Verdict,
} from './types'
import { MAX_BARS } from './types'

const WEIGHTS: Record<Exclude<BotId, 'risk'>, number> = {
  trend: 0.3,
  momentum: 0.25,
  pattern: 0.25,
}
const RISK_WEIGHT = 0.2

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function round(value: number, places = 2): number {
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}

function sideOf(score: number, neutralBand = 0): Side {
  if (score > neutralBand) return 'buy'
  if (score < -neutralBand) return 'sell'
  return 'neutral'
}

function listWords(items: string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  if (items.length === 2) return `${items[0]} and ${items[1]}`
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

/** Scale raw OHLC values to 0..100 across the scanned high-low range. */
export function normalizeCandles(raw: RawCandle[]): Candle[] {
  if (raw.length === 0) return []
  let minLow = Infinity
  let maxHigh = -Infinity
  for (const bar of raw) {
    minLow = Math.min(minLow, bar.low)
    maxHigh = Math.max(maxHigh, bar.high)
  }
  const range = Math.max(1e-9, maxHigh - minLow)
  return raw.map((bar, index) => {
    const scale = (value: number) => round(((value - minLow) / range) * 100, 2)
    const color = bar.color ?? (bar.close >= bar.open ? 'green' : 'red')
    return {
      index,
      open: scale(bar.open),
      high: scale(bar.high),
      low: scale(bar.low),
      close: scale(bar.close),
      color,
    }
  })
}

export function buildChartScan(raw: RawCandle[], totalDetected?: number): ChartScan {
  const all = normalizeCandles(raw)
  const wasTruncated = all.length > MAX_BARS
  const candles = (wasTruncated ? all.slice(-MAX_BARS) : all).map((bar, index) => ({ ...bar, index }))
  const greenBars = candles.filter((bar) => bar.close > bar.open || (bar.close === bar.open && bar.color === 'green')).length
  const redBars = candles.length - greenBars
  return {
    candles,
    totalDetected: totalDetected ?? all.length,
    usedBars: candles.length,
    wasTruncated: totalDetected != null ? totalDetected > MAX_BARS : wasTruncated,
    greenBars,
    redBars,
    rangePosition: candles.length ? round(candles[candles.length - 1].close, 1) : 50,
  }
}

function ema(values: number[], period: number): number {
  if (values.length === 0) return 0
  const k = 2 / (period + 1)
  let value = values[0]
  for (let i = 1; i < values.length; i++) value = values[i] * k + value * (1 - k)
  return value
}

function averageTrueRange(candles: Candle[]): number {
  if (candles.length === 0) return 1
  if (candles.length === 1) return Math.max(0.2, candles[0].high - candles[0].low)
  const ranges: number[] = []
  for (let i = 1; i < candles.length; i++) {
    const current = candles[i]
    const previousClose = candles[i - 1].close
    ranges.push(
      Math.max(
        current.high - current.low,
        Math.abs(current.high - previousClose),
        Math.abs(current.low - previousClose),
      ),
    )
  }
  const window = ranges.slice(-14)
  return Math.max(0.2, window.reduce((sum, value) => sum + value, 0) / window.length)
}

function regressionSlope(values: number[]): number {
  const n = values.length
  if (n < 2) return 0
  const meanX = (n - 1) / 2
  const meanY = values.reduce((sum, value) => sum + value, 0) / n
  let numerator = 0
  let denominator = 0
  for (let i = 0; i < n; i++) {
    numerator += (i - meanX) * (values[i] - meanY)
    denominator += (i - meanX) ** 2
  }
  return denominator === 0 ? 0 : numerator / denominator
}

function relativeStrengthIndex(candles: Candle[]): number | null {
  if (candles.length < 2) return null
  const period = Math.min(14, candles.length - 1)
  let gains = 0
  let losses = 0
  for (let i = candles.length - period; i < candles.length; i++) {
    const change = candles[i].close - candles[i - 1].close
    if (change >= 0) gains += change
    else losses -= change
  }
  if (gains === 0 && losses === 0) return 50
  if (losses === 0) return 100
  if (gains === 0) return 0
  const rs = gains / losses
  return 100 - 100 / (1 + rs)
}

/* ───────────────────────────── Bots ───────────────────────────── */

function readTrend(candles: Candle[], atr: number): BotVote {
  const base = { id: 'trend' as const, role: 'Trend', weight: WEIGHTS.trend }
  const n = candles.length
  if (n < 3) {
    return { ...base, active: false, title: 'Too few bars', side: 'neutral', score: 0, reason: 'At least three bars are needed to read a trend.' }
  }

  const closes = candles.map((bar) => bar.close)
  const fastPeriod = n >= 10 ? 5 : Math.max(2, Math.floor(n / 3))
  const slowPeriod = n >= 15 ? 13 : Math.max(fastPeriod + 1, Math.min(13, Math.round(n * 0.55)))
  const fast = ema(closes, fastPeriod)
  const slow = ema(closes, slowPeriod)
  const spread = (fast - slow) / atr
  const slope = regressionSlope(closes) / atr

  let score = Math.round(Math.tanh(spread / 1.4) * 66 + Math.tanh(slope / 0.38) * 34)
  score = clamp(score, -100, 100)
  if (Math.abs(score) < 12) score = 0
  const side = sideOf(score)

  const direction = score > 0 ? 'up' : score < 0 ? 'down' : 'flat'
  const title =
    side === 'neutral'
      ? 'Sideways'
      : score >= 55
        ? score > 0
          ? 'Strong uptrend'
          : 'Strong downtrend'
        : score > 0
          ? 'Mild uptrend'
          : 'Mild downtrend'
  const reason =
    side === 'neutral'
      ? `Fast and slow averages are tangled, with a ${direction} slope. There is no clear trend.`
      : `Fast average sits ${Math.abs(spread).toFixed(1)} ATR ${spread > 0 ? 'above' : 'below'} the slow average. Closes slope ${direction}.`

  return { ...base, active: true, title, side, score, reason }
}

function readMomentum(candles: Candle[], atr: number, rsi: number | null): BotVote {
  const base = { id: 'momentum' as const, role: 'Momentum', weight: WEIGHTS.momentum }
  const n = candles.length
  if (n < 3) {
    return { ...base, active: false, title: 'Too few bars', side: 'neutral', score: 0, reason: 'At least three bars are needed to read momentum.' }
  }

  const lookback = Math.min(5, n - 1)
  const last = candles[n - 1]
  const prior = candles[n - 1 - lookback]
  const change = last.close - prior.close
  const rangeMove = Math.tanh(change / (atr * Math.sqrt(lookback) * 0.9)) * 75

  const recent = candles.slice(-Math.min(5, n))
  const bodyPressure = recent.reduce((sum, bar) => sum + (bar.close - bar.open), 0) / recent.length
  const bodyScore = Math.tanh(bodyPressure / (atr * 0.45)) * 25

  let score = Math.round(rangeMove + bodyScore)
  if (rsi != null) {
    // Very high or very low RSI means the move is stretched. Reduce, do not reverse, the score.
    const exhaustion = rsi > 70 ? Math.min(16, (rsi - 70) * 0.55) : rsi < 30 ? Math.min(16, (30 - rsi) * 0.55) : 0
    score -= Math.sign(score) * exhaustion
  }
  score = Math.round(clamp(score, -100, 100))
  if (Math.abs(score) < 12) score = 0
  const side = sideOf(score)

  const title =
    side === 'neutral'
      ? 'Flat'
      : score >= 55
        ? score > 0
          ? 'Strong up'
          : 'Strong down'
        : score > 0
          ? 'Firming up'
          : 'Weakening'
  const rsiText = rsi == null ? '' : ` RSI is ${Math.round(rsi)}.`
  const reason =
    side === 'neutral'
      ? `Close moved ${Math.abs(change).toFixed(1)}% of the range over the last ${lookback} bars. Momentum is flat.${rsiText}`
      : `Close moved ${change > 0 ? 'up' : 'down'} ${Math.abs(change).toFixed(1)}% of the chart range over the last ${lookback} bars (${Math.abs(change / atr).toFixed(1)} ATR).${rsiText}`

  return { ...base, active: true, title, side, score, reason }
}

interface PatternReading {
  vote: BotVote
  isDoji: boolean
}

function readPattern(candles: Candle[], atr: number): PatternReading {
  const base = { id: 'pattern' as const, role: 'Pattern', weight: WEIGHTS.pattern }
  const n = candles.length
  const last = candles[n - 1]
  const previous = n >= 2 ? candles[n - 2] : null

  const body = (bar: Candle) => Math.abs(bar.close - bar.open)
  const range = (bar: Candle) => Math.max(bar.high - bar.low, 0.01)
  const upperWick = (bar: Candle) => bar.high - Math.max(bar.open, bar.close)
  const lowerWick = (bar: Candle) => Math.min(bar.open, bar.close) - bar.low

  const lastBody = body(last)
  const lastRange = range(last)
  const lastUpper = upperWick(last)
  const lastLower = lowerWick(last)

  const make = (title: string, score: number, reason: string, isDoji = false): PatternReading => ({
    vote: { ...base, active: true, title, side: sideOf(score), score, reason },
    isDoji,
  })

  // 1. Engulfing: the last real body covers the prior body.
  if (previous) {
    const prevBody = body(previous)
    const prevBear = previous.close < previous.open
    const prevBull = previous.close > previous.open
    const bull = last.close > last.open
    const bear = last.close < last.open
    const bigEnough = lastBody > 0.35 * atr && prevBody > 0.15 * atr && lastBody > prevBody * 1.05
    if (bigEnough && bull && prevBear && last.open <= previous.close + 0.06 * atr && last.close >= previous.open - 0.02 * atr) {
      return make('Bullish engulfing', 88, 'The last green body covers the prior red body. Buyers took control.')
    }
    if (bigEnough && bear && prevBull && last.open >= previous.close - 0.06 * atr && last.close <= previous.open + 0.02 * atr) {
      return make('Bearish engulfing', -88, 'The last red body covers the prior green body. Sellers took control.')
    }
  }

  // 2. Three soldiers / three crows.
  if (n >= 3) {
    const trio = candles.slice(-3)
    const trioBull = trio.every((bar) => bar.close > bar.open && body(bar) > 0.18 * atr)
    const trioBear = trio.every((bar) => bar.close < bar.open && body(bar) > 0.18 * atr)
    if (trioBull && trio[1].close > trio[0].close && trio[2].close > trio[1].close && trio[2].close >= trio[2].high - 0.25 * range(trio[2])) {
      return make('Three white soldiers', 72, 'Three strong green candles step higher and close near their highs.')
    }
    if (trioBear && trio[1].close < trio[0].close && trio[2].close < trio[1].close && trio[2].close <= trio[2].low + 0.25 * range(trio[2])) {
      return make('Three black crows', -72, 'Three strong red candles step lower and close near their lows.')
    }
  }

  // 3. Morning star / evening star.
  if (n >= 3) {
    const first = candles[n - 3]
    const middle = candles[n - 2]
    const third = last
    const firstMid = (first.open + first.close) / 2
    if (
      first.close < first.open &&
      body(first) > 0.45 * atr &&
      body(middle) < 0.32 * atr &&
      middle.close < first.close &&
      third.close > third.open &&
      body(third) > 0.45 * atr &&
      third.close > firstMid
    ) {
      return make('Morning star', 78, 'A long red candle, a small pause, then a strong green candle. The drop looks exhausted.')
    }
    if (
      first.close > first.open &&
      body(first) > 0.45 * atr &&
      body(middle) < 0.32 * atr &&
      middle.close > first.close &&
      third.close < third.open &&
      body(third) > 0.45 * atr &&
      third.close < firstMid
    ) {
      return make('Evening star', -78, 'A long green candle, a small pause, then a strong red candle. The rise looks exhausted.')
    }
  }

  // 4. Hammer, hanging man, shooting star, inverted hammer.
  if (lastRange >= 0.35 * atr) {
    const priorBars = candles.slice(Math.max(0, n - 7), Math.max(0, n - 1))
    const priorChange = priorBars.length >= 2 ? priorBars[priorBars.length - 1].close - priorBars[0].close : 0
    const priorUp = priorChange > 0.25 * atr
    const priorDown = priorChange < -0.25 * atr

    const hammerShape = lastLower >= Math.max(lastBody * 2, 0.55 * lastRange) && lastUpper <= 0.22 * lastRange
    if (hammerShape) {
      if (priorDown) return make('Hammer', 64, 'A long lower wick after a decline. Sellers pushed price down, but buyers pulled it back.')
      if (priorUp) return make('Hanging man', -48, 'A long lower wick after a rise. Buyers defended the drop, but the rally may be tired.')
      return make('Hammer-like candle', 36, 'A long lower wick shows buyers defended the low. There is no strong prior trend.')
    }

    const starShape = lastUpper >= Math.max(lastBody * 2, 0.55 * lastRange) && lastLower <= 0.22 * lastRange
    if (starShape) {
      if (priorUp) return make('Shooting star', -64, 'A long upper wick after a rise. Buyers pushed higher, but sellers forced price back down.')
      if (priorDown) return make('Inverted hammer', 48, 'A long upper wick after a drop. Buyers tried to turn the price up. Watch the next bar for confirmation.')
      return make('Shooting-star-like candle', -36, 'A long upper wick shows sellers capped the rise. There is no strong prior trend.')
    }
  }

  // 5. Doji: almost no body.
  if (lastBody <= Math.max(0.1 * lastRange, 0.03 * atr) && lastRange >= 0.25 * atr) {
    return make('Doji', 0, 'The last candle has almost no body. Buyers and sellers are undecided. Wait for the next bar.', true)
  }

  // 6. Marubozu: a wide body with little wick.
  if (lastBody >= 0.72 * lastRange && lastBody >= 0.5 * atr) {
    if (last.close > last.open) return make('Bullish marubozu', 54, 'A wide green body closes near its high. Buyers controlled the whole bar.')
    if (last.close < last.open) return make('Bearish marubozu', -54, 'A wide red body closes near its low. Sellers controlled the whole bar.')
  }

  // 7. Plain last candle.
  const closePosition = clamp((last.close - last.low) / lastRange, 0, 1)
  let score = Math.round(Math.tanh((last.close - last.open) / (atr * 0.55)) * 44 + (closePosition - 0.5) * 16)
  score = clamp(score, -45, 45)
  if (Math.abs(score) < 12) {
    score = 0
    return make('Small-body candle', 0, 'The last candle is small and sits near the middle of its range. It gives no clear edge.')
  }
  const third = closePosition >= 0.67 ? 'top' : closePosition <= 0.33 ? 'bottom' : 'middle'
  if (score > 0) return make('Bullish candle', score, `The last bar is green and closes in the ${third} third of its range.`)
  return make('Bearish candle', score, `The last bar is red and closes in the ${third} third of its range.`)
}

function readRisk(candles: Candle[], setupVotes: BotVote[], atr: number): BotVote {
  const base = { id: 'risk' as const, role: 'Risk / location', weight: RISK_WEIGHT }
  const n = candles.length
  if (n < 2) {
    return { ...base, active: false, title: 'Too few bars', side: 'neutral', score: 0, reason: 'At least two bars are needed to judge location.' }
  }

  const activeSetup = setupVotes.filter((vote) => vote.active && vote.weight > 0)
  const setupWeight = activeSetup.reduce((sum, vote) => sum + vote.weight, 0)
  const lean = setupWeight === 0 ? 0 : activeSetup.reduce((sum, vote) => sum + vote.score * vote.weight, 0) / setupWeight

  if (Math.abs(lean) < 10) {
    return {
      ...base,
      active: true,
      title: 'No clear bias',
      side: 'neutral',
      score: 0,
      reason: 'The other bots have no clear direction, so location has no side to judge.',
    }
  }

  const side: Side = lean > 0 ? 'buy' : 'sell'
  const window = candles.slice(-Math.min(n, 14))
  const recentHigh = Math.max(...window.map((bar) => bar.high))
  const recentLow = Math.min(...window.map((bar) => bar.low))
  const close = candles[n - 1].close
  const position = clamp(((close - recentLow) / Math.max(recentHigh - recentLow, 0.01)) * 100, 0, 100)

  // How far price has already moved in the direction of the trade.
  const directionalPosition = side === 'buy' ? position : 100 - position
  const stretched = Math.max(0, directionalPosition - 68)
  const bonus = Math.max(0, 50 - directionalPosition)
  const penalty = Math.min(52, stretched * 1.6 + (stretched > 0 ? 2 : 0))
  const magnitude = clamp(Math.round(68 + Math.min(18, bonus * 0.45) - penalty), 12, 86)
  const score = side === 'buy' ? magnitude : -magnitude

  let title: string
  let reason: string
  if (penalty >= 14) {
    title = penalty >= 30 ? 'Late entry' : 'Extended'
    reason = `Close sits at ${Math.round(position)}% of the recent ${window.length}-bar range. A ${side === 'buy' ? 'long' : 'short'} entry here is late.`
  } else if (bonus >= 8) {
    title = 'Room to run'
    reason = `Close sits at ${Math.round(position)}% of the recent ${window.length}-bar range. There is room for a ${side === 'buy' ? 'long' : 'short'}.`
  } else {
    title = 'Fair location'
    reason = `Close sits at ${Math.round(position)}% of the recent ${window.length}-bar range. The middle of the range is a fair place to enter.`
  }

  return { ...base, active: true, title, side, score, reason }
}

/* ─────────────────────────── Evaluation ─────────────────────────── */

export function evaluateChart(scan: ChartScan, previous: LastCall | null = null): ChartEvaluation {
  const candles = scan.candles
  const atr = averageTrueRange(candles)
  const rsi = relativeStrengthIndex(candles)

  const trend = readTrend(candles, atr)
  const momentum = readMomentum(candles, atr, rsi)
  const pattern = readPattern(candles, atr)
  const risk = readRisk(candles, [trend, momentum, pattern.vote], atr)

  const votes: BotVote[] = [trend, momentum, pattern.vote, risk]
  const active = votes.filter((vote) => vote.active)
  const totalWeight = active.reduce((sum, vote) => sum + vote.weight, 0)
  const score = totalWeight === 0 ? 0 : round(active.reduce((sum, vote) => sum + vote.score * vote.weight, 0) / totalWeight, 1)
  const leadingSide = sideOf(score, 0.5)

  let agreement: number
  if (leadingSide === 'neutral') {
    const neutralWeight = active.filter((vote) => vote.side === 'neutral').reduce((sum, vote) => sum + vote.weight, 0)
    agreement = totalWeight === 0 ? 0 : Math.round((neutralWeight / totalWeight) * 100)
  } else {
    const backingWeight = active.filter((vote) => vote.side === leadingSide).reduce((sum, vote) => sum + vote.weight, 0)
    agreement = Math.round((backingWeight / totalWeight) * 100)
  }

  const rawConfidence = 0.6 * Math.abs(score) + 0.32 * agreement
  const dataPenalty = candles.length >= 20 ? 1 : candles.length >= 12 ? 0.96 : candles.length >= 7 ? 0.9 : 0.82
  const directionalConfidence = clamp(Math.round(rawConfidence * dataPenalty), 0, 95)
  const directional = Math.abs(score) >= 22 && agreement >= 60 && directionalConfidence >= 55 && leadingSide !== 'neutral'
  const decision: Verdict = directional ? (leadingSide === 'buy' ? 'BUY' : 'SELL') : 'WAIT'
  const confidence = directional ? directionalConfidence : clamp(Math.round(100 - rawConfidence), 55, 88)

  const aligned = active
    .filter((vote) => vote.side === leadingSide && vote.active)
    .map((vote) => (vote.id === 'risk' ? 'location' : vote.role.toLowerCase()))
  const directionWord = leadingSide === 'buy' ? 'higher' : 'lower'
  const riskBacks = risk.active && risk.side === leadingSide

  let headline: string
  let reason: string
  if (decision !== 'WAIT') {
    headline = decision === 'BUY' ? 'Buy setup confirmed.' : 'Sell setup confirmed.'
    const alignedText = listWords(aligned)
    reason = `${alignedText.charAt(0).toUpperCase()}${alignedText.slice(1)} ${aligned.length === 1 ? 'points' : 'point'} ${directionWord}.`
    if (riskBacks && (risk.title === 'Late entry' || risk.title === 'Extended')) {
      reason += ' The move is already stretched, so a late entry carries more risk.'
    }
  } else if (leadingSide === 'neutral' || (Math.abs(score) < 22 && agreement >= 60)) {
    headline = 'The edge is too thin.'
    reason =
      leadingSide === 'neutral'
        ? 'The panel has no clear lean. Nothing passes the threshold for a trade. Wait for a clearer candle or breakout.'
        : `The panel leans ${leadingSide === 'buy' ? 'higher' : 'lower'}, but not strongly enough to trade. Wait for a clearer candle or breakout.`
  } else if (agreement < 60) {
    headline = 'The bots are split.'
    reason = `The panel leans ${leadingSide === 'buy' ? 'higher' : 'lower'}, but the bots do not agree enough for a trade.`
  } else if (directionalConfidence < 55) {
    headline = 'The setup is not strong enough.'
    reason = 'There is a mild lean, but the confidence is too low. Wait for confirmation.'
  } else {
    headline = 'Wait for a cleaner setup.'
    reason = 'The chart does not give a clear enough edge. Stay out until the next bars confirm a direction.'
  }

  const flags: ChartFlag[] = []
  if (scan.wasTruncated) {
    flags.push({ tone: 'info', text: `${scan.totalDetected} candles were found. The panel used the latest ${scan.usedBars}.` })
  }
  if (candles.length < 8) {
    flags.push({ tone: 'caution', text: `Only ${candles.length} bars were read. Use at least 10 bars for a steadier read.` })
  }
  if (pattern.isDoji) {
    flags.push({ tone: 'caution', text: 'The last candle is a doji. Wait for the next bar to confirm direction.' })
  }
  if (risk.active && (risk.title === 'Late entry' || risk.title === 'Extended')) {
    flags.push({ tone: 'caution', text: `Location warning: close is already at ${Math.round(scan.rangePosition)}% of the scanned range.` })
  }
  if (trend.active && pattern.vote.active && trend.side !== 'neutral' && pattern.vote.side !== 'neutral' && trend.side !== pattern.vote.side) {
    flags.push({ tone: 'caution', text: `Trend points ${trend.side}, but the latest pattern points ${pattern.vote.side}.` })
  }
  if (momentum.active && pattern.vote.active && momentum.side !== 'neutral' && pattern.vote.side !== 'neutral' && momentum.side !== pattern.vote.side) {
    flags.push({ tone: 'caution', text: `Momentum points ${momentum.side}, but the latest pattern points ${pattern.vote.side}.` })
  }
  if (flags.length === 0) {
    flags.push(
      decision === 'WAIT'
        ? { tone: 'info', text: 'No single bot has a strong enough edge in these candles.' }
        : { tone: 'positive', text: 'The bots found no conflict in the candle structure.' },
    )
  }

  return {
    decision,
    confidence,
    score,
    agreement,
    rsi: rsi == null ? null : Math.round(rsi),
    votes,
    flags,
    headline,
    reason,
    previous,
    changed: previous != null && previous.decision !== decision,
    scan,
  }
}
