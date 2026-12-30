import '@fontsource-variable/space-grotesk'
import '@fontsource-variable/jetbrains-mono'
import './styles.css'

import { buildChartScan, evaluateChart } from './analysis'
import { ChartReadError, clampStrictness, readChartFromBlob, readChartFromVideo } from './chart-reader'
import { DEMO_CHARTS, DEMO_IMAGE_URLS, type DemoKey } from './demo-data'
import {
  createHoldState,
  formatCountdown,
  recordReading,
  remainingMs,
  setHoldSeconds,
  startLive,
  stopLive,
  type HoldEvent,
  type HoldState,
} from './hold'
import {
  DEFAULT_HOLD_SECONDS,
  HOLD_OPTIONS,
  type BotVote,
  type ChartEvaluation,
  type ChartFlag,
  type ChartScan,
  type LastCall,
  type Verdict,
} from './types'

/* ─────────────────────────────────────────────────────────────
   Constants and types
   ───────────────────────────────────────────────────────────── */

const STORAGE_KEY = 'signalsight.chart.v2'
const MAX_FILE_BYTES = 25 * 1024 * 1024
const MONITOR_INTERVAL_MS = 1000
const FIRST_TICK_DELAY_MS = 650
const CAMERA_SHEET_INTERVAL_MS = 420
const IMAGE_NAME = /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i

type ViewName = 'scan' | 'results'
type SourceKind = 'camera' | 'upload' | 'demo'

interface ScanSource {
  kind: SourceKind
  label: string
}

interface ResultState {
  evaluation: ChartEvaluation
  scan: ChartScan
  source: ScanSource
}

interface StoredSettings {
  version: 2
  holdSeconds: number
  lastCall: LastCall | null
  /** Learned text filter level on this device: -3 (keep small candles) to +3 (filter text harder). */
  readerLevel: number
}

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

/* ─────────────────────────────────────────────────────────────
   DOM helpers
   ───────────────────────────────────────────────────────────── */

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id)
  if (!element) throw new Error(`Missing element #${id}`)
  return element as T
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => HTML_ESCAPES[character])
}

function nextPaint(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0))
}

function isVerdict(value: unknown): value is Verdict {
  return value === 'BUY' || value === 'SELL' || value === 'WAIT'
}

function vibrate(pattern: number | number[]): void {
  try {
    if (typeof navigator.vibrate === 'function') navigator.vibrate(pattern)
  } catch {
    // Vibration is a bonus. Some browsers block it without a user gesture.
  }
}

/* ─────────────────────────────────────────────────────────────
   Formatting
   ───────────────────────────────────────────────────────────── */

function formatHoldOption(seconds: number): string {
  if (seconds < 60) return `${seconds} seconds`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  if (rest === 0) return `${minutes} minute${minutes === 1 ? '' : 's'}`
  return `${minutes} min ${rest} s`
}

