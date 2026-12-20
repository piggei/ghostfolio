import type {
  QuestradePreviewRequest,
  QuestradeResolutionProgress
} from '@ghostfolio/common/interfaces/questrade-preview.interface';

import {
  ConflictException,
  Injectable,
  HttpException,
  HttpStatus
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';

import {
  QuestradeInstrumentResolver,
  questradeInstrumentKey
} from './questrade-instrument-resolver';
import type {
  QuestradeInstrumentResolution,
  QuestradeListingProvider
} from './questrade-instrument-resolver';
import type { QuestradeSourceRow } from './questrade.adapter';

interface Entry {
  choice?: string;
  resolution: QuestradeInstrumentResolution;
}
interface Session {
  owner: string;
  context: string;
  createdAt: number;
  accessedAt: number;
  busy: boolean;
  entries: Map<string, Entry>;
}
const SESSION_TTL = 10 * 60_000;
const MAX_SESSIONS = 8;
const MAX_BYTES = 16 * 1024 * 1024;
const BATCH = 25;

/** Server-verified listing evidence only: no CSV, ledger or private profiles. */
@Injectable()
export class QuestradeProgressiveResolutionService {
  private readonly sessions = new Map<string, Session>();
  private active = 0;

  private expire(now: number) {
    for (const [key, session] of this.sessions) {
      if (!session.busy && now - session.createdAt >= SESSION_TTL)
        this.sessions.delete(key);
    }
  }
  private bound(keep: string) {
    const size = () =>
      [...this.sessions.values()].reduce(
        (total, session) =>
          total +
          Buffer.byteLength(JSON.stringify([...session.entries]), 'utf8'),
        0
      );
    while (this.sessions.size > MAX_SESSIONS || size() > MAX_BYTES) {
      const oldest = [...this.sessions.entries()]
        .filter(([key, session]) => key !== keep && !session.busy)
        .sort((a, b) => a[1].accessedAt - b[1].accessedAt)[0];
      if (!oldest) {
        this.sessions.delete(keep);
        throw new ConflictException(
          'Questrade preview capacity exceeded. Preview again.'
        );
      }
      this.sessions.delete(oldest[0]);
    }
  }

  async resolve(
    userId: string,
    input: QuestradePreviewRequest,
    rows: readonly QuestradeSourceRow[],
    choices: Readonly<Record<string, string>>,
    provider: QuestradeListingProvider
  ): Promise<{
    instruments: QuestradeInstrumentResolution[];
    progress: QuestradeResolutionProgress;
    states: Map<string, 'NOT_SEARCHED' | 'COMPLETE' | 'FAILED' | 'DEFERRED'>;
  }> {
    const now = Date.now();
    this.expire(now);
    const context = createHash('sha256')
      .update(
        JSON.stringify([
          userId,
          createHash('sha256').update(input.csv).digest('hex'),
          input.groupKey,
          input.accountId
        ])
      )
      .digest('hex');
    const token = input.resolution?.token ?? randomUUID();
    let session = this.sessions.get(token);
    if (
      input.resolution?.token &&
      (session?.owner !== userId || session.context !== context)
    ) {
      throw new ConflictException(
        'Questrade preview expired or changed. Preview again.'
      );
    }
    if (session?.busy)
      throw new ConflictException('Questrade preview is already running.');
    if (this.active >= 2)
      throw new HttpException(
        'Questrade provider is busy. Retry later.',
        HttpStatus.TOO_MANY_REQUESTS
      );
    const fresh = !session;
    if (!session) {
      session = {
        owner: userId,
        context,
        createdAt: now,
        accessedAt: now,
        busy: false,
        entries: new Map()
      };
      this.sessions.set(token, session);
    }
    session.busy = true;
    session.accessedAt = now;
    this.active++;
    try {
      const grouped = new Map<string, QuestradeSourceRow[]>();
      for (const row of rows) {
        if (row.status !== 'TRADE_CANDIDATE') continue;
        const key = questradeInstrumentKey(
          row.sourceValues.Symbol,
          row.canonicalValues.Currency!
        );
        const list = grouped.get(key) ?? [];
        list.push(row);
        grouped.set(key, list);
      }
      const keys = [...grouped.keys()].sort();
      // Discovery evidence is preview-only and lives for the bounded session.
      // Changed choices are still verified by a new provider lookup. Execution
      // must independently revalidate every selected listing.
      for (const key of session.entries.keys()) {
        if (!grouped.has(key)) session.entries.delete(key);
      }
      const changed = keys.filter((key) => {
        const entry = session!.entries.get(key);
        return (
          entry &&
          choices[key] !== undefined &&
          choices[key] !== entry.choice &&
          entry.resolution.candidates.length > 0
        );
      });
      const waiting = keys.filter((key) => !session!.entries.has(key));
      const retryable = keys.filter((key) =>
        ['PROVIDER_UNAVAILABLE', 'LOOKUP_LIMIT'].includes(
          session!.entries.get(key)?.resolution.reason ?? ''
        )
      );
      const requested =
        input.resolution?.action === 'RETRY'
          ? retryable
          : fresh || input.resolution?.action === 'NEXT'
            ? waiting
            : [];
      const selected = [...new Set([...changed, ...requested])].slice(0, BATCH);
      if (selected.length) {
        const selectedSet = new Set(selected);
        const results = await new QuestradeInstrumentResolver(provider).resolve(
          rows.filter(
            (row) =>
              row.status === 'TRADE_CANDIDATE' &&
              selectedSet.has(
                questradeInstrumentKey(
                  row.sourceValues.Symbol,
                  row.canonicalValues.Currency!
                )
              )
          ),
          Object.fromEntries(
            Object.entries(choices).filter(([key]) => selectedSet.has(key))
          )
        );
        for (const result of results)
          session.entries.set(result.key, {
            choice: choices[result.key],
            resolution: result
          });
      }
      const states = new Map<
        string,
        'NOT_SEARCHED' | 'COMPLETE' | 'FAILED' | 'DEFERRED'
      >();
      const instruments = keys.map((key): QuestradeInstrumentResolution => {
        const source = grouped.get(key)!;
        const entry = session!.entries.get(key);
        const cached = entry?.resolution;
        if (!cached) {
          states.set(key, 'NOT_SEARCHED');
          return {
            key,
            ticker: source[0].sourceValues.Symbol,
            currency: source[0].canonicalValues.Currency!,
            descriptions: [
              ...new Set(source.map((row) => row.sourceValues.Description))
            ].sort(),
            affectedRows: source.length,
            status: 'UNRESOLVED',
            reason: 'LOOKUP_LIMIT',
            candidates: []
          };
        }
        const result: QuestradeInstrumentResolution = {
          ...cached,
          candidates: cached.candidates.map((candidate) => ({ ...candidate })),
          descriptions: [...cached.descriptions]
        };
        const choice = choices[key];
        if (choice === undefined) {
          delete result.selected;
          if (entry) entry.choice = undefined;
          delete cached.selected;
          if (result.candidates.length) {
            result.status = 'CONFIRMATION_REQUIRED';
            result.reason = 'USER_CHOICE';
          }
        } else if (choice !== cached.selected) {
          delete result.selected;
          result.status = 'UNRESOLVED';
          result.reason = 'INVALID_CHOICE';
        }
        states.set(
          key,
          cached.reason === 'PROVIDER_UNAVAILABLE'
            ? 'FAILED'
            : cached.reason === 'LOOKUP_LIMIT' ||
                (choice !== undefined && choice !== entry?.choice)
              ? 'DEFERRED'
              : 'COMPLETE'
        );
        return result;
      });
      this.bound(token);
      const values = [...states.values()];
      return {
        instruments,
        states,
        progress: {
          token,
          total: keys.length,
          completed: values.filter((s) => s === 'COMPLETE').length,
          pending: values.filter(
            (s) => s === 'NOT_SEARCHED' || s === 'DEFERRED'
          ).length,
          retryable: values.filter((s) => s === 'FAILED' || s === 'DEFERRED')
            .length
        }
      };
    } finally {
      session.busy = false;
      this.active--;
    }
  }
}
