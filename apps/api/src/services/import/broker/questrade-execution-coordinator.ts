import { BadRequestException, ConflictException } from '@nestjs/common';
import { Big } from 'big.js';
import { createHash } from 'node:crypto';

import type {
  buildQuestradeFinancialDraft,
  QuestradeFinancialOperation
} from './questrade-financial-planner';
import { reconcileQuestradeDraft } from './questrade-reconciliation';
import type {
  QuestradeOutputFingerprint,
  QuestradeReconciliationSnapshot
} from './questrade-reconciliation';

export type QuestradeDraft = ReturnType<typeof buildQuestradeFinancialDraft>;

export interface QuestradeExecutionState {
  snapshot: QuestradeReconciliationSnapshot;
  ledger: {
    currency: string;
    openingDate: string;
    revision: number;
    lastSequence: number;
  };
  // Server-generated, versioned digests of the full ledger/projection and
  // selected profile bases (including absent profiles and generations).
  ledgerDigest: string;
  profileDigest: string;
}

export interface QuestradeProjection {
  finalBalance: string;
  minimumBalance: string;
  requiresNegativeBalanceConfirmation: boolean;
}

/** Q05-B2 must supply a real serializable transaction and user-wide exclusion.
 * Every read/projection must use the SAME transaction. No provider requests,
 * writes or post-commit notifications belong in these callbacks in Q05-B1.
 */
export interface QuestradeWriteReceipt {
  imported: number;
  orderIds: string[];
  createdProfileIds: string[];
}

export interface QuestradeExecutionTransaction {
  persist?(
    operations: readonly QuestradeFinancialOperation[],
    projection: QuestradeProjection,
    confirmNegativeBalance: boolean
  ): Promise<QuestradeWriteReceipt>;
  read(draft: QuestradeDraft): Promise<QuestradeExecutionState>;
  project(
    operations: readonly QuestradeFinancialOperation[]
  ): Promise<QuestradeProjection>;
}

export interface QuestradeExecutionBoundary {
  run<T>(
    scope: { userId: string; accountId: string },
    callback: (tx: QuestradeExecutionTransaction) => Promise<T>
  ): Promise<T>;
}

const HASH = /^[a-f0-9]{64}$/;

// Only plain JSON data is passed here. Normalize database dates and decimals
// explicitly below, not through an implicit ORM serialization contract.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonical(item)])
    );
  }
  return value;
}

function hash(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
}

function snapshotDigest(snapshot: QuestradeReconciliationSnapshot): string {
  const sorted = (items: unknown[]) => items.map(hash).sort();
  return hash({
    userId: snapshot.userId,
    accountId: snapshot.accountId,
    records: sorted(snapshot.records),
    orders: sorted(
      snapshot.orders.map((order) => ({
        ...order,
        date: order.date.toISOString()
      }))
    ),
    cash: sorted(
      snapshot.cash.map((event) => ({
        ...event,
        date: event.date.toISOString(),
        value: new Big(event.value.toString()).toFixed(),
        fee: new Big(event.fee.toString()).toFixed()
      }))
    )
  });
}

/** Internal server-only orchestration. No execution endpoint or writer yet.
 * A successful recheck is NOT a transferable authorization: B2 must consume
 * the plan inside the same transaction, before releasing its locks.
 */
export class QuestradeExecutionCoordinator {
  constructor(
    private readonly boundary: QuestradeExecutionBoundary,
    private readonly outputFingerprint: QuestradeOutputFingerprint
  ) {}

  async inspect(userId: string, draft: QuestradeDraft) {
    return this.withPlan(userId, draft);
  }

  async recheck(
    userId: string,
    draft: QuestradeDraft,
    confirmation: {
      digest: string;
      confirmNegativeBalance: boolean;
    }
  ) {
    this.validateConfirmation(confirmation);
    return this.withPlan(userId, draft, confirmation);
  }

  async execute(
    userId: string,
    draft: QuestradeDraft,
    confirmation: { digest: string; confirmNegativeBalance: boolean }
  ) {
    this.validateConfirmation(confirmation);
    const result = await this.withPlan(userId, draft, confirmation, true);
    if (!result.receipt) {
      throw new ConflictException('Questrade writer unavailable.');
    }
    return { ...result.receipt, restored: true as const };
  }

