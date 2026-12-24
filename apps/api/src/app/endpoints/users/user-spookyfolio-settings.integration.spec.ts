import { JwtStrategy } from '@ghostfolio/api/app/endpoints/auth/jwt.strategy';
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

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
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
            null,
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

  async function put(body: object, userId?: string, access?: string) {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (userId)
      headers.set('Authorization', `Bearer ${jwt.sign({ id: userId })}`);
    if (access) headers.set(HEADER_KEY_IMPERSONATION, access);
    return fetch(`${baseUrl}/api/v1/user/setting`, {
      body: JSON.stringify(body),
      headers,
      method: 'PUT'
    });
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
