import { buildChartScan } from './analysis'
import { MAX_BARS, type ChartScan, type RawCandle } from './types'

export type ChartErrorCode = 'no-candles' | 'too-few' | 'image'

export class ChartReadError extends Error {
  code: ChartErrorCode
  found: number
  constructor(code: ChartErrorCode, message: string, found = 0) {
    super(message)
    this.name = 'ChartReadError'
    this.code = code
    this.found = found
  }
}

interface Candidate {
  color: 'green' | 'red'
  x0: number
  x1: number
  xCenter: number
  width: number
  top: number
  bottom: number
  height: number
  area: number
  bodyTop: number
  bodyBottom: number
}

/**
 * Strictness learned on this device from the user's corrections.
 * 0 is the default filter. Positive values filter text and numbers harder.
 * Negative values keep smaller candles.
 */
export type ReaderStrictness = number

interface Tuning {
  /** Short shapes need a body at least this tall compared with their width. */
  bodyRatio: number
  /** Remove a row group when this many peers share its top and bottom lines. */
  textPeers: number
  /** Remove bars shorter than this share of the cluster median height. */
  shortRatio: number
}

export function clampStrictness(strictness: number): number {
  if (!Number.isFinite(strictness)) return 0
  return Math.max(-3, Math.min(3, Math.round(strictness)))
}

function tuningOf(strictness: ReaderStrictness = 0): Tuning {
  const s = clampStrictness(strictness)
  return {
    bodyRatio: 0.5 + s * 0.08,
    textPeers: Math.max(2, Math.min(5, 3 - s)),
    shortRatio: 0.45 + s * 0.04,
  }
}

interface MaskProfile {
  name: string
  minValue: number
  minDelta: number
  minSaturation: number
  /** Inclusive [from, to] hue ranges for red bars. */
  redHue: ReadonlyArray<readonly [number, number]>
  greenHue: ReadonlyArray<readonly [number, number]>
  /** Ignore hue and sat and use channel dominance. Handles colour casts in photos. */
  dominance: boolean
}

const PROFILES: MaskProfile[] = [
  {
    name: 'standard',
    minValue: 55,
    minDelta: 20,
    minSaturation: 0.22,
    redHue: [
      [332, 360],
      [0, 24],
    ],
    greenHue: [[60, 184]],
    dominance: false,
  },
  {
    name: 'washed',
    minValue: 36,
    minDelta: 12,
    minSaturation: 0.1,
    redHue: [
      [326, 360],
      [0, 38],
    ],
    greenHue: [[44, 204]],
    dominance: false,
  },
  {
    name: 'channel',
    minValue: 30,
    minDelta: 10,
    minSaturation: 0,
    redHue: [],
    greenHue: [],
    dominance: true,
  },
]

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

function classifyHue(hue: number, profile: MaskProfile): number {
  for (const [from, to] of profile.redHue) {
    if (hue >= from && hue <= to) return 2
  }
  for (const [from, to] of profile.greenHue) {
    if (hue >= from && hue <= to) return 1
  }
  return 0
}

function makeMask(pixels: Uint8ClampedArray | Uint8Array, width: number, height: number, profile: MaskProfile) {
  const mask = new Uint8Array(width * height)
  const total = width * height

  for (let index = 0, p = 0; index < total; index++, p += 4) {
    const r = pixels[p]
    const g = pixels[p + 1]
    const b = pixels[p + 2]
    const a = pixels.length > p + 3 ? pixels[p + 3] : 255
    if (a < 90) continue

    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const delta = max - min
    if (max < profile.minValue || delta < profile.minDelta) continue

    let colorNumber = 0
    if (profile.dominance) {
      // Photos of a screen can tint the whole chart. Choose the winning channel instead of a hue.
      if (r >= g * 1.12 && r >= b * 1.12) colorNumber = 2
      else if (g >= r * 1.1 && g >= b * 0.95) colorNumber = 1
    } else {
      const saturation = delta / max
      if (saturation < profile.minSaturation) continue

      let hue: number
      if (max === r) hue = 60 * (((g - b) / delta) % 6)
      else if (max === g) hue = 60 * ((b - r) / delta + 2)
      else hue = 60 * ((r - g) / delta + 4)
      if (hue < 0) hue += 360
      colorNumber = classifyHue(hue, profile)
    }

    if (colorNumber !== 0) mask[index] = colorNumber
  }

  eraseThinVerticalRuns(mask, width, height)
  return mask
}