function formatWhen(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return 'Just now'
  const now = new Date()
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  if (date.toDateString() === now.toDateString()) return `Today, ${time}`
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`
}

function signedScore(score: number): string {
  const rounded = Math.round(score * 10) / 10
  return `${rounded > 0 ? '+' : ''}${rounded}`
}

function verdictWords(verdict: Verdict): string {
  return verdict === 'BUY' ? 'Buy' : verdict === 'SELL' ? 'Sell' : 'Wait'
}

/* ─────────────────────────────────────────────────────────────
   Elements
   ───────────────────────────────────────────────────────────── */

const scanView = byId<HTMLElement>('scan-view')
const resultsView = byId<HTMLElement>('results-view')

const brandBtn = byId<HTMLButtonElement>('brand-btn')
const installBtn = byId<HTMLButtonElement>('install-btn')
const takePhotoBtn = byId<HTMLButtonElement>('take-photo-btn')
const uploadPhotoBtn = byId<HTMLElement>('upload-photo-btn')
const dropzone = byId<HTMLDivElement>('dropzone')
const cameraInput = byId<HTMLInputElement>('camera-input')
const uploadInput = byId<HTMLInputElement>('upload-input')
const holdSelect = byId<HTMLSelectElement>('hold-select')

const captureCard = dropzone
const captureStatus = byId<HTMLElement>('capture-status')
const captureSub = byId<HTMLElement>('capture-sub')

const scanError = byId<HTMLDivElement>('scan-error')
const scanErrorMessage = byId<HTMLElement>('scan-error-message')
const scanErrorClose = byId<HTMLButtonElement>('scan-error-close')

const resultsMeta = byId<HTMLElement>('results-meta')
const resultsNote = byId<HTMLDivElement>('results-note')
const verdictCard = byId<HTMLDivElement>('verdict-card')
const chartWrap = byId<HTMLElement>('chart-wrap')
const botsGrid = byId<HTMLDivElement>('bots-grid')
const flagsList = byId<HTMLUListElement>('flags-list')
const scanAgainBtn = byId<HTMLButtonElement>('scan-again-btn')
const scanAnotherBottom = byId<HTMLButtonElement>('scan-another-bottom')

const guardPanel = document.querySelector<HTMLElement>('.guard-panel')!
const guardLiveChip = byId<HTMLElement>('guard-live-chip')
const guardLiveLabel = byId<HTMLElement>('guard-live-label')
const guardCountLabel = byId<HTMLElement>('guard-count-label')
const guardCountdown = byId<HTMLElement>('guard-countdown')
const guardCall = byId<HTMLElement>('guard-call')
const guardProgressEl = byId<HTMLDivElement>('guard-progress')
const guardProgressFill = byId<HTMLDivElement>('guard-progress-fill')
const guardStatus = byId<HTMLElement>('guard-status')
const guardBanner = byId<HTMLDivElement>('guard-banner')
const guardVideo = byId<HTMLVideoElement>('guard-video')
const guardPlaceholder = byId<HTMLElement>('guard-camera-placeholder')
const guardHoldSelect = byId<HTMLSelectElement>('guard-hold-select')
const guardToggleBtn = byId<HTMLButtonElement>('guard-toggle')
const guardError = byId<HTMLElement>('guard-error')
const guardLiveRead = byId<HTMLDivElement>('guard-live-read')
const guardLiveTag = byId<HTMLElement>('guard-live-tag')
const guardLiveGrid = byId<HTMLDListElement>('guard-live-grid')
const guardLiveBars = byId<HTMLDivElement>('guard-live-bars')
const learnNote = byId<HTMLElement>('learn-note')
const learnTextBtn = byId<HTMLButtonElement>('learn-text-btn')
const learnMoreBtn = byId<HTMLButtonElement>('learn-more-btn')
const learnResetBtn = byId<HTMLButtonElement>('learn-reset-btn')

const guardAnnouncer = byId<HTMLElement>('guard-announcer')
const toastEl = byId<HTMLDivElement>('toast')
const toastText = byId<HTMLElement>('toast-text')

const cameraSheet = byId<HTMLDivElement>('camera-sheet')
const cameraView = byId<HTMLVideoElement>('camera-view')
const cameraHint = byId<HTMLElement>('camera-hint')
const cameraLive = byId<HTMLElement>('camera-live')
const cameraShutter = byId<HTMLButtonElement>('camera-shutter')
const cameraCloseBtn = byId<HTMLButtonElement>('camera-close')
const cameraFallbackBtn = byId<HTMLElement>('camera-fallback')
const cameraPickBtn = byId<HTMLElement>('camera-pick')
const cameraSheetError = byId<HTMLElement>('camera-sheet-error')

const demoButtons = [...document.querySelectorAll<HTMLButtonElement>('.demo-btn')]

/* ─────────────────────────────────────────────────────────────
   Stored settings
   ───────────────────────────────────────────────────────────── */

function blankSettings(): StoredSettings {
  return { version: 2, holdSeconds: DEFAULT_HOLD_SECONDS, lastCall: null, readerLevel: 0 }
}

function loadSettings(): StoredSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return blankSettings()
    const parsed = JSON.parse(raw) as Partial<StoredSettings> | null
    if (!parsed || parsed.version !== 2) return blankSettings()

    const holdSeconds =
      typeof parsed.holdSeconds === 'number' && (HOLD_OPTIONS as number[]).includes(parsed.holdSeconds)
        ? parsed.holdSeconds
        : DEFAULT_HOLD_SECONDS

    let lastCall: LastCall | null = null
    const candidate = parsed.lastCall as Partial<LastCall> | null | undefined
    if (
      candidate &&
      isVerdict(candidate.decision) &&
      typeof candidate.confidence === 'number' &&
      Number.isFinite(candidate.confidence) &&
      typeof candidate.createdAt === 'string' &&
      !Number.isNaN(Date.parse(candidate.createdAt))
    ) {
      lastCall = {
        decision: candidate.decision,
        confidence: Math.round(candidate.confidence),
        createdAt: candidate.createdAt,
      }
    }

    const readerLevel = clampStrictness(typeof parsed.readerLevel === 'number' ? parsed.readerLevel : 0)
    return { version: 2, holdSeconds, lastCall, readerLevel }
  } catch {
    return blankSettings()
  }
}

const settings = loadSettings()
let holdSeconds = settings.holdSeconds
let lastCall: LastCall | null = settings.lastCall
let readerLevel = settings.readerLevel

function saveSettings(): void {
  try {
    const payload: StoredSettings = { version: 2, holdSeconds, lastCall, readerLevel }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // Private mode or full storage: the app still works in memory.
  }
}

/* ─────────────────────────────────────────────────────────────
   App state
   ───────────────────────────────────────────────────────────── */

let currentView: ViewName = 'scan'
let current: ResultState | null = null
let holdState: HoldState | null = null
/** The image of the last photo, upload or demo scan, kept so the reader can re-read it after a correction. */
let lastReadBlob: Blob | null = null

let liveStream: MediaStream | null = null
let handoffStream: MediaStream | null = null
let liveStarting = false
let monitorTimer: number | undefined
let countdownTimer: number | undefined
let tickBusy = false
let firstTickTimer: number | undefined
let scanToken = 0
let toastTimer: number | undefined
let installPrompt: InstallPromptEvent | null = null
let lastBannerHtml = ''
let lastBannerShown = false
let lastAnnounceTimer: number | undefined
let sheetStream: MediaStream | null = null
let sheetTimer: number | undefined
let sheetBusy = false

/* ─────────────────────────────────────────────────────────────
   View, errors, toast, announcements
   ───────────────────────────────────────────────────────────── */

function setView(view: ViewName): void {
  currentView = view
  document.body.dataset.view = view
  scanView.hidden = view !== 'scan'
  resultsView.hidden = view !== 'results'
  const root = document.documentElement
  const previousBehavior = root.style.scrollBehavior
  root.style.scrollBehavior = 'auto'
  window.scrollTo(0, 0)
  root.style.scrollBehavior = previousBehavior
}

function hideScanError(): void {
  scanError.hidden = true
  scanErrorMessage.textContent = ''
}

function showScanError(message: string): void {
  hideScanError()
  scanErrorMessage.textContent = message
  scanError.hidden = false
  scanError.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

function friendlyReadError(error: unknown): string {
  if (error instanceof ChartReadError) return error.message
  const message = error instanceof Error ? error.message : ''
  if (/image|opened|readable|size/i.test(message)) return message
  return 'The chart could not be read. Use a sharp JPG, PNG or WEBP image and try again.'
}

function toast(message: string): void {
  toastText.textContent = message
  toastEl.hidden = false
  toastEl.style.animation = 'none'
  void toastEl.offsetHeight
  toastEl.style.animation = ''
  if (toastTimer) window.clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true
  }, 4200)
}

function announce(message: string): void {
  guardAnnouncer.textContent = ''
  if (lastAnnounceTimer) window.clearTimeout(lastAnnounceTimer)
  lastAnnounceTimer = window.setTimeout(() => {
    guardAnnouncer.textContent = message
  }, 40)
}

function setCaptureBusy(busy: boolean): void {
  captureCard.classList.toggle('is-reading', busy)
  captureCard.setAttribute('aria-busy', busy ? 'true' : 'false')
  if (busy) {
    captureStatus.textContent = 'Reading candles…'
    captureSub.textContent = 'Finding red and green bars on this device'
  } else {
    captureStatus.textContent = 'Drop a chart here'
    captureSub.textContent = 'tap to pick a screenshot · or paste with Ctrl+V'
  }
}

/* ─────────────────────────────────────────────────────────────
   Hold choice
   ───────────────────────────────────────────────────────────── */

function populateHoldSelects(): void {
  const options = HOLD_OPTIONS.map((seconds) => `<option value="${seconds}">${escapeHtml(formatHoldOption(seconds))}</option>`).join('')
  holdSelect.innerHTML = options
  guardHoldSelect.innerHTML = options
  holdSelect.value = String(holdSeconds)
  guardHoldSelect.value = String(holdSeconds)
}

function chooseHoldSeconds(value: number): void {
  if (!(HOLD_OPTIONS as number[]).includes(value)) return
  holdSeconds = value
  holdSelect.value = String(value)
  guardHoldSelect.value = String(value)
  saveSettings()
  if (holdState) {
    holdState = setHoldSeconds(holdState, value, Date.now())
    if (current && currentView === 'results') renderVerdict(current.evaluation)
    updateGuardUI()
  }
}

/* ─────────────────────────────────────────────────────────────
   On-device learning: the user's corrections tune the reader filter
   ───────────────────────────────────────────────────────────── */

function updateLearnNote(): void {
  if (readerLevel > 0) learnNote.textContent = `Learned on this device: stricter text filter (step ${readerLevel} of 3).`
  else if (readerLevel < 0) learnNote.textContent = `Learned on this device: keeps smaller candles (step ${-readerLevel} of 3).`
  else learnNote.textContent = 'Default filter. If a read is wrong, tell the reader. It learns on this device.'
  learnResetBtn.hidden = readerLevel === 0
}

async function teachReader(nextLevel: number, message: string): Promise<void> {
  const next = clampStrictness(nextLevel)
  if (next === readerLevel) {
    toast(next > 0 ? 'The text filter is already at its strictest.' : next < 0 ? 'The filter is already at its loosest.' : 'The filter is already at the default.')
    return
  }
  readerLevel = next
  saveSettings()
  updateLearnNote()
  toast(message)
  const blob = lastReadBlob
  const source = current?.source
  if (blob && source) {
    const view = currentView
    const token = ++scanToken
    try {
      const scan = await readChartFromBlob(blob, readerLevel)
      if (token !== scanToken) return
      showResults(scan, source, `${message} This chart was read again with the new filter.`)
      setView(view)
    } catch (error) {
      if (token !== scanToken) return
      toast(friendlyReadError(error))
    }
    return
  }
  // A live camera frame cannot be replayed. The next live check uses the new filter right away.
  if (holdState?.live) void runMonitorTick()
}

/* ─────────────────────────────────────────────────────────────
   Scan pipeline
   ───────────────────────────────────────────────────────────── */

function showResults(scan: ChartScan, source: ScanSource, instantNote?: string): void {
  stopLiveWatch()
  const evaluation = evaluateChart(scan, lastCall)
  const now = new Date()
  lastCall = { decision: evaluation.decision, confidence: evaluation.confidence, createdAt: now.toISOString() }
  saveSettings()

  const result: ResultState = { evaluation, scan, source }
  current = result
  holdState = createHoldState(evaluation.decision, evaluation.confidence, holdSeconds, Date.now())

  resultsMeta.textContent = `${source.label.toUpperCase()} · ${scan.usedBars} BARS · ${formatWhen(now.toISOString())}`
  renderNote()
  if (instantNote) {
    resultsNote.textContent = instantNote
    resultsNote.hidden = false
  }
  renderResultPanels()
  renderLiveRead(scan, evaluation)
  setView('results')
  scrollChartToLatest()
  updateGuardUI()

  if (source.kind === 'camera') {
    // A camera scan is the start of a live session. Keep the open camera if one is handed over.
    window.setTimeout(() => {
      if (current === result && currentView === 'results' && holdState && !holdState.live && !liveStarting) {
        void startLiveWatch()
      } else {
        discardHandoffStream()
      }
    }, 420)
  } else {
    discardHandoffStream()
  }
}

function discardHandoffStream(): void {
  if (!handoffStream) return
  for (const track of handoffStream.getTracks()) track.stop()
  handoffStream = null
}

async function runChartBlob(blob: Blob, source: ScanSource): Promise<void> {
  const token = ++scanToken
  hideScanError()
  setCaptureBusy(true)
  try {
    // Let the busy state paint, then read on the next frame. No fixed wait.
    await nextPaint()
    lastReadBlob = blob
    const scan = await readChartFromBlob(blob, readerLevel)
    if (token !== scanToken) return
    showResults(scan, source)
  } catch (error) {
    if (token !== scanToken) return
    showScanError(friendlyReadError(error))
    setView('scan')
  } finally {
    if (token === scanToken) setCaptureBusy(false)
  }
}

async function handleFile(file: File, kind: 'camera' | 'upload'): Promise<void> {
  // Phones and camera apps often send an empty type or a generic name. Let the decoder try
  // any file that looks like an image instead of turning the photo away.
  const looksLikeImage = file.type.startsWith('image/') || file.type === '' || IMAGE_NAME.test(file.name)
  if (!looksLikeImage) {
    showScanError('That file is not an image. Choose a JPG, PNG or WEBP chart photo or screenshot.')
    setView('scan')
    return
  }
  if (file.size > MAX_FILE_BYTES) {
    showScanError('That photo is larger than 25 MB. Use a smaller image or take a new photo.')
    setView('scan')
    return
  }
  const source: ScanSource = { kind, label: kind === 'camera' ? 'Camera photo' : 'Uploaded image' }
  await runChartBlob(file, source)
}

async function runDemo(key: DemoKey): Promise<void> {
  const token = ++scanToken
  const source: ScanSource = { kind: 'demo', label: `Demo chart · ${key.toUpperCase()}` }
  hideScanError()
  setCaptureBusy(true)
  try {
    const response = await fetch(DEMO_IMAGE_URLS[key])
    if (!response.ok) throw new Error('Demo image could not be loaded.')
    const blob = await response.blob()
    if (!blob.type.startsWith('image/')) throw new Error('Demo image could not be loaded.')
    await nextPaint()
    lastReadBlob = blob
    const scan = await readChartFromBlob(blob, readerLevel)
    if (token !== scanToken) return
    showResults(scan, source)
  } catch {
    if (token !== scanToken) return
    // The demo must still work if an image is blocked or cannot be decoded here.
    const scan = buildChartScan(DEMO_CHARTS[key].bars)
    showResults(scan, source, `Demo image could not be read here. Showing the built-in ${key.toUpperCase()} demo chart instead.`)
  } finally {
    if (token === scanToken) setCaptureBusy(false)
  }
}

function goScan(): void {
  scanToken += 1
  closeCameraSheet()
  discardHandoffStream()
  stopLiveWatch()
  current = null
  holdState = null
  lastReadBlob = null
  guardLiveRead.hidden = true
  hideScanError()
  setCaptureBusy(false)
  setView('scan')
}

/* ─────────────────────────────────────────────────────────────
   Results rendering
   ───────────────────────────────────────────────────────────── */

function renderNote(): void {
  if (!current) return
  const previous = current.evaluation.previous
  if (current.evaluation.changed && previous) {
    resultsNote.textContent = `Call changed since your last scan: ${previous.decision} → ${current.evaluation.decision}.`
    resultsNote.hidden = false
  } else {
    resultsNote.hidden = true
    resultsNote.textContent = ''
  }
}

function renderResultPanels(): void {
  if (!current) return
  renderVerdict(current.evaluation)
  renderChart(current.scan)
  renderBots(current.evaluation.votes)
  renderFlags(current.evaluation.flags)
}

/** Live numbers read from the latest frame: bars, colors, RSI, score and the last closes. */
function renderLiveRead(scan: ChartScan, evaluation: ChartEvaluation): void {
  guardLiveRead.hidden = false
  const cells: Array<[string, string, string?]> = [
    ['Bars', String(scan.usedBars)],
    ['Green', String(scan.greenBars), 'up'],
    ['Red', String(scan.redBars), 'down'],
    ['Last close', `${Math.round(scan.rangePosition)}%`],
    ['RSI (14)', evaluation.rsi == null ? '—' : String(evaluation.rsi)],
    ['Panel score', signedScore(evaluation.score)],
    ['Agreement', `${evaluation.agreement}%`],
    ['Bot call', evaluation.decision, evaluation.decision === 'BUY' ? 'up' : evaluation.decision === 'SELL' ? 'down' : undefined],
  ]
  guardLiveGrid.innerHTML = cells
    .map(([label, value, tone]) => `<div class="guard-live-cell"><dt>${label}</dt><dd${tone ? ` data-tone="${tone}"` : ''}>${value}</dd></div>`)
    .join('')

  const recent = scan.candles.slice(-6)
  guardLiveBars.innerHTML = recent
    .map(
      (candle) =>
        `<span class="live-bar ${candle.color}${candle === recent[recent.length - 1] ? ' latest' : ''}"><em>#${candle.index + 1}</em><b>${Math.round(candle.close)}</b></span>`,
    )
    .join('')
}

