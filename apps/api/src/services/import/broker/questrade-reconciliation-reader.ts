import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import type {
  QuestradeReconciliationDraft,
  QuestradeReconciliationSnapshot
} from './questrade-reconciliation';

/** Read-only adapter for Q05-A; pass the actual transaction client in Q05-B. */
export class QuestradePrismaReconciliationReader {
  constructor(
    private readonly prisma: Pick<
      Prisma.TransactionClient,
      'account' | 'brokerImportRecord' | 'order' | 'cashEvent'
    >
  ) {}

  async read(
    userId: string,
    draft: QuestradeReconciliationDraft
  ): Promise<QuestradeReconciliationSnapshot> {
    const accountId = draft.accountId;
    if (!userId || !accountId || draft.operations.length > 5000) {
      throw new BadRequestException(
        'Invalid Questrade reconciliation request.'
      );
    }
    const account = await this.prisma.account.findUnique({
      where: { id_userId: { id: accountId, userId } },
      select: { id: true }
    });
    if (!account) throw new NotFoundException('Destination account not found.');

    const keys = [...new Set(draft.operations.map((op) => op.provenance.key))];
    const references = [
      ...new Set(draft.operations.map((op) => op.provenance.cashReference))
    ];
    // All target records are needed to distinguish a separate already imported
    // fill from an unclaimed manual order. Across other accounts, read only
    // matching source keys/references, always restricted to this user.
    const records = await this.prisma.brokerImportRecord.findMany({
      where: {
        userId,
        OR: [
          { accountId },
          { key: { in: keys } },
          { cashReference: { in: references } }
        ]
      },
      select: {
        userId: true,
        accountId: true,
        key: true,
        fingerprint: true,
        orderId: true,
        cashReference: true,
        details: true
      },
      orderBy: [{ accountId: 'asc' }, { key: 'asc' }]
    });
    const orders = await this.prisma.order.findMany({
      where: { userId, accountId },
      select: {
        id: true,
        userId: true,
        accountId: true,
        accountUserId: true,
        date: true,
        type: true,
        quantity: true,
        unitPrice: true,
        fee: true,
        tax: true,
        currency: true,
        symbolProfileId: true,
        SymbolProfile: {
          select: { symbol: true, dataSource: true, currency: true }
        }
      },
      orderBy: { id: 'asc' }
    });
    const cash = await this.prisma.cashEvent.findMany({
      where: {
        userId,
        OR: [{ accountId }, { importReference: { in: references } }]
      },
      select: {
        userId: true,
        accountId: true,
        importReference: true,
        orderId: true,
        date: true,
        type: true,
        value: true,
        fee: true,
        economicClassification: true,
        transferId: true
      },
      orderBy: { id: 'asc' }
    });
    return { userId, accountId, records, orders, cash };
  }
}
