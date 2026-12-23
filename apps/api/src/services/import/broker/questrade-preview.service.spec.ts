import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { DATA_GATHERING_QUEUE_PRIORITY_HIGH } from '@ghostfolio/common/config';
import { isQuestradePreviewResponse } from '@ghostfolio/common/questrade-preview-validation';

import { EventEmitter2 } from '@nestjs/event-emitter';

import { QuestradeFixtureStore } from './__fixtures__/questrade-store';
import {
  CAD,
  USD,
  FOREIGN,
  OWNER,
  OTHER,
  REFERENCE_CSV,
  listingProvider
} from './__fixtures__/questrade.synthetic';
import { QuestradeExecutionCoordinator } from './questrade-execution-coordinator';
import { QuestradePreviewService } from './questrade-preview.service';
import { QuestradeProgressiveResolutionService } from './questrade-progressive-resolution.service';
import { QuestradeYahooListingProvider } from './questrade-yahoo-listing-provider';

jest.mock(
  '@ghostfolio/api/services/import/broker/broker-instrument-resolver.service',
  () => ({ BrokerInstrumentResolver: class {} })
);
jest.mock(
  '@ghostfolio/api/services/queues/data-gathering/data-gathering.service',
  () => ({ DataGatheringService: class {} })
);
jest.mock(
  '@ghostfolio/api/app/account-balance/cash-management.service',
  () => ({ CashManagementService: class {} })
);
jest.mock(
  '@ghostfolio/api/services/import/broker/questrade-yahoo-listing-provider',
  () => ({ QuestradeYahooListingProvider: class {} })
);

