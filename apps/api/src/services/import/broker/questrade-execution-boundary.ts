import { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';

import {
  BadRequestException,
  ConflictException,
  Injectable
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Big } from 'big.js';
import { createHash } from 'node:crypto';

import type {
  QuestradeExecutionBoundary,
  QuestradeExecutionTransaction
} from './questrade-execution-coordinator';
import type { QuestradeFinancialOperation } from './questrade-financial-planner';
import { persistQuestradeOperations } from './questrade-financial-writer';
import { QuestradeProfileFreshnessService } from './questrade-profile-freshness.service';
import { QuestradePrismaReconciliationReader } from './questrade-reconciliation-reader';

function canonical(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Prisma.Decimal.isDecimal(value)) return value.toFixed();
  if (typeof value === 'bigint') return value.toString();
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

function digest(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
}

function identifierKey(identifier: { dataSource: string; symbol: string }) {
  return JSON.stringify([identifier.dataSource, identifier.symbol]);
}

export function questradeCashEntries(
  operations: readonly QuestradeFinancialOperation[]
) {
  return operations.map((operation) => ({
    reference: operation.provenance.cashReference,
    event: {
      type: 'MOVEMENT' as const,
      date: operation.cash.operationDate,
      amount: operation.cash.amount,
      fee: operation.cash.fee
    }
  }));
}

/** Alternative projection, not a certified historical execution order. */
export function questradePrudentOrder(
  operations: readonly QuestradeFinancialOperation[],
  unverifiedDays: readonly string[]
): QuestradeFinancialOperation[] {
  const ambiguous = new Set(unverifiedDays);

  return operations
    .map((operation, index) => ({ operation, index }))
    .sort((left, right) => {
      const a = left.operation;
      const b = right.operation;

      const day = a.order.date.localeCompare(b.order.date);
      if (day) return day;

      if (ambiguous.has(a.order.date)) {
        const debitA = new Big(a.cash.amount).lt(0);
        const debitB = new Big(b.cash.amount).lt(0);

        if (debitA !== debitB) return debitA ? -1 : 1;
      }

      return left.index - right.index;
    })
    .map(({ operation }) => operation);
}

/** Internal adapter. No writer, provider requests or notifications. */
@Injectable()
export class QuestradePrismaExecutionBoundary implements QuestradeExecutionBoundary {
  constructor(
    private readonly cash: CashManagementService,
    private readonly market: MarketDataService,
    private readonly freshness: QuestradeProfileFreshnessService
  ) {}

  async run<T>(
    scope: { userId: string; accountId: string },
    callback: (tx: QuestradeExecutionTransaction) => Promise<T>
  ): Promise<T> {
    return this.cash.runInAccounts(
      {
        accountIds: [scope.accountId],
        lockUser: true,
        userId: scope.userId
      },
      async (transaction, [account]) => {
        let lockedBases: Awaited<
          ReturnType<MarketDataService['captureImportProfileBases']>
        > = [];
        let readCompleted = false;
        let persisted = false;
        let projectedOperations:
          readonly QuestradeFinancialOperation[] | undefined;
        let existingDays = new Set<string>();
        let unverifiedDays: readonly string[] = [];

        return callback({
          read: async (draft) => {
            if (
              readCompleted ||
              draft.accountId !== scope.accountId ||
              draft.currency !== account.currency
            ) {
              throw new ConflictException(
                'Invalid Questrade transaction scope.'
              );
            }

            const state = await transaction.accountCashState.findUnique({
              where: {
                accountId_userId: {
                  accountId: scope.accountId,
                  userId: scope.userId
                }
              },
              include: {
                events: {
                  orderBy: [{ date: 'asc' }, { sequence: 'asc' }]
                }
              }
            });

            if (!state) {
              throw new BadRequestException(
                'Enable Cash Management before importing Questrade.'
              );
            }

            if (state.currency !== account.currency) {
              throw new ConflictException(
                'Questrade account currency changed.'
              );
            }

            const balances = await transaction.accountBalance.findMany({
              where: scope,
              orderBy: [{ date: 'asc' }, { id: 'asc' }]
            });

            const identifiers = [
              ...new Map(
                draft.operations.map(({ listing }) => [
                  identifierKey(listing),
                  {
                    dataSource: listing.dataSource,
                    symbol: listing.symbol
                  }
                ])
              ).values()
            ].sort((a, b) => identifierKey(a).localeCompare(identifierKey(b)));

            const bases = await this.market.captureImportProfileBases(
              identifiers,
              transaction
            );

            const basisKeys = new Set(bases.map(identifierKey));

            if (
              bases.length !== identifiers.length ||
              basisKeys.size !== identifiers.length ||
              identifiers.some(
                (identifier) => !basisKeys.has(identifierKey(identifier))
              )
            ) {
              throw new ConflictException(
                'Incomplete Questrade profile basis.'
              );
            }

            const profiles = await this.market.lockImportedProfiles(
              transaction,
              bases,
              scope.userId
            );

            // The coordinated locks are held, but the Serializable
            // snapshot may predate their acquisition.
            await this.freshness.assertCurrent(bases);
            lockedBases = bases;

            const profileByIdentifier = new Map(
              [...profiles.values()]
                .filter((profile) => profile !== null)
                .map((profile) => [identifierKey(profile), profile])
            );

            for (const operation of draft.operations) {
              const profile = profileByIdentifier.get(
                identifierKey(operation.listing)
              );

              if (
                (profile?.id ?? null) !== operation.existingProfileId ||
                (profile &&
                  (!profile.isActive ||
                    profile.currency !== draft.currency ||
                    (profile.assetSubClass !== null &&
                      profile.assetSubClass !==
                        operation.listing.assetSubClass)))
              ) {
                throw new ConflictException(
                  'Questrade instrument changed. Preview again.'
                );
              }
            }

            const snapshot = await new QuestradePrismaReconciliationReader(
              transaction
            ).read(scope.userId, draft);

            const sortedBases = [...bases].sort((a, b) =>
              identifierKey(a).localeCompare(identifierKey(b))
            );

            const profileEvidence = identifiers.map((identifier) => ({
              identifier,
              profile:
                profileByIdentifier.get(identifierKey(identifier)) ?? null
            }));

            const result = {
              snapshot,
              ledger: {
                currency: state.currency,
                openingDate: state.openingDate.toISOString().slice(0, 10),
                revision: state.revision,
                lastSequence: state.lastSequence
              },
              ledgerDigest: digest([
                'QUESTRADE_LEDGER_V1',
                scope,
                account,
                state,
                balances
              ]),
              profileDigest: digest([
                'QUESTRADE_PROFILE_V1',
                sortedBases,
                profileEvidence
              ])
            };

            existingDays = new Set(
              state.events.map((event) => event.date.toISOString().slice(0, 10))
            );
            unverifiedDays = [...draft.sameDayOrderUnverified];
            readCompleted = true;

            return result;
          },

          persist: async (operations, projection, confirmed) => {
            if (
              persisted ||
              !readCompleted ||
              operations !== projectedOperations
            ) {
              throw new ConflictException(
                'Questrade persistence requires a checked plan.'
              );
            }
            // Fail closed until ambiguous historical interleavings are qualified.
            if (
              operations.some(
                (op) =>
                  existingDays.has(op.order.date) &&
                  unverifiedDays.includes(op.order.date)
              )
            ) {
              throw new ConflictException(
                'Questrade intraday history requires reconciliation.'
              );
            }
            persisted = true;
            return persistQuestradeOperations(
              transaction,
              this.cash,
              scope,
              operations,
              projection,
              confirmed,
              async (assetProfile) => {
                const basis = lockedBases.find(
                  (item) => identifierKey(item) === identifierKey(assetProfile)
                );
                if (!basis)
                  throw new ConflictException(
                    'Missing Questrade profile basis.'
                  );
                return this.market.createImportedProfileInTransaction({
                  transaction,
                  assetProfile,
                  basis,
                  userId: scope.userId
                });
              }
            );
          },

          project: async (operations) => {
            if (!readCompleted) {
              throw new ConflictException(
                'Read Questrade state before projecting cash.'
              );
            }

            projectedOperations = operations;
            const normal = await this.cash.projectBrokerBatch(
              transaction,
              scope,
              questradeCashEntries(operations)
            );

            const prudent = questradePrudentOrder(operations, unverifiedDays);

            if (
              prudent.every(
                (operation, index) => operation === operations[index]
              )
            ) {
              return normal;
            }

            const alternative = await this.cash.projectBrokerBatch(
              transaction,
              scope,
              questradeCashEntries(prudent)
            );

            if (!new Big(normal.finalBalance).eq(alternative.finalBalance)) {
              throw new ConflictException(
                'Inconsistent Questrade cash projection.'
              );
            }

            return {
              finalBalance: normal.finalBalance,
              minimumBalance: new Big(normal.minimumBalance).lt(
                alternative.minimumBalance
              )
                ? normal.minimumBalance
                : alternative.minimumBalance,
              requiresNegativeBalanceConfirmation:
                normal.requiresNegativeBalanceConfirmation ||
                alternative.requiresNegativeBalanceConfirmation
            };
          }
        });
      },
      Prisma.TransactionIsolationLevel.Serializable
    );
  }
}
