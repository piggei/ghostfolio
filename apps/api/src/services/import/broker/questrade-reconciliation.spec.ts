import { Big } from 'big.js';
import { createHash } from 'node:crypto';

import {
  buildQuestradeFinancialDraft,
  questradeSourceKey
} from './questrade-financial-planner';
import type { QuestradeFinancialOperation } from './questrade-financial-planner';
import { QuestradeInstrumentResolver } from './questrade-instrument-resolver';
import { QuestradePreviewCoordinator } from './questrade-preview';
import { reconcileQuestradeDraft } from './questrade-reconciliation';
import type {
  QuestradeReconciliationDraft,
  QuestradeReconciliationSnapshot,
  QuestradeStoredOrder,
  QuestradeStoredCash,
  QuestradeStoredRecord
} from './questrade-reconciliation';
import { QuestradePrismaReconciliationReader } from './questrade-reconciliation-reader';
import { QUESTRADE_COLUMNS, QuestradeAdapter } from './questrade.adapter';

const owner = 'owner';
const target = 'target';
const hash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Test oracle for the baseline brokerOutputFingerprint shape. Production
// reconciliation receives the actual shared fingerprint function from Q05-B.
const fingerprint = (order: QuestradeStoredOrder, event: QuestradeStoredCash) =>
  hash({
    order: {
      date: order.date.toISOString(),
      type: order.type,
      quantity: order.quantity,
      unitPrice: order.unitPrice,
      fee: order.fee,
      tax: order.tax ?? 0,
      currency: order.currency,
      symbol: order.SymbolProfile.symbol,
      dataSource: order.SymbolProfile.dataSource
    },
    event: {
      date: event.date.toISOString(),
      amount: event.value.toString(),
      fee: event.fee.toString(),
      linked: !!event.orderId,
      classification: event.economicClassification ?? null
    }
  });

