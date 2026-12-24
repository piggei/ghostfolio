import { JwtStrategy } from '@ghostfolio/api/app/endpoints/auth/jwt.strategy';
import { PortfolioChangedEvent } from '@ghostfolio/api/events/portfolio-changed.event';
import { ImpersonationWriteGuard } from '@ghostfolio/api/guards/impersonation-write.guard';
import { AccessService } from '@ghostfolio/api/services/access/access.service';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { ImpersonationService } from '@ghostfolio/api/services/impersonation/impersonation.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { PropertyService } from '@ghostfolio/api/services/property/property.service';
import { SubscriptionService } from '@ghostfolio/api/services/subscription/subscription.service';
import { TagService } from '@ghostfolio/api/services/tag/tag.service';
import { UserService } from '@ghostfolio/api/services/user/user.service';
import { HEADER_KEY_IMPERSONATION } from '@ghostfolio/common/config';
import { UserSettings } from '@ghostfolio/common/interfaces';
import { createDefaultPortfolioTarget } from '@ghostfolio/common/portfolio-targets/portfolio-targets-presets';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { Prisma } from '@prisma/client';
import { randomBytes, randomUUID } from 'node:crypto';

import { UserController } from './user.controller';

const databaseUrl = process.env.SPOOKYFOLIO_TEST_DATABASE_URL;
const describeDb = databaseUrl ? describe : describe.skip;

