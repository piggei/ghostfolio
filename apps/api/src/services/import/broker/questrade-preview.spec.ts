import { QuestradeInstrumentResolver } from './questrade-instrument-resolver';
import { QuestradePreviewCoordinator } from './questrade-preview';
import type {
  QuestradeCatalogEntry,
  QuestradeDestination
} from './questrade-preview';
import { QuestradePrismaPreviewReader } from './questrade-preview-reader';
import { QUESTRADE_COLUMNS, QuestradeAdapter } from './questrade.adapter';

const xic =
  '2026-01-02,2026-01-05,Buy,XIC,iShares Core ETF,10,40,-400,0,-400,CAD,00000000,Trades,Margin';
const msft =
  '2026-01-02,2026-01-05,Buy,MSFT,Microsoft Corp,2,410,-820,-4.95,-824.95,USD,00000000,Trades,Margin';
const interest =
  '2026-01-02,2026-01-05,,,' +
  'Interest,0,0,0,0,-3,CAD,00000000,Interest,Margin';
const csv = (...rows: string[]) =>
  [QUESTRADE_COLUMNS.join(','), ...rows].join('\n');
const source = csv(xic, msft);
const report = new QuestradeAdapter().parse(source);
const cad = report.groups.find((group) => group.currency === 'CAD')!.key;
const usd = report.groups.find((group) => group.currency === 'USD')!.key;
const destination = (id: string, currency: string): QuestradeDestination => ({
  id,
  name: id,
  currency,
  cash: { currency, openingDate: '2025-01-01', revision: 1 }
});
const visible = (overrides = {}): QuestradeCatalogEntry => ({
  symbol: 'XIC.TO',
  status: 'VISIBLE',
  profile: {
    symbol: 'XIC.TO',
    id: 'existing',
    currency: 'CAD',
    assetClass: 'EQUITY',
    assetSubClass: 'ETF',
    isin: 'EXISTING-ISIN',
    isActive: true,
    updatedAt: '2025-01-01T00:00:00.000Z',
    ...overrides
  }
});
function fixture() {
  const accounts = [
    destination('cad', 'CAD'),
    destination('usd', 'USD'),
    { ...destination('legacy', 'CAD'), cash: null },
    {
      ...destination('wrong-ledger', 'CAD'),
      cash: destination('wrong', 'USD').cash
    }
  ];
  const reader = {
    accounts: jest.fn(async () => accounts),
    profiles: jest.fn(async (): Promise<QuestradeCatalogEntry[]> => [])
  };
  const provider = {
    search: jest.fn(
      async ({ query }: { query: string; requestTimeout: number }) => ({
        status: 'OK',
        items: [{ symbol: query === 'XIC' ? 'XIC.TO' : query }]
      })
    ),
    getListingQuote: jest.fn(
      async ({ symbol }: { symbol: string; requestTimeout: number }) => ({
        symbol,
        currency: symbol === 'XIC.TO' ? 'CAD' : 'USD',
        exchange: symbol === 'XIC.TO' ? 'TOR' : 'NMS',
        assetSubClass: symbol === 'XIC.TO' ? 'ETF' : 'STOCK',
        name: symbol
      })
    )
  };
  const coordinator = new QuestradePreviewCoordinator(
    reader,
    new QuestradeInstrumentResolver(provider)
  );
  const input = {
    csv: source,
    groupKey: cad,
    accountId: 'cad',
    useOperationDate: true
  };
  const confirm = async () => {
    const result = await coordinator.preview(input, 'owner');
    const item = result.selection!.instruments[0];
    return { ...input, symbols: { [item.key]: item.candidates[0].key } };
  };
  return { accounts, reader, provider, coordinator, input, confirm };
}

