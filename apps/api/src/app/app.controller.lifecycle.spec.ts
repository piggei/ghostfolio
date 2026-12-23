import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';

import { Test } from '@nestjs/testing';

import { AppController } from './app.controller';

describe('AppController FX bootstrap lifecycle', () => {
  const createController = () => {
    const initialize = jest.fn<Promise<void>, []>();

    const controller = new AppController({
      initialize
    } as unknown as ExchangeRateDataService);

    return { controller, initialize };
  };

  it('does not start FX initialization in the constructor', () => {
    const { initialize } = createController();

    expect(initialize).not.toHaveBeenCalled();
  });

  it('awaits FX initialization during application bootstrap', async () => {
    const { controller, initialize } = createController();

    let resolve!: () => void;

    initialize.mockReturnValue(
      new Promise<void>((complete) => {
        resolve = complete;
      })
    );

    let completed = false;

    const bootstrap = controller.onApplicationBootstrap().then(() => {
      completed = true;
    });

    await Promise.resolve();

    expect(initialize).toHaveBeenCalledTimes(1);
    expect(completed).toBe(false);

    resolve();

    await bootstrap;

    expect(completed).toBe(true);
  });

  it('preserves nonfatal FX initialization failures', async () => {
    const { controller, initialize } = createController();

    initialize.mockRejectedValue(new Error('FX provider unavailable'));

    await expect(controller.onApplicationBootstrap()).resolves.toBeUndefined();

    expect(initialize).toHaveBeenCalledTimes(1);
  });
});

describe('NestJS application bootstrap integration', () => {
  const createModule = async (initialize: () => Promise<void>) => {
    return Test.createTestingModule({
      controllers: [AppController],
      providers: [
        {
          provide: ExchangeRateDataService,
          useValue: { initialize }
        }
      ]
    }).compile();
  };

  it('does not initialize FX until NestJS initializes the application', async () => {
    const initialize = jest.fn().mockResolvedValue(undefined);
    const module = await createModule(initialize);
    const app = module.createNestApplication({ logger: false });

    try {
      expect(initialize).not.toHaveBeenCalled();

      await app.init();

      expect(initialize).toHaveBeenCalledTimes(1);

      await app.init();

      expect(initialize).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it('waits for a delayed FX initialization before completing app.init()', async () => {
    let release!: () => void;
    let entered!: () => void;

    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });

    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });

    const initialize = jest.fn().mockImplementation(() => {
      entered();

      return pending;
    });

    const module = await createModule(initialize);
    const app = module.createNestApplication({ logger: false });

    let completed = false;

    const startup = app.init().then(() => {
      completed = true;
    });

    try {
      await Promise.race([
        started,
        startup.then(() => {
          throw new Error('Application initialized before FX startup');
        })
      ]);

      expect(initialize).toHaveBeenCalledTimes(1);
      expect(completed).toBe(false);

      release();

      await startup;

      expect(completed).toBe(true);
    } finally {
      release();

      try {
        await startup;
      } finally {
        await app.close();
      }
    }
  });

  it('completes NestJS application initialization when the FX provider rejects', async () => {
    const initialize = jest
      .fn()
      .mockRejectedValue(new Error('Controlled FX provider unavailability'));

    const module = await createModule(initialize);
    const app = module.createNestApplication({ logger: false });

    try {
      await expect(app.init()).resolves.toBe(app);

      expect(initialize).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
});
