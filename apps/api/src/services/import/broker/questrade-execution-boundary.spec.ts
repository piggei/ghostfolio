import type { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';
import type { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';

import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';

import {
  QuestradePrismaExecutionBoundary,
  questradeCashEntries,
  questradePrudentOrder
} from './questrade-execution-boundary';
import { QuestradeExecutionCoordinator } from './questrade-execution-coordinator';
import type { QuestradeFinancialOperation } from './questrade-financial-planner';
import { QuestradeProfileFreshnessService } from './questrade-profile-freshness.service';

const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');

const scope = {
  userId: 'owner',
  accountId: 'target'
};

function operation(
  id: string,
  amount: string,
  date = '2026-10-02'
): QuestradeFinancialOperation {
  const key = hash(id);
  const type = amount.startsWith('-') ? 'BUY' : 'SELL';
  const gross = amount;
  const price = amount.replace(/^-/, '');

  return {
    rowHash: key,
    sourceLine: 2,
    sourceTimestamp: date,
    settlementTimestamp: date,
    listing: {
      key: hash('listing'),
      dataSource: 'YAHOO',
      symbol: 'XIC.TO',
      currency: 'CAD',
      exchange: 'TOR',
      name: 'Test ETF',
      assetSubClass: 'ETF'
    },
    existingProfileId: null,
    order: {
      type,
      date,
      currency: 'CAD',
      quantity: '1',
      unitPrice: price,
      fee: '0',
      tax: '0'
    },
    gross,
    cash: {
      type: 'MOVEMENT',
      operationDate: date,
      settlementDate: date,
      amount,
      fee: '0'
    },
    provenance: {
      key,
      fingerprint: key,
      cashReference: `broker:${key}`,
      details: {
        identitySource: 'ROW_HASH',
        orderIdentity: '',
        operationDate: date,
        valueDate: date,
        currency: 'CAD',
        sourceType: type === 'BUY' ? 'Buy' : 'Sell',
        amount: gross,
        originalAmount: '0',
        netAmount: amount,
        commission: '0',
        sourceTimestamp: date,
        settlementTimestamp: date
      }
    }
  };
}

function setup() {
  const transaction = {
    account: {
      findUnique: jest.fn().mockResolvedValue({
        id: scope.accountId
      })
    },
    accountCashState: {
      findUnique: jest.fn().mockResolvedValue({
        ...scope,
        currency: 'CAD',
        openingDate: new Date('2026-10-01T00:00:00Z'),
        openingBalance: new Prisma.Decimal(100),
        revision: 7,
        lastSequence: 0,
        events: []
      })
    },
    accountBalance: {
      findMany: jest.fn().mockResolvedValue([])
    },
    brokerImportRecord: {
      findMany: jest.fn().mockResolvedValue([])
    },
    order: {
      findMany: jest.fn().mockResolvedValue([])
    },
    cashEvent: {
      findMany: jest.fn().mockResolvedValue([])
    }
  };

  const account = {
    id: scope.accountId,
    currency: 'CAD'
  };

  const runInAccounts = jest.fn(
    async (
      _scope: unknown,
      callback: (
        tx: typeof transaction,
        accounts: (typeof account)[]
      ) => Promise<unknown>,
      _isolation: unknown
    ) => callback(transaction, [account])
  );

  const projectBrokerBatch = jest.fn().mockResolvedValue({
    finalBalance: '200',
    minimumBalance: '100',
    requiresNegativeBalanceConfirmation: false
  });

  const bases = [
    {
      dataSource: 'YAHOO',
      symbol: 'XIC.TO'
    }
  ];

  const captureImportProfileBases = jest.fn().mockResolvedValue(bases);

  const lockImportedProfiles = jest.fn().mockResolvedValue(new Map());

  const cash = {
    runInAccounts,
    projectBrokerBatch
  };

  const market = {
    captureImportProfileBases,
    lockImportedProfiles
  };

  const freshness = {
    assertCurrent: jest.fn().mockResolvedValue(undefined)
  };

  const boundary = new QuestradePrismaExecutionBoundary(
    cash as unknown as CashManagementService,
    market as unknown as MarketDataService,
    freshness as unknown as QuestradeProfileFreshnessService
  );

  const operations = [operation('sell', '500'), operation('buy', '-400')];

  const draft = {
    format: 'QUESTRADE_ACCOUNT_ACTIVITY',
    mode: 'FINANCIAL_DRAFT' as const,
    executionAllowed: false as const,
    accountingCoverage: 'UNVERIFIED' as const,
    accountId: scope.accountId,
    accountRevision: 7,
    currency: 'CAD',
    groupKey: hash('group'),
    selectionDigest: hash('selection'),
    datePolicy: 'OPERATION_DATE' as const,
    operations,
    sameDayOrderUnverified: ['2026-10-02'],
    totals: {
      observedNet: '100',
      candidateGross: '100',
      candidateFee: '0',
      candidateNet: '100',
      excludedNet: '0',
      unresolvedNet: '0'
    }
  };

  const fingerprint = jest.fn(() => hash('output'));

  const coordinator = new QuestradeExecutionCoordinator(boundary, fingerprint);

  return {
    transaction,
    account,
    bases,
    cash,
    market,
    freshness,
    boundary,
    draft,
    coordinator
  };
}

describe('Questrade cash entry conversion', () => {
  it('preserves the exact net amount and operation date', () => {
    const op = operation('buy', '-824.95');

    expect(questradeCashEntries([op])).toEqual([
      {
        reference: op.provenance.cashReference,
        event: {
          type: 'MOVEMENT',
          date: '2026-10-02',
          amount: '-824.95',
          fee: '0'
        }
      }
    ]);
  });

  it('does not classify trades as external capital', () => {
    const [entry] = questradeCashEntries([operation('sell', '437')]);

    expect(entry.event).not.toHaveProperty('economicClassification');
  });

  it('preserves an empty batch', () => {
    expect(questradeCashEntries([])).toEqual([]);
  });
});

describe('Questrade prudent intraday order', () => {
  it('places debits before credits on ambiguous days', () => {
    const credit = operation('credit', '500');
    const debit = operation('debit', '-400');

    expect(questradePrudentOrder([credit, debit], ['2026-10-02'])).toEqual([
      debit,
      credit
    ]);
  });

  it('preserves verified intraday order', () => {
    const credit = operation('credit', '500');
    const debit = operation('debit', '-400');

    expect(questradePrudentOrder([credit, debit], [])).toEqual([credit, debit]);
  });

  it('does not move operations between civil dates', () => {
    const first = operation('first', '500', '2026-10-02');
    const second = operation('second', '-400', '2026-10-03');

    expect(
      questradePrudentOrder([first, second], ['2026-10-02', '2026-10-03'])
    ).toEqual([first, second]);
  });

  it('preserves relative order within debit and credit groups', () => {
    const a = operation('a', '500');
    const b = operation('b', '-400');
    const c = operation('c', '300');
    const d = operation('d', '-200');

    expect(questradePrudentOrder([a, b, c, d], ['2026-10-02'])).toEqual([
      b,
      d,
      a,
      c
    ]);
  });

  it('does not mutate the original financial plan', () => {
    const credit = operation('credit', '500');
    const debit = operation('debit', '-400');

    const input = Object.freeze([credit, debit]);

    questradePrudentOrder(input, ['2026-10-02']);

    expect(input).toEqual([credit, debit]);
  });
});

describe('Questrade Prisma execution boundary', () => {
  it('uses Serializable isolation and user-wide locking', async () => {
    const s = setup();

    await s.coordinator.inspect(scope.userId, s.draft);

    expect(s.cash.runInAccounts).toHaveBeenCalledWith(
      {
        accountIds: [scope.accountId],
        lockUser: true,
        userId: scope.userId
      },
      expect.any(Function),
      Prisma.TransactionIsolationLevel.Serializable
    );
  });

  it('shares the same transaction with profile and cash services', async () => {
    const s = setup();

    await s.coordinator.inspect(scope.userId, s.draft);

    expect(s.market.captureImportProfileBases).toHaveBeenCalledWith(
      [
        {
          dataSource: 'YAHOO',
          symbol: 'XIC.TO'
        }
      ],
      s.transaction
    );

    expect(s.market.lockImportedProfiles).toHaveBeenCalledWith(
      s.transaction,
      s.bases,
      scope.userId
    );

    for (const call of s.cash.projectBrokerBatch.mock.calls) {
      expect(call[0]).toBe(s.transaction);
      expect(call[1]).toEqual(scope);
    }
  });

  it('returns stable digests for unchanged database state', async () => {
    const s = setup();

    const first = await s.coordinator.inspect(scope.userId, s.draft);

    const second = await s.coordinator.inspect(scope.userId, s.draft);

    expect(first.digest).toBe(second.digest);
    expect(first.executionAllowed).toBe(false);
  });

  it('rejects a destination without Cash Management', async () => {
    const s = setup();

    s.transaction.accountCashState.findUnique.mockResolvedValueOnce(null);

    await expect(s.coordinator.inspect(scope.userId, s.draft)).rejects.toThrow(
      'Enable Cash Management'
    );

    expect(s.cash.projectBrokerBatch).not.toHaveBeenCalled();
  });

  it('rejects a changed destination currency', async () => {
    const s = setup();

    s.account.currency = 'USD';

    await expect(
      s.coordinator.inspect(scope.userId, s.draft)
    ).rejects.toThrow();

    expect(s.cash.projectBrokerBatch).not.toHaveBeenCalled();
  });

  it('rejects an incomplete profile basis', async () => {
    const s = setup();

    s.market.captureImportProfileBases.mockResolvedValueOnce([]);

    await expect(s.coordinator.inspect(scope.userId, s.draft)).rejects.toThrow(
      'Incomplete Questrade profile basis'
    );
  });

  it('rejects a profile created after instrument selection', async () => {
    const s = setup();

    s.market.lockImportedProfiles.mockResolvedValueOnce(
      new Map([
        [
          'profile',
          {
            id: 'new-profile',
            dataSource: 'YAHOO',
            symbol: 'XIC.TO',
            currency: 'CAD',
            isActive: true,
            assetSubClass: 'ETF'
          }
        ]
      ])
    );

    await expect(s.coordinator.inspect(scope.userId, s.draft)).rejects.toThrow(
      'Questrade instrument changed'
    );
  });

  it('requires confirmation for the prudent intraday deficit', async () => {
    const s = setup();

    s.cash.projectBrokerBatch
      .mockResolvedValueOnce({
        finalBalance: '200',
        minimumBalance: '100',
        requiresNegativeBalanceConfirmation: false
      })
      .mockResolvedValueOnce({
        finalBalance: '200',
        minimumBalance: '-300',
        requiresNegativeBalanceConfirmation: true
      });

    const plan = await s.coordinator.inspect(scope.userId, s.draft);

    expect(plan.projection).toEqual({
      finalBalance: '200',
      minimumBalance: '-300',
      requiresNegativeBalanceConfirmation: true
    });

    expect(s.cash.projectBrokerBatch).toHaveBeenCalledTimes(2);
  });

  it('rejects inconsistent final balances between projections', async () => {
    const s = setup();

    s.cash.projectBrokerBatch.mockResolvedValueOnce({
      finalBalance: '200',
      minimumBalance: '100',
      requiresNegativeBalanceConfirmation: false
    });

    s.cash.projectBrokerBatch.mockResolvedValueOnce({
      finalBalance: '201',
      minimumBalance: '-300',
      requiresNegativeBalanceConfirmation: true
    });

    await expect(s.coordinator.inspect(scope.userId, s.draft)).rejects.toThrow(
      'Inconsistent Questrade cash projection'
    );
  });

  it('rejects projection before reading the financial state', async () => {
    const s = setup();

    await expect(s.boundary.run(scope, (tx) => tx.project([]))).rejects.toThrow(
      'Read Questrade state'
    );
  });

  it('invalidates confirmation after a ledger change', async () => {
    const s = setup();

    const plan = await s.coordinator.inspect(scope.userId, s.draft);

    s.transaction.accountBalance.findMany.mockResolvedValue([
      {
        id: 'projection',
        date: new Date('2026-10-01T00:00:00Z'),
        value: 101
      }
    ]);

    await expect(
      s.coordinator.recheck(scope.userId, s.draft, {
        digest: plan.digest,
        confirmNegativeBalance: true
      })
    ).rejects.toThrow('Questrade preview changed');
  });

  it('invalidates confirmation after a profile basis change', async () => {
    const s = setup();

    const plan = await s.coordinator.inspect(scope.userId, s.draft);

    s.market.captureImportProfileBases.mockResolvedValue([
      {
        ...s.bases[0],
        testGeneration: 2
      }
    ]);

    await expect(
      s.coordinator.recheck(scope.userId, s.draft, {
        digest: plan.digest,
        confirmNegativeBalance: true
      })
    ).rejects.toThrow('Questrade preview changed');
  });
});