  private validateConfirmation(confirmation: {
    digest: string;
    confirmNegativeBalance: boolean;
  }) {
    if (
      !confirmation ||
      typeof confirmation.digest !== 'string' ||
      !HASH.test(confirmation.digest) ||
      typeof confirmation.confirmNegativeBalance !== 'boolean'
    ) {
      throw new BadRequestException('Invalid Questrade confirmation.');
    }
  }

  private async withPlan(
    userId: string,
    draft: QuestradeDraft,
    confirmation?: {
      digest: string;
      confirmNegativeBalance: boolean;
    },
    execute = false
  ) {
    if (
      !userId ||
      !draft.accountId ||
      draft.mode !== 'FINANCIAL_DRAFT' ||
      draft.datePolicy !== 'OPERATION_DATE' ||
      !HASH.test(draft.selectionDigest) ||
      !draft.operations.length ||
      draft.operations.length > 5000
    ) {
      throw new BadRequestException('Invalid Questrade financial draft.');
    }
    return this.boundary.run(
      { userId, accountId: draft.accountId },
      async (tx) => {
        const state = await tx.read(draft);
        if (
          state.snapshot.userId !== userId ||
          state.snapshot.accountId !== draft.accountId ||
          state.ledger.currency !== draft.currency ||
          state.ledger.revision !== draft.accountRevision ||
          !Number.isSafeInteger(state.ledger.revision) ||
          state.ledger.revision < 0 ||
          !Number.isSafeInteger(state.ledger.lastSequence) ||
          state.ledger.lastSequence < 0 ||
          !/^\d{4}-\d{2}-\d{2}$/.test(state.ledger.openingDate) ||
          draft.operations.some(
            (op) => op.order.date < state.ledger.openingDate
          ) ||
          !HASH.test(state.ledgerDigest) ||
          !HASH.test(state.profileDigest)
        ) {
          throw new ConflictException(
            'Questrade account or accounting state changed. Preview again.'
          );
        }
        const reconciliation = reconcileQuestradeDraft(
          draft,
          state.snapshot,
          this.outputFingerprint
        );
        const keys = new Set(reconciliation.newKeys);
        const operations = draft.operations.filter((op) =>
          keys.has(op.provenance.key)
        );
        const rawProjection = reconciliation.blocked
          ? null
          : await tx.project(operations);
        if (
          rawProjection &&
          typeof rawProjection.requiresNegativeBalanceConfirmation !== 'boolean'
        ) {
          throw new BadRequestException('Invalid Questrade cash projection.');
        }
        const projection = rawProjection && {
          finalBalance: new Big(rawProjection.finalBalance).toFixed(),
          minimumBalance: new Big(rawProjection.minimumBalance).toFixed(),
          requiresNegativeBalanceConfirmation:
            rawProjection.requiresNegativeBalanceConfirmation
        };
        if (
          projection &&
          (new Big(projection.minimumBalance).gt(projection.finalBalance) ||
            (projection.requiresNegativeBalanceConfirmation &&
              !new Big(projection.minimumBalance).lt(0)))
        ) {
          throw new BadRequestException(
            'Inconsistent Questrade cash projection.'
          );
        }
        const digest = hash([
          'QUESTRADE_EXECUTION_V1',
          userId,
          draft,
          state.ledger,
          state.ledgerDigest,
          state.profileDigest,
          snapshotDigest(state.snapshot),
          reconciliation,
          projection
        ]);
        if (confirmation) {
          if (confirmation.digest !== digest)
            throw new ConflictException(
              'Questrade preview changed. Preview again.'
            );
          if (reconciliation.blocked || !projection)
            throw new ConflictException(
              'Questrade reconciliation contains conflicts.'
            );
          if (
            projection.requiresNegativeBalanceConfirmation &&
            !confirmation.confirmNegativeBalance
          ) {
            throw new BadRequestException(
              'Confirm the Questrade cash deficit.'
            );
          }
        }
        let receipt: QuestradeWriteReceipt | undefined;
        if (execute) {
          if (!confirmation || !projection || !tx.persist) {
            throw new ConflictException('Questrade writer unavailable.');
          }
          receipt = await tx.persist(
            operations,
            projection,
            confirmation.confirmNegativeBalance
          );
        }
        return {
          ...(receipt ? { receipt } : {}),
          mode: 'EXECUTION_PREVIEW' as const,
          executionAllowed: false as const,
          digest,
          reconciliation,
          projection,
          checked: confirmation !== undefined
        };
      }
    );
  }
}