function operation(
  id = 'fill-1',
  quantity = '10',
  unitPrice = '40',
  fee = '0',
  type: 'BUY' | 'SELL' = 'BUY'
): QuestradeFinancialOperation {
  const rowHash = hash(id);
  const key = questradeSourceKey('00000000', rowHash);
  const gross = new Big(quantity)
    .mul(unitPrice)
    .mul(type === 'BUY' ? -1 : 1)
    .round(2)
    .toFixed();
  const net = new Big(gross).minus(fee).toFixed();
  return {
    rowHash,
    sourceLine: 2,
    sourceTimestamp: '2026-01-02',
    settlementTimestamp: '2026-01-05',
    listing: {
      key: hash('listing'),
      dataSource: 'YAHOO',
      symbol: 'XIC.TO',
      currency: 'CAD',
      exchange: 'TOR',
      name: 'iShares Core ETF',
      assetSubClass: 'ETF'
    },
    existingProfileId: 'profile',
    order: {
      type,
      date: '2026-01-02',
      currency: 'CAD',
      quantity,
      unitPrice,
      fee,
      tax: '0'
    },
    gross,
    cash: {
      type: 'MOVEMENT',
      operationDate: '2026-01-02',
      settlementDate: '2026-01-05',
      amount: net,
      fee: '0'
    },
    provenance: {
      key,
      fingerprint: rowHash,
      cashReference: `broker:${key}`,
      details: {
        identitySource: 'ROW_HASH',
        orderIdentity: '',
        operationDate: '2026-01-02',
        valueDate: '2026-01-05',
        currency: 'CAD',
        sourceType: type === 'BUY' ? 'Buy' : 'Sell',
        amount: gross,
        originalAmount: '0',
        netAmount: net,
        commission: new Big(fee).neg().toFixed(),
        sourceTimestamp: '2026-01-02',
        settlementTimestamp: '2026-01-05'
      }
    }
  };
}
function draft(
  ...operations: QuestradeFinancialOperation[]
): QuestradeReconciliationDraft {
  const total = (f: (op: QuestradeFinancialOperation) => string) =>
    operations.reduce((sum, op) => sum.plus(f(op)), new Big(0)).toFixed();
  const candidateNet = total((op) => op.cash.amount);
  return {
    accountId: target,
    currency: 'CAD',
    operations,
    totals: {
      observedNet: candidateNet,
      candidateGross: total((op) => op.gross),
      candidateFee: total((op) => op.order.fee),
      candidateNet,
      excludedNet: '0',
      unresolvedNet: '0'
    }
  };
}
function empty(): QuestradeReconciliationSnapshot {
  return {
    userId: owner,
    accountId: target,
    records: [],
    orders: [],
    cash: []
  };
}
function stored(op = operation(), accountId = target) {
  const id = `order:${op.rowHash}`;
  const order: QuestradeStoredOrder = {
    id,
    userId: owner,
    accountId,
    accountUserId: owner,
    date: new Date(`${op.order.date}T00:00:00Z`),
    type: op.order.type,
    currency: op.order.currency,
    quantity: Number(op.order.quantity),
    unitPrice: Number(op.order.unitPrice),
    fee: Number(op.order.fee),
    tax: 0,
    symbolProfileId: op.existingProfileId ?? 'profile',
    SymbolProfile: {
      symbol: op.listing.symbol,
      dataSource: op.listing.dataSource,
      currency: op.listing.currency
    }
  };
  const event: QuestradeStoredCash = {
    userId: owner,
    accountId,
    orderId: id,
    date: new Date(`${op.cash.operationDate}T00:00:00Z`),
    importReference: op.provenance.cashReference,
    type: 'MOVEMENT',
    value: op.cash.amount,
    fee: '0',
    economicClassification: null,
    transferId: null
  };
  const record: QuestradeStoredRecord = {
    userId: owner,
    accountId,
    orderId: id,
    key: op.provenance.key,
    fingerprint: op.rowHash,
    cashReference: op.provenance.cashReference,
    details: {
      ...op.provenance.details,
      outputFingerprint: fingerprint(order, event)
    }
  };
  return { order, event, record };
}
function snapshot(
  ...items: ReturnType<typeof stored>[]
): QuestradeReconciliationSnapshot {
  return {
    ...empty(),
    records: items.map((item) => item.record),
    orders: items.map((item) => item.order),
    cash: items.map((item) => item.event)
  };
}
function status(s: QuestradeReconciliationSnapshot, op = operation()) {
  return reconcileQuestradeDraft(draft(op), s, fingerprint).results[0].status;
}

const buy =
  '2026-01-02,2026-01-05,Buy,XIC,iShares Core ETF,10,40,-400,0,-400,CAD,00000000,Trades,Margin';
const fill = buy
  .replace('2026-01-02,2026-01-05', '2026-01-03,2026-01-06')
  .replace(',10,40,-400,0,-400,', ',2,41,-82,0,-82,');
const fill2 = fill.replace(',2,41,-82,0,-82,', ',3,41,-123,0,-123,');
const sell = buy
  .replace('2026-01-02,2026-01-05,Buy', '2026-01-04,2026-01-07,Sell')
  .replace(',10,40,-400,0,-400,', ',-4,42,168,0,168,');
async function sampleDraft(...rows: string[]) {
  const csv = [QUESTRADE_COLUMNS.join(','), ...rows].join('\n');
  const groupKey = new QuestradeAdapter().parse(csv).groups[0].key;
  const coordinator = new QuestradePreviewCoordinator(
    {
      accounts: async () => [
        {
          id: target,
          name: 'Target',
          currency: 'CAD',
          cash: { currency: 'CAD', openingDate: '2025-01-01', revision: 3 }
        }
      ],
      profiles: async () => []
    },
    new QuestradeInstrumentResolver({
      search: async () => ({ status: 'OK', items: [{ symbol: 'XIC.TO' }] }),
      getListingQuote: async () => ({
        symbol: 'XIC.TO',
        currency: 'CAD',
        exchange: 'TOR',
        assetSubClass: 'ETF',
        name: 'iShares Core ETF'
      })
    })
  );
  const input = { csv, groupKey, accountId: target, useOperationDate: true };
  const initial = await coordinator.preview(input, owner);
  const symbols = Object.fromEntries(
    initial.selection!.instruments.map((item) => [
      item.key,
      item.candidates[0].key
    ])
  );
  return buildQuestradeFinancialDraft(
    await coordinator.preview({ ...input, symbols }, owner)
  );
}

