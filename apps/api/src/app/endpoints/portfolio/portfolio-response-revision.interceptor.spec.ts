import { PortfolioResponseFxRateUnavailableError } from '@ghostfolio/api/services/exchange-rate-data/interfaces/portfolio-response-fx-capture.interface';
import { DEFAULT_CURRENCY } from '@ghostfolio/common/config';

import {
  BadRequestException,
  ExecutionContext,
  InternalServerErrorException,
  ServiceUnavailableException
} from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';

import { PortfolioResponseRevisionInterceptor } from './portfolio-response-revision.interceptor';

describe('PortfolioResponseRevisionInterceptor', () => {
  const response = { performance: { totalInvestment: 100 } };
  const setup = ({
    ng = true,
    enabled = true,
    split = true,
    currency = 'EUR',
    storedCurrency = currency,
    missing = false,
    responseFx = false
  } = {}) => {
    const getRevision = jest.fn().mockResolvedValue('revision-a');
    const findUnique = jest.fn().mockResolvedValue({
      settings: { settings: { baseCurrency: storedCurrency } }
    });
    const get = jest.fn((key: string) => {
      switch (key) {
        case 'GHOSTFOLIO_NG':
          return ng;
        case 'ENABLE_FEATURE_PORTFOLIO_RESPONSE_REVISION_GUARD':
          return enabled;
        case 'ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION':
          return split;
        case 'ENABLE_FEATURE_PORTFOLIO_RESPONSE_FX_CONTEXT':
          return responseFx;
        case 'CACHE_QUOTES_TTL':
          return 60000;
      }
    });
    const request = {
      user: {
        id: 'auth-user',
        settings: { settings: { baseCurrency: 'GBP' } }
      },
      impersonation: missing
        ? undefined
        : { userId: 'target-user', userSettings: { baseCurrency: currency } }
    };
    const context = {
      switchToHttp: () => ({ getRequest: () => request })
    } as unknown as ExecutionContext;
    const next = { handle: jest.fn(() => of(response)) };
    let fxActive = false;
    const fx = {
      withPortfolioResponseRates: jest.fn(async (_scope, operation) => {
        fxActive = true;
        try {
          return await operation();
        } finally {
          fxActive = false;
        }
      }),
      isPortfolioResponseFxCurrent: jest.fn().mockResolvedValue(true)
    };
    const subject = new PortfolioResponseRevisionInterceptor(
      { get } as never,
      { user: { findUnique } } as never,
      { getRevision } as never,
      fx as never
    );
    const run = () => lastValueFrom(subject.intercept(context, next));
    return {
      subject,
      context,
      getRevision,
      findUnique,
      next,
      run,
      fx,
      isFxActive: () => fxActive
    };
  };

  it.each([{ ng: false }, { enabled: false }])(
    'preserves the unguarded path when disabled: %j',
    async (options) => {
      const { run, getRevision, findUnique } = setup(options);
      expect(await run()).toBe(response);
      expect(getRevision).not.toHaveBeenCalled();
      expect(findUnique).not.toHaveBeenCalled();
    }
  );

  it('checks the authorized target and base currency before and after the handler', async () => {
    const { run, getRevision, findUnique, next } = setup();
    next.handle.mockImplementationOnce(() => {
      expect(getRevision).toHaveBeenCalledTimes(1);
      expect(findUnique).toHaveBeenCalledTimes(1);
      return of(response);
    });
    expect(await run()).toBe(response);
    expect(getRevision.mock.calls).toEqual([
      ['target-user', 'EUR', true],
      ['target-user', 'EUR', true]
    ]);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'target-user' },
      select: { settings: { select: { settings: true } } }
    });
    expect(next.handle).toHaveBeenCalledTimes(1);
  });

  it('uses the default currency when the target has no settings', async () => {
    const { run, findUnique, getRevision } = setup({
      currency: DEFAULT_CURRENCY
    });
    findUnique.mockResolvedValueOnce({ settings: null });
    expect(await run()).toBe(response);
    expect(getRevision).toHaveBeenCalledWith(
      'target-user',
      DEFAULT_CURRENCY,
      true
    );
  });

  it('rejects stale impersonation currency before invoking the handler', async () => {
    const { run, next } = setup({ storedCurrency: 'USD' });
    await expect(run()).rejects.toThrow(
      'Portfolio settings changed before request'
    );
    expect(next.handle).not.toHaveBeenCalled();
  });

  it('fails closed without an authorized target', async () => {
    const { run, next, getRevision } = setup({ missing: true });
    await expect(run()).rejects.toBeInstanceOf(InternalServerErrorException);
    expect(next.handle).not.toHaveBeenCalled();
    expect(getRevision).not.toHaveBeenCalled();
  });

  it('rejects an unavailable initial revision without invoking the handler', async () => {
    const { run, next, getRevision } = setup();
    getRevision.mockRejectedValueOnce(new Error('database connection failure'));
    await expect(run()).rejects.toThrow('Portfolio revision unavailable');
    expect(next.handle).not.toHaveBeenCalled();
  });

  it('fails closed if the target settings cannot be read', async () => {
    const { run, next, findUnique } = setup();
    findUnique.mockRejectedValueOnce(new Error('database failure'));
    await expect(run()).rejects.toThrow('Portfolio settings unavailable');
    expect(next.handle).not.toHaveBeenCalled();
  });

  it('rejects a changed revision without repeating the handler', async () => {
    const { run, next, getRevision } = setup();
    getRevision
      .mockResolvedValueOnce('revision-a')
      .mockResolvedValueOnce('revision-b');
    await expect(run()).rejects.toThrow(
      'Portfolio revision changed during request'
    );
    expect(next.handle).toHaveBeenCalledTimes(1);
  });

  it('rejects an unavailable final revision after the handler finishes', async () => {
    const { run, next, getRevision } = setup();
    getRevision
      .mockResolvedValueOnce('revision-a')
      .mockRejectedValueOnce(new Error('database failure'));
    await expect(run()).rejects.toThrow('Portfolio revision unavailable');
    expect(next.handle).toHaveBeenCalledTimes(1);
  });

  it('preserves a pending split rejection from the revision service', async () => {
    const { run, next, getRevision } = setup();
    const error = new ServiceUnavailableException(
      'Portfolio split adjustment pending'
    );
    getRevision.mockRejectedValueOnce(error);
    await expect(run()).rejects.toBe(error);
    expect(next.handle).not.toHaveBeenCalled();
  });

  it('preserves handler errors instead of masking their HTTP status', async () => {
    const { run, next, getRevision } = setup();
    const error = new BadRequestException('Invalid period');
    next.handle.mockReturnValueOnce(throwError(() => error));
    await expect(run()).rejects.toBe(error);
    expect(getRevision).toHaveBeenCalledTimes(1);
  });

  it('does not request the split guard when coordination is disabled', async () => {
    const { run, getRevision } = setup({ split: false });
    expect(await run()).toBe(response);
    expect(getRevision.mock.calls).toEqual([
      ['target-user', 'EUR', false],
      ['target-user', 'EUR', false]
    ]);
  });

  it('binds the effective portfolio FX context before subscription and validates it afterwards', async () => {
    const { run, fx, next, isFxActive } = setup({ responseFx: true });
    next.handle.mockImplementationOnce(() => {
      expect(isFxActive()).toBe(true);
      return of(response);
    });
    fx.isPortfolioResponseFxCurrent.mockImplementationOnce(async () => {
      expect(isFxActive()).toBe(true);
      return true;
    });
    expect(await run()).toBe(response);
    expect(fx.withPortfolioResponseRates).toHaveBeenCalledWith(
      { userId: 'target-user', userCurrency: 'EUR', ttlMs: 60000 },
      expect.any(Function)
    );
    expect(fx.isPortfolioResponseFxCurrent).toHaveBeenCalledTimes(1);
    expect(isFxActive()).toBe(false);
  });

  it('does not acquire response FX without the revision guard', async () => {
    const { run, fx } = setup({ enabled: false, responseFx: true });
    expect(await run()).toBe(response);
    expect(fx.withPortfolioResponseRates).not.toHaveBeenCalled();
  });

  it('rejects failed or superseded FX acquisition before invoking the controller', async () => {
    const first = setup({ responseFx: true });
    first.fx.withPortfolioResponseRates.mockRejectedValueOnce(
      new Error('provider unavailable')
    );
    await expect(first.run()).rejects.toThrow(
      'Portfolio response FX unavailable'
    );
    expect(first.next.handle).not.toHaveBeenCalled();
    const second = setup({ responseFx: true });
    second.fx.withPortfolioResponseRates.mockResolvedValueOnce(undefined);
    await expect(second.run()).rejects.toThrow(
      'Portfolio response FX revision changed'
    );
    expect(second.next.handle).not.toHaveBeenCalled();
  });

  it('rejects a changed or unavailable final FX identity without replaying the handler', async () => {
    const first = setup({ responseFx: true });
    first.fx.isPortfolioResponseFxCurrent.mockResolvedValueOnce(false);
    await expect(first.run()).rejects.toThrow(
      'Portfolio response FX revision changed'
    );
    expect(first.next.handle).toHaveBeenCalledTimes(1);
    const second = setup({ responseFx: true });
    second.fx.isPortfolioResponseFxCurrent.mockRejectedValueOnce(
      new Error('database unavailable')
    );
    await expect(second.run()).rejects.toThrow(
      'Portfolio response FX revision unavailable'
    );
    expect(second.next.handle).toHaveBeenCalledTimes(1);
  });

  it('preserves handler failures and a valid undefined result inside the FX context', async () => {
    const failed = setup({ responseFx: true });
    const error = new BadRequestException('invalid period');
    failed.next.handle.mockReturnValueOnce(throwError(() => error));
    await expect(failed.run()).rejects.toBe(error);
    expect(failed.fx.isPortfolioResponseFxCurrent).not.toHaveBeenCalled();
    const empty = setup({ responseFx: true });
    empty.next.handle.mockReturnValueOnce(of(undefined));
    await expect(empty.run()).resolves.toBeUndefined();
    expect(empty.fx.isPortfolioResponseFxCurrent).toHaveBeenCalledTimes(1);
  });

  it('returns a controlled failure for an unavailable current FX rate', async () => {
    const { run, next } = setup({ responseFx: true });
    next.handle.mockReturnValueOnce(
      throwError(
        () =>
          new PortfolioResponseFxRateUnavailableError('missing current rate')
      )
    );
    await expect(run()).rejects.toThrow(
      'Portfolio response FX rate unavailable'
    );
    expect(next.handle).toHaveBeenCalledTimes(1);
  });

  it('never emits the response before the final revision resolves', async () => {
    const { subject, context, next, getRevision } = setup();
    let resolveFinal!: (value: string) => void;
    let signalFinal!: () => void;
    const finalRead = new Promise<void>((resolve) => {
      signalFinal = resolve;
    });
    getRevision
      .mockResolvedValueOnce('revision-a')
      .mockImplementationOnce(() => {
        signalFinal();
        return new Promise<string>((resolve) => {
          resolveFinal = resolve;
        });
      });
    const emitted: unknown[] = [];
    const finished = new Promise<void>((resolve, reject) => {
      subject.intercept(context, next).subscribe({
        next: (value) => emitted.push(value),
        complete: resolve,
        error: reject
      });
    });
    await finalRead;
    expect(emitted).toEqual([]);
    resolveFinal('revision-a');
    await finished;
    expect(emitted).toEqual([response]);
  });
});
