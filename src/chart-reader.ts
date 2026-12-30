import { buildChartScan } from './analysis'
import { MAX_BARS, type CandleColor, type ChartScan, type RawCandle } from './types'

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

function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

function makeMask(pixels: Uint8ClampedArray | Uint8Array, width: number, height: number) {
  const mask = new Uint8Array(width * height)
  const greenCols = new Uint32Array(width)
  const redCols = new Uint32Array(width)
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
    if (max < 55 || delta < 20) continue
    const saturation = delta / max
    if (saturation < 0.22) continue

    let hue: number
    if (max === r) hue = 60 * (((g - b) / delta) % 6)
    else if (max === g) hue = 60 * ((b - r) / delta + 2)
    else hue = 60 * ((r - g) / delta + 4)
    if (hue < 0) hue += 360

    const x = index % width
    if (hue >= 332 || hue <= 24) {
      mask[index] = 2
      redCols[x] += 1
    } else if (hue >= 60 && hue <= 184) {
      mask[index] = 1
      greenCols[x] += 1
    }
  }

  return { mask, greenCols, redCols }
}

function extractCandidates(mask: Uint8Array, width: number, height: number): Candidate[] {
  const candidates: Candidate[] = []
  const total = width * height
  const visited = new Uint8Array(total)
  const stack = new Int32Array(total)
  const maxRunWidth = Math.max(12, width * 0.075)
  const minHeight = Math.max(6, height * 0.006)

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
    let area = 0

    while (stackSize > 0) {
      const point = stack[--stackSize]
      const y = Math.floor(point / width)
      const x = point - y * width
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < top) top = y
      if (y > bottom) bottom = y
      area += 1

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

    const runWidth = x1 - x0 + 1
    const candleHeight = bottom - top + 1
    if (runWidth < 2 || runWidth > maxRunWidth) continue
    if (candleHeight < minHeight || candleHeight > height * 0.72) continue
    // A candle is a tall shape. Wide buttons, tags and horizontal lines fail this test.
    if (candleHeight < runWidth * 1.05) continue
    if (area / (runWidth * candleHeight) < 0.07) continue

    // Body rows are the rows where most of the candle width is filled. Wick rows are thin.
    const threshold = Math.max(2, Math.ceil(runWidth * 0.48))
    let bodyStart = -1
    let bodyEnd = -1
    let bestLength = 0
    let currentStart = -1
    for (let y = top; y <= bottom; y++) {
      const base = y * width
      let count = 0
      for (let xx = x0; xx <= x1; xx++) {
        if (mask[base + xx] === colorNumber) count += 1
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
    if (bestLength === 0 || bodyStart < 0) continue

    candidates.push({
      color: colorNumber === 1 ? 'green' : 'red',
      x0,
      x1,
      xCenter: (x0 + x1) / 2,
      width: runWidth,
      top,
      bottom,
      height: candleHeight,
      area,
      bodyTop: bodyStart,
      bodyBottom: bodyEnd,
    })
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
  const maxBottom = Math.max(...group.map((candidate) => candidate.bottom))
  const bucketBottom = Math.max(...largest.map((candidate) => candidate.bottom))
  const atBottom = bucketBottom >= maxBottom - tolerance * 2
  if (!atBottom) return group

  if (others.length === 0) return []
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
  const { mask } = makeMask(pixels, width, height)
  return extractCandidates(mask, width, height)
}

/**
 * Small text glyphs in the same color as the candles can pass the shape filter.
 * In a group of candles they are much shorter and narrower than the real bars.
 */
function filterClusterBars(cluster: Candidate[]): Candidate[] {
  if (cluster.length < 4) return cluster
  const medWidth = median(cluster.map((bar) => bar.width))
  const medHeight = median(cluster.map((bar) => bar.height))
  return cluster.filter((bar) => !(bar.height < medHeight * 0.45 && bar.width < medWidth * 0.72))
}

/**
 * Find candlesticks in RGBA pixels. Works on raw image data from a photo, a screenshot or a video frame.
 * Returns the latest bars, oldest first.
 */
export function detectCandlesFromPixels(
  pixels: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  maxBars = MAX_BARS,
): ChartScan {
  if (width < 20 || height < 20) throw new ChartReadError('image', 'This image is too small to read.')

  const { mask } = makeMask(pixels, width, height)
  const candidates = extractCandidates(mask, width, height)
  if (candidates.length < 3) {
    throw new ChartReadError('too-few', 'Could not find red and green candlesticks. Frame the price chart closely and try again.', candidates.length)
  }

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

  for (const cluster of clusters) {
    const priceBars = dedupeByX(dropVolumeBars(filterClusterBars(cluster), height))
    if (priceBars.length === 0) continue
    // Prefer a group with more and taller bars. This picks the price chart over small UI marks.
    const score = priceBars.reduce((sum, bar) => sum + bar.height, 0) + priceBars.length * 35
    if (score > bestScore) {
      bestScore = score
      best = priceBars
    }
  }

  if (best.length < 3) {
    throw new ChartReadError(
      'too-few',
      `Found only ${best.length} candle${best.length === 1 ? '' : 's'}. Frame at least 3 clear red or green candles and try again.`,
      best.length,
    )
  }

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



function scaledCanvasSize(sourceWidth: number, sourceHeight: number): { width: number; height: number } {
  const longEdge = Math.max(sourceWidth, sourceHeight)
  let scale = 1
  if (longEdge > 2000) scale = 1800 / longEdge
  else if (longEdge < 800) scale = Math.min(2.6, 1400 / longEdge)
  return {
    width: Math.max(1, Math.round(sourceWidth * scale)),
    height: Math.max(1, Math.round(sourceHeight * scale)),
  }
}

function drawToImageData(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
): { data: ImageData; width: number; height: number } {
  const { width, height } = scaledCanvasSize(sourceWidth, sourceHeight)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new ChartReadError('image', 'This browser cannot read images.')
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  context.fillStyle = '#000000'
  context.fillRect(0, 0, width, height)
  context.drawImage(source, 0, 0, width, height)
  const image = context.getImageData(0, 0, width, height)
  // Release the canvas backing store early on phones.
  canvas.width = 1
  canvas.height = 1
  return { data: image, width, height }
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
export async function readChartFromBlob(file: Blob): Promise<ChartScan> {
  const loaded = await loadImageSource(file)
  try {
    if (!loaded.width || !loaded.height) throw new ChartReadError('image', 'This image has no readable size.')
    const frame = drawToImageData(loaded.source, loaded.width, loaded.height)
    return detectCandlesFromPixels(frame.data.data, frame.width, frame.height)
  } finally {
    loaded.cleanup()
  }
}

/** Read candles from the current frame of a live camera video. */
export function readChartFromVideo(video: HTMLVideoElement): ChartScan {
  if (!video.videoWidth || !video.videoHeight) {
    throw new ChartReadError('image', 'The camera picture is not ready yet.')
  }
  const frame = drawToImageData(video, video.videoWidth, video.videoHeight)
  return detectCandlesFromPixels(frame.data.data, frame.width, frame.height)
}
