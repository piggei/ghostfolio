import {
  CAD,
  OWNER,
  OTHER,
  syntheticCsv,
  listingProvider
} from './__fixtures__/questrade.synthetic';
import { QuestradeProgressiveResolutionService } from './questrade-progressive-resolution.service';
import { QuestradeAdapter } from './questrade.adapter';

describe('Q07-D1 bounded progressive discovery', () => {
  it.each([25, 26, 50, 51])(
    'finishes %i identities in deterministic bounded batches and preserves valid confirmations',
    async (count) => {
      const service = new QuestradeProgressiveResolutionService();
      const csv = syntheticCsv(count);
      const report = new QuestradeAdapter().parse(csv);
      const input = { csv, groupKey: report.groups[0].key, accountId: CAD };
      const provider = listingProvider();
      const search = jest.spyOn(provider, 'search');
      let current = await service.resolve(
        OWNER,
        input,
        report.rows,
        {},
        provider
      );
      expect(search.mock.calls.length).toBe(Math.min(25, count));
      expect(current.instruments.map((i) => i.key)).toEqual(
        current.instruments.map((i) => i.key).sort()
      );
      let calls = 1;
      while (current.progress.pending) {
        const before = search.mock.calls.length;
        current = await service.resolve(
          OWNER,
          {
            ...input,
            resolution: { token: current.progress.token, action: 'NEXT' }
          },
          report.rows,
          {},
          provider
        );
        expect(search.mock.calls.length - before).toBeLessThanOrEqual(25);
        expect(++calls).toBeLessThanOrEqual(3);
      }
      expect(current.progress.completed).toBe(count);
      expect(
        current.instruments.every((i) => i.status === 'CONFIRMATION_REQUIRED')
      ).toBe(true);
      const choices = Object.fromEntries(
        current.instruments.map((i) => [i.key, i.candidates[0].key])
      );
      for (let i = 0; i < Math.ceil(count / 25); i++)
        current = await service.resolve(
          OWNER,
          {
            ...input,
            resolution: { token: current.progress.token, action: 'NEXT' }
          },
          report.rows,
          choices,
          provider
        );
      expect(current.instruments.every((i) => i.status === 'CONFIRMED')).toBe(
        true
      );
      const before = search.mock.calls.length;
      const last = await service.resolve(
        OWNER,
        { ...input, resolution: { token: current.progress.token } },
        report.rows,
        choices,
        provider
      );
      expect(search.mock.calls.length).toBe(before);
      expect(last.instruments.every((i) => i.status === 'CONFIRMED')).toBe(
        true
      );
    }
  );
  it('rejects another user, file, group or destination continuation', async () => {
    const service = new QuestradeProgressiveResolutionService();
    const csv = syntheticCsv(26);
    const report = new QuestradeAdapter().parse(csv);
    const input = { csv, groupKey: report.groups[0].key, accountId: CAD };
    const p = listingProvider();
    const current = await service.resolve(OWNER, input, report.rows, {}, p);
    for (const [owner, change] of [
      [OTHER, {}],
      [OWNER, { csv: csv + '\n' }],
      [OWNER, { groupKey: 'b'.repeat(64) }],
      [OWNER, { accountId: OTHER }]
    ] as const)
      await expect(
        service.resolve(
          owner,
          {
            ...input,
            ...change,
            resolution: { token: current.progress.token }
          },
          report.rows,
          {},
          p
        )
      ).rejects.toThrow('expired or changed');
  });
  it('separates unsearched, failed, unresolvable and retryable states', async () => {
    const service = new QuestradeProgressiveResolutionService();
    const csv = syntheticCsv(51);
    const report = new QuestradeAdapter().parse(csv);
    const input = { csv, groupKey: report.groups[0].key, accountId: CAD };
    const p = listingProvider();
    let fail = true;
    const original = p.search;
    p.search = async (value) => {
      if (fail) throw Error('private provider error');
      return original(value);
    };
    let result = await service.resolve(OWNER, input, report.rows, {}, p);
    expect(
      [...result.states.values()].filter((s) => s === 'FAILED')
    ).toHaveLength(25);
    expect(
      [...result.states.values()].filter((s) => s === 'NOT_SEARCHED')
    ).toHaveLength(26);
    result = await service.resolve(
      OWNER,
      {
        ...input,
        resolution: { token: result.progress.token, action: 'NEXT' }
      },
      report.rows,
      {},
      p
    );
    expect(result.progress.retryable).toBe(50);
    fail = false;
    result = await service.resolve(
      OWNER,
      {
        ...input,
        resolution: { token: result.progress.token, action: 'RETRY' }
      },
      report.rows,
      {},
      p
    );
    expect(result.progress.completed).toBe(25);
    expect(result.progress.pending).toBe(1);
    result = await service.resolve(
      OWNER,
      {
        ...input,
        resolution: { token: result.progress.token, action: 'NEXT' }
      },
      report.rows,
      {},
      p
    );
    expect(result.progress.completed).toBe(26);
  });
  it('does not trust manipulated listing confirmations', async () => {
    const service = new QuestradeProgressiveResolutionService();
    const csv = syntheticCsv(1);
    const report = new QuestradeAdapter().parse(csv);
    const input = { csv, groupKey: report.groups[0].key, accountId: CAD };
    const p = listingProvider();
    let result = await service.resolve(OWNER, input, report.rows, {}, p);
    const key = result.instruments[0].key;
    result = await service.resolve(
      OWNER,
      { ...input, resolution: { token: result.progress.token } },
      report.rows,
      { [key]: 'a'.repeat(64) },
      p
    );
    expect(result.instruments[0].status).toBe('UNRESOLVED');
    expect(result.instruments[0].reason).toBe('INVALID_CHOICE');
    expect(result.instruments[0].selected).toBeUndefined();
  });
  it('retains preview evidence within the session and expires session tokens', async () => {
    jest.useFakeTimers();
    try {
      const service = new QuestradeProgressiveResolutionService();
      const csv = syntheticCsv(1);
      const report = new QuestradeAdapter().parse(csv);
      const input = { csv, groupKey: report.groups[0].key, accountId: CAD };
      let result = await service.resolve(
        OWNER,
        input,
        report.rows,
        {},
        listingProvider()
      );
      const token = result.progress.token;
      const choices = {
        [result.instruments[0].key]: result.instruments[0].candidates[0].key
      };
      jest.advanceTimersByTime(120001);
      result = await service.resolve(
        OWNER,
        { ...input, resolution: { token } },
        report.rows,
        choices,
        listingProvider()
      );
      expect(result.instruments[0].status).toBe('CONFIRMED');
      expect(result.progress.pending).toBe(0);
      jest.advanceTimersByTime(600001);
      await expect(
        service.resolve(
          OWNER,
          { ...input, resolution: { token } },
          report.rows,
          choices,
          listingProvider()
        )
      ).rejects.toThrow('expired');
    } finally {
      jest.useRealTimers();
    }
  });
  it('finishes 51 identities across pauses longer than the old quote TTL', async () => {
    jest.useFakeTimers();
    try {
      const service = new QuestradeProgressiveResolutionService();
      const csv = syntheticCsv(51);
      const report = new QuestradeAdapter().parse(csv);
      const input = { csv, groupKey: report.groups[0].key, accountId: CAD };
      const provider = listingProvider();
      const search = jest.spyOn(provider, 'search');
      let result = await service.resolve(
        OWNER,
        input,
        report.rows,
        {},
        provider
      );
      const token = result.progress.token;
      const choices: Record<string, string> = {};
      for (const expected of [50, 51]) {
        jest.advanceTimersByTime(120001);
        result = await service.resolve(
          OWNER,
          { ...input, resolution: { token, action: 'NEXT' } },
          report.rows,
          choices,
          provider
        );
        expect(result.progress.completed).toBe(expected);
      }
      expect(search).toHaveBeenCalledTimes(51);
      for (const item of result.instruments)
        choices[item.key] = item.candidates[0].key;
      for (let i = 0; i < 3; i++) {
        result = await service.resolve(
          OWNER,
          { ...input, resolution: { token, action: 'NEXT' } },
          report.rows,
          choices,
          provider
        );
      }
      expect(result.progress.pending).toBe(0);
      expect(
        result.instruments.every((item) => item.status === 'CONFIRMED')
      ).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });
  it('does not retry a listing whose candidate limit is exceeded', async () => {
    const service = new QuestradeProgressiveResolutionService();
    const csv = syntheticCsv(1).replace(',T000,', ',A-B-C-D,');
    const report = new QuestradeAdapter().parse(csv);
    const input = { csv, groupKey: report.groups[0].key, accountId: CAD };
    const provider = listingProvider();
    const variants = ['A-B-C-D', 'A.B-C-D', 'A-B.C-D', 'A-B-C.D'];
    const search = jest.spyOn(provider, 'search').mockResolvedValue({
      status: 'OK',
      items: variants.flatMap((symbol) =>
        ['', '.TO', '.V', '.CN'].map((suffix) => ({ symbol: symbol + suffix }))
      )
    });
    const quote = jest.fn(provider.getListingQuote!);
    provider.getListingQuote = quote;
    const first = await service.resolve(
      OWNER,
      input,
      report.rows,
      {},
      provider
    );
    expect(first.instruments[0].reason).toBe('CANDIDATE_LIMIT');
    expect(first.instruments[0].status).toBe('UNRESOLVED');
    expect(first.progress.retryable).toBe(0);
    expect(first.progress.pending).toBe(0);
    const second = await service.resolve(
      OWNER,
      {
        ...input,
        resolution: { token: first.progress.token, action: 'RETRY' }
      },
      report.rows,
      {},
      provider
    );
    expect(second.instruments[0].reason).toBe('CANDIDATE_LIMIT');
    expect(search).toHaveBeenCalledTimes(1);
    expect(quote).not.toHaveBeenCalled();
  });
  it('limits concurrent requests to one per session and two globally', async () => {
    const service = new QuestradeProgressiveResolutionService();
    const csv = syntheticCsv(1);
    const report = new QuestradeAdapter().parse(csv);
    const input = { csv, groupKey: report.groups[0].key, accountId: CAD };
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    const p = listingProvider();
    const search = p.search;
    p.search = async (args) => {
      await hold;
      return search(args);
    };
    const a = service.resolve(OWNER, input, report.rows, {}, p);
    const b = service.resolve(OTHER, input, report.rows, {}, p);
    await expect(
      service.resolve('third', input, report.rows, {}, p)
    ).rejects.toThrow('busy');
    release();
    await Promise.all([a, b]);
  });
  it('resumes quote-budget deferrals combined with a failed provider call', async () => {
    const service = new QuestradeProgressiveResolutionService();
    const csv = syntheticCsv(26);
    const report = new QuestradeAdapter().parse(csv);
    const input = { csv, groupKey: report.groups[0].key, accountId: CAD };
    let first = true;
    let quotes = 0;
    const p = {
      search: async ({ query }: { query: string; requestTimeout: number }) => {
        if (first) {
          first = false;
          throw Error('provider failed');
        }
        return {
          status: 'OK',
          items: [query, query + '.TO', query + '.V', query + '.CN'].map(
            (symbol) => ({ symbol })
          )
        };
      },
      getListingQuote: async ({
        symbol
      }: {
        symbol: string;
        requestTimeout: number;
      }) => {
        quotes++;
        return {
          symbol,
          currency: 'CAD',
          exchange: symbol.endsWith('.TO')
            ? 'TOR'
            : symbol.endsWith('.V')
              ? 'VAN'
              : symbol.endsWith('.CN')
                ? 'CNQ'
                : 'NMS',
          name: symbol,
          assetSubClass: 'ETF'
        };
      }
    };
    let result = await service.resolve(OWNER, input, report.rows, {}, p);
    expect(quotes).toBe(60);
    expect(result.progress.retryable).toBe(10);
    expect(result.progress.pending).toBe(10);
    result = await service.resolve(
      OWNER,
      {
        ...input,
        resolution: { token: result.progress.token, action: 'NEXT' }
      },
      report.rows,
      {},
      p
    );
    expect(result.progress.completed).toBe(16);
    result = await service.resolve(
      OWNER,
      {
        ...input,
        resolution: { token: result.progress.token, action: 'RETRY' }
      },
      report.rows,
      {},
      p
    );
    expect(result.progress.completed).toBe(26);
    expect(result.progress.pending).toBe(0);
    expect(result.progress.retryable).toBe(0);
  });
  it('evicts old sessions under the fixed session bound', async () => {
    const service = new QuestradeProgressiveResolutionService();
    const csv = syntheticCsv(1);
    const report = new QuestradeAdapter().parse(csv);
    const input = { csv, groupKey: report.groups[0].key, accountId: CAD };
    const first = await service.resolve(
      OWNER,
      input,
      report.rows,
      {},
      listingProvider()
    );
    for (let i = 0; i < 8; i++)
      await service.resolve(
        'user' + i,
        input,
        report.rows,
        {},
        listingProvider()
      );
    await expect(
      service.resolve(
        OWNER,
        { ...input, resolution: { token: first.progress.token } },
        report.rows,
        {},
        listingProvider()
      )
    ).rejects.toThrow('expired');
  });
});