/**
 * Coloured current-price lines, dotted guides and other 1-2 px tall marks can join candles into
 * one wide shape. A candle body or wick column is always taller than 2 px, so those marks are
 * erased from the mask before shapes are grouped.
 */
function eraseThinVerticalRuns(mask: Uint8Array, width: number, height: number): void {
  for (let x = 0; x < width; x++) {
    let y = 0
    while (y < height) {
      const value = mask[y * width + x]
      if (value === 0) {
        y += 1
        continue
      }
      let end = y + 1
      while (end < height && mask[end * width + x] === value) end += 1
      if (end - y <= 2) {
        for (let yy = y; yy < end; yy++) mask[yy * width + x] = 0
      }
      y = end
    }
  }
}

/**
 * A ghost of glow, blur or a phone's screen pixels can join two candles into one shape.
 * Split a shape at the empty columns between its body rows, so each candle is read on its own.
 */
function splitByBodyGaps(
  mask: Uint8Array,
  width: number,
  colorNumber: number,
  x0: number,
  x1: number,
  top: number,
  bottom: number,
): Array<[number, number]> {
  const spanWidth = x1 - x0 + 1
  const rowCounts = new Int32Array(bottom - top + 1)
  let maxRow = 0
  for (let y = top; y <= bottom; y++) {
    let count = 0
    const base = y * width
    for (let x = x0; x <= x1; x++) {
      if (mask[base + x] === colorNumber) count += 1
    }
    rowCounts[y - top] = count
    if (count > maxRow) maxRow = count
  }
  if (maxRow < 4 || maxRow < spanWidth * 0.8) return []

  // Rows that span almost the whole shape are glow lines or borders, not candle bodies.
  const bridgeWidth = spanWidth * 0.8
  let maxBodyRow = 0
  for (let y = top; y <= bottom; y++) {
    const count = rowCounts[y - top]
    if (count < 3 || count >= bridgeWidth) continue
    if (count > maxBodyRow) maxBodyRow = count
  }
  if (maxBodyRow < 3) return []

  // Body rows are the widest non-bridge rows. Wick rows hold only a few pixels.
  const bodyThreshold = Math.max(3, Math.ceil(maxBodyRow * 0.55))
  const colCounts = new Int32Array(spanWidth)
  let hasBodyRow = false
  for (let y = top; y <= bottom; y++) {
    const count = rowCounts[y - top]
    if (count < bodyThreshold || count >= bridgeWidth) continue
    hasBodyRow = true
    const base = y * width
    for (let x = x0; x <= x1; x++) {
      if (mask[base + x] === colorNumber) colCounts[x - x0] += 1
    }
  }
  if (!hasBodyRow) return []

  const spans: Array<[number, number]> = []
  let start = -1
  for (let i = 0; i <= spanWidth; i++) {
    const filled = i < spanWidth && colCounts[i] > 0
    if (filled && start < 0) start = i
    if (!filled && start >= 0) {
      spans.push([x0 + start, x0 + i - 1])
      start = -1
    }
  }
  return spans
}