function liveReadLine(scan: ChartScan, evaluation: ChartEvaluation): string {
  const rsi = evaluation.rsi == null ? '—' : String(evaluation.rsi)
  return `${scan.usedBars} bars · ${scan.greenBars} green · ${scan.redBars} red · last close ${Math.round(scan.rangePosition)}% · RSI ${rsi} · score ${signedScore(evaluation.score)} · ${evaluation.decision}`
}

function renderVerdict(evaluation: ChartEvaluation): void {
  const decisionClass = evaluation.decision.toLowerCase()
  const confidence = Math.max(0, Math.min(100, Math.round(evaluation.confidence)))
  const previous = evaluation.previous
  const changed =
    evaluation.changed && previous
      ? `<div class="verdict-change">Previous call: ${previous.decision} → ${evaluation.decision}</div>`
      : ''
  const currentHold = holdState?.holdSeconds ?? holdSeconds

  verdictCard.innerHTML = `
    <div class="verdict-inner verdict-${decisionClass}">
      <div class="verdict-head">
        <p class="eyebrow">BOT PANEL CALL</p>
        <span class="verdict-lock">LOCKED · ${currentHold}s</span>
      </div>
      <div class="verdict-main">
        <div class="verdict-word">${evaluation.decision}</div>
        <div class="verdict-side">
          <div class="verdict-conf">
            <span>${evaluation.decision === 'WAIT' ? 'Confidence in waiting' : 'Confidence'}</span>
            <strong>${confidence}%</strong>
          </div>
          <div class="conf-bar" role="img" aria-label="${confidence}% confidence"><i style="width:${confidence}%"></i></div>
        </div>
      </div>
      <h2 class="verdict-headline">${escapeHtml(evaluation.headline)}</h2>
      <p class="verdict-reason">${escapeHtml(evaluation.reason)}</p>
      <div class="verdict-stats">
        <div><span>Panel score</span><strong>${signedScore(evaluation.score)}</strong></div>
        <div><span>Agreement</span><strong>${evaluation.agreement}%</strong></div>
        <div><span>RSI (14)</span><strong>${evaluation.rsi ?? '—'}</strong></div>
        <div><span>Bars used</span><strong>${evaluation.scan.usedBars}</strong></div>
      </div>
      ${changed}
    </div>`
}

