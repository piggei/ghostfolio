import { Big } from 'big.js';
import { createHash } from 'node:crypto';

import { QuestradeExecutionCoordinator } from './questrade-execution-coordinator';
import type {
  QuestradeExecutionBoundary,
  QuestradeExecutionState,
  QuestradeProjection
} from './questrade-execution-coordinator';
import { questradeSourceKey } from './questrade-financial-planner';
import type { QuestradeFinancialOperation } from './questrade-financial-planner';
import type {
  QuestradeReconciliationDraft,
  QuestradeReconciliationSnapshot,
  QuestradeStoredOrder,
  QuestradeStoredCash
} from './questrade-reconciliation';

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
function reconciliationDraft(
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

function setup() {
  const draft = {
    ...reconciliationDraft(operation()),
    format: 'QUESTRADE_ACCOUNT_ACTIVITY',
    mode: 'FINANCIAL_DRAFT' as const,
    executionAllowed: false as const,
    accountingCoverage: 'UNVERIFIED' as const,
    groupKey: hash('group'),
    accountRevision: 7,
    selectionDigest: hash('selection'),
    datePolicy: 'OPERATION_DATE' as const,
    sameDayOrderUnverified: []
  };
  const state: QuestradeExecutionState = {
    snapshot: empty(),
    ledger: {
      currency: 'CAD',
      openingDate: '2026-01-01',
      revision: 7,
      lastSequence: 4
    },
    ledgerDigest: hash('ledger'),
    profileDigest: hash('profiles')
  };
  const projection: QuestradeProjection = {
    finalBalance: '600',
    minimumBalance: '600',
    requiresNegativeBalanceConfirmation: false
  };
  const read = jest.fn(async () => state);
  const project = jest.fn<
    Promise<typeof projection>,
    [readonly QuestradeFinancialOperation[]]
  >(async () => projection);
  const scopes: unknown[] = [];
  const boundary: QuestradeExecutionBoundary = {
    async run(scope, callback) {
      scopes.push(scope);
      return callback({ read, project });
    }
  };
  const coordinator = new QuestradeExecutionCoordinator(boundary, fingerprint);
  return { draft, state, projection, read, project, scopes, coordinator };
}

describe('Questrade execution preview', () => {
  it('rechecks in a new boundary and never authorizes a write', async () => {
    const s = setup();
    const plan = await s.coordinator.inspect(owner, s.draft);
    expect(plan.executionAllowed).toBe(false);
    expect(plan.reconciliation.newKeys).toEqual([
      s.draft.operations[0].provenance.key
    ]);
    expect(
      await s.coordinator.recheck(owner, s.draft, {
        digest: plan.digest,
        confirmNegativeBalance: false
      })
    ).toMatchObject({ checked: true, executionAllowed: false });
    expect(s.scopes).toEqual([
      { userId: owner, accountId: target },
      { userId: owner, accountId: target }
    ]);
    expect(s.read).toHaveBeenCalledTimes(2);
    expect(s.project).toHaveBeenCalledWith(s.draft.operations);
  });
  it.each(['ledgerDigest', 'profileDigest'] as const)(
    'rejects changed %s',
    async (field) => {
      const s = setup();
      const plan = await s.coordinator.inspect(owner, s.draft);
      s.state[field] = hash('changed');
      await expect(
        s.coordinator.recheck(owner, s.draft, {
          digest: plan.digest,
          confirmNegativeBalance: false
        })
      ).rejects.toThrow();
    }
  );
  it('rejects changed revision', async () => {
    const s = setup();
    s.state.ledger.revision++;
    await expect(s.coordinator.inspect(owner, s.draft)).rejects.toThrow();
  });
  it('rejects cross-user state', async () => {
    const s = setup();
    s.state.snapshot.userId = 'other';
    await expect(s.coordinator.inspect(owner, s.draft)).rejects.toThrow();
  });
  it('rejects changed projection even with confirmation', async () => {
    const s = setup();
    const plan = await s.coordinator.inspect(owner, s.draft);
    s.projection.minimumBalance = '500';
    await expect(
      s.coordinator.recheck(owner, s.draft, {
        digest: plan.digest,
        confirmNegativeBalance: true
      })
    ).rejects.toThrow();
  });
  it('requires explicit deficit confirmation', async () => {
    const s = setup();
    Object.assign(s.projection, {
      minimumBalance: '-20',
      requiresNegativeBalanceConfirmation: true
    });
    const plan = await s.coordinator.inspect(owner, s.draft);
    await expect(
      s.coordinator.recheck(owner, s.draft, {
        digest: plan.digest,
        confirmNegativeBalance: false
      })
    ).rejects.toThrow();
    await expect(
      s.coordinator.recheck(owner, s.draft, {
        digest: plan.digest,
        confirmNegativeBalance: true
      })
    ).resolves.toMatchObject({ checked: true, executionAllowed: false });
  });
  it('does not project a cross-account conflict', async () => {
    const s = setup();
    const op = s.draft.operations[0];
    s.state.snapshot.records.push({
      userId: owner,
      accountId: 'other',
      key: op.provenance.key,
      fingerprint: op.rowHash,
      orderId: null,
      cashReference: op.provenance.cashReference,
      details: op.provenance.details
    });
    const plan = await s.coordinator.inspect(owner, s.draft);
    expect(plan.reconciliation.blocked).toBe(true);
    expect(plan.projection).toBeNull();
    expect(s.project).not.toHaveBeenCalled();
    await expect(
      s.coordinator.recheck(owner, s.draft, {
        digest: plan.digest,
        confirmNegativeBalance: true
      })
    ).rejects.toThrow();
  });
  it('rejects a malformed confirmation before opening a boundary', async () => {
    const s = setup();
    await expect(
      s.coordinator.recheck(owner, s.draft, {
        digest: 'bad',
        confirmNegativeBalance: false
      })
    ).rejects.toThrow();
    expect(s.scopes).toEqual([]);
  });
  it('rejects changed financial input', async () => {
    const s = setup();
    const plan = await s.coordinator.inspect(owner, s.draft);
    s.draft.selectionDigest = hash('different selection');
    await expect(
      s.coordinator.recheck(owner, s.draft, {
        digest: plan.digest,
        confirmNegativeBalance: false
      })
    ).rejects.toThrow();
  });
});