function extractCandidates(mask: Uint8Array, width: number, height: number, tuning: Tuning = tuningOf(0)): Candidate[] {
  const candidates: Candidate[] = []
  const total = width * height
  const visited = new Uint8Array(total)
  const stack = new Int32Array(total)
  const maxRunWidth = Math.max(12, width * 0.075)
  const minHeight = Math.max(5, height * 0.005)

  const addBox = (colorNumber: number, sx0: number, sx1: number, compTop: number, compBottom: number) => {
    const runWidth = sx1 - sx0 + 1
    if (runWidth < 2 || runWidth > maxRunWidth) return

    let top = compBottom + 1
    let bottom = -1
    let area = 0
    for (let y = compTop; y <= compBottom; y++) {
      const base = y * width
      for (let x = sx0; x <= sx1; x++) {
        if (mask[base + x] === colorNumber) {
          if (y < top) top = y
          if (y > bottom) bottom = y
          area += 1
        }
      }
    }
    if (bottom < top) return

    const candleHeight = bottom - top + 1
    if (candleHeight < minHeight || candleHeight > height * 0.82) return
    // A candle is taller than it is wide. Buttons, icons, tags and horizontal lines fail this test.
    if (candleHeight < runWidth * 1.05) return
    if (area / (runWidth * candleHeight) < 0.07) return

    // Body rows are the rows where most of the candle width is filled. Wick rows are thin.
    const threshold = Math.max(2, Math.ceil(runWidth * 0.48))
    let bodyStart = -1
    let bodyEnd = -1
    let bestLength = 0
    let currentStart = -1
    for (let y = top; y <= bottom; y++) {
      const base = y * width
      let count = 0
      for (let x = sx0; x <= sx1; x++) {
        if (mask[base + x] === colorNumber) count += 1
      }
      if (count >= threshold) {
        if (currentStart < 0) currentStart = y
        const length = y - currentStart + 1
        if (length > bestLength) {
          bestLength = length
          bodyStart = currentStart
          bodyEnd = y
        }
      } else {
        currentStart = -1
      }
    }
    if (bestLength === 0 || bodyStart < 0) return
    // A candle body is at least half as tall as it is wide. Letters, digits, order book numbers
    // and toolbar icons have thin bars in short shapes, so this test removes them on any platform.
    // A tall shape can still be a doji candle with long wicks, so keep tall bars.
    if (bestLength < Math.max(2, runWidth * tuning.bodyRatio) && candleHeight < height * 0.035) return

    candidates.push({
      color: colorNumber === 1 ? 'green' : 'red',
      x0: sx0,
      x1: sx1,
      xCenter: (sx0 + sx1) / 2,
      width: runWidth,
      top,
      bottom,
      height: candleHeight,
      area,
      bodyTop: bodyStart,
      bodyBottom: bodyEnd,
    })
  }

  const emitSpan = (colorNumber: number, sx0: number, sx1: number, compTop: number, compBottom: number, depth: number) => {
    const runWidth = sx1 - sx0 + 1
    if (runWidth < 2) return

    if (runWidth <= maxRunWidth) {
      addBox(colorNumber, sx0, sx1, compTop, compBottom)
      return
    }

    // Too wide for one candle. Try to separate the candles that touch or share a glow.
    if (depth >= 2) return
    const spans = splitByBodyGaps(mask, width, colorNumber, sx0, sx1, compTop, compBottom)
    if (spans.length < 2) return
    for (const [a, b] of spans) emitSpan(colorNumber, a, b, compTop, compBottom, depth + 1)
  }

  // Connected components keep each candle separate, even when a same-colored button
  // or label sits above or below the chart in the same columns.
  for (let start = 0; start < total; start++) {
    const colorNumber = mask[start]
    if (colorNumber === 0 || visited[start] === 1) continue

    let stackSize = 0
    stack[stackSize++] = start
    visited[start] = 1
    let x0 = width
    let x1 = -1
    let top = height
    let bottom = -1

    while (stackSize > 0) {
      const point = stack[--stackSize]
      const y = Math.floor(point / width)
      const x = point - y * width
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < top) top = y
      if (y > bottom) bottom = y

      if (x > 0) {
        const next = point - 1
        if (visited[next] === 0 && mask[next] === colorNumber) {
          visited[next] = 1
          stack[stackSize++] = next
        }
      }
      if (x + 1 < width) {
        const next = point + 1
        if (visited[next] === 0 && mask[next] === colorNumber) {
          visited[next] = 1
          stack[stackSize++] = next
        }
      }
      if (y > 0) {
        const next = point - width
        if (visited[next] === 0 && mask[next] === colorNumber) {
          visited[next] = 1
          stack[stackSize++] = next
        }
      }
      if (y + 1 < height) {
        const next = point + width
        if (visited[next] === 0 && mask[next] === colorNumber) {
          visited[next] = 1
          stack[stackSize++] = next
        }
      }
    }

    emitSpan(colorNumber, x0, x1, top, bottom, 0)
  }

  return candidates
}