function renderChart(scan: ChartScan): void {
  const W = 800
  const H = 336
  const left = 46
  const right = 696
  const top = 22
  const bottom = 288
  const plotWidth = right - left
  const plotHeight = bottom - top
  const count = scan.candles.length
  const slot = plotWidth / Math.max(1, count)
  const bodyWidth = Math.min(18, Math.max(4, slot * 0.58))

  const y = (value: number) => top + (1 - Math.min(100, Math.max(0, value)) / 100) * plotHeight

  const grid = [0, 25, 50, 75, 100]
    .map((value) => {
      const lineY = y(value)
      return `
        <line x1="${left}" x2="${right}" y1="${lineY.toFixed(1)}" y2="${lineY.toFixed(1)}" stroke="#18332a" stroke-width="1" stroke-dasharray="${value === 0 ? '0' : '4 7'}"/>
        <text x="${left - 9}" y="${(lineY + 3.5).toFixed(1)}" text-anchor="end">${value}</text>`
    })
    .join('')

  const candles = scan.candles
    .map((candle, index) => {
      const x = left + (index + 0.5) * slot
      const openY = y(candle.open)
      const closeY = y(candle.close)
      const highY = y(candle.high)
      const lowY = y(candle.low)
      const bodyTop = Math.min(openY, closeY)
      const bodyHeight = Math.max(1.6, Math.abs(closeY - openY))
      const color = candle.color === 'green' ? '#24d69c' : '#ff5d5d'
      const last = index === count - 1
      return `
        <line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${highY.toFixed(1)}" y2="${lowY.toFixed(1)}" stroke="${color}" stroke-width="${last ? 2.4 : 1.8}" stroke-linecap="round"${last ? ' opacity="0.98"' : ''}/>
        <rect x="${(x - bodyWidth / 2).toFixed(1)}" y="${bodyTop.toFixed(1)}" width="${bodyWidth.toFixed(1)}" height="${bodyHeight.toFixed(1)}" rx="${Math.min(2.5, bodyWidth / 4).toFixed(1)}" fill="${color}"/>`
    })
    .join('')

  const lastCandle = scan.candles[count - 1]
  const lastCloseY = y(lastCandle.close)
  const lastCloseX = left + (count - 0.5) * slot
  const lastLabelY = Math.min(bottom - 6, Math.max(top + 10, lastCloseY + 4))
  const closeLine = `
    <line x1="${lastCloseX.toFixed(1)}" x2="${right}" y1="${lastCloseY.toFixed(1)}" y2="${lastCloseY.toFixed(1)}" stroke="#c7f86b" stroke-width="1.1" stroke-dasharray="3 5" opacity="0.7"/>
    <line x1="${right}" x2="${right + 8}" y1="${lastCloseY.toFixed(1)}" y2="${lastCloseY.toFixed(1)}" stroke="#c7f86b" stroke-width="1.1" opacity="0.7"/>
    <text x="${right + 12}" y="${lastLabelY.toFixed(1)}" text-anchor="start" class="chart-last-label">Last ${Math.round(lastCandle.close)}</text>`

  const xLabels = `
    <text x="${left}" y="${H - 16}" text-anchor="start">Oldest</text>
    <text x="${(left + right) / 2}" y="${H - 16}" text-anchor="middle">${scan.usedBars} bars · scale 0–100 of scanned range</text>
    <text x="${right}" y="${H - 16}" text-anchor="end">Latest</text>`

  const ariaLabel = `Reconstructed candlestick chart with ${scan.greenBars} green and ${scan.redBars} red bars. The last close sits at ${Math.round(scan.rangePosition)} percent of the scanned range.`
  const meta = `${scan.usedBars} BARS · ${scan.greenBars} GREEN · ${scan.redBars} RED${scan.wasTruncated ? ` · ${scan.totalDetected} FOUND` : ''}`
  const note = scan.wasTruncated
    ? `Used the latest ${scan.usedBars} of ${scan.totalDetected} candles found.`
    : `Last close at ${Math.round(scan.rangePosition)}% of the scanned range.`

  chartWrap.innerHTML = `
    <div class="panel-head">
      <div>
        <p class="eyebrow">RECONSTRUCTED CHART</p>
        <h2>Latest candles<span class="title-dot">.</span></h2>
      </div>
      <p class="chart-meta">${meta}</p>
    </div>
    <div class="chart-stage">
      <svg class="candle-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(ariaLabel)}">
        ${grid}
        ${candles}
        ${closeLine}
        ${xLabels}
      </svg>
    </div>
    <div class="chart-legend">
      <span><i class="lg-green"></i>Green ${scan.greenBars}</span>
      <span><i class="lg-red"></i>Red ${scan.redBars}</span>
      <span><i class="lg-last"></i>Last close</span>
      <span class="chart-note">${escapeHtml(note)}</span>
    </div>`

}

