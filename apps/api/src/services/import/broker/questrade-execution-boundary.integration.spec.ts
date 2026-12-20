import { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';
import { ExportService } from '@ghostfolio/api/app/endpoints/export/export.service';
import type { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { MarketDataService } from '@ghostfolio/api/services/market-data/market-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';

import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { Big } from 'big.js';
import { createHash, randomUUID } from 'node:crypto';

import { PortfolioRestoreDto } from '../portfolio-restore.dto';
import { PortfolioRestoreService } from '../portfolio-restore.service';
import { brokerOutputFingerprint } from './broker-output-fingerprint';
import { QuestradePrismaExecutionBoundary } from './questrade-execution-boundary';
import { QuestradeExecutionCoordinator } from './questrade-execution-coordinator';
import type { QuestradeFinancialOperation } from './questrade-financial-planner';
import { QuestradeProfileFreshnessService } from './questrade-profile-freshness.service';

const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');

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

const databaseUrl = process.env.CASH_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

describeDatabase('Questrade execution boundary with PostgreSQL', () => {
  let prisma: PrismaService;
  let cash: CashManagementService;
  let market: MarketDataService;
  let freshness: QuestradeProfileFreshnessService;
  let boundary: QuestradePrismaExecutionBoundary;
  let coordinator: QuestradeExecutionCoordinator;
  let userId: string;
  let accountId: string;
  let symbol: string;

  const users: string[] = [];
  const profiles: string[] = [];
  const symbols: string[] = [];

  const emitter = new EventEmitter2();

  const exchangeRate = {
    toCurrencyAtDate: jest.fn(() => {
      throw new Error('Unexpected external FX conversion');
    }),
    toCurrency: jest.fn(() => {
      throw new Error('Unexpected external FX conversion');
    })
  };

  const scope = () => ({ userId, accountId });

  beforeAll(async () => {
    const url = new URL(databaseUrl!);

    if (
      !['postgresql:', 'postgres:'].includes(url.protocol) ||
      url.hostname !== '127.0.0.1' ||
      url.port !== '65440' ||
      url.pathname !== '/cash_test_questrade_q05' ||
      url.username !== 'questrade_test' ||
      url.searchParams.has('host')
    ) {
      throw new Error('Dedicated Q05 database required');
    }

    prisma = new PrismaService(
      new ConfigService({
        DATABASE_URL: databaseUrl,
        LOG_LEVELS: '[]'
      })
    );

    await prisma.$connect();

    cash = new CashManagementService(emitter, prisma, exchangeRate as never);

    market = new MarketDataService(prisma, {
      get: (key: string) =>
        [
          'GHOSTFOLIO_NG',
          'ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION'
        ].includes(key)
    } as ConfigurationService);

    freshness = new QuestradeProfileFreshnessService(
      new ConfigService({ DATABASE_URL: databaseUrl }),
      market
    );

    boundary = new QuestradePrismaExecutionBoundary(cash, market, freshness);

    coordinator = new QuestradeExecutionCoordinator(
      boundary,
      brokerOutputFingerprint
    );
  });

  beforeEach(async () => {
    userId = randomUUID();
    users.push(userId);
    symbol = 'Q05-' + randomUUID();
    symbols.push(symbol);

    await prisma.user.create({ data: { id: userId } });

    accountId = (
      await prisma.account.create({
        data: {
          userId,
          currency: 'CAD',
          name: 'Questrade boundary integration'
        }
      })
    ).id;

    exchangeRate.toCurrency.mockClear();
    exchangeRate.toCurrencyAtDate.mockClear();
  });

  afterAll(async () => {
    if (!prisma) return;

    try {
      await prisma.cashEvent.deleteMany({
        where: { userId: { in: users } }
      });

      await prisma.user.deleteMany({
        where: { id: { in: users } }
      });

      await prisma.marketData.deleteMany({
        where: {
          dataSource: 'YAHOO',
          symbol: { in: symbols }
        }
      });

      await prisma.symbolProfile.deleteMany({
        where: { id: { in: profiles } }
      });

      await prisma.portfolioMarketSeriesGeneration.deleteMany({
        where: {
          dataSource: 'YAHOO',
          symbol: { in: symbols }
        }
      });

      for (const revisionScope of [
        ...users.map((id) => `user:${id}`),
        ...profiles.map((id) => `asset:${id}`)
      ]) {
        await prisma.$executeRaw`
          DELETE FROM "PortfolioSnapshotRevision"
          WHERE "scope" = ${revisionScope}
        `;
      }

      for (const testSymbol of symbols) {
        await prisma.$executeRaw`
          DELETE FROM "PortfolioSnapshotRevision"
          WHERE "scope" =
            portfolio_snapshot_market_scope('YAHOO', ${testSymbol})
        `;
      }
    } finally {
      try {
        await freshness?.onApplicationShutdown();
      } finally {
        await prisma.$disconnect();
      }
    }
  });

  async function open(balance = '0') {
    return cash.open({
      ...scope(),
      date: '2026-10-01',
      balance,
      confirmNegativeBalance: true
    });
  }

  async function draft(
    amounts: string[],
    currency = 'CAD',
    profileId: string | null = null
  ) {
    const state = await prisma.accountCashState.findUnique({
      where: {
        accountId_userId: scope()
      }
    });

    const operations = amounts.map((amount, index) => {
      const op = operation(`${symbol}-${index}`, amount);

      op.listing.symbol = symbol;
      op.listing.key = hash(symbol);
      op.listing.currency = currency;
      op.order.currency = currency;
      op.provenance.details.currency = currency;
      op.existingProfileId = profileId;

      return op;
    });

    const net = amounts
      .reduce((sum, amount) => sum.plus(amount), new Big(0))
      .toFixed();

    return {
      format: 'QUESTRADE_ACCOUNT_ACTIVITY',
      mode: 'FINANCIAL_DRAFT' as const,
      executionAllowed: false as const,
      accountingCoverage: 'UNVERIFIED' as const,
      accountId,
      accountRevision: state?.revision ?? 0,
      currency,
      groupKey: hash('group'),
      selectionDigest: hash('selection'),
      datePolicy: 'OPERATION_DATE' as const,
      operations,
      sameDayOrderUnverified: amounts.length > 1 ? ['2026-10-02'] : [],
      totals: {
        observedNet: net,
        candidateGross: net,
        candidateFee: '0',
        candidateNet: net,
        excludedNet: '0',
        unresolvedNet: '0'
      }
    };
  }

  async function fingerprintDatabase() {
    const tables = await prisma.$queryRaw<
      { tablename: string }[]
    >`SELECT tablename FROM pg_tables
       WHERE schemaname = 'public'
       ORDER BY tablename`;

    const result: Record<string, string> = {};

    for (const { tablename } of tables) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tablename)) {
        throw new Error('Unexpected table identifier');
      }

      const rows = await prisma.$queryRawUnsafe<{ row: string }[]>(
        `SELECT to_jsonb(t)::text AS row
          FROM "${tablename}" t
          ORDER BY to_jsonb(t)::text`
      );

      result[tablename] = hash(JSON.stringify(rows));
    }

    return result;
  }

  async function createProfile() {
    const profile = await prisma.symbolProfile.create({
      data: {
        dataSource: 'YAHOO',
        symbol,
        currency: 'CAD',
        name: 'Q05 integration ETF',
        assetSubClass: 'ETF',
        isActive: true
      }
    });

    profiles.push(profile.id);
    return profile;
  }

  it.each([
    ['CAD', '-437'],
    ['USD', '-824.95']
  ])('projects exact %s net cash %s', async (currency, net) => {
    if (currency !== 'CAD') {
      await prisma.account.update({
        where: { id_userId: { id: accountId, userId } },
        data: { currency }
      });
    }

    await open();

    const input = await draft([net], currency);
    const plan = await coordinator.inspect(userId, input);

    expect(plan.reconciliation.totals.newNet).toBe(net);

    expect(plan.projection).toEqual({
      finalBalance: net,
      minimumBalance: net,
      requiresNegativeBalanceConfirmation: true
    });

    expect(plan.executionAllowed).toBe(false);
  });

  it('rejects an account without Cash Management', async () => {
    const input = await draft(['-437']);

    await expect(coordinator.inspect(userId, input)).rejects.toThrow(
      'Enable Cash Management'
    );
  });

  it('rejects a foreign account', async () => {
    await open();

    const input = await draft(['-437']);
    const foreignUser = randomUUID();
    users.push(foreignUser);

    await prisma.user.create({
      data: { id: foreignUser }
    });

    await expect(coordinator.inspect(foreignUser, input)).rejects.toThrow();
  });

  it('returns stable digests without database writes', async () => {
    await open('1000');

    const input = await draft(['-437']);
    const before = await fingerprintDatabase();

    const first = await coordinator.inspect(userId, input);
    const second = await coordinator.inspect(userId, input);

    expect(second.digest).toBe(first.digest);

    await expect(
      coordinator.recheck(userId, input, {
        digest: first.digest,
        confirmNegativeBalance: false
      })
    ).resolves.toMatchObject({
      checked: true,
      executionAllowed: false
    });

    expect(await fingerprintDatabase()).toEqual(before);
    expect(exchangeRate.toCurrency).not.toHaveBeenCalled();
    expect(exchangeRate.toCurrencyAtDate).not.toHaveBeenCalled();
  });

  it('detects an ambiguous intraday deficit', async () => {
    await open('100');

    const input = await draft(['500', '-400']);

    const plan = await coordinator.inspect(userId, input);

    expect(plan.projection).toEqual({
      finalBalance: '200',
      minimumBalance: '-300',
      requiresNegativeBalanceConfirmation: true
    });

    await expect(
      coordinator.recheck(userId, input, {
        digest: plan.digest,
        confirmNegativeBalance: false
      })
    ).rejects.toThrow('Confirm the Questrade cash deficit');

    await expect(
      coordinator.recheck(userId, input, {
        digest: plan.digest,
        confirmNegativeBalance: true
      })
    ).resolves.toMatchObject({
      checked: true,
      executionAllowed: false
    });
  });

  it('rejects a changed cash ledger revision', async () => {
    await open('1000');

    const input = await draft(['-437']);
    const plan = await coordinator.inspect(userId, input);

    await cash.createEvent({
      ...scope(),
      expectedRevision: input.accountRevision,
      event: {
        type: 'MOVEMENT',
        date: '2026-10-03',
        amount: '100'
      }
    });

    await expect(
      coordinator.recheck(userId, input, {
        digest: plan.digest,
        confirmNegativeBalance: true
      })
    ).rejects.toThrow();
  });

  it('binds confirmation to persisted projection rows', async () => {
    await open('1000');

    const input = await draft(['-437']);
    const plan = await coordinator.inspect(userId, input);

    // Deliberate fixture mutation: no revision increment.
    const changed = await prisma.accountBalance.updateMany({
      where: scope(),
      data: { comment: 'Q05 digest mutation' }
    });

    expect(changed.count).toBeGreaterThan(0);

    await expect(
      coordinator.recheck(userId, input, {
        digest: plan.digest,
        confirmNegativeBalance: true
      })
    ).rejects.toThrow('Questrade preview changed');
  });

  it('rejects a profile created after instrument selection', async () => {
    await open('1000');

    const input = await draft(['-437']);
    const plan = await coordinator.inspect(userId, input);

    await createProfile();

    await expect(
      coordinator.recheck(userId, input, {
        digest: plan.digest,
        confirmNegativeBalance: true
      })
    ).rejects.toThrow();
  });

  it('accepts a compatible existing profile', async () => {
    await open('1000');

    const profile = await createProfile();
    const input = await draft(['-437'], 'CAD', profile.id);

    const plan = await coordinator.inspect(userId, input);

    expect(plan.projection).toEqual({
      finalBalance: '563',
      minimumBalance: '563',
      requiresNegativeBalanceConfirmation: false
    });
  });

  it('invalidates confirmation after profile metadata changes', async () => {
    await open('1000');

    const profile = await createProfile();
    const input = await draft(['-437'], 'CAD', profile.id);

    const plan = await coordinator.inspect(userId, input);

    await prisma.symbolProfile.update({
      where: { id: profile.id },
      data: { name: 'Q05 changed ETF name' }
    });

    await expect(
      coordinator.recheck(userId, input, {
        digest: plan.digest,
        confirmNegativeBalance: true
      })
    ).rejects.toThrow('Questrade preview changed');
  });

  it('rejects an inactive existing profile', async () => {
    await open('1000');

    const profile = await createProfile();
    const input = await draft(['-437'], 'CAD', profile.id);

    await prisma.symbolProfile.update({
      where: { id: profile.id },
      data: { isActive: false }
    });

    await expect(coordinator.inspect(userId, input)).rejects.toThrow();
  });

  describe('advanced profile and ledger protection', () => {
    const identifier = () => ({
      dataSource: 'YAHOO' as const,
      symbol
    });

    const priceDate = new Date('2026-09-01T00:00:00Z');

    async function readBasis() {
      const [basis] = await market.captureImportProfileBases([identifier()]);

      return basis;
    }

    async function createSplit(profileId: string) {
      return prisma.assetProfileSplit.create({
        data: {
          symbolProfileId: profileId,
          date: new Date('2026-10-01T00:00:00Z'),
          numerator: 2,
          denominator: 1
        }
      });
    }

    async function seedPrice() {
      await prisma.marketData.create({
        data: {
          ...identifier(),
          date: priceDate,
          marketPrice: 100,
          state: 'CLOSE'
        }
      });
    }

    async function expectStale(
      input: Awaited<ReturnType<typeof draft>>,
      digest: string
    ) {
      const before = await fingerprintDatabase();

      await expect(
        coordinator.recheck(userId, input, {
          digest,
          confirmNegativeBalance: true
        })
      ).rejects.toThrow();

      expect(await fingerprintDatabase()).toEqual(before);
    }

    it('G01 invalidates a completed split generation', async () => {
      await open('1000');

      const profile = await createProfile();
      await seedPrice();

      const input = await draft(['-437'], 'CAD', profile.id);
      const plan = await coordinator.inspect(userId, input);
      const originalBasis = await readBasis();

      await createSplit(profile.id);

      const pending = await readBasis();

      expect(pending.pending).toBe(true);
      expect(pending.generation).not.toBe(originalBasis.generation);

      if (!pending.generation) {
        throw new Error('Missing split generation');
      }

      await market.replaceForSplitAdjustment({
        ...identifier(),
        symbolProfileId: profile.id,
        generation: pending.generation,
        data: [
          {
            date: priceDate,
            marketPrice: 50,
            isCarriedForward: false
          }
        ]
      });

      const completed = await readBasis();

      expect(completed.pending).toBe(false);
      expect(completed.generation).toBe(pending.generation);

      await expectStale(input, plan.digest);

      const refreshed = await coordinator.inspect(userId, input);

      expect(refreshed.digest).not.toBe(plan.digest);
      expect(refreshed.projection).toEqual(plan.projection);
    });

    it('G02 invalidates a rotated market series', async () => {
      await open('1000');

      const profile = await createProfile();
      await seedPrice();

      const input = await draft(['-437'], 'CAD', profile.id);
      const plan = await coordinator.inspect(userId, input);
      const before = await readBasis();

      await market.deleteMany(identifier());

      const after = await readBasis();

      expect(after.profileId).toBe(profile.id);
      expect(after.seriesGeneration).not.toBe(before.seriesGeneration);

      expect(
        await prisma.marketData.count({
          where: identifier()
        })
      ).toBe(0);

      await expectStale(input, plan.digest);

      const refreshed = await coordinator.inspect(userId, input);

      expect(refreshed.digest).not.toBe(plan.digest);
    });

    it('G03 rejects a pending split without financial writes', async () => {
      await open('1000');

      const profile = await createProfile();
      const input = await draft(['-437'], 'CAD', profile.id);

      await createSplit(profile.id);

      expect((await readBasis()).pending).toBe(true);

      const before = await fingerprintDatabase();

      await expect(coordinator.inspect(userId, input)).rejects.toThrow(
        'Superseded or pending market data split basis'
      );

      expect(await fingerprintDatabase()).toEqual(before);
    });

    it('G04 never silently rebinds a replaced profile', async () => {
      await open('1000');

      const profile = await createProfile();
      const input = await draft(['-437'], 'CAD', profile.id);
      const plan = await coordinator.inspect(userId, input);

      await market.deleteCoordinatedProfileData({
        identifier: identifier(),
        expectedProfileId: profile.id
      });

      const replacement = await createProfile();

      expect(replacement.id).not.toBe(profile.id);

      await expectStale(input, plan.digest);

      const refreshedInput = await draft(['-437'], 'CAD', replacement.id);

      const refreshed = await coordinator.inspect(userId, refreshedInput);

      expect(refreshed.digest).not.toBe(plan.digest);
    });

    it('G05 rejects metadata changed before the profile lock', async () => {
      await open('1000');

      const profile = await createProfile();
      const input = await draft(['-437'], 'CAD', profile.id);
      const plan = await coordinator.inspect(userId, input);

      const lock = market.lockImportedProfiles.bind(market);

      let mutationEvidence:
        Awaited<ReturnType<typeof fingerprintDatabase>> | undefined;

      const spy = jest
        .spyOn(market, 'lockImportedProfiles')
        .mockImplementationOnce(async (tx, bases, owner) => {
          await prisma.symbolProfile.update({
            where: { id: profile.id },
            data: { currency: 'USD' }
          });

          mutationEvidence = await fingerprintDatabase();

          return lock(tx, bases, owner);
        });

      try {
        await expect(
          coordinator.recheck(userId, input, {
            digest: plan.digest,
            confirmNegativeBalance: true
          })
        ).rejects.toThrow();

        expect(spy).toHaveBeenCalled();
        expect(mutationEvidence).toBeDefined();

        expect(await fingerprintDatabase()).toEqual(mutationEvidence);
      } finally {
        spy.mockRestore();
      }
    }, 30000);

    it('G06 rejects a private profile belonging to another user', async () => {
      await open('1000');

      const profile = await createProfile();
      const foreignUser = randomUUID();

      users.push(foreignUser);

      await prisma.user.create({
        data: { id: foreignUser }
      });

      await prisma.symbolProfile.update({
        where: { id: profile.id },
        data: { userId: foreignUser }
      });

      const input = await draft(['-437'], 'CAD', profile.id);
      const before = await fingerprintDatabase();

      await expect(coordinator.inspect(userId, input)).rejects.toThrow(
        'The imported asset profile metadata changed or is inaccessible'
      );

      expect(await fingerprintDatabase()).toEqual(before);
    });

    it('G07 rejects a market generation rotated before locking', async () => {
      await open('1000');

      const profile = await createProfile();
      await seedPrice();

      const input = await draft(['-437'], 'CAD', profile.id);
      const plan = await coordinator.inspect(userId, input);
      const originalBasis = await readBasis();

      const lock = market.lockImportedProfiles.bind(market);

      let mutationEvidence:
        Awaited<ReturnType<typeof fingerprintDatabase>> | undefined;

      const spy = jest
        .spyOn(market, 'lockImportedProfiles')
        .mockImplementationOnce(async (tx, bases, owner) => {
          await market.deleteMany(identifier());

          mutationEvidence = await fingerprintDatabase();

          return lock(tx, bases, owner);
        });

      try {
        await expect(
          coordinator.recheck(userId, input, {
            digest: plan.digest,
            confirmNegativeBalance: true
          })
        ).rejects.toThrow();

        expect(spy).toHaveBeenCalled();
        expect(mutationEvidence).toBeDefined();

        expect((await readBasis()).seriesGeneration).not.toBe(
          originalBasis.seriesGeneration
        );

        expect(await fingerprintDatabase()).toEqual(mutationEvidence);
      } finally {
        spy.mockRestore();
      }
    }, 30000);

    it('G08 projects ambiguous operations after existing intraday movements', async () => {
      const initial = await open('100');

      await cash.createEvent({
        ...scope(),
        expectedRevision: initial.revision,
        event: {
          type: 'MOVEMENT',
          date: '2026-10-02',
          amount: '50'
        }
      });

      const input = await draft(['500', '-400']);
      const before = await fingerprintDatabase();

      const plan = await coordinator.inspect(userId, input);

      expect(plan.projection).toEqual({
        finalBalance: '250',
        minimumBalance: '-250',
        requiresNegativeBalanceConfirmation: true
      });

      expect(await fingerprintDatabase()).toEqual(before);
    });
  });

  describe('F01 advanced freshness protection', () => {
    const identifier = () => ({
      dataSource: 'YAHOO' as const,
      symbol
    });

    async function assertConcurrentMutationRejected(
      input: Awaited<ReturnType<typeof draft>>,
      mutate: () => Promise<unknown>
    ) {
      const plan = await coordinator.inspect(userId, input);
      const lock = market.lockImportedProfiles.bind(market);

      let evidence: Awaited<ReturnType<typeof fingerprintDatabase>> | undefined;

      const spy = jest
        .spyOn(market, 'lockImportedProfiles')
        .mockImplementationOnce(async (tx, bases, owner) => {
          await mutate();

          evidence = await fingerprintDatabase();

          return lock(tx, bases, owner);
        });

      try {
        await expect(
          coordinator.recheck(userId, input, {
            digest: plan.digest,
            confirmNegativeBalance: true
          })
        ).rejects.toThrow();

        expect(spy).toHaveBeenCalled();
        expect(evidence).toBeDefined();
        expect(await fingerprintDatabase()).toEqual(evidence);
      } finally {
        spy.mockRestore();
      }
    }

    it('F01.1 rejects rotation of an existing market generation', async () => {
      await open('1000');

      const profile = await createProfile();

      await market.deleteMany(identifier());

      const [before] = await market.captureImportProfileBases([identifier()]);

      expect(before.seriesGeneration).toEqual(expect.any(String));

      const input = await draft(['-437'], 'CAD', profile.id);

      await assertConcurrentMutationRejected(input, () =>
        market.deleteMany(identifier())
      );

      const [after] = await market.captureImportProfileBases([identifier()]);

      expect(after.seriesGeneration).not.toBe(before.seriesGeneration);
    }, 30000);

    it('F01.2 rejects a profile created during recheck', async () => {
      await open('1000');

      const input = await draft(['-437']);

      await assertConcurrentMutationRejected(input, async () => {
        const [basis] = await market.captureImportProfileBases([identifier()]);

        expect(basis.profileId).toBeNull();

        const created = await market.createImportedProfile({
          assetProfile: {
            ...identifier(),
            currency: 'CAD',
            name: 'Concurrent Q05 profile',
            assetSubClass: 'ETF',
            isActive: true
          },
          basis,
          userId,
          data: []
        });

        if (!created.profileId) {
          throw new Error('Concurrent profile not created');
        }

        profiles.push(created.profileId);
      });
    }, 30000);

    it('F01.3 rejects a split made pending during recheck', async () => {
      await open('1000');

      const profile = await createProfile();
      const input = await draft(['-437'], 'CAD', profile.id);

      await assertConcurrentMutationRejected(input, () =>
        prisma.assetProfileSplit.create({
          data: {
            symbolProfileId: profile.id,
            date: new Date('2026-10-01T00:00:00Z'),
            numerator: 2,
            denominator: 1
          }
        })
      );

      const [basis] = await market.captureImportProfileBases([identifier()]);

      expect(basis.pending).toBe(true);
    }, 30000);

    it('F01.4 enforces read-only sessions and SQL timeout', async () => {
      const [settings] = await freshness['reader'].$queryRaw<
        {
          readOnly: string;
          defaultReadOnly: string;
          statementTimeout: string;
        }[]
      >`
        SELECT
          current_setting('transaction_read_only') AS "readOnly",
          current_setting('default_transaction_read_only')
            AS "defaultReadOnly",
          current_setting('statement_timeout') AS "statementTimeout"
      `;

      expect(settings).toEqual({
        readOnly: 'on',
        defaultReadOnly: 'on',
        statementTimeout: '3s'
      });
    });

    it('F01.5 refuses SQL writes on the independent reader', async () => {
      const before = await fingerprintDatabase();

      await expect(
        freshness['reader'].$executeRaw`
          UPDATE "Account"
          SET "name" = "name"
          WHERE "id" = ${accountId}
        `
      ).rejects.toThrow(/read.only/i);

      expect(await fingerprintDatabase()).toEqual(before);
    });

    it('F01.6 fails safely when both reader connections are occupied', async () => {
      await open('1000');

      const input = await draft(['-437']);
      const plan = await coordinator.inspect(userId, input);
      const before = await fingerprintDatabase();

      const reader = freshness['reader'];

      function gate() {
        let release!: () => void;

        const promise = new Promise<void>((resolve) => {
          release = resolve;
        });

        return { promise, release };
      }

      const release = gate();
      const enteredA = gate();
      const enteredB = gate();

      const pids: number[] = [];

      function occupy(entered: ReturnType<typeof gate>) {
        return reader.$transaction(
          async (tx) => {
            const [backend] = await tx.$queryRaw<
              { pid: number }[]
            >`SELECT pg_backend_pid() AS pid`;

            pids.push(backend.pid);
            entered.release();

            await release.promise;
          },
          { maxWait: 4000, timeout: 12000 }
        );
      }

      const first = occupy(enteredA);
      const second = occupy(enteredB);

      void first.catch(() => undefined);
      void second.catch(() => undefined);

      let timer: ReturnType<typeof setTimeout>;

      try {
        await Promise.race([
          Promise.all([enteredA.promise, enteredB.promise]),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('Reader pool setup timeout')),
              5000
            );
          })
        ]);

        expect(new Set(pids).size).toBe(2);

        const started = Date.now();

        await expect(
          coordinator.recheck(userId, input, {
            digest: plan.digest,
            confirmNegativeBalance: false
          })
        ).rejects.toThrow(
          'Questrade profile freshness verification unavailable'
        );

        expect(Date.now() - started).toBeLessThan(8000);
      } finally {
        clearTimeout(timer);
        release.release();

        await Promise.allSettled([first, second]);
      }

      expect(await fingerprintDatabase()).toEqual(before);

      await expect(
        coordinator.recheck(userId, input, {
          digest: plan.digest,
          confirmNegativeBalance: false
        })
      ).resolves.toMatchObject({
        checked: true,
        executionAllowed: false
      });
    }, 30000);

    it('F01.7 releases its database connection on shutdown', async () => {
      const disposable = new QuestradeProfileFreshnessService(
        new ConfigService({ DATABASE_URL: databaseUrl }),
        market
      );

      let pid: number;

      try {
        const [backend] = await disposable['reader'].$queryRaw<
          { pid: number }[]
        >`SELECT pg_backend_pid() AS pid`;

        pid = backend.pid;

        const [before] = await prisma.$queryRaw<{ connected: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE pid = ${pid}::integer
          ) AS connected
        `;

        expect(before.connected).toBe(true);
      } finally {
        await disposable.onApplicationShutdown();
      }

      const deadline = Date.now() + 3000;
      let connected = true;

      while (connected && Date.now() < deadline) {
        const [result] = await prisma.$queryRaw<{ connected: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE pid = ${pid}::integer
          ) AS connected
        `;

        connected = result.connected;

        if (connected) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      }

      expect(connected).toBe(false);
    }, 15000);
  });

  describe('financial persistence reconciliation', () => {
    type Draft = Awaited<ReturnType<typeof draft>>;

    async function persistFixture(
      operation: QuestradeFinancialOperation,
      destination = scope()
    ) {
      if (!operation.existingProfileId) {
        throw new Error('Persisted fixture requires a profile');
      }

      return cash.runInAccounts(
        {
          accountIds: [destination.accountId],
          userId: destination.userId,
          lockUser: true
        },
        async (tx) => {
          const order = await tx.order.create({
            data: {
              ...destination,
              accountUserId: destination.userId,
              symbolProfileId: operation.existingProfileId!,
              currency: operation.order.currency,
              date: new Date(operation.order.date + 'T00:00:00Z'),
              type: operation.order.type,
              quantity: Number(operation.order.quantity),
              unitPrice: Number(operation.order.unitPrice),
              fee: Number(operation.order.fee),
              tax: Number(operation.order.tax),
              comment: 'Q05 persisted test fixture'
            },
            include: { SymbolProfile: true }
          });

          await cash.importBrokerBatch(
            tx,
            destination,
            [
              {
                reference: operation.provenance.cashReference,
                orderId: order.id,
                event: {
                  type: 'MOVEMENT',
                  date: operation.cash.operationDate,
                  amount: operation.cash.amount,
                  fee: operation.cash.fee
                }
              }
            ],
            false,
            true
          );

          const event = await tx.cashEvent.findFirstOrThrow({
            where: {
              ...destination,
              importReference: operation.provenance.cashReference
            }
          });

          await tx.brokerImportRecord.create({
            data: {
              ...destination,
              key: operation.provenance.key,
              fingerprint: operation.provenance.fingerprint,
              cashReference: operation.provenance.cashReference,
              orderId: order.id,
              details: {
                ...operation.provenance.details,
                outputFingerprint: brokerOutputFingerprint(order, event)
              }
            }
          });

          return { order, event };
        },
        Prisma.TransactionIsolationLevel.Serializable
      );
    }

    async function refreshRevision(input: Draft) {
      const state = await prisma.accountCashState.findUniqueOrThrow({
        where: { accountId_userId: scope() }
      });

      return {
        ...input,
        accountRevision: state.revision
      };
    }

    async function persistedPurchase() {
      await open('1000');

      const profile = await createProfile();

      const input = await draft(['-437'], 'CAD', profile.id);

      const persisted = await persistFixture(input.operations[0]);

      expect((await cash.get(scope())).balances.at(-1).value).toBe('563');

      return {
        profile,
        input: await refreshRevision(input),
        ...persisted
      };
    }

    async function expectBlocked(input: Draft) {
      const before = await fingerprintDatabase();

      const plan = await coordinator.inspect(userId, input);

      expect(plan.reconciliation.blocked).toBe(true);
      expect(plan.reconciliation.newKeys).toEqual([]);

      await expect(
        coordinator.recheck(userId, input, {
          digest: plan.digest,
          confirmNegativeBalance: true
        })
      ).rejects.toThrow();

      expect(await fingerprintDatabase()).toEqual(before);
    }

    async function checkpoint(date: string, balance: string) {
      const state = await cash.get(scope());

      await cash.createEvent({
        ...scope(),
        expectedRevision: state.revision,
        event: {
          type: 'CHECKPOINT',
          date,
          balance
        }
      });
    }

    it('H01 projects movements after an absolute checkpoint', async () => {
      await open('1000');
      await checkpoint('2026-10-01', '600');

      const input = await draft(['-437']);
      const before = await fingerprintDatabase();

      const plan = await coordinator.inspect(userId, input);

      expect(plan.projection).toEqual({
        finalBalance: '163',
        minimumBalance: '163',
        requiresNegativeBalanceConfirmation: false
      });

      expect(await fingerprintDatabase()).toEqual(before);
    });

    it('H02 detects a retroactive deficit before a later checkpoint', async () => {
      await open('100');
      await checkpoint('2026-10-04', '500');

      const input = await draft(['-437']);
      const before = await fingerprintDatabase();

      const plan = await coordinator.inspect(userId, input);

      expect(plan.projection).toEqual({
        finalBalance: '500',
        minimumBalance: '-337',
        requiresNegativeBalanceConfirmation: true
      });

      await expect(
        coordinator.recheck(userId, input, {
          digest: plan.digest,
          confirmNegativeBalance: false
        })
      ).rejects.toThrow();

      expect(await fingerprintDatabase()).toEqual(before);
    });

    it('H03 recognizes a fully persisted replay', async () => {
      const { input } = await persistedPurchase();

      const before = await fingerprintDatabase();
      const plan = await coordinator.inspect(userId, input);

      expect(plan.reconciliation.blocked).toBe(false);

      expect(plan.reconciliation.duplicateKeys).toEqual([
        input.operations[0].provenance.key
      ]);

      expect(plan.reconciliation.newKeys).toEqual([]);

      expect(plan.reconciliation.totals).toMatchObject({
        duplicateNet: '-437',
        newNet: '0',
        conflictNet: '0'
      });

      expect(plan.projection).toEqual({
        finalBalance: '563',
        minimumBalance: '563',
        requiresNegativeBalanceConfirmation: false
      });

      expect(await fingerprintDatabase()).toEqual(before);
    });

    it('H04 reconciles a partially overlapping import', async () => {
      const { profile, input } = await persistedPurchase();

      const overlapping = await draft(['-437', '-200'], 'CAD', profile.id);

      expect(overlapping.operations[0]).toEqual(input.operations[0]);

      const plan = await coordinator.inspect(userId, overlapping);

      expect(plan.reconciliation.blocked).toBe(false);

      expect(plan.reconciliation.duplicateKeys).toEqual([
        overlapping.operations[0].provenance.key
      ]);

      expect(plan.reconciliation.newKeys).toEqual([
        overlapping.operations[1].provenance.key
      ]);

      expect(plan.reconciliation.totals).toMatchObject({
        candidateNet: '-637',
        duplicateNet: '-437',
        newNet: '-200',
        conflictNet: '0'
      });

      expect(plan.projection).toEqual({
        finalBalance: '363',
        minimumBalance: '363',
        requiresNegativeBalanceConfirmation: false
      });
    });

    it('H05 does not count persisted debits twice in deficit projection', async () => {
      const { profile } = await persistedPurchase();

      const input = await draft(['-437', '-500'], 'CAD', profile.id);

      const plan = await coordinator.inspect(userId, input);

      expect(plan.reconciliation.totals).toMatchObject({
        duplicateNet: '-437',
        newNet: '-500'
      });

      expect(plan.projection).toEqual({
        finalBalance: '63',
        minimumBalance: '63',
        requiresNegativeBalanceConfirmation: false
      });
    });

    it('H06 blocks a provenance already imported into another account', async () => {
      const { input } = await persistedPurchase();

      const other = await prisma.account.create({
        data: {
          userId,
          currency: 'CAD',
          name: 'Q05 alternate destination'
        }
      });

      const state = await cash.open({
        accountId: other.id,
        userId,
        date: '2026-10-01',
        balance: '1000'
      });

      const target = {
        ...input,
        accountId: other.id,
        accountRevision: state.revision
      };

      await expectBlocked(target);
    });

    it('H07 blocks a previously imported order with changed financial data', async () => {
      const { input, order } = await persistedPurchase();

      // Deliberate fixture corruption, not an application edit.
      await prisma.order.update({
        where: { id: order.id },
        data: { unitPrice: order.unitPrice + 1 }
      });

      await expectBlocked(input);
    });

    it('H08 blocks a previously imported cash movement with changed data', async () => {
      const { input, event } = await persistedPurchase();

      // Deliberate fixture corruption, without changing revision.
      await prisma.cashEvent.update({
        where: { id: event.id },
        data: {
          value: event.value.plus(1)
        }
      });

      await expectBlocked(input);
    });

    it('H09 blocks orphaned provenance without recreating the activity', async () => {
      const { input, order } = await persistedPurchase();

      // Deleting the order also deletes its linked CashEvent.
      // BrokerImportRecord intentionally retains its provenance.
      await prisma.order.delete({
        where: { id: order.id }
      });

      expect(
        await prisma.brokerImportRecord.count({
          where: scope()
        })
      ).toBe(1);

      expect(
        await prisma.cashEvent.count({
          where: scope()
        })
      ).toBe(0);

      await expectBlocked(input);
    });

    it('H10 performs read-only reconciliation of persisted duplicates', async () => {
      const { input } = await persistedPurchase();

      const before = await fingerprintDatabase();

      const first = await coordinator.inspect(userId, input);
      const second = await coordinator.inspect(userId, input);

      expect(second.digest).toBe(first.digest);

      await expect(
        coordinator.recheck(userId, input, {
          digest: first.digest,
          confirmNegativeBalance: false
        })
      ).resolves.toMatchObject({
        checked: true,
        executionAllowed: false
      });

      expect(await fingerprintDatabase()).toEqual(before);

      expect(exchangeRate.toCurrency).not.toHaveBeenCalled();
      expect(exchangeRate.toCurrencyAtDate).not.toHaveBeenCalled();
    });
  });
  describe('Questrade financial writer', () => {
    it('persists a new profile, order, cash and provenance atomically and replays without writes', async () => {
      await open('1000');
      const input = await draft(['-437']);
      const plan = await coordinator.inspect(userId, input);
      const receipt = await coordinator.execute(userId, input, {
        digest: plan.digest,
        confirmNegativeBalance: false
      });
      expect(receipt.imported).toBe(1);
      expect(receipt.createdProfileIds).toHaveLength(1);
      profiles.push(...receipt.createdProfileIds);
      expect(await prisma.order.count({ where: scope() })).toBe(1);
      expect(await prisma.cashEvent.count({ where: scope() })).toBe(1);
      expect(await prisma.brokerImportRecord.count({ where: scope() })).toBe(1);
      expect((await cash.get(scope())).balances.at(-1).value).toBe('563');
      const replay = await draft(['-437'], 'CAD', receipt.createdProfileIds[0]);
      const next = await coordinator.inspect(userId, replay);
      const before = await fingerprintDatabase();
      expect(
        (
          await coordinator.execute(userId, replay, {
            digest: next.digest,
            confirmNegativeBalance: false
          })
        ).imported
      ).toBe(0);
      expect(await fingerprintDatabase()).toEqual(before);
    });

    it('rejects stale confirmation without writes', async () => {
      await open('1000');
      const input = await draft(['-437']);
      const before = await fingerprintDatabase();
      await expect(
        coordinator.execute(userId, input, {
          digest: hash('stale'),
          confirmNegativeBalance: false
        })
      ).rejects.toThrow('Questrade preview changed');
      expect(await fingerprintDatabase()).toEqual(before);
    });

    it('requires explicit deficit confirmation before writing', async () => {
      await open('0');
      const input = await draft(['-437']);
      const plan = await coordinator.inspect(userId, input);
      const before = await fingerprintDatabase();
      await expect(
        coordinator.execute(userId, input, {
          digest: plan.digest,
          confirmNegativeBalance: false
        })
      ).rejects.toThrow('Confirm the Questrade cash deficit');
      expect(await fingerprintDatabase()).toEqual(before);
      const receipt = await coordinator.execute(userId, input, {
        digest: plan.digest,
        confirmNegativeBalance: true
      });
      profiles.push(...receipt.createdProfileIds);
      expect((await cash.get(scope())).balances.at(-1).value).toBe('-437');
    });

    it('rolls back newly created profiles and orders when cash persistence fails', async () => {
      await open('1000');
      const input = await draft(['-437']);
      const plan = await coordinator.inspect(userId, input);
      const before = await fingerprintDatabase();
      const spy = jest
        .spyOn(cash, 'importBrokerBatch')
        .mockRejectedValueOnce(new Error('synthetic writer failure'));
      try {
        await expect(
          coordinator.execute(userId, input, {
            digest: plan.digest,
            confirmNegativeBalance: false
          })
        ).rejects.toThrow('synthetic writer failure');
      } finally {
        spy.mockRestore();
      }
      expect(await fingerprintDatabase()).toEqual(before);
    });
  });
  describe('advanced writer', () => {
    type Draft = Awaited<ReturnType<typeof draft>>;
    async function confirm(input: Draft, deficit = false, owner = userId) {
      const plan = await coordinator.inspect(owner, input);
      return { digest: plan.digest, confirmNegativeBalance: deficit };
    }
    async function write(input: Draft, deficit = false) {
      const result = await coordinator.execute(
        userId,
        input,
        await confirm(input, deficit)
      );
      profiles.push(...result.createdProfileIds);
      return result;
    }
    async function balance(expected: string) {
      expect((await cash.get(scope())).balances.at(-1).value).toBe(expected);
    }
    async function alternate() {
      const other = await prisma.account.create({
        data: { userId, currency: 'CAD', name: 'Q05 concurrent destination' }
      });
      const state = await cash.open({
        userId,
        accountId: other.id,
        date: '2026-10-01',
        balance: '1000'
      });
      return { accountId: other.id, accountRevision: state.revision };
    }
    it('W05 persists multiple buys and sells', async () => {
      await open('1000');
      const input = await draft(['-437', '200', '-100']);
      const result = await write(input);
      expect(result.imported).toBe(3);
      const orders = await prisma.order.findMany({ where: scope() });
      expect(orders.map((o) => o.type).sort()).toEqual(['BUY', 'BUY', 'SELL']);
      await balance('663');
    });
    it('W06 reuses an existing profile', async () => {
      await open('1000');
      const profile = await createProfile();
      const result = await write(await draft(['-437'], 'CAD', profile.id));
      expect(result.createdProfileIds).toEqual([]);
      expect(
        (
          await prisma.order.findUniqueOrThrow({
            where: { id: result.orderIds[0] }
          })
        ).symbolProfileId
      ).toBe(profile.id);
    });
    it('W07 creates one profile per distinct instrument', async () => {
      await open('1000');
      const input = await draft(['-100', '-200', '-300']);
      const other = 'Q05-' + randomUUID();
      symbols.push(other);
      input.operations[2].listing = {
        ...input.operations[2].listing,
        symbol: other,
        key: hash(other)
      };
      const result = await write(input);
      expect(result.createdProfileIds).toHaveLength(2);
      expect(await prisma.order.count({ where: scope() })).toBe(3);
      await balance('400');
    });
    it('W08 writes only the new part of an overlapping batch', async () => {
      await open('1000');
      const first = await write(await draft(['-437']));
      const input = await draft(
        ['-437', '-200'],
        'CAD',
        first.createdProfileIds[0]
      );
      // A verified later date avoids the deliberately blocked ambiguous history.
      const op = input.operations[1];
      op.order.date =
        op.cash.operationDate =
        op.cash.settlementDate =
        op.sourceTimestamp =
        op.settlementTimestamp =
          '2026-10-03';
      Object.assign(op.provenance.details, {
        operationDate: op.order.date,
        valueDate: op.order.date,
        sourceTimestamp: op.order.date,
        settlementTimestamp: op.order.date
      });
      input.sameDayOrderUnverified = [];
      expect((await write(input)).imported).toBe(1);
      await balance('363');
    });
    it('W09 persists USD cents exactly', async () => {
      await prisma.account.update({
        where: { id_userId: { id: accountId, userId } },
        data: { currency: 'USD' }
      });
      await open('1000');
      await write(await draft(['-824.95'], 'USD'));
      await balance('175.05');
      const event = await prisma.cashEvent.findFirstOrThrow({ where: scope() });
      expect(event.value.toFixed()).toBe('-824.95');
    });
    it('W10 charges commission once', async () => {
      await open('1000');
      const input = await draft(['-437.95']);
      const op = input.operations[0];
      op.order.unitPrice = '437';
      op.order.fee = '0.95';
      op.gross = '-437';
      op.provenance.details.amount = '-437';
      op.provenance.details.commission = '-0.95';
      input.totals.candidateGross = '-437';
      input.totals.candidateFee = '0.95';
      const result = await write(input);
      const order = await prisma.order.findUniqueOrThrow({
        where: { id: result.orderIds[0] }
      });
      expect(order.fee).toBe(0.95);
      const event = await prisma.cashEvent.findFirstOrThrow({ where: scope() });
      expect(event.fee.toFixed()).toBe('0');
      await balance('562.05');
    });
    it('W11 preserves a later absolute checkpoint', async () => {
      const state = await open('100');
      await cash.createEvent({
        ...scope(),
        expectedRevision: state.revision,
        event: { type: 'CHECKPOINT', date: '2026-10-04', balance: '500' }
      });
      await write(await draft(['-437']), true);
      await balance('500');
    });
    it('W12 requires prudent deficit confirmation and blocks ambiguous existing history', async () => {
      const state = await open('100');
      const input = await draft(['500', '-400']);
      const confirmation = await confirm(input);
      const before = await fingerprintDatabase();
      await expect(
        coordinator.execute(userId, input, confirmation)
      ).rejects.toThrow('Confirm the Questrade cash deficit');
      expect(await fingerprintDatabase()).toEqual(before);
      await cash.createEvent({
        ...scope(),
        expectedRevision: state.revision,
        event: { type: 'MOVEMENT', date: '2026-10-02', amount: '50' }
      });
      const next = await draft(['500', '-400']);
      const checked = await confirm(next, true);
      const after = await fingerprintDatabase();
      await expect(coordinator.execute(userId, next, checked)).rejects.toThrow(
        'intraday history'
      );
      expect(await fingerprintDatabase()).toEqual(after);
    });
    it('W13 rolls back after actual cash persistence', async () => {
      await open('1000');
      const input = await draft(['-437']);
      const confirmation = await confirm(input);
      const before = await fingerprintDatabase();
      const original = cash.importBrokerBatch.bind(cash);
      const spy = jest
        .spyOn(cash, 'importBrokerBatch')
        .mockImplementationOnce(async (...args) => {
          await original(...args);
          throw new Error('late cash failure');
        });
      try {
        await expect(
          coordinator.execute(userId, input, confirmation)
        ).rejects.toThrow('late cash failure');
      } finally {
        spy.mockRestore();
      }
      expect(await fingerprintDatabase()).toEqual(before);
    });
    it('W14 rolls back after provenance persistence', async () => {
      await open('1000');
      const input = await draft(['-437']);
      const confirmation = await confirm(input);
      const before = await fingerprintDatabase();
      const original = boundary.run.bind(boundary);
      // Throw after the actual writer has completed but before the transaction returns.
      const failing = new QuestradeExecutionCoordinator(
        {
          run: (s, callback) =>
            original(s, async (tx) => {
              await callback(tx);
              throw new Error('late provenance failure');
            })
        },
        brokerOutputFingerprint
      );
      await expect(
        failing.execute(userId, input, confirmation)
      ).rejects.toThrow('late provenance failure');
      expect(await fingerprintDatabase()).toEqual(before);
    });
    it('W15 concurrent confirmations cannot duplicate a same-account import', async () => {
      await open('1000');
      const profile = await createProfile();
      const input = await draft(['-437'], 'CAD', profile.id);
      const confirmation = await confirm(input);
      const results = await Promise.allSettled([
        coordinator.execute(userId, input, confirmation),
        coordinator.execute(userId, input, confirmation)
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(await prisma.brokerImportRecord.count({ where: scope() })).toBe(1);
      await balance('563');
    }, 30000);
    it('W16 concurrent cross-account provenance is imported only once', async () => {
      await open('1000');
      const profile = await createProfile();
      const input = await draft(['-437'], 'CAD', profile.id);
      const other = { ...input, ...(await alternate()) };
      const a = await confirm(input);
      const b = await confirm(other);
      const results = await Promise.allSettled([
        coordinator.execute(userId, input, a),
        coordinator.execute(userId, other, b)
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(await prisma.brokerImportRecord.count({ where: { userId } })).toBe(
        1
      );
      expect(await prisma.order.count({ where: { userId } })).toBe(1);
    }, 30000);
    it('W17 retries a real Serializable write conflict', async () => {
      await open('1000');
      const profile = await createProfile();
      let attempts = 0;
      await cash.runInAccounts(
        { accountIds: [accountId], userId, lockUser: true },
        async (tx) => {
          attempts++;
          await tx.symbolProfile.findUniqueOrThrow({
            where: { id: profile.id }
          });
          if (attempts === 1)
            await prisma.symbolProfile.update({
              where: { id: profile.id },
              data: { name: 'concurrent update' }
            });
          await tx.symbolProfile.update({
            where: { id: profile.id },
            data: { name: 'retried update' }
          });
        },
        Prisma.TransactionIsolationLevel.Serializable
      );
      expect(attempts).toBe(2);
      expect(
        (
          await prisma.symbolProfile.findUniqueOrThrow({
            where: { id: profile.id }
          })
        ).name
      ).toBe('retried update');
    }, 30000);
    it('W18 rejects a generation rotated during execution', async () => {
      await open('1000');
      const profile = await createProfile();
      const input = await draft(['-437'], 'CAD', profile.id);
      const confirmation = await confirm(input);
      const lock = market.lockImportedProfiles.bind(market);
      const spy = jest
        .spyOn(market, 'lockImportedProfiles')
        .mockImplementationOnce(async (tx, bases, owner) => {
          await market.deleteMany({ dataSource: 'YAHOO', symbol });
          return lock(tx, bases, owner);
        });
      try {
        await expect(
          coordinator.execute(userId, input, confirmation)
        ).rejects.toThrow();
      } finally {
        spy.mockRestore();
      }
      expect(await prisma.order.count({ where: scope() })).toBe(0);
      await balance('1000');
    });
    it('W19 concurrent creation cannot silently rebind an absent profile', async () => {
      await open('1000');
      const input = await draft(['-437']);
      const confirmation = await confirm(input);
      const lock = market.lockImportedProfiles.bind(market);
      const spy = jest
        .spyOn(market, 'lockImportedProfiles')
        .mockImplementationOnce(async (tx, bases, owner) => {
          await createProfile();
          return lock(tx, bases, owner);
        });
      try {
        await expect(
          coordinator.execute(userId, input, confirmation)
        ).rejects.toThrow();
      } finally {
        spy.mockRestore();
      }
      expect(await prisma.order.count({ where: scope() })).toBe(0);
      expect(
        await prisma.symbolProfile.count({
          where: { symbol, dataSource: 'YAHOO' }
        })
      ).toBe(1);
    });
    it('W20 preserves the entire database on replay of a multi-order batch', async () => {
      await open('1000');
      const result = await write(await draft(['-437', '200']));
      const replay = await draft(
        ['-437', '200'],
        'CAD',
        result.createdProfileIds[0]
      );
      const before = await fingerprintDatabase();
      expect((await write(replay)).imported).toBe(0);
      expect(await fingerprintDatabase()).toEqual(before);
      await balance('763');
    });
  });
  it('E03 exports actual Questrade writes and restores provenance with fresh IDs', async () => {
    await open('1000');
    const input = await draft(['-437']);
    const plan = await coordinator.inspect(userId, input);
    const receipt = await coordinator.execute(userId, input, {
      digest: plan.digest,
      confirmNegativeBalance: false
    });
    profiles.push(...receipt.createdProfileIds);
    const exporter = new ExportService(
      {
        accounts: ({ where }) =>
          prisma.account.findMany({
            where,
            include: { balances: true, tags: true, platform: true }
          })
      } as never,
      {
        getActivities: async () => ({
          activities: (
            await prisma.order.findMany({
              where: scope(),
              include: { SymbolProfile: true }
            })
          ).map((order) => ({ ...order, assetProfile: order.SymbolProfile }))
        })
      } as never,
      null,
      { getTagsForUser: async () => [] } as never,
      cash
    );
    const backup = JSON.parse(
      JSON.stringify(
        await exporter.export({
          userId,
          userSettings: { baseCurrency: 'CAD' } as never
        })
      )
    );
    expect(backup.accounts[0].brokerImports).toHaveLength(1);
    const original = backup.accounts[0].brokerImports[0];
    expect(original.details.identitySource).toBe('ROW_HASH');
    const destination = randomUUID();
    users.push(destination);
    await prisma.user.create({ data: { id: destination } });
    const restore = new PortfolioRestoreService(prisma, cash, emitter, {
      gatherSymbols: jest.fn().mockResolvedValue(undefined)
    } as never);
    const request = (await new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true
    }).transform(
      { backup, choices: [{ sourceId: accountId, targetId: 'NEW' }] },
      { metatype: PortfolioRestoreDto, type: 'body' }
    )) as PortfolioRestoreDto;
    const preview = await restore.run(request, destination, true);
    expect(preview.errors).toEqual([]);
    await restore.run(
      { ...request, digest: preview.digest },
      destination,
      false
    );
    const record = await prisma.brokerImportRecord.findFirstOrThrow({
      where: { userId: destination }
    });
    expect(record.key).toBe(original.key);
    expect(record.fingerprint).toBe(original.fingerprint);
    expect(record.details).toEqual(original.details);
    expect(record.orderId).not.toBe(original.orderId);
    const order = await prisma.order.findFirstOrThrow({
      where: { id: record.orderId!, userId: destination },
      include: { SymbolProfile: true }
    });
    const event = await prisma.cashEvent.findFirstOrThrow({
      where: { userId: destination, orderId: order.id }
    });
    expect(brokerOutputFingerprint(order, event)).toBe(
      original.details.outputFingerprint
    );
    expect(
      (
        await cash.get({ userId: destination, accountId: record.accountId })
      ).balances.at(-1).value
    ).toBe('563');
  });
});