/**
 * Volume bars are often the same colors as candles. They share one bottom line and are shorter
 * than the price candles above them. Remove that bottom-aligned group.
 */
function dropVolumeBars(group: Candidate[], imageHeight: number): Candidate[] {
  if (group.length < 4) return group
  const tolerance = Math.max(2, Math.round(imageHeight * 0.006))
  const sorted = [...group].sort((a, b) => a.bottom - b.bottom)
  const buckets: Candidate[][] = []

  for (const candidate of sorted) {
    const bucket = buckets[buckets.length - 1]
    if (bucket && candidate.bottom - bucket[0].bottom <= tolerance) bucket.push(candidate)
    else buckets.push([candidate])
  }

  buckets.sort((a, b) => b.length - a.length || b[0].bottom - a[0].bottom)
  const largest = buckets[0]
  if (largest.length < 3) return group

  const bucketIds = new Set(largest)
  const others = group.filter((candidate) => !bucketIds.has(candidate))
  if (others.length === 0) return []

  // Most screens put the volume pane fully below the price chart. Only a few stray marks
  // (a label, an axis tick) may reach the volume area, so allow a small share of overlap.
  const bucketTop = Math.min(...largest.map((candidate) => candidate.top))
  const reaching = others.filter((candidate) => candidate.bottom >= bucketTop - tolerance).length
  if (reaching <= Math.max(2, Math.floor(others.length * 0.05))) return others

  // Otherwise the volume group must be shorter than the price candles and share the lowest line.
  const bucketBottom = Math.max(...largest.map((candidate) => candidate.bottom))
  const otherMaxBottom = Math.max(...others.map((candidate) => candidate.bottom))
  if (bucketBottom < otherMaxBottom - tolerance * 2) return group
  const bucketHeight = median(largest.map((candidate) => candidate.height))
  const otherHeight = median(others.map((candidate) => candidate.height))
  if (bucketHeight < otherHeight * 0.8) return others
  return group
}

function dedupeByX(bars: Candidate[]): Candidate[] {
  if (bars.length === 0) return bars
  const tolerance = Math.max(2, median(bars.map((bar) => bar.width)) * 0.6)
  const sorted = [...bars].sort((a, b) => a.xCenter - b.xCenter)
  const unique: Candidate[] = []
  for (const bar of sorted) {
    const last = unique[unique.length - 1]
    if (last && Math.abs(bar.xCenter - last.xCenter) <= tolerance) {
      if (bar.height > last.height) unique[unique.length - 1] = bar
    } else {
      unique.push(bar)
    }
  }
  return unique
}

/** Exposed for debugging tests and tuning the reader. */
export function inspectCandidates(pixels: Uint8ClampedArray | Uint8Array, width: number, height: number): Candidate[] {
  const mask = makeMask(pixels, width, height, PROFILES[0])
  return extractCandidates(mask, width, height)
}

/**
 * Order book numbers, tickers and labels sit in rows. The glyphs of one text row share almost the
 * same top and bottom line and the same height. Real candles in a row have different tops and
 * bottoms, so a group of bars that share both lines is text and is removed.
 */
function dropAlignedTextRows(bars: Candidate[], tuning: Tuning = tuningOf(0)): Candidate[] {
  if (bars.length < 4) return bars
  // Glyphs of one text row line up within a pixel or two, whatever the font size.
  const tolerance = 2
  return bars.filter((bar) => {
    let peers = 0
    for (const other of bars) {
      if (other === bar) continue
      if (Math.abs(other.top - bar.top) <= tolerance && Math.abs(other.bottom - bar.bottom) <= tolerance) peers += 1
    }
    return peers < tuning.textPeers
  })
}

