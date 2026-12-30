import { describe, expect, test } from 'bun:test'
import { ChartReadError, detectCandlesFromPixels } from '../src/chart-reader'

type RGB = [number, number, number]

const BG: RGB = [11, 18, 32]
const GREEN: RGB = [36, 214, 156]
const RED: RGB = [255, 93, 93]
const UI_GRAY: RGB = [124, 138, 160]
const WIDE_GREEN: RGB = [34, 197, 94]
const WIDE_RED: RGB = [239, 83, 80]

function createImage(width: number, height: number, background: RGB = BG) {
  const pixels = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    pixels[i * 4] = background[0]
    pixels[i * 4 + 1] = background[1]
    pixels[i * 4 + 2] = background[2]
    pixels[i * 4 + 3] = 255
  }
  return pixels
}

function rect(pixels: Uint8ClampedArray, width: number, x: number, y: number, w: number, h: number, color: RGB) {
  for (let yy = Math.max(0, Math.round(y)); yy < Math.min(pixels.length / 4 / width, Math.round(y + h)); yy++) {
    for (let xx = Math.max(0, Math.round(x)); xx < Math.min(width, Math.round(x + w)); xx++) {
      const p = (yy * width + xx) * 4
      pixels[p] = color[0]
      pixels[p + 1] = color[1]
      pixels[p + 2] = color[2]
      pixels[p + 3] = 255
    }
  }
}

function drawCandle(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  centerX: number,
  bodyTop: number,
  bodyBottom: number,
  wickTop: number,
  wickBottom: number,
  color: RGB,
  bodyWidth = 18,
  wickWidth = 3,
) {
  const left = Math.round(centerX - bodyWidth / 2)
  const wickLeft = Math.round(centerX - wickWidth / 2)
  rect(pixels, width, wickLeft, wickTop, wickWidth, Math.max(1, wickBottom - wickTop + 1), color)
  rect(pixels, width, left, bodyTop, bodyWidth, Math.max(1, bodyBottom - bodyTop + 1), color)
}

/** Draw a rising mini chart. Returns the image and the center x of each candle. */
function makeChart(options: {
  width: number
  height: number
  count: number
  startX: number
  spacing: number
  bodyWidth?: number
  wickWidth?: number
  volume?: boolean
  clutter?: boolean
  tiny?: boolean
  baseline?: number
}) {
  const { width, height, count, startX, spacing, bodyWidth = 18, wickWidth = 3, volume = false, clutter = false, tiny = false } = options
  const pixels = createImage(width, height)
  const centers: number[] = []
  const baseline = options.baseline ?? height - 28

  if (volume) {
    for (let i = 0; i < count; i++) {
      const x = startX + i * spacing + spacing / 2
      const h = 18 + ((i * 7) % 26)
      rect(pixels, width, x - 8, baseline - h, 16, h, i % 3 === 0 ? RED : GREEN)
    }
  }

  for (let i = 0; i < count; i++) {
    const x = startX + i * spacing + spacing / 2
    centers.push(x)
    const rgb = i % 3 === 2 ? RED : GREEN
    const trend = tiny ? 0 : i * 2.2
    const bodyTop = 260 - trend - (i % 4) * 8
    const bodyBottom = bodyTop + (tiny ? 12 : 34 + (i % 3) * 6)
    const wickTop = bodyTop - 14 - (i % 2) * 6
    const wickBottom = bodyBottom + 15 + (i % 4) * 4
    drawCandle(pixels, width, height, x, bodyTop, bodyBottom, Math.max(10, wickTop), Math.min(height - (volume ? 120 : 20), wickBottom), rgb, bodyWidth, wickWidth)
  }

  if (clutter) {
    // Wide UI buttons and labels should never be read as candles.
    rect(pixels, width, 20, 20, 160, 44, WIDE_GREEN)
    rect(pixels, width, width - 190, 20, 160, 44, WIDE_RED)
    rect(pixels, width, 30, height - 58, 130, 40, WIDE_GREEN)
    rect(pixels, width, width - 170, height - 58, 130, 40, WIDE_RED)
    rect(pixels, width, 20, 80, width - 40, 2, UI_GRAY)
    rect(pixels, width, width - 100, 100, 70, 2, GREEN)
  }

  return { pixels, centers, width, height }
}

