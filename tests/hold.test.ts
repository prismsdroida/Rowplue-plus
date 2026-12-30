import { describe, expect, test } from 'bun:test'
import {
  createHoldState,
  formatCountdown,
  recordReading,
  remainingMs,
  setHoldSeconds,
  startLive,
  stopLive,
} from '../src/hold'
import { HOLD_OPTIONS } from '../src/types'

const reading = (decision: 'BUY' | 'SELL' | 'WAIT', confidence = 70) => ({ decision, confidence })

describe('call guard state machine', () => {
  test('hold choices are 15-second increments', () => {
    expect(HOLD_OPTIONS.slice(0, 8)).toEqual([15, 30, 45, 60, 75, 90, 105, 120])
    expect(HOLD_OPTIONS.every((seconds, index) => index === 0 || seconds - HOLD_OPTIONS[index - 1] === 15)).toBe(true)
  })

  test('locks the call for the hold time and never switches early', () => {
    let state = startLive(createHoldState('BUY', 70, 30, 0))
    let result = recordReading(state, reading('SELL', 81), 5_000)
    state = result.state
    expect(result.event).toEqual({
      type: 'background-different',
      call: 'SELL',
      confidence: 81,
      isNew: true,
      firstSeenAt: 5_000,
    })
    expect(state.call).toBe('BUY')
    expect(state.background?.call).toBe('SELL')

    result = recordReading(state, reading('SELL', 82), 10_000)
    state = result.state
    expect(result.event).toEqual({ type: 'background-different', call: 'SELL', confidence: 82, isNew: false, firstSeenAt: 5_000 })
    expect(state.call).toBe('BUY')

    result = recordReading(state, reading('SELL', 83), 29_900)
    state = result.state
    expect(result.event.type).toBe('background-different')
    expect(state.call).toBe('BUY')
  })

  test('switches at the end of the hold only when the reading is still different, then starts a new hold', () => {
    let state = startLive(createHoldState('BUY', 70, 30, 0))
    state = recordReading(state, reading('SELL', 81), 5_000).state
    const tick = recordReading(state, reading('SELL', 83), 30_100)
    state = tick.state
    expect(tick.event).toEqual({ type: 'switched', from: 'BUY', to: 'SELL', confidence: 83, holdSeconds: 30 })
    expect(state.call).toBe('SELL')
    expect(state.background).toBeNull()
    expect(state.holdStartedAt).toBe(30_100)
    expect(state.holdUntil).toBe(60_100)

    // The new call is locked for its own full hold. A different reading does not switch it early.
    const early = recordReading(state, reading('BUY', 90), 40_000)
    expect(early.event.type).toBe('background-different')
    expect(early.state.call).toBe('SELL')
    expect(early.state.holdUntil).toBe(60_100)
  })

  test('does not switch when the background call returns before the hold ends', () => {
    let state = startLive(createHoldState('BUY', 70, 30, 0))
    state = recordReading(state, reading('SELL', 81), 5_000).state
    const back = recordReading(state, reading('BUY', 72), 8_000)
    state = back.state
    expect(back.event).toEqual({ type: 'background-cleared', call: 'BUY', previousBackground: 'SELL' })
    expect(state.call).toBe('BUY')
    expect(state.background).toBeNull()

    const boundary = recordReading(state, reading('BUY', 72), 30_000)
    state = boundary.state
    expect(boundary.event).toEqual({ type: 'checked-same', call: 'BUY' })
    expect(state.call).toBe('BUY')
    expect(state.holdUntil).toBe(60_000)
  })

  test('does not switch at the boundary if the current reading is the same, and starts the next window quietly', () => {
    let state = startLive(createHoldState('BUY', 70, 30, 0))
    state = recordReading(state, reading('SELL', 81), 5_000).state
    // Camera briefly loses the chart or sees the locked call again at the boundary.
    const tick = recordReading(state, reading('BUY', 71), 30_050)
    state = tick.state
    expect(tick.event).toEqual({ type: 'background-cleared', call: 'BUY', previousBackground: 'SELL' })
    expect(state.call).toBe('BUY')
    expect(state.holdUntil).toBe(60_050)
    expect(state.background).toBeNull()
  })

  test('raises a new background alert when the different call changes to another different call', () => {
    let state = startLive(createHoldState('BUY', 70, 30, 0))
    state = recordReading(state, reading('SELL', 81), 5_000).state
    const tick = recordReading(state, reading('WAIT', 66), 7_000)
    state = tick.state
    expect(tick.event).toMatchObject({ type: 'background-different', call: 'WAIT', isNew: true, firstSeenAt: 7_000 })
    expect(state.call).toBe('BUY')
    expect(state.background?.call).toBe('WAIT')
  })

  test('same readings before the boundary create no events and no noise', () => {
    let state = startLive(createHoldState('BUY', 70, 30, 0))
    for (const time of [1_000, 2_000, 3_000, 20_000]) {
      const tick = recordReading(state, reading('BUY', 70), time)
      state = tick.state
      expect(tick.event).toEqual({ type: 'no-change' })
      expect(state.lastCheckAt).toBe(time)
    }
    expect(state.holdUntil).toBe(30_000)
  })

  test('changing the hold choice restarts the window from now, including 15 and 45 seconds', () => {
    let state = startLive(createHoldState('BUY', 70, 30, 0))
    state = recordReading(state, reading('SELL', 80), 20_000).state
    const changed = setHoldSeconds(state, 15, 22_000)
    expect(changed.holdSeconds).toBe(15)
    expect(changed.holdUntil).toBe(37_000)
    const tick = recordReading(changed, reading('SELL', 84), 36_000)
    expect(tick.state.call).toBe('BUY')
    const due = recordReading(tick.state, reading('SELL', 84), 37_000)
    expect(due.event).toMatchObject({ type: 'switched', from: 'BUY', to: 'SELL', holdSeconds: 15 })
    expect(due.state.holdUntil).toBe(52_000)
  })

  test('countdown and stop helpers behave safely', () => {
    const state = createHoldState('SELL', 65, 45, 1_000)
    expect(remainingMs(state, 1_000)).toBe(45_000)
    expect(remainingMs(state, 50_000)).toBe(0)
    expect(formatCountdown(45_000)).toBe('0:45')
    expect(formatCountdown(0)).toBe('0:00')
    const stopped = stopLive({ ...state, live: true, background: { call: 'BUY', confidence: 60, firstSeenAt: 2_000 } })
    expect(stopped.live).toBe(false)
    expect(stopped.background).toBeNull()
  })
})