describeDb('Spookyfolio settings REST compatibility with PostgreSQL', () => {
  const secret = randomBytes(32).toString('hex');
  const jwt = new JwtService({ secret });
  const ownerId = randomUUID();
  const demoId = randomUUID();
  const accessId = randomUUID();
  const emitter = new EventEmitter2();
  const previous = {
    baseCurrency: 'EUR',
    language: 'en',
    locale: 'it-IT',
    hidePnlCalendar: true,
    spookyfolio: { showPnl: false, showTargets: false }
  } satisfies UserSettings;

  let app: INestApplication;
  let baseUrl: string;
  let prisma: PrismaService;
  let ng: boolean;
  let fixturesCreated = false;

  beforeAll(async () => {
    const url = new URL(databaseUrl);
    if (
      url.protocol !== 'postgresql:' ||
      url.hostname !== '127.0.0.1' ||
      url.pathname !== '/spookyfolio_test_settings'
    ) {
      throw new Error(
        'An isolated local spookyfolio_test_settings database is required'
      );
    }

    prisma = new PrismaService(
      new ConfigService({ DATABASE_URL: databaseUrl })
    );
    expect(await prisma.user.count()).toBe(0);
    await prisma.user.createMany({
      data: [{ id: ownerId }, { id: demoId, role: 'DEMO' }]
    });
    fixturesCreated = true;
    await prisma.access.create({
      data: {
        id: accessId,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        granteeUserId: ownerId,
        userId: demoId
      }
    });

    const configuration = {
      get: (key: string) => {
        if (key === 'GHOSTFOLIO_NG') return ng;
        if (key === 'JWT_SECRET_KEY') return secret;
        return undefined;
      }
    } as ConfigurationService;
    const properties = {
      getByKey: () => Promise.resolve(undefined)
    } as unknown as PropertyService;
    const tags = {
      getTagsForUser: () => Promise.resolve([])
    } as unknown as TagService;
    const module = await Test.createTestingModule({
      imports: [
        PassportModule.register({ defaultStrategy: 'jwt' }),
        ThrottlerModule.forRoot([{ limit: 100, ttl: 60_000 }])
      ],
      controllers: [UserController],
      providers: [
        JwtStrategy,
        ImpersonationService,
        { provide: APP_GUARD, useClass: ImpersonationWriteGuard },
        { provide: ConfigurationService, useValue: configuration },
        { provide: JwtService, useValue: jwt },
        { provide: PrismaService, useValue: prisma },
        { provide: PropertyService, useValue: properties },
        { provide: SubscriptionService, useValue: {} },
        {
          provide: AccessService,
          useValue: {
            isExpired: () => false,
            updateLastUsedAt: () => Promise.resolve()
          }
        },
        {
          provide: UserService,
          useValue: new UserService(
            null,
            configuration,
            emitter,
            null,
            prisma,
            properties,
            null,
            tags,
            null
          )
        }
      ]
    }).compile();

    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        forbidNonWhitelisted: true,
        transform: true,
        whitelist: true
      })
    );
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  beforeEach(async () => {
    ng = true;
    await prisma.settings.upsert({
      create: { settings: previous, userId: ownerId },
      update: { settings: previous },
      where: { userId: ownerId }
    });
  });

  afterAll(async () => {
    try {
      if (fixturesCreated) {
        await prisma.user.deleteMany({
          where: { id: { in: [ownerId, demoId] } }
        });
      }
    } finally {
      await app?.close();
      await prisma?.$disconnect();
    }
  });

  async function put(
    body: object,
    userId?: string,
    access?: string,
    signal?: AbortSignal
  ) {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (userId)
      headers.set('Authorization', `Bearer ${jwt.sign({ id: userId })}`);
    if (access) headers.set(HEADER_KEY_IMPERSONATION, access);
    return fetch(`${baseUrl}/api/v1/user/setting`, {
      body: JSON.stringify(body),
      headers,
      method: 'PUT',
      signal
    });
  }

  // Both authenticated requests must reach the real persistence service before
  // either is allowed to write. Do not mock Prisma or the settings merge.
  async function concurrentPuts(first: object, second: object) {
    const service = app.get(UserService);
    const original = service.updateUserSetting.bind(service);
    let arrivals = 0;
    let expired = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const timeout = setTimeout(() => {
      expired = true;
      release();
    }, 10_000);
    const spy = jest
      .spyOn(service, 'updateUserSetting')
      .mockImplementation(async (args) => {
        if (++arrivals === 2) release();
        await gate;
        if (expired || arrivals !== 2) {
          throw new Error(
            'Both authenticated PUT requests must reach persistence'
          );
        }
        return original(args);
      });

    try {
      const results = await Promise.allSettled([
        put(first, ownerId, undefined, AbortSignal.timeout(20_000)),
        put(second, ownerId, undefined, AbortSignal.timeout(20_000))
      ]);
      if (expired || arrivals !== 2) {
        throw new Error('Concurrent PUT synchronization failed');
      }
      const responses = results.map((result) => {
        if (result.status === 'rejected') throw result.reason;
        return result.value;
      });
      await Promise.all(responses.map((response) => response.text()));
      expect(responses.map((response) => response.status)).toEqual([200, 200]);
    } finally {
      clearTimeout(timeout);
      spy.mockRestore();
    }
  }

  async function expectStored(expected: UserSettings) {
    const row = await prisma.settings.findUniqueOrThrow({
      where: { userId: ownerId }
    });
    expect(row.settings).toEqual(expect.objectContaining(expected));

    const response = await fetch(`${baseUrl}/api/v1/user`, {
      headers: { Authorization: `Bearer ${jwt.sign({ id: ownerId })}` }
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ settings: expected });
  }

  it('reads legacy false values and preserves sibling and web settings across sequential writes', async () => {
    await expectStored(previous);
    let expected: UserSettings = previous;
    for (const [key, value] of [
      ['showPnl', true],
      ['showTargets', true],
      ['showPnl', false],
      ['showTargets', false]
    ] as const) {
      expected = {
        ...expected,
        spookyfolio: { ...expected.spookyfolio, [key]: value }
      };
      const response = await put({ spookyfolio: { [key]: value } }, ownerId);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject(expected);
      await expectStored(expected);
    }

    for (const edition of [true, false]) {
      ng = edition;
      const locale = edition ? 'de-DE' : 'en-GB';
      const response = await put({ locale }, ownerId);
      expect(response.status).toBe(200);
      await expectStored({ ...previous, locale });
    }
  });

  it.each([true, false])(
    'preserves disjoint concurrent common settings updates (NG=%s)',
    async (edition) => {
      ng = edition;
      await concurrentPuts({ colorScheme: 'DARK' }, { locale: 'de-DE' });
      await expectStored({ ...previous, colorScheme: 'DARK', locale: 'de-DE' });
    },
    30_000
  );

  it('preserves sibling legacy Spookyfolio settings across concurrent writes', async () => {
    await concurrentPuts(
      { spookyfolio: { showPnl: true } },
      { spookyfolio: { showTargets: true } }
    );
    await expectStored({
      ...previous,
      spookyfolio: { showPnl: true, showTargets: true }
    });
  }, 30_000);

  it('preserves explicit resets across concurrent unrelated writes', async () => {
    await prisma.settings.update({
      where: { userId: ownerId },
      data: { settings: { ...previous, retirementDate: '2030-01-01' } }
    });
    await concurrentPuts(
      { hidePnlCalendar: false, retirementDate: null },
      { locale: 'de-DE' }
    );
    const row = await prisma.settings.findUniqueOrThrow({
      where: { userId: ownerId }
    });
    expect(row.settings).not.toHaveProperty('hidePnlCalendar');
    expect(row.settings).not.toHaveProperty('retirementDate');
    await expectStored({
      baseCurrency: previous.baseCurrency,
      language: previous.language,
      locale: 'de-DE',
      spookyfolio: previous.spookyfolio
    });
  }, 30_000);

  it('preserves complete Portfolio Targets replacement across concurrent unrelated writes', async () => {
    const oldProfile = createDefaultPortfolioTarget();
    await prisma.settings.update({
      where: { userId: ownerId },
      data: {
        settings: {
          ...previous,
          portfolioTargets: {
            version: 1,
            activeProfileId: 'global',
            profiles: [
              { ...oldProfile, allocations: { ...oldProfile.allocations } }
            ]
          }
        }
      }
    });
    const profile = { ...oldProfile, name: 'Custom' };
    delete profile.presetId;
    const portfolioTargets = {
      version: 1 as const,
      activeProfileId: 'global',
      profiles: [profile]
    };
    await concurrentPuts({ portfolioTargets }, { locale: 'de-DE' });
    await expectStored({ ...previous, locale: 'de-DE', portfolioTargets });
  }, 30_000);

  it.each(['missing', 'null'] as const)(
    'serializes initialization of a %s settings document',
    async (initial) => {
      if (initial === 'missing') {
        await prisma.settings.delete({ where: { userId: ownerId } });
      } else {
        await prisma.settings.update({
          where: { userId: ownerId },
          data: { settings: Prisma.DbNull }
        });
      }
      await concurrentPuts({ colorScheme: 'DARK' }, { locale: 'de-DE' });
      await expectStored({ colorScheme: 'DARK', locale: 'de-DE' });
      expect(await prisma.settings.count({ where: { userId: ownerId } })).toBe(
        1
      );
    },
    30_000
  );

  it('preserves disjoint nested X-Ray changes', async () => {
    await concurrentPuts(
      { xRayRules: { AssetClassClusterRiskEquity: { thresholdMin: 0.6 } } },
      { xRayRules: { AssetClassClusterRiskEquity: { thresholdMax: 0.9 } } }
    );
    const row = await prisma.settings.findUniqueOrThrow({
      where: { userId: ownerId }
    });
    expect(row.settings).toMatchObject({
      xRayRules: {
        AssetClassClusterRiskEquity: {
          thresholdMin: 0.6,
          thresholdMax: 0.9
        }
      }
    });
    const response = await fetch(`${baseUrl}/api/v1/user`, {
      headers: { Authorization: `Bearer ${jwt.sign({ id: ownerId })}` }
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      settings: {
        xRayRules: {
          AssetClassClusterRiskEquity: {
            thresholdMin: 0.6,
            thresholdMax: 0.9
          }
        }
      }
    });
  }, 30_000);

  it('publishes the currency change once and only after the committed write', async () => {
    const eventName = PortfolioChangedEvent.getName();
    const listener = jest.fn(async (event: PortfolioChangedEvent) => {
      const row = await prisma.settings.findUniqueOrThrow({
        where: { userId: event.getUserId() }
      });
      return row.settings;
    });
    emitter.on(eventName, listener);
    try {
      await concurrentPuts({ baseCurrency: 'CHF' }, { locale: 'de-DE' });
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener.mock.calls[0][0].getUserId()).toBe(ownerId);
      expect(await listener.mock.results[0].value).toMatchObject({
        baseCurrency: 'CHF'
      });
      await expectStored({ ...previous, baseCurrency: 'CHF', locale: 'de-DE' });
    } finally {
      emitter.off(eventName, listener);
    }
  }, 30_000);

  it('does not publish an event or change persisted settings when the database rejects a write', async () => {
    const eventName = PortfolioChangedEvent.getName();
    const listener = jest.fn();
    const before = await prisma.settings.findUniqueOrThrow({
      where: { userId: ownerId }
    });
    // Disposable database only: force a real PostgreSQL write failure.
    await prisma.$executeRaw`
      ALTER TABLE "Settings" ADD CONSTRAINT "settings_ci_reject_chf"
      CHECK (("settings"->>'baseCurrency') IS DISTINCT FROM 'CHF')
    `;
    emitter.on(eventName, listener);
    try {
      const response = await put({ baseCurrency: 'CHF' }, ownerId);
      expect(response.status).toBe(500);
      await response.text();
      expect(listener).not.toHaveBeenCalled();
      expect(
        await prisma.settings.findUniqueOrThrow({ where: { userId: ownerId } })
      ).toEqual(before);
    } finally {
      emitter.off(eventName, listener);
      await prisma.$executeRaw`
        ALTER TABLE "Settings" DROP CONSTRAINT "settings_ci_reject_chf"
      `;
    }
    const response = await put({ locale: 'de-DE' }, ownerId);
    expect(response.status).toBe(200);
    await expectStored({ ...previous, locale: 'de-DE' });
  }, 30_000);

  it('rejects unauthorized, impersonated, invalid and standard-edition mobile writes', async () => {
    const patch = { spookyfolio: { showPnl: true } };
    expect((await put(patch)).status).toBe(401);
    expect((await put(patch, demoId)).status).toBe(403);
    expect((await put(patch, ownerId, accessId)).status).toBe(403);
    expect(
      (await put({ spookyfolio: { showPnl: 'false' } }, ownerId)).status
    ).toBe(400);
    ng = false;
    expect((await put(patch, ownerId)).status).toBe(400);

    await expectStored(previous);
    expect(
      await prisma.settings.findUnique({ where: { userId: demoId } })
    ).toBeNull();
  });
});
