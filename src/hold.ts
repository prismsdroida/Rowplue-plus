import type { Verdict } from './types'

/**
 * Call guard state machine.
 *
 * - A call is locked for the hold window.
 * - Live readings are checked in the background.
 * - A background reading that differs raises one "different" event. It does not change the call.
 * - At the end of each hold window the call changes only if the current reading is different.
 * - Every switch starts a new full hold window.
 */
export interface HoldReading {
  decision: Verdict
  confidence: number
}

export interface HoldState {
  holdSeconds: number
  call: Verdict
  confidence: number
  holdStartedAt: number
  holdUntil: number
  background: {
    call: Verdict
    confidence: number
    firstSeenAt: number
  } | null
  live: boolean
  lastCheckAt: number | null
}

export type HoldEvent =
  | { type: 'background-different'; call: Verdict; confidence: number; isNew: boolean; firstSeenAt: number }
  | { type: 'background-cleared'; call: Verdict; previousBackground: Verdict }
  | { type: 'switched'; from: Verdict; to: Verdict; confidence: number; holdSeconds: number }
  | { type: 'checked-same'; call: Verdict }
  | { type: 'no-change' }

export function createHoldState(call: Verdict, confidence: number, holdSeconds: number, now: number): HoldState {
  return {
    holdSeconds,
    call,
    confidence,
    holdStartedAt: now,
    holdUntil: now + holdSeconds * 1000,
    background: null,
    live: false,
    lastCheckAt: null,
  }
}

export function startLive(state: HoldState): HoldState {
  return { ...state, live: true }
}

export function stopLive(state: HoldState): HoldState {
  return { ...state, live: false, background: null }
}

/** Changing the hold choice starts a fresh hold window from now. */
export function setHoldSeconds(state: HoldState, holdSeconds: number, now: number): HoldState {
  return {
    ...state,
    holdSeconds,
    holdStartedAt: now,
    holdUntil: now + holdSeconds * 1000,
  }
}

export function remainingMs(state: HoldState, now: number): number {
  return Math.max(0, state.holdUntil - now)
}

export function formatCountdown(milliseconds: number): string {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000))
  return `0:${String(seconds).padStart(2, '0')}`
}

/**
 * Feed one valid live reading. Invalid frames (no chart found) must not be fed here,
 * so camera noise can never change or disturb the call.
 */
export function recordReading(
  state: HoldState,
  reading: HoldReading,
  now: number,
): { state: HoldState; event: HoldEvent } {
  const next: HoldState = { ...state, lastCheckAt: now }
  let backgroundEvent: HoldEvent | null = null

  if (reading.decision !== state.call) {
    const isNew = next.background == null || next.background.call !== reading.decision
    next.background = {
      call: reading.decision,
      confidence: reading.confidence,
      firstSeenAt: isNew ? now : next.background!.firstSeenAt,
    }
    if (isNew) {
      backgroundEvent = {
        type: 'background-different',
        call: reading.decision,
        confidence: reading.confidence,
        isNew: true,
        firstSeenAt: now,
      }
    } else {
      // Still the same different background call: refresh its confidence but do not alert again.
      backgroundEvent = {
        type: 'background-different',
        call: reading.decision,
        confidence: reading.confidence,
        isNew: false,
        firstSeenAt: next.background.firstSeenAt,
      }
    }
  } else if (next.background) {
    backgroundEvent = {
      type: 'background-cleared',
      call: state.call,
      previousBackground: next.background.call,
    }
    next.background = null
  }

  if (now >= state.holdUntil) {
    if (next.background) {
      const from = state.call
      const to = next.background.call
      const confidence = next.background.confidence
      const switched: HoldState = {
        ...next,
        call: to,
        confidence,
        holdStartedAt: now,
        holdUntil: now + state.holdSeconds * 1000,
        background: null,
      }
      return {
        state: switched,
        event: { type: 'switched', from, to, confidence, holdSeconds: state.holdSeconds },
      }
    }

    // Hold ended with the same call. Start the next check window. No alert is raised.
    const rolled: HoldState = { ...next, holdStartedAt: now, holdUntil: now + state.holdSeconds * 1000 }
    return { state: rolled, event: backgroundEvent ?? { type: 'checked-same', call: state.call } }
  }

  return { state: next, event: backgroundEvent ?? { type: 'no-change' } }
}
