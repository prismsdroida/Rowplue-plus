/**
 * Generates the PWA icons and three demo candlestick screenshots.
 * Run with: bun run assets
 */
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Resvg } from '@resvg/resvg-js'
import { DEMO_CHARTS } from '../src/demo-data.ts'

const root = resolve(import.meta.dirname, '..')
const publicDir = resolve(root, 'public')
const fontDir = resolve(root, 'scripts/fonts')

const fontFiles = [
  'SpaceGrotesk.ttf',
  'SpaceGrotesk-SemiBold.ttf',
  'SpaceGrotesk-Bold.ttf',
  'JetBrainsMono.ttf',
  'JetBrainsMono-SemiBold.ttf',
  'JetBrainsMono-Bold.ttf',
].map((name) => resolve(fontDir, name))

const resvgOptions = {
  font: {
    fontFiles,
    loadSystemFonts: false,
    defaultFontFamily: 'Space Grotesk',
  },
}

function renderSvg(svg, filename) {
  const png = new Resvg(svg, resvgOptions).render().asPng()
  writeFileSync(resolve(publicDir, filename), png)
  console.log(`wrote public/${filename}`)
}

/* ── Icons ─────────────────────────────────────────────────── */

const ink = '#0a1607'
const candleMark = `
  <g fill="${ink}" stroke="${ink}" stroke-linecap="round">
    <line x1="21" y1="17" x2="21" y2="47" stroke-width="3.6"/>
    <rect x="15.5" y="24" width="11" height="16" rx="2" stroke="none"/>
    <line x1="32" y1="10" x2="32" y2="44" stroke-width="3.6"/>
    <rect x="26.5" y="16" width="11" height="20" rx="2" stroke="none"/>
    <line x1="43" y1="19" x2="43" y2="51" stroke-width="3.6"/>
    <rect x="37.5" y="25" width="11" height="17" rx="2" stroke="none"/>
  </g>`

const roundedIcon = (size) => `
  <svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">
    <rect width="64" height="64" rx="15" fill="#c7f86b"/>
    ${candleMark}
  </svg>`

const fullBleedIcon = (size) => `
  <svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">
    <rect width="64" height="64" fill="#c7f86b"/>
    <g transform="translate(6.4 6.4) scale(0.8)">${candleMark}</g>
  </svg>`

renderSvg(roundedIcon(192), 'icon-192.png')
renderSvg(roundedIcon(512), 'icon-512.png')
renderSvg(fullBleedIcon(512), 'icon-maskable-512.png')
renderSvg(fullBleedIcon(180), 'apple-touch-icon.png')

/* ── Demo candlestick screenshots ──────────────────────────── */

const COLORS = {
  bg: '#06100d',
  card: '#0b1a15',
  line: '#17342b',
  green: '#24d69c',
  red: '#ff5d5d',
  amber: '#ffc266',
  text: '#f2f7ef',
  soft: '#c5d2c9',
  muted: '#92a69a',
  faint: '#5d7468',
  ink: '#06100d',
  lime: '#c7f86b',
}

const PRICE_BASE = {
  buy: 67240,
  sell: 3480,
  wait: 182.4,
}