/**
 * Small text glyphs in the same color as the candles can pass the shape filter.
 * In a group of candles they are much shorter and narrower than the real bars.
 */
function filterClusterBars(cluster: Candidate[], tuning: Tuning = tuningOf(0)): Candidate[] {
  const kept = dropAlignedTextRows(cluster, tuning)
  if (kept.length < 4) return kept
  const medWidth = median(kept.map((bar) => bar.width))
  const medHeight = median(kept.map((bar) => bar.height))
  return kept.filter((bar) => !(bar.height < medHeight * tuning.shortRatio && bar.width < medWidth * 0.72))
}

/** Neighbouring groups that look like one chart cut by a glare spot or an overlay are joined. */
function fragmentsMatch(a: Candidate[], b: Candidate[], medianWidth: number): boolean {
  const maxXA = Math.max(...a.map((bar) => bar.x1))
  const minXB = Math.min(...b.map((bar) => bar.x0))
  if (minXB - maxXA > medianWidth * 3) return false
  const widthA = median(a.map((bar) => bar.width))
  const widthB = median(b.map((bar) => bar.width))
  if (widthB < widthA * 0.6 || widthB > widthA * 1.7) return false
  const heightA = median(a.map((bar) => bar.height))
  const heightB = median(b.map((bar) => bar.height))
  return heightB >= heightA * 0.55 && heightB <= heightA * 1.8
}

function mergeFragments(clusters: Candidate[][], medianWidth: number): Candidate[][] {
  if (clusters.length < 2) return clusters
  const merged: Candidate[][] = []
  for (const cluster of clusters) {
    const last = merged[merged.length - 1]
    if (last && fragmentsMatch(last, cluster, medianWidth)) last.push(...cluster)
    else merged.push([...cluster])
  }
  return merged
}

/** Favour a group with more and taller bars and with even spacing. */
function clusterScore(bars: Candidate[]): number {
  // Tall bars weigh more than many tiny shapes, so a real candle row beats rows of small text.
  let score = bars.reduce((sum, bar) => sum + bar.height, 0) + bars.length * 18
  if (bars.length >= 3) {
    const ordered = [...bars].sort((a, b) => a.xCenter - b.xCenter)
    const gaps: number[] = []
    for (let index = 1; index < ordered.length; index++) gaps.push(ordered[index].xCenter - ordered[index - 1].xCenter)
    const medGap = median(gaps)
    const tolerance = Math.max(medGap * 0.75, 2)
    let irregular = 0
    for (const gap of gaps) if (Math.abs(gap - medGap) > tolerance) irregular += 1
    score -= irregular * median(ordered.map((bar) => bar.height)) * 0.9
  }
  return score
}

function pickBars(candidates: Candidate[], height: number, tuning: Tuning = tuningOf(0)): Candidate[] {
  if (candidates.length === 0) return []
  const sorted = [...candidates].sort((a, b) => a.x0 - b.x0 || a.xCenter - b.xCenter)
  const medianWidth = Math.max(2, median(candidates.map((candidate) => candidate.width)))
  // Thin candles on a small screenshot can have gaps much wider than their bodies.
  // Use the typical gap between shapes as well as the body width to keep them in one group.
  const gaps: number[] = []
  for (let index = 1; index < sorted.length; index++) {
    const gap = sorted[index].x0 - sorted[index - 1].x1
    if (gap > 0) gaps.push(gap)
  }
  const typicalGap = gaps.length > 0 ? median(gaps) : 0
  const gapTolerance = Math.max(8, medianWidth * 4.5, typicalGap * 1.9)
  const clusters: Candidate[][] = []
  let current: Candidate[] = []
  let currentMaxX = -Infinity

  for (const candidate of sorted) {
    if (current.length > 0 && candidate.x0 - currentMaxX > gapTolerance) {
      clusters.push(current)
      current = []
      currentMaxX = -Infinity
    }
    current.push(candidate)
    currentMaxX = Math.max(currentMaxX, candidate.x1)
  }
  if (current.length > 0) clusters.push(current)

  let best: Candidate[] = []
  let bestScore = -Infinity
  for (const cluster of mergeFragments(clusters, medianWidth)) {
    const priceBars = trimSpacingOutliers(dedupeByX(dropVolumeBars(filterClusterBars(cluster, tuning), height)))
    if (priceBars.length === 0) continue
    const score = clusterScore(priceBars)
    if (score > bestScore) {
      bestScore = score
      best = priceBars
    }
  }
  return best
}