describe('Q07-D1 read-only public financial service', () => {
  let db: QuestradeFixtureStore;
  let provider: ReturnType<typeof listingProvider>;
  let service: QuestradePreviewService;
  beforeEach(() => {
    db = new QuestradeFixtureStore();
    provider = listingProvider();
    service = new QuestradePreviewService(
      db as unknown as PrismaService,
      { ...provider, enabled: () => true } as QuestradeYahooListingProvider,
      new QuestradeProgressiveResolutionService()
    );
  });
  async function selected(
    currency = 'CAD',
    accountId = currency === 'CAD' ? CAD : USD
  ) {
    const start = await service.preview({ csv: REFERENCE_CSV }, OWNER);
    const group = start.preview.groups.find((g) => g.currency === currency)!;
    return service.preview(
      {
        csv: REFERENCE_CSV,
        groupKey: group.key,
        accountId,
        useOperationDate: true
      },
      OWNER
    );
  }
  it('parses all five executions as two separate currency groups', async () => {
    const result = await service.preview({ csv: REFERENCE_CSV }, OWNER);
    expect(result.preview.report.rows).toHaveLength(5);
    expect(
      result.preview.groups
        .map((g) => [g.currency, g.rowCount, g.observedNet])
        .sort()
    ).toEqual([
      ['CAD', 4, '-437'],
      ['USD', 1, '-824.95']
    ]);
    expect(isQuestradePreviewResponse(result)).toBe(true);
    expect(result.execution).toBeUndefined();
    expect(db.calls.some((x) => x.model === 'transaction')).toBe(false);
  });
  it.each(['CAD', 'USD'])(
    'requires explicit fresh listing confirmation and reconciles %s',
    async (currency) => {
      const financial = () =>
        JSON.stringify({
          accounts: db.accounts,
          records: db.records,
          orders: db.orders,
          events: db.events,
          profiles: db.profiles
        });
      const before = financial();
      const first = await selected(currency);
      expect(first.preview.selection?.selectionComplete).toBe(false);
      const instruments = first.preview.selection!.instruments;
      expect(
        instruments.every((x) => x.status === 'CONFIRMATION_REQUIRED')
      ).toBe(true);
      const request = {
        csv: REFERENCE_CSV,
        groupKey: first.preview.selection!.groupKey,
        accountId: currency === 'CAD' ? CAD : USD,
        useOperationDate: true,
        symbols: Object.fromEntries(
          instruments.map((i) => [i.key, i.candidates[0].key])
        ),
        resolution: { token: first.resolution!.token }
      };
      const result = await service.preview(request, OWNER);
      expect(result.preview.selection!.selectionComplete).toBe(true);
      expect(result.execution?.executionAllowed).toBe(false);
      expect(result.execution?.projection).toBeNull();
      expect(result.execution?.reconciliation.totals.newNet).toBe(
        currency === 'CAD' ? '-437' : '-824.95'
      );
      expect(result.execution?.reconciliation.results).toHaveLength(
        currency === 'CAD' ? 4 : 1
      );
      expect(isQuestradePreviewResponse(result)).toBe(true);
      if (currency === 'USD') {
        expect(
          result.preview.report.rows.find(
            (r) => r.kind === 'BUY' && r.sourceValues.Symbol === 'MSFT'
          )?.fee
        ).toBe('4.95');
      }
      expect(financial()).toBe(before);
    }
  );
  it('does not disclose foreign accounts or their owner through a guessed ID', async () => {
    const search = jest.spyOn(provider, 'search');
    const result = await selected('CAD', FOREIGN);
    expect(result.preview.selection?.account).toBeNull();
    expect(result.preview.selection?.issues.map((i) => i.code)).toContain(
      'ACCOUNT_INCOMPATIBLE'
    );
    const group = result.preview.groups.find((item) => item.currency === 'CAD');
    expect(group?.incompatibleDestinations).toEqual([
      {
        id: USD,
        name: 'USD account',
        currency: 'USD',
        reason: 'ACCOUNT_CURRENCY_MISMATCH'
      }
    ]);
    expect(JSON.stringify(result)).not.toContain(FOREIGN);
    expect(isQuestradePreviewResponse(result)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('UNSHARED_OWNER_NAME');
    expect(search).not.toHaveBeenCalled();
    expect(db.calls.some((x) => x.model === 'transaction')).toBe(false);
  });
  it('does not expose foreign profile metadata or internal digests/revisions', async () => {
    db.profiles.push({
      symbol: 'XIC.TO',
      id: OTHER,
      userId: OTHER,
      currency: 'CAD',
      assetClass: 'EQUITY',
      assetSubClass: 'ETF',
      isin: 'UNSHARED_ISIN',
      isActive: true,
      updatedAt: new Date()
    });
    const result = await selected();
    expect(result.preview.selection?.catalog[0].status).toBe(
      'PROFILE_CONFLICT'
    );
    const json = JSON.stringify(result);
    for (const field of [
      'UNSHARED_ISIN',
      OTHER,
      'revision',
      'selectionDigest',
      'fingerprint',
      'updatedAt',
      'cashState'
    ])
      expect(json).not.toContain(field);
  });
  it('detects existing manual trades without adopting or writing them', async () => {
    db.orders.push({
      id: 'manual',
      userId: OWNER,
      accountId: CAD,
      accountUserId: OWNER,
      date: new Date('2026-12-01T00:00:00Z'),
      type: 'BUY',
      quantity: 10,
      unitPrice: 40,
      fee: 0,
      tax: 0,
      currency: 'CAD',
      symbolProfileId: 'profile',
      SymbolProfile: { symbol: 'XIC.TO', dataSource: 'YAHOO', currency: 'CAD' }
    });
    const first = await selected();
    const result = await service.preview(
      {
        csv: REFERENCE_CSV,
        groupKey: first.preview.selection!.groupKey,
        accountId: CAD,
        useOperationDate: true,
        resolution: { token: first.resolution!.token },
        symbols: Object.fromEntries(
          first.preview.selection!.instruments.map((i) => [
            i.key,
            i.candidates[0].key
          ])
        )
      },
      OWNER
    );
    expect(result.execution?.reconciliation.blocked).toBe(true);
    expect(
      result.execution?.reconciliation.results.some(
        (x) => x.status === 'MANUAL_MATCH'
      )
    ).toBe(true);
    expect(db.orders).toHaveLength(1);
  });
  it('preserves existing profile ISIN while requiring confirmation', async () => {
    db.profiles.push({
      symbol: 'XIC.TO',
      id: 'profile',
      userId: null,
      currency: 'CAD',
      assetClass: 'EQUITY',
      assetSubClass: 'ETF',
      isin: 'CA_EXACT_EXISTING',
      isActive: true,
      updatedAt: new Date()
    });
    const before = JSON.stringify(db.profiles);
    const result = await selected();
    expect(result.preview.selection?.catalog[0].status).toBe(
      'EXISTING_PROFILE'
    );
    expect(JSON.stringify(db.profiles)).toBe(before);
    expect(JSON.stringify(result)).not.toContain('CA_EXACT_EXISTING');
  });
});

describe('Questrade post-commit historical gathering', () => {
  const firstDate = new Date('2024-01-03T00:00:00Z');
  const secondDate = new Date('2025-02-04T00:00:00Z');

  const profileA = {
    id: 'created-profile-a',
    dataSource: 'YAHOO',
    symbol: 'MSFT',
    activities: [{ date: firstDate }]
  };

  const profileB = {
    id: 'created-profile-b',
    dataSource: 'YAHOO',
    symbol: 'AAPL',
    activities: [{ date: secondDate }]
  };

  const emptyProfile = {
    id: 'created-profile-empty',
    dataSource: 'YAHOO',
    symbol: 'EMPTY',
    activities: []
  };

  type Profile = typeof profileA;

  let db: QuestradeFixtureStore;
  let service: QuestradePreviewService;
  let gatherSymbols: jest.Mock;
  let emitter: EventEmitter2;

  beforeEach(() => {
    db = new QuestradeFixtureStore();

    const provider = listingProvider();

    gatherSymbols = jest.fn().mockResolvedValue([]);

    emitter = new EventEmitter2();

    service = new QuestradePreviewService(
      db as unknown as PrismaService,
      { ...provider, enabled: () => true } as QuestradeYahooListingProvider,
      new QuestradeProgressiveResolutionService(),
      {} as never,
      emitter,
      { gatherSymbols } as never
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    emitter.removeAllListeners();
  });

  async function confirmedRequest() {
    const start = await service.preview({ csv: REFERENCE_CSV }, OWNER);

    const group = start.preview.groups.find((item) => item.currency === 'USD');

    if (!group) {
      throw new Error('Missing USD fixture group');
    }

    const request = {
      csv: REFERENCE_CSV,
      groupKey: group.key,
      accountId: USD,
      useOperationDate: true
    };

    const first = await service.preview(request, OWNER);

    const selection = first.preview.selection;
    const resolution = first.resolution;

    if (!selection || !resolution) {
      throw new Error('Missing instrument selection');
    }

    return {
      ...request,
      symbols: Object.fromEntries(
        selection.instruments.map((item) => [item.key, item.candidates[0].key])
      ),
      resolution: { token: resolution.token }
    };
  }

  async function executeWithReceipt({
    profiles,
    imported = 1,
    createdProfileIds = profiles.map(({ id }) => id),
    queueFailure = false
  }: {
    profiles: Profile[];
    imported?: number;
    createdProfileIds?: string[];
    queueFailure?: boolean;
  }) {
    const request = await confirmedRequest();

    const readProfiles = jest.fn().mockResolvedValue(profiles);

    const originalFindMany = db.symbolProfile.findMany.bind(db.symbolProfile);

    const profileQuery = jest
      .spyOn(db.symbolProfile, 'findMany')
      .mockImplementation((args) => {
        if ('id' in args.where) {
          return readProfiles(args) as ReturnType<typeof originalFindMany>;
        }

        return originalFindMany(args);
      });

    const execute = jest
      .spyOn(QuestradeExecutionCoordinator.prototype, 'execute')
      .mockResolvedValue({
        imported,
        orderIds: imported ? ['committed-order'] : [],
        createdProfileIds,
        restored: true
      });

    if (queueFailure) {
      gatherSymbols.mockRejectedValueOnce(new Error('Synthetic queue failure'));
    }

    const response = await service.execute(request, OWNER, {
      digest: 'a'.repeat(64),
      confirmNegativeBalance: false
    });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(response.receipt).toEqual({ imported });

    return { response, readProfiles, profileQuery };
  }

  it('uses the earliest persisted activity and preserves profile identity', async () => {
    const { readProfiles } = await executeWithReceipt({
      profiles: [profileA]
    });

    expect(readProfiles).toHaveBeenCalledTimes(1);
    expect(readProfiles).toHaveBeenCalledWith({
      where: { id: { in: [profileA.id] } },
      select: {
        id: true,
        dataSource: true,
        symbol: true,
        activities: {
          orderBy: { date: 'asc' },
          select: { date: true },
          take: 1
        }
      }
    });

    expect(gatherSymbols).toHaveBeenCalledTimes(1);
    expect(gatherSymbols).toHaveBeenCalledWith({
      priority: DATA_GATHERING_QUEUE_PRIORITY_HIGH,
      dataGatheringItems: [
        {
          dataSource: 'YAHOO',
          symbol: 'MSFT',
          expectedProfileId: profileA.id,
          date: firstDate
        }
      ]
    });
  });

  it('preserves independent dates and identities for multiple profiles', async () => {
    await executeWithReceipt({
      profiles: [profileA, profileB],
      imported: 2
    });

    expect(gatherSymbols).toHaveBeenCalledTimes(1);
    expect(gatherSymbols).toHaveBeenCalledWith({
      priority: DATA_GATHERING_QUEUE_PRIORITY_HIGH,
      dataGatheringItems: [
        {
          dataSource: 'YAHOO',
          symbol: 'MSFT',
          expectedProfileId: profileA.id,
          date: firstDate
        },
        {
          dataSource: 'YAHOO',
          symbol: 'AAPL',
          expectedProfileId: profileB.id,
          date: secondDate
        }
      ]
    });
  });

  it('excludes profiles without persisted activities', async () => {
    await executeWithReceipt({
      profiles: [emptyProfile, profileA]
    });

    expect(gatherSymbols).toHaveBeenCalledTimes(1);
    expect(gatherSymbols).toHaveBeenCalledWith({
      priority: DATA_GATHERING_QUEUE_PRIORITY_HIGH,
      dataGatheringItems: [
        {
          dataSource: 'YAHOO',
          symbol: 'MSFT',
          expectedProfileId: profileA.id,
          date: firstDate
        }
      ]
    });
  });

  it('does not construct malformed jobs when no activities exist', async () => {
    await executeWithReceipt({
      profiles: [emptyProfile]
    });

    expect(gatherSymbols).toHaveBeenCalledTimes(1);
    expect(gatherSymbols).toHaveBeenCalledWith({
      priority: DATA_GATHERING_QUEUE_PRIORITY_HIGH,
      dataGatheringItems: []
    });
  });

  it('does not gather again on a replay without new profiles', async () => {
    const { readProfiles } = await executeWithReceipt({
      profiles: [],
      imported: 0,
      createdProfileIds: []
    });

    expect(readProfiles).not.toHaveBeenCalled();
    expect(gatherSymbols).not.toHaveBeenCalled();
  });

  it('preserves the committed receipt when gathering fails', async () => {
    const { response } = await executeWithReceipt({
      profiles: [profileA],
      queueFailure: true
    });

    expect(gatherSymbols).toHaveBeenCalledTimes(1);
    expect(response.receipt).toEqual({ imported: 1 });
  });
});
