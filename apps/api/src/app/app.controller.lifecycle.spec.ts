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

  it('starts FX initialization without waiting for it during bootstrap', async () => {
    const { controller, initialize } = createController();

    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    initialize.mockReturnValue(pending);

    try {
      expect(controller.onApplicationBootstrap()).toBeUndefined();
      expect(initialize).toHaveBeenCalledTimes(1);
    } finally {
      release();
      await pending;
    }
  });

  it('preserves nonfatal FX initialization failures', async () => {
    const { controller, initialize } = createController();

    initialize.mockRejectedValue(new Error('FX provider unavailable'));

    expect(controller.onApplicationBootstrap()).toBeUndefined();
    await new Promise<void>((resolve) => setImmediate(resolve));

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

  it('completes app.init() while delayed FX initialization is still pending', async () => {
    let release!: () => void;
    let completed = false;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    }).then(() => {
      completed = true;
    });

    const initialize = jest.fn().mockReturnValue(pending);
    const module = await createModule(initialize);
    const app = module.createNestApplication({ logger: false });

    try {
      await expect(app.init()).resolves.toBe(app);
      expect(initialize).toHaveBeenCalledTimes(1);
      expect(completed).toBe(false);
    } finally {
      release();
      await pending;
      await app.close();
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