/** On a phone the chart scrolls sideways. Start at the newest bars on the right. */
function scrollChartToLatest(): void {
  window.requestAnimationFrame(() => {
    const stage = chartWrap.querySelector<HTMLElement>('.chart-stage')
    if (stage) stage.scrollLeft = stage.scrollWidth
  })
}

function renderBots(votes: BotVote[]): void {
  botsGrid.innerHTML = votes
    .map((vote) => {
      const side = vote.active ? vote.side : 'neutral'
      const sideLabel = vote.active ? (vote.side === 'buy' ? 'Buy' : vote.side === 'sell' ? 'Sell' : 'Neutral') : 'Off'
      const rounded = Math.round(vote.score)
      const half = Math.min(50, Math.abs(rounded) / 2)
      const fillStyle = rounded > 0 ? `left:50%;width:${half}%` : rounded < 0 ? `left:${50 - half}%;width:${half}%` : 'left:50%;width:0%'
      const scoreText = vote.active ? `${rounded > 0 ? '+' : ''}${rounded}` : '—'
      const shortRole = vote.role.replace('Risk / location', 'Risk / location')
      return `
        <article class="bot-card ${vote.active ? side : 'off'}">
          <div class="bot-head">
            <span class="bot-role">${escapeHtml(shortRole.toUpperCase())} · ${Math.round(vote.weight * 100)}%</span>
            <span class="bot-side">${sideLabel}</span>
          </div>
          <h3>${escapeHtml(vote.title)}</h3>
          <div class="bot-meter" aria-hidden="true"><i class="bot-center"></i><i class="bot-fill" style="${fillStyle}"></i></div>
          <div class="bot-score-row"><span>Signed score</span><strong>${scoreText}</strong></div>
          <p>${escapeHtml(vote.reason)}</p>
        </article>`
    })
    .join('')
}

const FLAG_ICONS: Record<ChartFlag['tone'], string> = {
  caution: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8v5M12 16v.2"/><path d="M10.4 4.4 3 17.2A1.8 1.8 0 0 0 4.6 20h14.8a1.8 1.8 0 0 0 1.6-2.8L13.6 4.4a1.8 1.8 0 0 0-3.2 0Z"/></svg>',
  positive: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 7.8v.2"/></svg>',
}

function renderFlags(flags: ChartFlag[]): void {
  flagsList.innerHTML = flags
    .map((flag) => `<li class="flag ${flag.tone}"><span class="flag-icon">${FLAG_ICONS[flag.tone]}</span><p>${escapeHtml(flag.text)}</p></li>`)
    .join('')
}

/* ─────────────────────────────────────────────────────────────
   Call Guard UI
   ───────────────────────────────────────────────────────────── */

function updateGuardUI(): void {
  if (!holdState) return
  const state = holdState
  const now = Date.now()
  const remaining = remainingMs(state, now)
  const total = state.holdSeconds * 1000
  const percent = Math.max(0, Math.min(100, (remaining / total) * 100))
  const live = state.live
  const due = remaining <= 0

  guardCountdown.textContent = formatCountdown(remaining)
  guardProgressFill.style.width = `${percent}%`
  guardProgressEl.setAttribute('aria-valuenow', String(Math.round(percent)))
  guardProgressEl.setAttribute('aria-label', live ? 'Hold time remaining' : 'Hold time remaining, live watch off')
  guardCall.textContent = state.call
  guardCall.dataset.call = state.call
  guardPanel.classList.toggle('is-due', due && live)
  guardPanel.classList.toggle('is-live', live)
  guardCountLabel.textContent = due ? (live ? 'CHECKING NOW' : 'HOLD TIME IS UP') : 'HOLD ENDS IN'

  const chipClass = liveStarting ? 'starting' : live ? 'live' : 'off'
  guardLiveChip.className = `guard-chip ${chipClass}`
  guardLiveLabel.textContent = liveStarting ? 'Starting camera' : live ? 'Watching live' : 'Camera off'
  guardToggleBtn.textContent = liveStarting ? 'Starting…' : live ? 'Stop live watch' : 'Start live watch'
  guardToggleBtn.disabled = liveStarting
  const tagText = live ? 'LIVE READ · EACH FRAME' : 'LAST READ · LIVE WATCH OFF'
  if (guardLiveTag.dataset.mode !== tagText) {
    guardLiveTag.dataset.mode = tagText
    guardLiveTag.classList.toggle('is-live', live)
    guardLiveTag.innerHTML = `<i></i>${tagText}`
  }
  guardVideo.hidden = !live
  guardPlaceholder.hidden = live
  guardHoldSelect.value = String(state.holdSeconds)

  let status: string
  if (liveStarting) {
    status = 'Waiting for camera permission…'
  } else if (live) {
    if (due) status = 'Time is up. Hold the chart in frame so the guard can check the background call.'
    else if (state.background) status = `Background call is ${state.background.call}. The locked call stays ${state.call} until 0:00.`
    else status = 'Live watch is on. Comparing each frame with the locked call.'
  } else if (due) {
    status = 'Hold time is up. Start the live watch to check the background call.'
  } else {
    status = 'Live camera is off. The call stays locked until 0:00; start the live watch to compare the background call.'
  }
  guardStatus.textContent = status

  const background = state.background
  if (live && background && background.call !== state.call) {
    const html = `Background call: <strong>${background.call} · ${Math.round(background.confidence)}%</strong> — the locked call stays <strong>${state.call}</strong> for ${formatCountdown(remaining)}. It switches at 0:00 only if this background call is still different.`
    if (html !== lastBannerHtml || !lastBannerShown) {
      guardBanner.innerHTML = html
      lastBannerHtml = html
      lastBannerShown = true
    }
    guardBanner.hidden = false
  } else {
    if (lastBannerShown) {
      guardBanner.hidden = true
      guardBanner.textContent = ''
      lastBannerHtml = ''
      lastBannerShown = false
    }
  }
}

