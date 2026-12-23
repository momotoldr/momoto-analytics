import { prisma } from '../db/client.js'
import type { ParsedBatch, ParsedEvent } from './envelope.js'

export interface StoredBatch {
  /** This batch is the first one its visit ever sent. */
  isNewVisit: boolean
  /** The events that weren't already stored. */
  inserted: ParsedEvent[]
}

/**
 * Writes one batch in one transaction: the visit row, then its events.
 *
 * **Idempotent on `event_id`.** The tracker delivers at-least-once — retries, the reload
 * backup and the close-time beacon all resend — and `skipDuplicates` turns every repeat
 * into a no-op. (The visit's `dropped` / `rejected` counters are not deduplicated: a
 * replayed batch counts its rejects twice. They are rough diagnostics, not data.)
 */
export async function storeBatch(
  batch: ParsedBatch,
  ipPrefix: string | null,
): Promise<StoredBatch> {
  const startedAt = batch.events.length
    ? new Date(Math.min(...batch.events.map((e) => e.ts.getTime())))
    : new Date()

  const [visits, stored] = await prisma.$transaction([
    // The first batch of a visit creates its row; later ones only move `started_at`
    // earlier (batches can arrive out of order) and add to the counters. Context is the
    // first batch's: it describes the visit, and is constant within one.
    // `xmax` is 0 only on a row this statement inserted rather than updated.
    prisma.$queryRaw<{ created: boolean }[]>`
      INSERT INTO analytics_session
        (session_id, anon_id, started_at, source, context, ip_prefix, dropped, rejected)
      VALUES
        (${batch.sessionId}::uuid, ${batch.anonId}::uuid, ${startedAt}, ${batch.source},
         ${JSON.stringify(batch.context)}::jsonb, ${ipPrefix}, ${batch.dropped}, ${batch.rejected})
      ON CONFLICT (session_id) DO UPDATE SET
        started_at = LEAST(analytics_session.started_at, EXCLUDED.started_at),
        dropped    = analytics_session.dropped + EXCLUDED.dropped,
        rejected   = analytics_session.rejected + EXCLUDED.rejected
      RETURNING (xmax = 0) AS created`,
    prisma.analyticsEvent.createManyAndReturn({
      select: { eventId: true },
      data: batch.events.map((e) => ({
        eventId: e.eventId,
        sessionId: batch.sessionId,
        name: e.name,
        ts: e.ts,
        type: e.type,
        props: e.props,
      })),
      skipDuplicates: true,
    }),
  ])
  const newIds = new Set(stored.map((row) => row.eventId))
  return {
    isNewVisit: visits[0]?.created === true,
    // `delete` rather than `has`: a batch that repeats an id within itself counts once.
    inserted: batch.events.filter((e) => newIds.delete(e.eventId)),
  }
}
