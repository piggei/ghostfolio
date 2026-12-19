import {
  PROPERTY_BENCHMARKS,
  PROPERTY_CURRENCIES
} from '@ghostfolio/common/config';
import { BenchmarkProperty } from '@ghostfolio/common/interfaces';
import { PropertyKey } from '@ghostfolio/common/types';

import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export const isSharedProperty = (key: PropertyKey) =>
  key === PROPERTY_BENCHMARKS || key === PROPERTY_CURRENCIES;

/** A single transaction-scoped lock protects even absent property rows.
 * Market mutations acquire market locks first, then this lock. Property
 * writers do not acquire market locks or hold the lock during provider I/O.
 */
export async function lockSharedProperties(prisma: Prisma.TransactionClient) {
  await prisma.$queryRaw`
    SELECT pg_advisory_xact_lock(hashtextextended('ghostfolio:shared-properties:v1', 0))::text AS locked
  `;
}

export async function stageSharedPropertyRevision(
  prisma: Prisma.TransactionClient
) {
  await prisma.$queryRaw`
    SELECT portfolio_snapshot_stage_revision('global')::text AS staged
  `;
}

function parseSharedProperty(key: PropertyKey, value: string): unknown[] {
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed)) throw new Error('Expected an array');
  if (
    key === PROPERTY_CURRENCIES &&
    !parsed.every((item) => typeof item === 'string' && item.length > 0)
  ) {
    throw new Error('Invalid currency list');
  }
  if (
    key === PROPERTY_BENCHMARKS &&
    !parsed.every(
      (item) =>
        typeof item === 'object' &&
        item !== null &&
        typeof item.symbolProfileId === 'string' &&
        item.symbolProfileId.length > 0 &&
        (item.enableSharing === undefined ||
          typeof item.enableSharing === 'boolean')
    )
  ) {
    throw new Error('Invalid benchmark list');
  }
  return parsed;
}

/** Must be called under the shared property lock for a write decision. */
export async function readBenchmarkProperty(
  prisma: Prisma.TransactionClient
): Promise<BenchmarkProperty[]> {
  const property = await prisma.property.findUnique({
    where: { key: PROPERTY_BENCHMARKS }
  });
  if (!property) return [];
  try {
    return parseSharedProperty(
      PROPERTY_BENCHMARKS,
      property.value
    ) as BenchmarkProperty[];
  } catch {
    throw new ConflictException('Invalid persisted benchmark configuration');
  }
}

/** Explicit replacement, not a read-modify-write API. The caller must own
 * the shared lock. All referenced profiles must still exist before commit.
 * Coordinated profile removal and merge acquire the same lock.
 */
export async function putSharedProperty(
  prisma: Prisma.TransactionClient,
  { key, value }: { key: PropertyKey; value: string }
) {
  if (!isSharedProperty(key)) throw new Error('Unexpected shared property key');
  let parsed: unknown[];
  try {
    parsed = parseSharedProperty(key, value);
  } catch {
    throw new BadRequestException('Invalid shared property configuration');
  }
  if (key === PROPERTY_BENCHMARKS) {
    const ids = [
      ...new Set(
        (parsed as BenchmarkProperty[]).map(
          ({ symbolProfileId }) => symbolProfileId
        )
      )
    ];
    if (
      ids.length &&
      (await prisma.symbolProfile.count({ where: { id: { in: ids } } })) !==
        ids.length
    ) {
      throw new ConflictException('A benchmark asset profile no longer exists');
    }
  }
  const property = await prisma.property.upsert({
    create: { key, value },
    update: { value },
    where: { key }
  });
  await stageSharedPropertyRevision(prisma);
  return property;
}
