import { DataSource } from '@prisma/client';

import { PortfolioSnapshotRevisionService } from './portfolio-snapshot-revision.service';

describe('Persistent portfolio FX revision configuration', () => {
  const hash = 'a'.repeat(64);

  it('uses the requested base and FX provider and separates provider identities', async () => {
    const query = jest
      .fn()
      .mockResolvedValue([{ revision: hash, hasGlobal: true }]);
    const get = jest.fn().mockReturnValue(DataSource.YAHOO);
    const revision = new PortfolioSnapshotRevisionService(
      { $queryRaw: query } as never,
      { get } as never
    );

    const yahoo = await revision.getRevision('user-fx', 'CHF');
    expect(yahoo).toBe(`durable-v4-YAHOO-${hash}`);
    expect(get).toHaveBeenCalledWith('DATA_SOURCE_EXCHANGE_RATES');
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0].slice(1)).toEqual(
      expect.arrayContaining(['user-fx', 'CHF', DataSource.YAHOO])
    );

    get.mockReturnValue(DataSource.MANUAL);
    const manual = await revision.getRevision('user-fx', 'CHF');
    expect(manual).toBe(`durable-v4-MANUAL-${hash}`);
    expect(manual).not.toBe(yahoo);
    expect(query.mock.calls[1].slice(1)).toContain(DataSource.MANUAL);
  });

  it('fails closed on an invalid FX provider before reading revision metadata', async () => {
    const query = jest.fn();
    const revision = new PortfolioSnapshotRevisionService(
      { $queryRaw: query } as never,
      { get: () => 'INVALID_PROVIDER' } as never
    );
    await expect(revision.getRevision('user-fx', 'EUR')).rejects.toThrow(
      'Persistent portfolio FX data source unavailable'
    );
    expect(query).not.toHaveBeenCalled();
  });
});
