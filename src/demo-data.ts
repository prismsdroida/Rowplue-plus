import type { RawCandle } from './types'

export type DemoKey = 'buy' | 'sell' | 'wait'

export interface DemoChart {
  key: DemoKey
  title: string
  symbol: string
  interval: string
  multiplier: number
  decimals: number
  bars: RawCandle[]
  volumes: number[]
  tint: 'green' | 'red' | 'amber'
}

const buyBars: Array<[number, number, number, number]> = [
  [100.0, 100.9, 99.4, 100.6],
  [100.6, 101.0, 99.8, 100.2],
  [100.2, 101.2, 100.0, 101.0],
  [101.0, 101.5, 100.2, 100.5],
  [100.5, 101.8, 100.3, 101.6],
  [101.6, 102.4, 101.2, 102.1],
  [102.1, 103.0, 101.8, 102.7],
  [102.7, 103.2, 101.9, 102.2],
  [102.2, 104.0, 102.0, 103.7],
  [103.7, 104.6, 103.1, 104.3],
  [104.3, 105.0, 103.6, 103.9],
  [103.9, 105.8, 103.7, 105.4],
  [105.4, 106.2, 104.8, 105.9],
  [105.9, 107.0, 105.3, 106.7],
  [106.7, 107.6, 106.0, 106.3],
  [106.3, 108.2, 106.1, 107.9],
  [107.9, 109.0, 107.4, 108.6],
  [108.6, 109.4, 108.0, 108.9],
  [108.9, 110.6, 108.7, 110.2],
  [110.2, 110.8, 109.4, 109.8],
  [109.8, 110.4, 108.6, 108.9],
  [108.9, 109.3, 108.0, 108.3],
  [108.3, 108.8, 107.6, 108.6],
  [108.6, 109.0, 107.4, 107.8],
  [107.7, 112.0, 107.5, 111.8],
]

const buyToCandle = ([open, high, low, close]: [number, number, number, number]): RawCandle => ({ open, high, low, close })

const sellBars: RawCandle[] = buyBars.map(([open, high, low, close]) => ({
  open: 200 - open,
  high: 200 - low,
  low: 200 - high,
  close: 200 - close,
  color: 200 - close < 200 - open ? 'red' : 'green',
}))

const waitBarsRaw: Array<[number, number, number, number]> = [
  [100.0, 100.8, 99.5, 100.4],
  [100.4, 100.9, 99.7, 99.9],
  [99.9, 100.6, 99.4, 100.2],
  [100.2, 100.9, 99.8, 100.6],
  [100.6, 101.0, 99.9, 100.1],
  [100.1, 100.7, 99.6, 100.5],
  [100.5, 101.1, 100.0, 100.2],
  [100.2, 100.8, 99.7, 100.0],
  [100.0, 100.6, 99.6, 100.4],
  [100.4, 100.9, 99.8, 100.1],
  [100.1, 100.7, 99.5, 100.3],
  [100.3, 100.8, 99.9, 99.8],
  [99.8, 100.5, 99.4, 100.2],
  [100.2, 100.7, 99.7, 100.1],
  [100.1, 100.6, 99.6, 100.4],
  [100.4, 101.0, 99.9, 100.2],
  [100.2, 100.8, 99.8, 100.0],
  [100.0, 100.6, 99.5, 100.3],
  [100.3, 100.9, 99.9, 100.1],
  [100.1, 100.7, 99.6, 100.4],
  [100.4, 100.8, 99.8, 100.0],
  [100.0, 100.6, 99.5, 100.2],
  [100.2, 100.7, 99.7, 100.1],
  [100.1, 100.6, 99.6, 100.3],
  [100.3, 100.7, 100.1, 100.32],
]

export const DEMO_CHARTS: Record<DemoKey, DemoChart> = {
  buy: {
    key: 'buy',
    title: 'Bullish engulfing',
    symbol: 'BTC/USDT',
    interval: '15m',
    multiplier: 600,
    decimals: 0,
    bars: buyBars.map(buyToCandle),
    volumes: [42, 38, 45, 36, 52, 55, 60, 44, 66, 63, 40, 72, 70, 76, 48, 82, 85, 60, 92, 64, 58, 52, 55, 49, 150],
    tint: 'green',
  },
  sell: {
    key: 'sell',
    title: 'Bearish engulfing',
    symbol: 'ETH/USDT',
    interval: '1h',
    multiplier: 38,
    decimals: 2,
    bars: sellBars,
    volumes: [60, 55, 50, 58, 48, 62, 70, 65, 75, 68, 52, 80, 78, 84, 60, 90, 96, 72, 100, 75, 68, 64, 58, 70, 145],
    tint: 'red',
  },
  wait: {
    key: 'wait',
    title: 'Sideways range',
    symbol: 'SOL/USDT',
    interval: '5m',
    multiplier: 1.4,
    decimals: 2,
    bars: waitBarsRaw.map(buyToCandle),
    volumes: [40, 36, 42, 38, 35, 39, 44, 37, 41, 36, 40, 34, 43, 38, 39, 45, 37, 41, 36, 40, 35, 42, 38, 39, 33],
    tint: 'amber',
  },
}

export const DEMO_IMAGE_URLS: Record<DemoKey, string> = {
  buy: '/demo-buy.png',
  sell: '/demo-sell.png',
  wait: '/demo-wait.png',
}
