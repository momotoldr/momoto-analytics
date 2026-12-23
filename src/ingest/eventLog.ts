import { logger, type LogMeta } from '../lib/logger.js'
import type { ParsedBatch, ParsedEvent } from './envelope.js'

/**
 * The events that also go to the log, because the Railway dashboard can chart log lines and
 * nothing else: visits, crashes, failed API calls and the booth's steps. The database keeps
 * everything; this is the part worth watching.
 *
 * **Props are listed by name, never passed through.** The endpoint is public, so a prop we
 * didn't ask for is somebody else's text in our logs.
 *
 * Adding an event to a dashboard means adding it here. It must be in `allowlist.ts` too.
 */
const BOOTH = ['boothSessionId', 'mode']
export const LOGGED_EVENTS: Readonly<Record<string, readonly string[]>> = {
  client_error: ['source', 'name', 'messageHash', 'at', 'route'],
  api_failed: ['route', 'method', 'status', 'code'],

  booth_mode_selected: ['mode'],
  camera_requested: BOOTH,
  camera_granted: [...BOOTH, 'msToReady'],
  camera_denied: [...BOOTH, 'reason'],
  room_created: [...BOOTH, 'seats'],
  room_joined: [...BOOTH, 'seats'],
  room_refused: [...BOOTH, 'reason'],
  peer_connected: [...BOOTH, 'msToConnect', 'viaTurn'],
  peer_failed: [...BOOTH, 'reason', 'msElapsed'],
  peer_dropped: [...BOOTH, 'msConnected'],
  session_started: [...BOOTH, 'people'],
  capture_completed: [...BOOTH, 'msFromStart'],
  stage_entered: [...BOOTH, 'stage', 'msInPreviousStage'],
  strip_created: [...BOOTH, 'templateId', 'filterId', 'stickerCount', 'msToCompose'],
  session_expired: [...BOOTH, 'hadStrip'],
}

/**
 * A real batch holds a handful of these. Railway drops lines past 500 a second, so one
 * forged batch must not be able to push the real ones out.
 */
const MAX_LINES_PER_BATCH = 30
const MAX_VALUE_LENGTH = 100

function short(value: unknown): unknown {
  return typeof value === 'string' ? value.slice(0, MAX_VALUE_LENGTH) : value
}

/** What to break every line down by: which release, and phone or computer. */
function visitOf(batch: ParsedBatch): LogMeta {
  const { appVersion, isMobile } = batch.context
  return {
    sessionId: batch.sessionId,
    appVersion: typeof appVersion === 'string' ? short(appVersion) : undefined,
    isMobile: typeof isMobile === 'boolean' ? isMobile : undefined,
  }
}

/**
 * Logs one `visit` line for a visit seen for the first time, and one `fe.<name>` line per
 * event worth watching. Give it only the events that were new to the database: the tracker
 * resends, and a resend must not count twice.
 *
 * Always `info`. These are claims from a browser, and an `error` line here would read as
 * this service failing.
 */
export function logBatch(batch: ParsedBatch, isNewVisit: boolean, inserted: ParsedEvent[]): void {
  const visit = visitOf(batch)
  if (isNewVisit) logger.info('visit', visit)

  let lines = 0
  for (const event of inserted) {
    const names = Object.hasOwn(LOGGED_EVENTS, event.name) ? LOGGED_EVENTS[event.name] : undefined
    if (!names) continue
    lines += 1
    if (lines > MAX_LINES_PER_BATCH) {
      logger.warn('ingest.log_capped', { sessionId: batch.sessionId, events: inserted.length })
      return
    }
    const props = Object.fromEntries(names.map((name) => [name, short(event.props[name])]))
    logger.info(`fe.${event.name}`, { ...visit, ...props })
  }
}
