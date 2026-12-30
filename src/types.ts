export type Verdict = 'BUY' | 'SELL' | 'WAIT'
export type Side = 'buy' | 'sell' | 'neutral'
export type CandleColor = 'green' | 'red'
export type BotId = 'trend' | 'momentum' | 'pattern' | 'risk'
export type FlagTone = 'positive' | 'caution' | 'info'

export const MAX_BARS = 25
export const DEFAULT_HOLD_SECONDS = 30
/** Hold choices in the same 15-second increments. */
export const HOLD_OPTIONS = Array.from({ length: 12 }, (_, index) => (index + 1) * 15)

/** One normalized candlestick. Values are 0 to 100 across the scanned high-low range. */
export interface Candle {
  index: number
  open: number
  high: number
  low: number
  close: number
  color: CandleColor
}

export interface RawCandle {
  open: number
  high: number
  low: number
  close: number
  color?: CandleColor
}

export interface ChartScan {
  /** Oldest to newest. At most 25 bars. */
  candles: Candle[]
  /** Bars found in the chosen price chart before trimming to the latest 25. */
  totalDetected: number
  usedBars: number
  wasTruncated: boolean
  greenBars: number
  redBars: number
  /** Last close position in the scanned range. 0 = lowest low, 100 = highest high. */
  rangePosition: number
}

export interface BotVote {
  id: BotId
  role: string
  title: string
  active: boolean
  weight: number
  side: Side
  /** Signed score from -100 (strong sell) to +100 (strong buy). */
  score: number
  reason: string
}

export interface ChartFlag {
  tone: FlagTone
  text: string
}

export interface LastCall {
  decision: Verdict
  confidence: number
  createdAt: string
}

export interface ChartEvaluation {
  decision: Verdict
  confidence: number
  /** Weighted panel score from -100 to +100. */
  score: number
  /** Share of active bot weight on the leading side. */
  agreement: number
  rsi: number | null
  votes: BotVote[]
  flags: ChartFlag[]
  headline: string
  reason: string
  previous: LastCall | null
  changed: boolean
  scan: ChartScan
}

export const VERDICT_LABELS: Record<Verdict, string> = {
  BUY: 'Buy',
  SELL: 'Sell',
  WAIT: 'Wait',
}
