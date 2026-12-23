import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { EVENT_NAMES } from '../src/allowlist.js'
import { parseEnvelope } from '../src/ingest/envelope.js'
import { LOGGED_EVENTS, logBatch } from '../src/ingest/eventLog.js'
import { envelope, event, type WireEvent } from './helpers.js'

type Line = Record<string, unknown>

describe('event log', () => {
  let lines: Line[] = []

  beforeEach(() => {
    lines = []
    const collect = (text: string) => void lines.push(JSON.parse(text) as Line)
    vi.spyOn(console, 'log').mockImplementation(collect)
    vi.spyOn(console, 'warn').mockImplementation(collect)
  })
  afterEach(() => vi.restoreAllMocks())

  function log(events: WireEvent[], isNewVisit = false, context: Record<string, unknown> = {}) {
    const parsed = parseEnvelope(envelope(events, { context }))
    if (!parsed.ok) throw new Error(parsed.error)
    logBatch(parsed.batch, isNewVisit, parsed.batch.events)
    return parsed.batch
  }

  it('only logs events the service accepts', () => {
    for (const name of Object.keys(LOGGED_EVENTS)) expect(EVENT_NAMES).toContain(name)
  })

  it('logs a new visit once, with its release and device but not the browser id', () => {
    const batch = log([event('app_open')], true, { appVersion: '1.2.3', isMobile: true })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({
      event: 'visit',
      message: 'visit',
      level: 'info',
      sessionId: batch.sessionId,
      appVersion: '1.2.3',
      isMobile: true,
    })
    expect(JSON.stringify(lines)).not.toContain(batch.anonId)
  })

  it('logs the events worth watching and skips the rest', () => {
    log([
      event('page_view', { route: '/' }),
      event('peer_failed', { mode: 'date', reason: 'ice_failed', msElapsed: 20000 }),
      event('click', { id: 'x' }),
    ])
    expect(lines.map((line) => line.event)).toEqual(['fe.peer_failed'])
    expect(lines[0]).toMatchObject({ mode: 'date', reason: 'ice_failed', msElapsed: 20000 })
  })

  it('drops props nobody asked for, and shortens the ones we did', () => {
    log([
      event('client_error', {
        name: 'x'.repeat(500),
        email: 'someone@example.com',
        level: 'error',
        event: 'payments.amount_mismatch',
      }),
    ])
    expect(lines[0]).toMatchObject({ event: 'fe.client_error', level: 'info' })
    expect(lines[0]!.name).toHaveLength(100)
    expect(JSON.stringify(lines)).not.toContain('example.com')
  })

  it('caps what one batch can write', () => {
    log(Array.from({ length: 80 }, () => event('api_failed', { route: '/strips' })))
    expect(lines).toHaveLength(31)
    expect(lines.at(-1)).toMatchObject({ event: 'ingest.log_capped', level: 'warn' })
  })
})