function esc(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function formatPrice(value, decimals) {
  return value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

function makeDemoSvg(key) {
  const chart = DEMO_CHARTS[key]
  const W = 1080
  const H = 1350
  const bars = chart.bars

  const high = Math.max(...bars.map((bar) => bar.high))
  const low = Math.min(...bars.map((bar) => bar.low))
  const span = high - low || 1
  const maxVolume = Math.max(...chart.volumes)

  const CARD_X = 32
  const CARD_Y = 236
  const CARD_W = 1016
  const CARD_H = 776
  const PLOT_TOP = 332
  const PLOT_BOTTOM = 806
  const PLOT_HEIGHT = PLOT_BOTTOM - PLOT_TOP
  const PLOT_LEFT = 104
  const SLOT = 35.6
  const FIRST_X = PLOT_LEFT + 16 + SLOT / 2
  const BODY_W = 22
  const WICK_W = 3
  const VOL_BASE = 962
  const VOL_MAX_H = 82

  const valueToY = (value) => PLOT_TOP + (1 - (value - low) / span) * PLOT_HEIGHT
  const priceAt = (value) => PRICE_BASE[key] + (value - 100) * chart.multiplier
  const colorOf = (bar) => (bar.close >= bar.open ? COLORS.green : COLORS.red)

  const accent = chart.tint === 'green' ? COLORS.green : chart.tint === 'red' ? COLORS.red : COLORS.amber
  const tintBg = chart.tint === 'green' ? 'rgba(36,214,156,0.14)' : chart.tint === 'red' ? 'rgba(255,93,93,0.14)' : 'rgba(255,194,102,0.14)'
  const badge =
    chart.tint === 'green'
      ? { text: 'BULLISH SETUP', short: 'BUY' }
      : chart.tint === 'red'
        ? { text: 'BEARISH SETUP', short: 'SELL' }
        : { text: 'SIDEWAYS RANGE', short: 'WAIT' }

  const firstOpen = bars[0].open
  const lastClose = bars[bars.length - 1].close
  const changePct = ((lastClose - firstOpen) / firstOpen) * 100
  const sign = changePct >= 0 ? '+' : ''
  const changeColor = chart.tint === 'green' ? COLORS.green : chart.tint === 'red' ? COLORS.red : COLORS.amber

  const grid = [0, 1, 2, 3, 4]
    .map((step) => {
      const y = PLOT_TOP + (PLOT_HEIGHT * step) / 4
      const value = low + (span * (4 - step)) / 4
      const label = formatPrice(priceAt(value), chart.decimals)
      return `
        <line x1="${PLOT_LEFT}" x2="1004" y1="${y}" y2="${y}" stroke="${COLORS.line}" stroke-width="1.5" stroke-dasharray="${step === 4 ? '0' : '5 7'}"/>
        <text x="64" y="${y + 5}" font-family="JetBrains Mono" font-size="16" font-weight="500" fill="${COLORS.faint}">${label}</text>`
    })
    .join('')

  const volumes = chart.volumes
    .map((volume, index) => {
      const x = FIRST_X + index * SLOT
      const height = Math.max(5, (volume / maxVolume) * VOL_MAX_H)
      const bar = bars[index]
      return `<rect x="${(x - 10).toFixed(1)}" y="${(VOL_BASE - height).toFixed(1)}" width="20" height="${height.toFixed(1)}" rx="2" fill="${colorOf(bar)}" fill-opacity="0.4"/>`
    })
    .join('')

  const candles = bars
    .map((bar, index) => {
      const x = FIRST_X + index * SLOT
      const openY = valueToY(bar.open)
      const closeY = valueToY(bar.close)
      const highY = valueToY(bar.high)
      const lowY = valueToY(bar.low)
      const bodyTop = Math.min(openY, closeY)
      const bodyHeight = Math.max(3, Math.abs(closeY - openY))
      const color = colorOf(bar)
      const isLast = index === bars.length - 1
      return `
        <line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${highY.toFixed(1)}" y2="${lowY.toFixed(1)}" stroke="${color}" stroke-width="${WICK_W}" stroke-linecap="round"/>
        <rect x="${(x - BODY_W / 2).toFixed(1)}" y="${bodyTop.toFixed(1)}" width="${BODY_W}" height="${bodyHeight.toFixed(1)}" rx="2" fill="${color}"${isLast ? ` stroke="${COLORS.text}" stroke-opacity="0.22" stroke-width="1.5"` : ''}/>`
    })
    .join('')

  const lastX = FIRST_X + (bars.length - 1) * SLOT
  const lastCloseY = valueToY(lastClose)

  const axisLabels = bars
    .map((_, index) => index)
    .filter((index) => index === 0 || index === 12 || index === bars.length - 1)
    .map((index) => {
      const x = FIRST_X + index * SLOT
      const label = index === 0 ? '10:15' : index === 12 ? '13:15' : '16:00'
      const anchor = index === 0 ? 'start' : index === bars.length - 1 ? 'end' : 'middle'
      return `<text x="${x.toFixed(1)}" y="1000" text-anchor="${anchor}" font-family="JetBrains Mono" font-size="16" font-weight="500" fill="${COLORS.faint}">${label}</text>`
    })
    .join('')

  const topVolume = chart.volumes[chart.volumes.length - 1].toFixed(1)
  const lastPrice = formatPrice(priceAt(lastClose), chart.decimals)
  const titlePrice = formatPrice(priceAt(lastClose), chart.decimals)

  return `
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <radialGradient id="glowA" cx="88%" cy="0%" r="62%">
      <stop offset="0" stop-color="${accent}" stop-opacity="0.2"/>
      <stop offset="1" stop-color="${accent}" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="glowB" cx="0%" cy="100%" r="60%">
      <stop offset="0" stop-color="#1e5641" stop-opacity="0.45"/>
      <stop offset="1" stop-color="#1e5641" stop-opacity="0"/>
    </radialGradient>
  </defs>

  <rect width="${W}" height="${H}" fill="${COLORS.bg}"/>
  <rect width="${W}" height="${H}" fill="url(#glowA)"/>
  <rect width="${W}" height="${H}" fill="url(#glowB)"/>

  <!-- status bar -->
  <text x="54" y="54" font-family="Space Grotesk" font-size="24" font-weight="700" fill="${COLORS.text}">9:41</text>
  <g fill="${COLORS.muted}">
    <rect x="922" y="40" width="5" height="12" rx="1.5"/>
    <rect x="932" y="35" width="5" height="17" rx="1.5"/>
    <rect x="942" y="30" width="5" height="22" rx="1.5"/>
    <rect x="952" y="25" width="5" height="27" rx="1.5" fill="${COLORS.text}"/>
  </g>
  <text x="976" y="51" font-family="JetBrains Mono" font-size="19" font-weight="600" fill="${COLORS.text}">5G</text>
  <rect x="1004" y="29" width="42" height="22" rx="6" fill="none" stroke="${COLORS.muted}" stroke-width="2"/>
  <rect x="1009" y="34" width="27" height="12" rx="3" fill="${COLORS.green}"/>
  <rect x="1048" y="36" width="5" height="8" rx="2" fill="${COLORS.muted}"/>

  <!-- symbol header -->
  <text x="54" y="126" font-family="Space Grotesk" font-size="42" font-weight="700" letter-spacing="-1.4" fill="${COLORS.text}">${esc(chart.symbol)}</text>
  <rect x="300" y="94" width="74" height="36" rx="12" fill="rgba(255,255,255,0.06)" stroke="${COLORS.line}" stroke-width="1.5"/>
  <text x="337" y="119" text-anchor="middle" font-family="JetBrains Mono" font-size="18" font-weight="600" fill="${COLORS.soft}">${esc(chart.interval)}</text>
  <rect x="850" y="94" width="174" height="38" rx="19" fill="${tintBg}" stroke="${accent}" stroke-opacity="0.35" stroke-width="1.5"/>
  <text x="937" y="120" text-anchor="middle" font-family="JetBrains Mono" font-size="16" font-weight="700" letter-spacing="1.2" fill="${accent}">${badge.text}</text>

  <text x="54" y="194" font-family="Space Grotesk" font-size="50" font-weight="700" letter-spacing="-1.8" fill="${COLORS.text}">${titlePrice}</text>
  <rect x="356" y="154" width="132" height="40" rx="14" fill="${tintBg}"/>
  <text x="422" y="181" text-anchor="middle" font-family="JetBrains Mono" font-size="21" font-weight="700" fill="${changeColor}">${sign}${changePct.toFixed(2)}%</text>

  <!-- chart card -->
  <rect x="${CARD_X}" y="${CARD_Y}" width="${CARD_W}" height="${CARD_H}" rx="30" fill="${COLORS.card}" stroke="${COLORS.line}" stroke-width="1.5"/>

  <text x="68" y="286" font-family="JetBrains Mono" font-size="15" font-weight="600" letter-spacing="1.6" fill="${COLORS.muted}">PRICE · ${esc(chart.title.toUpperCase())}</text>
  <text x="1012" y="286" text-anchor="end" font-family="JetBrains Mono" font-size="15" font-weight="600" letter-spacing="1.6" fill="${COLORS.muted}">25 BARS</text>

  ${grid}
  ${volumes}
  ${candles}

  <!-- last price marker -->
  <line x1="${(lastX + 18).toFixed(1)}" x2="1004" y1="${lastCloseY.toFixed(1)}" y2="${lastCloseY.toFixed(1)}" stroke="${COLORS.lime}" stroke-width="1.5" stroke-dasharray="4 7" opacity="0.65"/>

  <line x1="${PLOT_LEFT}" x2="1004" y1="${VOL_BASE}" y2="${VOL_BASE}" stroke="${COLORS.line}" stroke-width="1.5"/>
  <text x="68" y="888" font-family="JetBrains Mono" font-size="15" font-weight="600" letter-spacing="1.6" fill="${COLORS.muted}">VOLUME</text>
  <text x="1012" y="888" text-anchor="end" font-family="JetBrains Mono" font-size="15" font-weight="600" fill="${COLORS.soft}">${topVolume}</text>
  ${axisLabels}

  <!-- order buttons -->
  <rect x="54" y="1052" width="466" height="112" rx="28" fill="${COLORS.green}"/>
  <text x="287" y="1123" text-anchor="middle" font-family="Space Grotesk" font-size="38" font-weight="700" letter-spacing="1.6" fill="${COLORS.ink}">BUY</text>
  <rect x="560" y="1052" width="466" height="112" rx="28" fill="${COLORS.red}"/>
  <text x="793" y="1123" text-anchor="middle" font-family="Space Grotesk" font-size="38" font-weight="700" letter-spacing="1.6" fill="${COLORS.ink}">SELL</text>

  <!-- footer -->
  <text x="540" y="1222" text-anchor="middle" font-family="JetBrains Mono" font-size="17" font-weight="500" letter-spacing="1.4" fill="${COLORS.muted}">DEMO CHART · ${badge.short} TEST · 25 CANDLES</text>
  <text x="540" y="1262" text-anchor="middle" font-family="Space Grotesk" font-size="21" font-weight="500" fill="${COLORS.faint}">SignalSight reconstructs the bars, then locks a call.</text>

  <!-- crop marks -->
  <g stroke="${COLORS.lime}" stroke-opacity="0.28" stroke-width="3" fill="none" stroke-linecap="round">
    <path d="M28 64v-24a12 12 0 0 1 12-12h24"/>
    <path d="M1052 64v-24a12 12 0 0 0-12-12h-24"/>
    <path d="M28 1286v24a12 12 0 0 0 12 12h24"/>
    <path d="M1052 1286v24a12 12 0 0 1-12 12h-24"/>
  </g>
</svg>`
}

for (const key of ['buy', 'sell', 'wait']) {
  renderSvg(makeDemoSvg(key), `demo-${key}.png`)
}