/** Drop a stray bar far from the candle row at the start or end of a group, such as a toolbar icon. */
function trimSpacingOutliers(bars: Candidate[]): Candidate[] {
  if (bars.length < 5) return bars
  const ordered = [...bars].sort((a, b) => a.xCenter - b.xCenter)
  const gaps: number[] = []
  for (let index = 1; index < ordered.length; index++) gaps.push(ordered[index].xCenter - ordered[index - 1].xCenter)
  const medGap = median(gaps)
  if (medGap <= 0) return bars
  let start = 0
  let end = ordered.length - 1
  while (end - start >= 4 && ordered[start + 1].xCenter - ordered[start].xCenter > medGap * 3.5) start += 1
  while (end - start >= 4 && ordered[end].xCenter - ordered[end - 1].xCenter > medGap * 3.5) end -= 1
  return ordered.slice(start, end + 1)
}

function barsToScan(best: Candidate[], maxBars: number): ChartScan {
  best.sort((a, b) => a.xCenter - b.xCenter)
  const totalDetected = best.length
  const kept = best.slice(-Math.max(1, maxBars))

  // Pixel y grows downward. Negative y makes higher prices larger; buildChartScan scales to 0..100.
  const raw: RawCandle[] = kept.map((bar) => {
    if (bar.color === 'green') {
      return { open: -bar.bodyBottom, high: -bar.top, low: -bar.bottom, close: -bar.bodyTop, color: 'green' }
    }
    return { open: -bar.bodyTop, high: -bar.top, low: -bar.bottom, close: -bar.bodyBottom, color: 'red' }
  })

  return buildChartScan(raw, totalDetected)
}

interface PassResult {
  bars: Candidate[]
  medWidth: number
  medHeight: number
}

function runPass(
  pixels: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  profile: MaskProfile,
  tuning: Tuning,
): PassResult | null {
  const mask = makeMask(pixels, width, height, profile)
  const candidates = extractCandidates(mask, width, height, tuning)
  if (candidates.length === 0) return null
  const bars = pickBars(candidates, height, tuning)
  if (bars.length === 0) return null
  return {
    bars,
    medWidth: median(bars.map((bar) => bar.width)),
    medHeight: median(bars.map((bar) => bar.height)),
  }
}

/**
 * Find candlesticks in RGBA pixels. Works on raw image data from a photo, a screenshot or a video frame.
 * Tries a standard color mask first, then a mask for dim or washed-out photos, then one that
 * ignores hue. A later pass only replaces an earlier one when it finds more candles of the same
 * size, so text and buttons from a looser mask never win over a clean read.
 */
export function detectCandlesFromPixels(
  pixels: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  maxBars = MAX_BARS,
  strictness: ReaderStrictness = 0,
): ChartScan {
  if (width < 20 || height < 20) throw new ChartReadError('image', 'This image is too small to read.')

  const tuning = tuningOf(strictness)
  let best: Candidate[] = []
  let partial = 0
  let reference: PassResult | null = null

  for (const profile of PROFILES) {
    const pass = runPass(pixels, width, height, profile, tuning)
    if (!pass) continue
    if (pass.bars.length > partial) partial = pass.bars.length
    if (pass.bars.length < 3) continue

    if (!reference) {
      reference = pass
      best = pass.bars
      // A clean read of many candles is final. Skip the slower fallback passes.
      if (best.length >= 12) break
      continue
    }

    if (pass.bars.length <= best.length) continue
    // Reject a loose pass that mostly finds tiny shapes, such as letters or status icons.
    if (pass.medWidth < reference.medWidth * 0.6 || pass.medHeight < reference.medHeight * 0.5) continue
    best = pass.bars
    if (best.length >= maxBars) break
  }

  if (best.length < 3) {
    if (partial === 0) {
      throw new ChartReadError('too-few', 'Could not find red and green candlesticks. Frame the price chart closely and try again.')
    }
    throw new ChartReadError(
      'too-few',
      `Found only ${partial} candle${partial === 1 ? '' : 's'}. Frame at least 3 clear red or green candles and try again.`,
      partial,
    )
  }

  return barsToScan(best, maxBars)
}