describe('Questrade read-only selection preview', () => {
  it('lists account/currency groups and only compatible managed destinations without provider calls', async () => {
    const { coordinator, reader, provider } = fixture();
    const result = await coordinator.preview({ csv: source }, 'owner');
    expect(result.selection).toBeNull();
    expect(result.executionAllowed).toBe(false);
    expect(
      result.groups
        .find((group) => group.key === cad)!
        .destinations.map((account) => account.id)
    ).toEqual(['cad']);
    expect(
      result.groups
        .find((group) => group.key === usd)!
        .destinations.map((account) => account.id)
    ).toEqual(['usd']);
    expect(
      result.groups
        .find((group) => group.key === cad)!
        .incompatibleDestinations.map(({ id, reason }) => [id, reason])
    ).toEqual([
      ['legacy', 'ACCOUNT_CASH_INACTIVE'],
      ['usd', 'ACCOUNT_CURRENCY_MISMATCH'],
      ['wrong-ledger', 'ACCOUNT_CASH_CURRENCY_MISMATCH']
    ]);
    expect(reader.accounts).toHaveBeenCalledWith('owner');
    expect(provider.search).not.toHaveBeenCalled();
    expect(reader.profiles).not.toHaveBeenCalled();
  });
  it.each(['usd', 'legacy', 'wrong-ledger', 'foreign'])(
    'blocks incompatible or unavailable account %s without provider requests',
    async (accountId) => {
      const { coordinator, input, provider } = fixture();
      const result = await coordinator.preview(
        { ...input, accountId },
        'owner'
      );
      expect(result.selection!.issues).toContainEqual({
        code: 'ACCOUNT_INCOMPATIBLE'
      });
      expect(result.selection!.selectionComplete).toBe(false);
      expect(provider.search).not.toHaveBeenCalled();
    }
  );
  it('requires explicit account selection', async () => {
    const { coordinator, input } = fixture();
    const result = await coordinator.preview(
      { ...input, accountId: undefined },
      'owner'
    );
    expect(result.selection!.issues).toContainEqual({
      code: 'ACCOUNT_REQUIRED'
    });
  });
  it('resolves only the selected group and returns exact gross, fees and net', async () => {
    const { coordinator, input, provider, reader } = fixture();
    const result = await coordinator.preview(
      { ...input, groupKey: usd, accountId: 'usd' },
      'owner'
    );
    expect(result.selection!.totals).toMatchObject({
      currency: 'USD',
      observedNet: '-824.95',
      candidateGross: '-820',
      candidateFee: '4.95',
      candidateNet: '-824.95',
      excludedNet: '0',
      unresolvedNet: '0'
    });
    expect(provider.search).toHaveBeenCalledTimes(1);
    expect(reader.profiles).toHaveBeenCalledWith('owner', ['MSFT']);
    expect(result.selection!.selectionComplete).toBe(false);
  });
  it('reconciles the five-trade public-sample scenario by currency', async () => {
    const { coordinator, input } = fixture();
    const data = csv(
      xic,
      msft,
      xic
        .replace('2026-01-02,2026-01-05', '2026-01-03,2026-01-06')
        .replace(',10,40,-400,0,-400,', ',2,41,-82,0,-82,'),
      xic
        .replace('2026-01-02,2026-01-05', '2026-01-03,2026-01-06')
        .replace(',10,40,-400,0,-400,', ',3,41,-123,0,-123,'),
      xic
        .replace('2026-01-02,2026-01-05,Buy', '2026-01-04,2026-01-07,Sell')
        .replace(',10,40,-400,0,-400,', ',-4,42,168,0,168,')
    );
    const result = await coordinator.preview({ ...input, csv: data }, 'owner');
    expect(result.report.counts.TRADE_CANDIDATE).toBe(5);
    expect(result.selection!.totals).toMatchObject({
      currency: 'CAD',
      candidateGross: '-437',
      candidateNet: '-437',
      candidateFee: '0'
    });
    expect(result.selection!.instruments[0].affectedRows).toBe(4);
    expect(
      result.groups.find((group) => group.currency === 'USD')!.candidateNet
    ).toBe('-824.95');
  });
  it('requires confirmation and never authorizes financial execution', async () => {
    const { coordinator, confirm } = fixture();
    const input = await confirm();
    const result = await coordinator.preview(input, 'owner');
    expect(result.selection!.selectionComplete).toBe(true);
    expect(result.selection!.catalog[0].status).toBe('NEW_PROFILE');
    expect(result.executionAllowed).toBe(false);
    expect(result.accountingCoverage).toBe('UNVERIFIED');
    expect(result.selection!.digest).toMatch(/^[a-f0-9]{64}$/);
    expect((await coordinator.preview(input, 'owner')).selection!.digest).toBe(
      result.selection!.digest
    );
  });
  it('binds the digest to owner, report, destination revision and date policy', async () => {
    const { coordinator, confirm, accounts } = fixture();
    const input = await confirm();
    const digest = (await coordinator.preview(input, 'owner')).selection!
      .digest;
    expect(
      (await coordinator.preview(input, 'other')).selection!.digest
    ).not.toBe(digest);
    expect(
      (await coordinator.preview({ ...input, csv: csv(msft, xic) }, 'owner'))
        .selection!.digest
    ).not.toBe(digest);
    expect(
      (
        await coordinator.preview(
          { ...input, useOperationDate: false },
          'owner'
        )
      ).selection!.digest
    ).not.toBe(digest);
    accounts[0].cash!.revision++;
    expect(
      (await coordinator.preview(input, 'owner')).selection!.digest
    ).not.toBe(digest);
  });
  it('preserves a compatible existing profile and its ISIN', async () => {
    const { coordinator, confirm, reader } = fixture();
    reader.profiles.mockResolvedValue([visible()]);
    const result = await coordinator.preview(await confirm(), 'owner');
    expect(result.selection!.catalog[0]).toMatchObject({
      status: 'EXISTING_PROFILE',
      profile: { id: 'existing', isin: 'EXISTING-ISIN' }
    });
    expect(result.selection!.selectionComplete).toBe(true);
  });
  it.each([
    visible({ currency: 'USD' }),
    visible({ isActive: false }),
    visible({ assetSubClass: 'STOCK' }),
    { symbol: 'XIC.TO', status: 'UNAVAILABLE' } as const
  ])('blocks conflicting catalog entry %j', async (entry) => {
    const { coordinator, confirm, reader } = fixture();
    reader.profiles.mockResolvedValue([entry]);
    const result = await coordinator.preview(await confirm(), 'owner');
    expect(result.selection!.catalog[0]).toMatchObject({
      status: 'PROFILE_CONFLICT'
    });
    expect(result.selection!.catalog[0].profile).toBeUndefined();
    expect(result.selection!.selectionComplete).toBe(false);
    expect(
      result.selection!.issues.some(
        (issue) => issue.code === 'PROFILE_CONFLICT'
      )
    ).toBe(true);
  });
  it('preserves the existing asset class of a compatible ETF', async () => {
    const { coordinator, confirm, reader } = fixture();
    reader.profiles.mockResolvedValue([
      visible({ assetClass: 'FIXED_INCOME' })
    ]);
    const result = await coordinator.preview(await confirm(), 'owner');
    expect(result.selection!.catalog[0]).toMatchObject({
      status: 'EXISTING_PROFILE',
      profile: { assetClass: 'FIXED_INCOME', assetSubClass: 'ETF' }
    });
    expect(result.selection!.selectionComplete).toBe(true);
  });
  it('requires operation-date consent and respects the managed opening date', async () => {
    const { coordinator, confirm, accounts } = fixture();
    const input = await confirm();
    accounts[0].cash!.openingDate = '2026-01-03';
    const result = await coordinator.preview(
      { ...input, useOperationDate: false },
      'owner'
    );
    expect(result.selection!.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(['DATE_POLICY', 'BEFORE_OPENING'])
    );
  });
  it('keeps unsupported cash visible and allows only explicit valid exclusions', async () => {
    const { coordinator, input } = fixture();
    const data = csv(xic, interest);
    const unsupported = new QuestradeAdapter().parse(data).rows[1];
    expect(unsupported.status).toBe('UNSUPPORTED');
    const result = await coordinator.preview({ ...input, csv: data }, 'owner');
    expect(result.selection!.totals.unresolvedNet).toBe('-3');
    const excluded = await coordinator.preview(
      { ...input, csv: data, excluded: [unsupported.rowHash!] },
      'owner'
    );
    expect(excluded.selection!.totals).toMatchObject({
      observedNet: '-403',
      candidateNet: '-400',
      excludedNet: '-3',
      unresolvedNet: '0'
    });
    expect(
      excluded.selection!.issues.some(
        (issue) => issue.code === 'UNSUPPORTED_ROW'
      )
    ).toBe(false);
    await expect(
      coordinator.preview(
        { ...input, excluded: [report.rows[0].rowHash!] },
        'owner'
      )
    ).rejects.toThrow();
  });
  it('blocks ambiguous rows and refuses to exclude their shared hash', async () => {
    const { coordinator, input } = fixture();
    const data = csv(xic, xic);
    const result = await coordinator.preview({ ...input, csv: data }, 'owner');
    expect(result.selection!.issues).toContainEqual({
      code: 'AMBIGUOUS_ROW',
      lines: [2, 3]
    });
    await expect(
      coordinator.preview(
        { ...input, csv: data, excluded: [report.rows[0].rowHash!] },
        'owner'
      )
    ).rejects.toThrow();
  });
  it('keeps distinct brokerage accounts separate even in the same currency', async () => {
    const { coordinator, input } = fixture();
    const result = await coordinator.preview(
      { ...input, csv: csv(xic, xic.replace('00000000', '00000001')) },
      'owner'
    );
    expect(result.groups).toHaveLength(2);
    expect(result.selection!.totals.candidateNet).toBe('-400');
    expect(result.selection!.instruments[0].affectedRows).toBe(1);
  });
  it('blocks conflicting account types and future operations', async () => {
    const { coordinator, input } = fixture();
    const data = csv(
      xic,
      xic
        .replace('2026-01-02,2026-01-05', '2099-01-02,2099-01-05')
        .replace('Trades,Margin', 'Trades,TFSA')
    );
    const result = await coordinator.preview({ ...input, csv: data }, 'owner');
    expect(result.selection!.issues).toEqual(
      expect.arrayContaining([
        { code: 'ACCOUNT_TYPE_CONFLICT' },
        { code: 'FUTURE_OPERATION', lines: [3] }
      ])
    );
  });
  it('binds catalog evidence to the digest and detects a stale listing choice', async () => {
    const { coordinator, confirm, reader, provider } = fixture();
    const input = await confirm();
    const original = await coordinator.preview(input, 'owner');
    reader.profiles.mockResolvedValue([visible()]);
    const withProfile = await coordinator.preview(input, 'owner');
    expect(withProfile.selection!.digest).not.toBe(original.selection!.digest);
    provider.getListingQuote.mockImplementation(async ({ symbol }) => ({
      symbol,
      currency: 'CAD',
      exchange: 'TOR',
      name: 'Changed listing name',
      assetSubClass: 'ETF'
    }));
    const stale = await coordinator.preview(input, 'owner');
    expect(stale.selection!.instruments[0].reason).toBe('INVALID_CHOICE');
    expect(stale.selection!.selectionComplete).toBe(false);
  });
  it('does not silently lose unassigned rows', async () => {
    const { coordinator, input } = fixture();
    const result = await coordinator.preview(
      { ...input, csv: csv(xic, msft.replace('00000000', '')) },
      'owner'
    );
    expect(result.unassignedLines).toEqual([3]);
    expect(result.selection!.issues).toContainEqual({
      code: 'UNASSIGNED_ROWS',
      lines: [3]
    });
  });
  it('rejects unknown groups, malformed choices and choices from another group', async () => {
    const { coordinator, input } = fixture();
    await expect(
      coordinator.preview({ ...input, groupKey: 'a'.repeat(64) }, 'owner')
    ).rejects.toThrow();
    await expect(
      coordinator.preview({ ...input, symbols: { invalid: 'value' } }, 'owner')
    ).rejects.toThrow();
    const result = await coordinator.preview(
      { ...input, groupKey: usd, accountId: 'usd' },
      'owner'
    );
    const item = result.selection!.instruments[0];
    await expect(
      coordinator.preview(
        { ...input, symbols: { [item.key]: item.candidates[0].key } },
        'owner'
      )
    ).rejects.toThrow();
  });
});