function clearGuardTimers(): void {
  if (monitorTimer !== undefined) {
    window.clearInterval(monitorTimer)
    monitorTimer = undefined
  }
  if (countdownTimer !== undefined) {
    window.clearInterval(countdownTimer)
    countdownTimer = undefined
  }
  if (firstTickTimer !== undefined) {
    window.clearTimeout(firstTickTimer)
    firstTickTimer = undefined
  }
}

function stopStreamTracks(): void {
  if (liveStream) {
    for (const track of liveStream.getTracks()) track.stop()
    liveStream = null
  }
  if (guardVideo.srcObject) guardVideo.srcObject = null
}

function stopLiveWatch(): void {
  clearGuardTimers()
  stopStreamTracks()
  liveStarting = false
  tickBusy = false
  if (holdState) holdState = stopLive(holdState)
  lastBannerHtml = ''
  lastBannerShown = false
  guardBanner.hidden = true
  guardBanner.textContent = ''
  updateGuardUI()
}

function cameraSupportProblem(): string {
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    return 'The camera needs a secure HTTPS page. Open the app on HTTPS, or use your phone camera to take a photo.'
  }
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return 'This browser does not give the page a live camera. Use your phone camera to take a photo.'
  }
  return ''
}

function cameraErrorMessage(error: unknown): string {
  const problem = cameraSupportProblem()
  if (problem) return problem
  const name = error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Camera access is blocked for this site. Open the site settings (the lock or camera icon in the address bar), set Camera to Allow, then tap again.'
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return 'No usable camera was found on this device. Use your phone camera to take a photo instead.'
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return 'The camera is busy in another app. Close that app, then tap again.'
  }
  return 'The camera could not start. Check camera permission for this site and tap again.'
}

async function readCameraPermission(): Promise<'granted' | 'prompt' | 'denied' | 'unknown'> {
  try {
    if (typeof navigator === 'undefined' || !navigator.permissions?.query) return 'unknown'
    const status = await navigator.permissions.query({ name: 'camera' as PermissionName })
    return status.state
  } catch {
    return 'unknown'
  }
}

/**
 * Ask for the camera once, with a clear message when permission is blocked.
 * Falls back to looser video settings when the phone rejects the preferred size.
 */
async function requestCameraStream(): Promise<MediaStream> {
  if (cameraSupportProblem()) {
    const error = new Error('unsupported')
    error.name = 'NotSupportedError'
    throw error
  }
  if ((await readCameraPermission()) === 'denied') {
    const error = new Error('blocked')
    error.name = 'NotAllowedError'
    throw error
  }
  const attempts: MediaStreamConstraints[] = [
    { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } },
    { audio: false, video: { facingMode: { ideal: 'environment' } } },
    { audio: false, video: true },
  ]
  let lastError: unknown = new Error('The camera could not start.')
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints)
    } catch (error) {
      lastError = error
      const name = error instanceof Error ? error.name : ''
      // Retry only when the settings were rejected. A blocked or missing camera fails at once.
      if (name === 'OverconstrainedError' || name === 'TypeError' || name === 'NotReadableError' || name === 'AbortError') continue
      throw error
    }
  }
  throw lastError
}

function startGuardTimers(): void {
  clearGuardTimers()
  monitorTimer = window.setInterval(() => {
    void runMonitorTick()
  }, MONITOR_INTERVAL_MS)
  countdownTimer = window.setInterval(() => updateGuardUI(), 250)
  firstTickTimer = window.setTimeout(() => {
    void runMonitorTick()
  }, FIRST_TICK_DELAY_MS)
}

async function startLiveWatch(): Promise<void> {
  if (!holdState || liveStarting || holdState.live) return
  const resultAtStart = current
  guardError.hidden = true
  guardError.textContent = ''
  liveStarting = true
  updateGuardUI()

  try {
    let stream: MediaStream
    if (handoffStream) {
      // The scanner sheet is already open. Reuse its camera so the guard starts with no wait.
      stream = handoffStream
      handoffStream = null
    } else {
      stream = await requestCameraStream()
    }

    // The user may have left the results screen while the permission prompt was open.
    if (currentView !== 'results' || !holdState || current !== resultAtStart) {
      for (const track of stream.getTracks()) track.stop()
      liveStarting = false
      updateGuardUI()
      return
    }

    liveStream = stream
    guardVideo.srcObject = stream
    // Do not wait for play(): some phones resolve it only after the first frame arrives.
    void guardVideo.play().catch(() => {
      // The frames may still arrive; the tick skips until readyState is high enough.
    })

    if (!holdState) {
      stopStreamTracks()
      liveStarting = false
      return
    }
    holdState = startLive(holdState)
    liveStarting = false
    startGuardTimers()
    updateGuardUI()
    announce(`Live watch started. Call ${holdState.call} stays locked for ${holdState.holdSeconds} seconds.`)
  } catch (error) {
    liveStarting = false
    stopStreamTracks()
    guardError.textContent = cameraErrorMessage(error)
    guardError.hidden = false
    updateGuardUI()
  }
}