interface Crop {
  x: number
  y: number
  width: number
  height: number
}

function scaledCanvasSize(sourceWidth: number, sourceHeight: number): { width: number; height: number } {
  const longEdge = Math.max(sourceWidth, sourceHeight)
  let scale = 1
  if (longEdge > 2000) scale = 1800 / longEdge
  else if (longEdge < 800) scale = Math.min(2.6, 1500 / longEdge)
  return {
    width: Math.max(1, Math.round(sourceWidth * scale)),
    height: Math.max(1, Math.round(sourceHeight * scale)),
  }
}

function drawToImageData(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  crop?: Crop,
): { data: ImageData; width: number; height: number } {
  const cropX = crop ? Math.max(0, Math.min(sourceWidth - 1, crop.x)) : 0
  const cropY = crop ? Math.max(0, Math.min(sourceHeight - 1, crop.y)) : 0
  const cropWidth = crop ? Math.max(1, Math.min(sourceWidth - cropX, crop.width)) : sourceWidth
  const cropHeight = crop ? Math.max(1, Math.min(sourceHeight - cropY, crop.height)) : sourceHeight
  const { width, height } = scaledCanvasSize(cropWidth, cropHeight)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new ChartReadError('image', 'This browser cannot read images.')
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  context.fillStyle = '#000000'
  context.fillRect(0, 0, width, height)
  context.drawImage(source, cropX, cropY, cropWidth, cropHeight, 0, 0, width, height)
  const image = context.getImageData(0, 0, width, height)
  // Release the canvas backing store early on phones.
  canvas.width = 1
  canvas.height = 1
  return { data: image, width, height }
}

/**
 * Bounding box of the red and green pixels. Sparse marks at the edges (logos, buttons) are
 * trimmed so a zoomed retry stays on the chart.
 */
function coloredBounds(
  pixels: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): { x: number; y: number; width: number; height: number } | null {
  const cols = new Uint32Array(width)
  const rows = new Uint32Array(height)
  let count = 0

  for (let y = 0; y < height; y++) {
    const base = y * width * 4
    for (let x = 0; x < width; x++) {
      const p = base + x * 4
      const r = pixels[p]
      const g = pixels[p + 1]
      const b = pixels[p + 2]
      const a = pixels.length > p + 3 ? pixels[p + 3] : 255
      if (a < 90) continue
      const max = Math.max(r, g, b)
      const min = Math.min(r, g, b)
      if (max < 30 || max - min < 10) continue
      if ((r >= g * 1.12 && r >= b * 1.12) || (g >= r * 1.1 && g >= b * 0.95)) {
        cols[x] += 1
        rows[y] += 1
        count += 1
      }
    }
  }
  if (count < 24) return null

  const pick = (hist: Uint32Array, edge: number) => {
    const target = count * edge
    let acc = 0
    for (let i = 0; i < hist.length; i++) {
      acc += hist[i]
      if (acc >= target) return i
    }
    return hist.length - 1
  }
  const minX = pick(cols, 0.005)
  const maxX = pick(cols, 0.995)
  const minY = pick(rows, 0.005)
  const maxY = pick(rows, 0.995)
  if (maxX <= minX || maxY <= minY) return null

  const padX = Math.round((maxX - minX) * 0.04) + 2
  const padY = Math.round((maxY - minY) * 0.04) + 2
  const x = Math.max(0, minX - padX)
  const y = Math.max(0, minY - padY)
  const x1 = Math.min(width - 1, maxX + padX)
  const y1 = Math.min(height - 1, maxY + padY)
  return { x, y, width: x1 - x + 1, height: y1 - y + 1 }
}

