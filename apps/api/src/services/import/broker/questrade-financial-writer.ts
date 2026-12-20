import type { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';

import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { Big } from 'big.js';

import { brokerOutputFingerprint } from './broker-output-fingerprint';
import type {
  QuestradeProjection,
  QuestradeWriteReceipt
} from './questrade-execution-coordinator';
import {
  questradeOrderNumber,
  type QuestradeFinancialOperation
} from './questrade-financial-planner';

/** Internal only: caller owns the account, user and coordinated profile locks. */
export async function persistQuestradeOperations(
  tx: Prisma.TransactionClient,
  cash: CashManagementService,
  scope: { accountId: string; userId: string },
  operations: readonly QuestradeFinancialOperation[],
  projection: QuestradeProjection,
  confirmed: boolean,
  createProfile: (
    data: Prisma.SymbolProfileCreateInput
  ) => Promise<{ id: string }>
): Promise<QuestradeWriteReceipt> {
  const receipt: QuestradeWriteReceipt = {
    imported: 0,
    orderIds: [],
    createdProfileIds: []
  };
  if (projection.requiresNegativeBalanceConfirmation && !confirmed) {
    throw new ConflictException('Questrade cash deficit not confirmed.');
  }
  if (!operations.length) return receipt;
  const profiles = new Map<string, string>();
  const entries: Parameters<CashManagementService['importBrokerBatch']>[2] = [];
  for (const op of operations) {
    const key = JSON.stringify([op.listing.dataSource, op.listing.symbol]);
    let profileId = profiles.get(key);
    if (!profileId) {
      if (op.existingProfileId) {
        profileId = op.existingProfileId;
      } else {
        const profile = await createProfile({
          dataSource: op.listing.dataSource,
          symbol: op.listing.symbol,
          currency: op.listing.currency,
          name: op.listing.name,
          assetSubClass: op.listing.assetSubClass,
          ...(op.listing.assetSubClass === 'STOCK'
            ? { assetClass: 'EQUITY' as const }
            : {})
        });
        profileId = profile.id;
        receipt.createdProfileIds.push(profileId);
      }
      profiles.set(key, profileId);
    }
    const order = await tx.order.create({
      data: {
        ...scope,
        accountUserId: scope.userId,
        symbolProfileId: profileId,
        currency: op.order.currency,
        date: new Date(`${op.order.date}T00:00:00Z`),
        type: op.order.type,
        quantity: questradeOrderNumber(op.order.quantity),
        unitPrice: questradeOrderNumber(op.order.unitPrice),
        fee: questradeOrderNumber(op.order.fee),
        tax: questradeOrderNumber(op.order.tax),
        comment: 'Questrade CSV'
      },
      include: { SymbolProfile: true }
    });
    receipt.orderIds.push(order.id);
    entries.push({
      reference: op.provenance.cashReference,
      orderId: order.id,
      event: {
        type: 'MOVEMENT' as const,
        date: op.cash.operationDate,
        amount: op.cash.amount,
        fee: op.cash.fee
      }
    });
  }
  const actual = await cash.importBrokerBatch(
    tx,
    scope,
    entries,
    false,
    confirmed
  );
  if (
    !new Big(actual.finalBalance).eq(projection.finalBalance) ||
    new Big(actual.minimumBalance).lt(projection.minimumBalance)
  ) {
    throw new ConflictException('Questrade persisted projection changed.');
  }
  for (const [index, op] of operations.entries()) {
    const order = await tx.order.findUniqueOrThrow({
      where: { id: receipt.orderIds[index] },
      include: { SymbolProfile: true }
    });
    const event = await tx.cashEvent.findFirstOrThrow({
      where: {
        ...scope,
        importReference: op.provenance.cashReference,
        orderId: order.id
      }
    });
    await tx.brokerImportRecord.create({
      data: {
        ...scope,
        key: op.provenance.key,
        fingerprint: op.provenance.fingerprint,
        cashReference: op.provenance.cashReference,
        orderId: order.id,
        details: {
          ...op.provenance.details,
          outputFingerprint: brokerOutputFingerprint(order, event)
        }
      }
    });
  }
  receipt.imported = operations.length;
  return receipt;
}