describe('Questrade Prisma preview reader', () => {
  it('scopes account and profile reads and checks hidden occupancy using only symbols', async () => {
    const account = {
      findMany: jest.fn(async () => [
        {
          id: 'cad',
          name: 'CAD',
          currency: 'CAD',
          cashState: {
            currency: 'CAD',
            openingDate: new Date('2025-01-01T00:00:00Z'),
            revision: 3
          }
        }
      ])
    };
    const symbolProfile = {
      findMany: jest.fn(async (args: { where: { OR?: unknown } }) =>
        args.where.OR ? [] : [{ symbol: 'XIC.TO' }]
      )
    };
    const reader = new QuestradePrismaPreviewReader({
      account,
      symbolProfile
    } as unknown as ConstructorParameters<
      typeof QuestradePrismaPreviewReader
    >[0]);
    expect(await reader.accounts('owner')).toEqual([
      {
        id: 'cad',
        name: 'CAD',
        currency: 'CAD',
        cash: { currency: 'CAD', openingDate: '2025-01-01', revision: 3 }
      }
    ]);
    expect(account.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'owner' } })
    );
    expect(await reader.profiles('owner', ['XIC.TO'])).toEqual([
      { symbol: 'XIC.TO', status: 'UNAVAILABLE' }
    ]);
    expect(symbolProfile.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: {
          dataSource: 'YAHOO',
          symbol: { in: ['XIC.TO'] },
          OR: [{ userId: null }, { userId: 'owner' }]
        }
      })
    );
    expect(symbolProfile.findMany).toHaveBeenNthCalledWith(2, {
      where: { dataSource: 'YAHOO', symbol: { in: ['XIC.TO'] } },
      select: { symbol: true },
      orderBy: { symbol: 'asc' }
    });
  });
});