function handleGuardEvent(
  event: HoldEvent,
  evaluation: ChartEvaluation,
  scan: ChartScan,
  previousCall: Verdict,
  now: number,
): void {
  if (!holdState || !current) return

  if (event.type === 'background-different' && event.isNew) {
    const left = formatCountdown(remainingMs(holdState, now))
    announce(`Background call is ${event.call}. The locked call stays ${previousCall} for ${left}.`)
    toast(`Background call: ${event.call}. ${previousCall} stays locked for ${left}.`)
    vibrate([120, 60, 120])
    return
  }

  if (event.type === 'background-cleared') {
    // The warning clears quietly. Nothing changed, so no alert is raised.
    return
  }

  if (event.type === 'switched') {
    const source = current.source
    current = { evaluation, scan, source }
    lastCall = { decision: evaluation.decision, confidence: evaluation.confidence, createdAt: new Date(now).toISOString() }
    saveSettings()

    resultsMeta.textContent = `${source.label.toUpperCase()} · ${scan.usedBars} BARS · ${formatWhen(new Date(now).toISOString())}`
    resultsNote.textContent = `Call switched from ${event.from} to ${event.to}. New ${event.holdSeconds}-second hold started.`
    resultsNote.hidden = false
    renderResultPanels()
    renderLiveRead(scan, evaluation)
    scrollChartToLatest()

    announce(`Call changed from ${event.from} to ${event.to}. New ${event.holdSeconds} second hold started.`)
    toast(`Call changed: ${event.from} → ${event.to}. New ${event.holdSeconds}s hold started.`)
    vibrate([180, 80, 180, 80, 260])
  }
}

async function runMonitorTick(): Promise<void> {
  if (tickBusy || !holdState || !holdState.live || !liveStream || !current || currentView !== 'results') return
  if (guardVideo.readyState < 2 || guardVideo.videoWidth === 0) return

  tickBusy = true
  try {
    let scan: ChartScan
    try {
      scan = readChartFromVideo(guardVideo, readerLevel)
    } catch (error) {
      // A frame without a readable chart is skipped. It never changes or clears the call.
      if (error instanceof ChartReadError) return
      throw error
    }

    if (!holdState || !holdState.live || currentView !== 'results' || !current) return
    const now = Date.now()
    const previousCall = holdState.call
    const evaluation = evaluateChart(scan, lastCall)
    renderLiveRead(scan, evaluation)
    const reading = { decision: evaluation.decision, confidence: evaluation.confidence }
    const result = recordReading(holdState, reading, now)
    holdState = result.state
    handleGuardEvent(result.event, evaluation, scan, previousCall, now)
    updateGuardUI()
  } catch (error) {
    console.warn('Live guard frame could not be read.', error)
  } finally {
    tickBusy = false
  }
}

/* ─────────────────────────────────────────────────────────────
   Camera scanner sheet
   ───────────────────────────────────────────────────────────── */

function stopSheetCapture(stopTracks: boolean): void {
  if (sheetTimer !== undefined) {
    window.clearInterval(sheetTimer)
    sheetTimer = undefined
  }
  sheetBusy = false
  cameraSheet.classList.remove('is-ready')
  cameraLive.hidden = true
  cameraLive.textContent = ''
  if (cameraView.srcObject) cameraView.srcObject = null
  if (stopTracks && sheetStream) {
    for (const track of sheetStream.getTracks()) track.stop()
  }
  sheetStream = null
}

function closeCameraSheet(stopTracks = true): void {
  stopSheetCapture(stopTracks)
  cameraSheet.hidden = true
  cameraShutter.disabled = true
  cameraSheetError.hidden = true
}

function setSheetHint(text: string): void {
  cameraHint.textContent = text
}

function showSheetError(error: unknown): void {
  cameraSheetError.textContent = cameraErrorMessage(error)
  cameraSheetError.hidden = false
  cameraSheet.classList.remove('is-ready')
  setSheetHint('The live camera did not start. Allow camera access, then tap Try camera again. Or use your phone camera.')
  cameraShutter.textContent = 'Try camera again'
  cameraShutter.disabled = false
  cameraFallbackBtn.classList.remove('btn-secondary')
  cameraFallbackBtn.classList.add('btn-primary')
}

async function openCameraSheet(): Promise<void> {
  hideScanError()
  closeCameraSheet()
  cameraSheet.hidden = false
  cameraShutter.disabled = true
  cameraShutter.textContent = 'Read this frame'
  cameraSheetError.hidden = true
  cameraFallbackBtn.classList.remove('btn-primary')
  cameraFallbackBtn.classList.add('btn-secondary')
  setSheetHint('Starting the camera…')

  try {
    const permission = await readCameraPermission()
    if (cameraSheet.hidden) return
    if (permission === 'prompt') setSheetHint('Allow camera access when your browser asks, then point at the chart.')

    const stream = await requestCameraStream()

    if (cameraSheet.hidden) {
      for (const track of stream.getTracks()) track.stop()
      return
    }

    sheetStream = stream
    cameraView.srcObject = stream
    // Do not wait for play(): some phones resolve it only after the first frame arrives.
    void cameraView.play().catch(() => {
      // Frames may still arrive. The scan loop skips until the video has a size.
    })

    cameraShutter.disabled = false
    cameraShutter.textContent = 'Read this frame'
    setSheetHint('Fill the box with the red and green candles. The app reads frames as you point.')
    sheetTimer = window.setInterval(scanSheetFrame, CAMERA_SHEET_INTERVAL_MS)
    window.setTimeout(scanSheetFrame, 150)
  } catch (error) {
    if (cameraSheet.hidden) return
    showSheetError(error)
  }
}

function scanSheetFrame(): void {
  if (cameraSheet.hidden || sheetBusy || cameraView.readyState < 2 || !cameraView.videoWidth) return
  sheetBusy = true
  try {
    const scan = readChartFromVideo(cameraView, readerLevel)
    cameraSheet.classList.add('is-ready')
    setSheetHint(`Chart found: ${scan.usedBars} bars. Tap Read this frame.`)
    cameraLive.textContent = liveReadLine(scan, evaluateChart(scan, lastCall))
    cameraLive.hidden = false
  } catch (error) {
    cameraSheet.classList.remove('is-ready')
    cameraLive.hidden = true
    cameraLive.textContent = ''
    if (error instanceof ChartReadError && error.code === 'too-few' && error.found > 0) {
      setSheetHint(`Found only ${error.found} candle${error.found === 1 ? '' : 's'}. Move closer and keep the whole chart inside the box.`)
    } else {
      setSheetHint('No candles in this frame yet. Point at the red and green bars and move closer.')
    }
  } finally {
    sheetBusy = false
  }
}