describe('Questrade read-only reconciliation', () => {
  it('reconciles the actual Q01-Q04 CAD pipeline, full replay and reordered overlapping subsets', async () => {
    const full = await sampleDraft(buy, fill, fill2, sell);
    expect(reconcileQuestradeDraft(full, empty(), fingerprint)).toMatchObject({
      blocked: false,
      executionAllowed: false,
      totals: {
        candidateNet: '-437',
        newNet: '-437',
        duplicateNet: '0',
        conflictNet: '0'
      }
    });
    const prior = await sampleDraft(fill, buy);
    const partial = snapshot(...prior.operations.map((op) => stored(op)));
    const overlap = reconcileQuestradeDraft(full, partial, fingerprint);
    expect(overlap).toMatchObject({
      blocked: false,
      totals: {
        candidateNet: '-437',
        newNet: '45',
        duplicateNet: '-482',
        conflictNet: '0'
      }
    });
    expect(overlap.newKeys).toHaveLength(2);
    const persisted = snapshot(...full.operations.map((op) => stored(op)));
    const replay = reconcileQuestradeDraft(
      await sampleDraft(sell, fill2, buy, fill),
      persisted,
      fingerprint
    );
    expect(replay).toMatchObject({
      blocked: false,
      newKeys: [],
      totals: { newNet: '0', duplicateNet: '-437', conflictNet: '0' }
    });
    expect(replay.duplicateKeys).toHaveLength(4);
  });
  it('does not collapse a different source identity with identical economics', () => {
    expect(status(snapshot(stored()), operation('fill-2'))).toBe('NEW');
  });
  it('flags the same source key already imported into another destination', () => {
    expect(status(snapshot(stored(operation(), 'other')))).toBe(
      'DESTINATION_CONFLICT'
    );
  });
  it('blocks both occurrences of an ambiguous source key within the draft', () => {
    const result = reconcileQuestradeDraft(
      draft(operation(), operation()),
      empty(),
      fingerprint
    );
    expect(result.results.map((row) => row.status)).toEqual([
      'PROVENANCE_CONFLICT',
      'PROVENANCE_CONFLICT'
    ]);
    expect(result).toMatchObject({
      blocked: true,
      newKeys: [],
      totals: { newNet: '0', conflictNet: '-800' }
    });
  });
  it('blocks multiple destination records even if one of them matches', () => {
    expect(status(snapshot(stored(), stored(operation(), 'other')))).toBe(
      'DESTINATION_CONFLICT'
    );
  });
  it('rejects a conflicting stored source fingerprint or source details', () => {
    const s = snapshot(stored());
    s.records[0].fingerprint = hash('different');
    expect(status(s)).toBe('PROVENANCE_CONFLICT');
    const t = snapshot(stored());
    t.records[0].details = {
      ...(t.records[0].details as object),
      valueDate: '2026-01-06'
    };
    expect(status(t)).toBe('PROVENANCE_CONFLICT');
  });
  it('rejects reused cash references or multiple records claiming a single order', () => {
    const s = snapshot(stored());
    s.records.push({ ...s.records[0], key: hash('other') });
    expect(status(s)).toBe('PROVENANCE_CONFLICT');
    const t = snapshot(stored());
    const otherKey = hash('other');
    t.records.push({
      ...t.records[0],
      key: otherKey,
      cashReference: `broker:${otherKey}`
    });
    expect(status(t)).toBe('PROVENANCE_CONFLICT');
  });
  it.each(['orders', 'cash'] as const)(
    'blocks a deleted output in %s',
    (field) => {
      const s = snapshot(stored());
      s[field].length = 0;
      expect(status(s)).toBe('OUTPUT_MISSING');
    }
  );
  it.each(['quantity', 'unitPrice', 'fee', 'tax'] as const)(
    'detects an edited order %s',
    (field) => {
      const s = snapshot(stored());
      s.orders[0][field] += 1;
      expect(status(s)).toBe('OUTPUT_CHANGED');
    }
  );
  it('detects changed amount, date and linkage in the cash output', () => {
    const a = snapshot(stored());
    a.cash[0].value = '-399';
    expect(status(a)).toBe('OUTPUT_CHANGED');
    const b = snapshot(stored());
    b.cash[0].date = new Date('2026-01-03T00:00:00Z');
    expect(status(b)).toBe('OUTPUT_CHANGED');
    const c = snapshot(stored());
    c.cash[0].orderId = 'unrelated';
    expect(status(c)).toBe('OUTPUT_CHANGED');
  });
  it('detects changed event type or transfer association even outside the baseline output hash fields', () => {
    const a = snapshot(stored());
    a.cash[0].type = 'TRANSFER';
    expect(status(a)).toBe('OUTPUT_CHANGED');
    const b = snapshot(stored());
    b.cash[0].transferId = 'other';
    expect(status(b)).toBe('OUTPUT_CHANGED');
  });
  it('detects mismatched economics even if an output fingerprint is recomputed', () => {
    const s = snapshot(stored());
    s.orders[0].quantity = 9;
    s.records[0].details = {
      ...(s.records[0].details as object),
      outputFingerprint: fingerprint(s.orders[0], s.cash[0])
    };
    expect(status(s)).toBe('OUTPUT_CHANGED');
  });
  it('detects a changed listing choice or current profile currency', () => {
    const op = operation();
    op.listing.symbol = 'OTHER.TO';
    expect(status(snapshot(stored()), op)).toBe('OUTPUT_CHANGED');
    const s = snapshot(stored());
    s.orders[0].SymbolProfile.currency = 'USD';
    expect(status(s)).toBe('OUTPUT_CHANGED');
  });
  it('requires a valid output fingerprint and does not trust a failing fingerprint callback', () => {
    const s = snapshot(stored());
    s.records[0].details = {
      ...(s.records[0].details as object),
      outputFingerprint: ''
    };
    expect(status(s)).toBe('OUTPUT_CHANGED');
    expect(
      reconcileQuestradeDraft(draft(operation()), snapshot(stored()), () => {
        throw new Error('unavailable');
      }).results[0].status
    ).toBe('OUTPUT_CHANGED');
  });
  it('does not silently adopt a manually entered aggregate order', () => {
    const s = empty();
    s.orders.push(stored(operation('aggregate', '15')).order);
    expect(status(s)).toBe('MANUAL_MATCH');
    s.orders[0].date = new Date('2026-01-01T00:00:00Z');
    expect(status(s)).toBe('NEW');
  });
  it('does not exempt unrelated broker provenance or corrupted ROW_HASH claims from manual matching', () => {
    const a = snapshot(stored(operation('other')));
    a.records[0].details = {
      ...(a.records[0].details as object),
      identitySource: 'PROTOCOL'
    };
    expect(status(a)).toBe('MANUAL_MATCH');
    const b = snapshot(stored(operation('other')));
    b.cash.length = 0;
    expect(status(b)).toBe('MANUAL_MATCH');
  });
  it('detects an orphan broker cash reference, including other destinations', () => {
    const a = empty();
    a.cash.push(stored().event);
    expect(status(a)).toBe('ORPHAN_CASH');
    const b = empty();
    b.cash.push(stored(operation(), 'other').event);
    expect(status(b)).toBe('DESTINATION_CONFLICT');
  });
  it('does not accept an intact local record if its cash reference also exists in another account', () => {
    const s = snapshot(stored());
    s.cash.push(stored(operation(), 'other').event);
    expect(status(s)).toBe('DESTINATION_CONFLICT');
  });
  it('flags a possible unlinked cash duplicate on operation or settlement date, accounting for fees', () => {
    const s = empty();
    s.cash.push({
      ...stored().event,
      importReference: null,
      orderId: null,
      value: '-399',
      fee: '1'
    });
    expect(status(s)).toBe('MANUAL_CASH_MATCH');
    s.cash[0].date = new Date('2026-01-05T00:00:00Z');
    expect(status(s)).toBe('MANUAL_CASH_MATCH');
    s.cash[0].transferId = 'transfer';
    expect(status(s)).toBe('NEW');
  });
  it('reconciles signed conflict, duplicate and new totals separately without mutating the inputs', () => {
    const a = operation();
    const b = operation('buy-2', '2', '41');
    const c = operation('sell', '4', '42', '0', 'SELL');
    const d = draft(a, b, c);
    const s = snapshot(stored(a), stored(c, 'other'));
    const before = JSON.stringify([d, s]);
    expect(reconcileQuestradeDraft(d, s, fingerprint)).toMatchObject({
      blocked: true,
      executionAllowed: false,
      totals: {
        candidateNet: '-314',
        newNet: '-82',
        duplicateNet: '-400',
        conflictNet: '168'
      }
    });
    expect(JSON.stringify([d, s])).toBe(before);
  });
  it('rejects snapshots from another destination, mixed users and inconsistent draft totals', () => {
    const a = empty();
    a.accountId = 'other';
    expect(() => status(a)).toThrow('reconciliation scope');
    const b = snapshot(stored());
    b.records[0].userId = 'other';
    expect(() => status(b)).toThrow('reconciliation scope');
    const d = draft(operation());
    d.totals.candidateNet = '-399';
    expect(() => reconcileQuestradeDraft(d, empty(), fingerprint)).toThrow(
      'totals differ'
    );
  });
});