function readFrameFromSource(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  strictness: ReaderStrictness = 0,
): ChartScan {
  const frame = drawToImageData(source, sourceWidth, sourceHeight)
  let firstScan: ChartScan | null = null
  let firstError: ChartReadError | null = null
  try {
    firstScan = detectCandlesFromPixels(frame.data.data, frame.width, frame.height, MAX_BARS, strictness)
  } catch (error) {
    firstError = error instanceof ChartReadError ? error : new ChartReadError('image', 'This image could not be read.')
  }

  // When a frame fails, or finds only a few candles, look again at the coloured part only.
  // The zoom gives small candles more pixels, so thin wicks and bodies survive.
  if (sourceWidth >= 40 && sourceHeight >= 40 && (!firstScan || firstScan.usedBars < 6)) {
    const bounds = coloredBounds(frame.data.data, frame.width, frame.height)
    if (bounds) {
      const scaleX = sourceWidth / frame.width
      const scaleY = sourceHeight / frame.height
      const crop: Crop = {
        x: Math.max(0, Math.floor(bounds.x * scaleX)),
        y: Math.max(0, Math.floor(bounds.y * scaleY)),
        width: Math.ceil(bounds.width * scaleX),
        height: Math.ceil(bounds.height * scaleY),
      }
      crop.width = Math.min(sourceWidth - crop.x, crop.width)
      crop.height = Math.min(sourceHeight - crop.y, crop.height)
      const areaRatio = (crop.width * crop.height) / (sourceWidth * sourceHeight)
      if (areaRatio <= 0.85 && crop.width >= 24 && crop.height >= 24) {
        try {
          const zoom = drawToImageData(source, sourceWidth, sourceHeight, crop)
          const zoomScan = detectCandlesFromPixels(zoom.data.data, zoom.width, zoom.height, MAX_BARS, strictness)
          if (
            !firstScan ||
            zoomScan.usedBars > firstScan.usedBars ||
            (zoomScan.usedBars === firstScan.usedBars && zoomScan.totalDetected > firstScan.totalDetected)
          ) {
            return zoomScan
          }
        } catch {
          // The zoom pass is a retry. Keep the first result or error when it fails.
        }
      }
    }
  }

  if (firstScan) return firstScan
  throw firstError ?? new ChartReadError('no-candles', 'Could not find red and green candlesticks. Frame the price chart closely and try again.')
}

async function loadImageSource(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      return { source: bitmap, width: bitmap.width, height: bitmap.height, cleanup: () => bitmap.close() }
    } catch {
      // Some browsers reject the orientation option or HEIC. Fall through to an <img>.
    }
  }

  const url = URL.createObjectURL(file)
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image()
      element.onload = () => resolve(element)
      element.onerror = () => reject(new ChartReadError('image', 'This image could not be opened. Use a JPG, PNG or WEBP photo.'))
      element.src = url
    })
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      cleanup: () => URL.revokeObjectURL(url),
    }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}

/** Read candles from an uploaded or photographed image. */
export async function readChartFromBlob(file: Blob, strictness: ReaderStrictness = 0): Promise<ChartScan> {
  const loaded = await loadImageSource(file)
  try {
    if (!loaded.width || !loaded.height) throw new ChartReadError('image', 'This image has no readable size.')
    return readFrameFromSource(loaded.source, loaded.width, loaded.height, strictness)
  } finally {
    loaded.cleanup()
  }
}

/** Read candles from the current frame of a live camera video. */
export function readChartFromVideo(video: HTMLVideoElement, strictness: ReaderStrictness = 0): ChartScan {
  if (!video.videoWidth || !video.videoHeight) {
    throw new ChartReadError('image', 'The camera picture is not ready yet.')
  }
  return readFrameFromSource(video, video.videoWidth, video.videoHeight, strictness)
}