function useSheetFrame(): void {
  if (!sheetStream) return
  let scan: ChartScan
  try {
    // Read the frame at the moment of the tap, so a moving chart is read fresh.
    scan = readChartFromVideo(cameraView, readerLevel)
  } catch (error) {
    if (error instanceof ChartReadError && error.code === 'too-few' && error.found > 0) {
      setSheetHint(`Found only ${error.found} candle${error.found === 1 ? '' : 's'}. Move closer and keep the whole chart inside the box.`)
    } else {
      setSheetHint('No candles in this frame yet. Hold steady over the red and green bars, then tap again.')
    }
    cameraSheet.classList.remove('is-ready')
    return
  }

  const stream = sheetStream
  stopSheetCapture(false)
  sheetStream = null
  cameraSheet.hidden = true
  cameraShutter.disabled = true
  cameraSheetError.hidden = true
  handoffStream = stream
  showResults(scan, { kind: 'camera', label: 'Camera scan' })
}

/** Labels open their file input natively. Close the camera sheet after the picker opens. */
function closeSheetAfterPick(label: HTMLElement, input: HTMLInputElement): void {
  label.addEventListener('click', () => {
    window.setTimeout(() => closeCameraSheet(), 0)
  })
  label.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    closeCameraSheet()
    input.click()
  })
}

/** Take an image from the clipboard or from a file dropped anywhere on the page. */
function acceptImageFile(file: File | null | undefined): void {
  if (!file) return
  if (currentView !== 'scan') goScan()
  else closeCameraSheet()
  void handleFile(file, 'upload')
}

/* ─────────────────────────────────────────────────────────────
   Event wiring
   ───────────────────────────────────────────────────────────── */

takePhotoBtn.addEventListener('click', () => {
  void openCameraSheet()
})
cameraShutter.addEventListener('click', () => {
  if (sheetStream) useSheetFrame()
  else void openCameraSheet()
})
cameraCloseBtn.addEventListener('click', () => closeCameraSheet())
closeSheetAfterPick(cameraFallbackBtn, cameraInput)
closeSheetAfterPick(cameraPickBtn, uploadInput)

// Paste a screenshot with Ctrl+V (or Cmd+V). This works anywhere on the page.
document.addEventListener('paste', (event) => {
  const data = event.clipboardData
  if (!data) return
  let file: File | null = null
  for (const item of data.items ?? []) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      file = item.getAsFile()
      if (file) break
    }
  }
  if (!file) {
    for (const candidate of data.files ?? []) {
      if (candidate.type.startsWith('image/')) {
        file = candidate
        break
      }
    }
  }
  if (!file) return
  event.preventDefault()
  acceptImageFile(file)
})

// Drop a screenshot anywhere on the page, not only on the capture card.
window.addEventListener('dragover', (event) => {
  if (event.dataTransfer?.types?.includes('Files')) event.preventDefault()
})
window.addEventListener('drop', (event) => {
  if (event.target instanceof Node && dropzone.contains(event.target)) return
  const file = event.dataTransfer?.files?.[0]
  if (!file) return
  event.preventDefault()
  acceptImageFile(file)
})
cameraSheet.addEventListener('click', (event) => {
  if (event.target === cameraSheet) closeCameraSheet()
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !cameraSheet.hidden) closeCameraSheet()
})
// The Choose image control is a label tied to the file input. Enter and Space open it too.
uploadPhotoBtn.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return
  event.preventDefault()
  uploadInput.click()
})
brandBtn.addEventListener('click', goScan)
scanAgainBtn.addEventListener('click', goScan)
scanAnotherBottom.addEventListener('click', goScan)
scanErrorClose.addEventListener('click', hideScanError)

// Clear the input before the picker opens, not while the chosen file is still being read.
cameraInput.addEventListener('click', () => {
  cameraInput.value = ''
})
cameraInput.addEventListener('change', () => {
  const file = cameraInput.files?.[0]
  if (file) void handleFile(file, 'camera')
})

uploadInput.addEventListener('click', () => {
  uploadInput.value = ''
})
uploadInput.addEventListener('change', () => {
  const file = uploadInput.files?.[0]
  if (file) void handleFile(file, 'upload')
})

dropzone.addEventListener('click', () => {
  if (!captureCard.classList.contains('is-reading')) uploadInput.click()
})

dropzone.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return
  event.preventDefault()
  if (!captureCard.classList.contains('is-reading')) uploadInput.click()
})

let dragDepth = 0
dropzone.addEventListener('dragenter', (event) => {
  event.preventDefault()
  dragDepth += 1
  captureCard.classList.add('is-drop')
})

dropzone.addEventListener('dragover', (event) => {
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
})

dropzone.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) captureCard.classList.remove('is-drop')
})

dropzone.addEventListener('drop', (event) => {
  event.preventDefault()
  dragDepth = 0
  captureCard.classList.remove('is-drop')
  if (captureCard.classList.contains('is-reading')) return
  const file = event.dataTransfer?.files?.[0]
  if (file) void handleFile(file, 'upload')
})

for (const button of demoButtons) {
  button.addEventListener('click', () => {
    const key = button.dataset.demo
    if (key === 'buy' || key === 'sell' || key === 'wait') void runDemo(key)
  })
}

holdSelect.addEventListener('change', () => chooseHoldSeconds(Number(holdSelect.value)))
guardHoldSelect.addEventListener('change', () => chooseHoldSeconds(Number(guardHoldSelect.value)))

learnTextBtn.addEventListener('click', () => {
  void teachReader(readerLevel + 1, 'Learned: filter text and numbers harder.')
})
learnMoreBtn.addEventListener('click', () => {
  void teachReader(readerLevel - 1, 'Learned: keep smaller candles.')
})
learnResetBtn.addEventListener('click', () => {
  void teachReader(0, 'Reader filter reset to default.')
})

guardToggleBtn.addEventListener('click', () => {
  if (!holdState) return
  if (holdState.live) {
    stopLiveWatch()
    toast('Live watch stopped. The locked call is still held.')
  } else {
    void startLiveWatch()
  }
})

window.addEventListener('pagehide', () => {
  closeCameraSheet()
  discardHandoffStream()
  stopLiveWatch()
})

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && holdState?.live) {
    updateGuardUI()
    void runMonitorTick()
  }
})

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault()
  installPrompt = event as InstallPromptEvent
  installBtn.hidden = false
})

installBtn.addEventListener('click', async () => {
  if (!installPrompt) return
  await installPrompt.prompt()
  installPrompt = null
  installBtn.hidden = true
})

window.addEventListener('appinstalled', () => {
  installPrompt = null
  installBtn.hidden = true
})

/* ─────────────────────────────────────────────────────────────
   Boot
   ───────────────────────────────────────────────────────────── */

populateHoldSelects()
updateLearnNote()
setView('scan')

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Offline support is optional. The app works without it.
    })
  })
}