describe('Questrade read-only Prisma snapshot reader', () => {
  function reader() {
    const prisma = {
      account: {
        findUnique: jest.fn<Promise<{ id: string } | null>, [unknown]>(
          async () => ({ id: target })
        )
      },
      brokerImportRecord: {
        findMany: jest.fn<Promise<QuestradeStoredRecord[]>, [unknown]>(
          async () => []
        )
      },
      order: {
        findMany: jest.fn<Promise<QuestradeStoredOrder[]>, [unknown]>(
          async () => []
        )
      },
      cashEvent: {
        findMany: jest.fn<Promise<QuestradeStoredCash[]>, [unknown]>(
          async () => []
        )
      }
    };
    return {
      prisma,
      adapter: new QuestradePrismaReconciliationReader(
        prisma as unknown as ConstructorParameters<
          typeof QuestradePrismaReconciliationReader
        >[0]
      )
    };
  }
  it('reads target orders and all relevant provenance/references only within the authenticated user', async () => {
    const { prisma, adapter } = reader();
    const op = operation();
    expect(await adapter.read(owner, draft(op))).toEqual(empty());
    expect(prisma.account.findUnique).toHaveBeenCalledWith({
      where: { id_userId: { id: target, userId: owner } },
      select: { id: true }
    });
    expect(prisma.brokerImportRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: owner,
          OR: [
            { accountId: target },
            { key: { in: [op.provenance.key] } },
            { cashReference: { in: [op.provenance.cashReference] } }
          ]
        }
      })
    );
    expect(prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: owner, accountId: target } })
    );
    expect(prisma.cashEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: owner,
          OR: [
            { accountId: target },
            { importReference: { in: [op.provenance.cashReference] } }
          ]
        }
      })
    );
  });
  it('rejects an unauthorized account before reading any financial data', async () => {
    const { prisma, adapter } = reader();
    prisma.account.findUnique.mockResolvedValue(null);
    await expect(adapter.read(owner, draft(operation()))).rejects.toThrow(
      'Destination account not found'
    );
    expect(prisma.brokerImportRecord.findMany).not.toHaveBeenCalled();
    expect(prisma.order.findMany).not.toHaveBeenCalled();
    expect(prisma.cashEvent.findMany).not.toHaveBeenCalled();
  });
});