describe('candlestick image reader', () => {
  test('finds every green and red candle and ignores wide UI buttons', () => {
    const chart = makeChart({ width: 1000, height: 640, count: 12, startX: 100, spacing: 62, clutter: true })
    const scan = detectCandlesFromPixels(chart.pixels, chart.width, chart.height)
    expect(scan.usedBars).toBe(12)
    expect(scan.totalDetected).toBe(12)
    expect(scan.wasTruncated).toBe(false)
    expect(scan.greenBars + scan.redBars).toBe(12)
    expect(scan.greenBars).toBeGreaterThan(scan.redBars)

    // Every green candle must close above its open, every red candle below.
    for (const candle of scan.candles) {
      expect(candle.high).toBeGreaterThanOrEqual(Math.max(candle.open, candle.close) - 0.02)
      expect(candle.low).toBeLessThanOrEqual(Math.min(candle.open, candle.close) + 0.02)
      if (candle.color === 'green') expect(candle.close).toBeGreaterThan(candle.open)
      else expect(candle.close).toBeLessThan(candle.open)
    }
    expect(scan.candles[scan.candles.length - 1].close).toBeGreaterThan(scan.candles[0].close)
  })

  test('drops same-colored volume bars below the price chart', () => {
    const chart = makeChart({ width: 1000, height: 760, count: 14, startX: 90, spacing: 60, volume: true, clutter: true })
    const scan = detectCandlesFromPixels(chart.pixels, chart.width, chart.height)
    expect(scan.usedBars).toBe(14)
    expect(scan.totalDetected).toBe(14)
  })

  test('uses only the latest 25 of 30 candles and reports truncation', () => {
    const chart = makeChart({ width: 1200, height: 640, count: 30, startX: 40, spacing: 38, bodyWidth: 14, wickWidth: 2, volume: true, baseline: 600 })
    const scan = detectCandlesFromPixels(chart.pixels, chart.width, chart.height)
    expect(scan.usedBars).toBe(25)
    expect(scan.totalDetected).toBe(30)
    expect(scan.wasTruncated).toBe(true)
    expect(scan.candles[0].index).toBe(0)
    expect(scan.candles[24].index).toBe(24)
  })

  test('reads a small phone-screenshot chart with thin bodies', () => {
    const chart = makeChart({ width: 390, height: 320, count: 10, startX: 12, spacing: 36, bodyWidth: 5, wickWidth: 1, tiny: true, baseline: 300 })
    const scan = detectCandlesFromPixels(chart.pixels, chart.width, chart.height)
    expect(scan.usedBars).toBeGreaterThanOrEqual(9)
    expect(scan.usedBars).toBeLessThanOrEqual(10)
  })

  test('colors can be swapped: a red-dominant chart still reads as bearish structure', () => {
    const chart = makeChart({ width: 800, height: 520, count: 9, startX: 80, spacing: 70, bodyWidth: 20 })
    for (let i = 0; i < chart.pixels.length; i += 4) {
      const r = chart.pixels[i]
      const g = chart.pixels[i + 1]
      const b = chart.pixels[i + 2]
      // Turn the drawn green candles red, and the drawn red candles green.
      if (r === 36 && g === 214 && b === 156) {
        chart.pixels[i] = 255
        chart.pixels[i + 1] = 93
        chart.pixels[i + 2] = 93
      } else if (r === 255 && g === 93 && b === 93) {
        chart.pixels[i] = 36
        chart.pixels[i + 1] = 214
        chart.pixels[i + 2] = 156
      }
    }
    const scan = detectCandlesFromPixels(chart.pixels, chart.width, chart.height)
    expect(scan.usedBars).toBe(9)
    expect(scan.redBars).toBeGreaterThan(scan.greenBars)
  })

  test('reads a dim, washed-out photo with low colour contrast', () => {
    const chart = makeChart({ width: 1000, height: 640, count: 12, startX: 100, spacing: 62, clutter: true })
    // Blend the chart with light gray: low saturation and low contrast, like a phone photo with glare.
    for (let i = 0; i < chart.pixels.length; i += 4) {
      chart.pixels[i] = chart.pixels[i] * 0.15 + 168 * 0.85
      chart.pixels[i + 1] = chart.pixels[i + 1] * 0.15 + 168 * 0.85
      chart.pixels[i + 2] = chart.pixels[i + 2] * 0.15 + 168 * 0.85
    }
    const scan = detectCandlesFromPixels(chart.pixels, chart.width, chart.height)
    expect(scan.usedBars).toBe(12)
    expect(scan.greenBars).toBe(8)
    expect(scan.redBars).toBe(4)
  })

  test('reads a colour-cast photo where reds drift toward purple', () => {
    const chart = makeChart({ width: 1000, height: 640, count: 12, startX: 100, spacing: 62 })
    for (let i = 0; i < chart.pixels.length; i += 4) {
      if (chart.pixels[i] === 255 && chart.pixels[i + 1] === 93 && chart.pixels[i + 2] === 93) {
        chart.pixels[i] = 176
        chart.pixels[i + 1] = 48
        chart.pixels[i + 2] = 144
      }
    }
    const scan = detectCandlesFromPixels(chart.pixels, chart.width, chart.height)
    expect(scan.usedBars).toBe(12)
    expect(scan.greenBars).toBe(8)
    expect(scan.redBars).toBe(4)
  })

  test('separates two candles that a glow joins into one shape', () => {
    const width = 700
    const height = 420
    const pixels = createImage(width, height)
    drawCandle(pixels, width, height, 200, 150, 200, 130, 230, GREEN, 20, 3)
    drawCandle(pixels, width, height, 400, 160, 210, 140, 240, GREEN, 20, 3)
    // A 3 px glow line joins the two green bodies into one wide shape.
    rect(pixels, width, 206, 170, 190, 3, GREEN)
    drawCandle(pixels, width, height, 500, 190, 240, 170, 270, RED, 20, 3)
    const scan = detectCandlesFromPixels(pixels, width, height)
    expect(scan.usedBars).toBe(3)
    expect(scan.greenBars).toBe(2)
    expect(scan.redBars).toBe(1)
  })

  test('throws a clear error when there are not enough candles', () => {
    const pixels = createImage(400, 300)
    let error: unknown
    try {
      detectCandlesFromPixels(pixels, 400, 300)
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(ChartReadError)
    expect((error as ChartReadError).code).toBe('too-few')

    const two = makeChart({ width: 400, height: 360, count: 2, startX: 80, spacing: 100 })
    let twoError: unknown
    try {
      detectCandlesFromPixels(two.pixels, two.width, two.height)
    } catch (caught) {
      twoError = caught
    }
    expect(twoError).toBeInstanceOf(ChartReadError)
    expect((twoError as ChartReadError).found).toBe(2)
  })
})
