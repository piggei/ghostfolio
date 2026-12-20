import { JwtStrategy } from '@ghostfolio/api/app/endpoints/auth/jwt.strategy';
import { HasPermissionGuard } from '@ghostfolio/api/guards/has-permission.guard';
import { ImpersonationWriteGuard } from '@ghostfolio/api/guards/impersonation-write.guard';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { UserService } from '@ghostfolio/api/services/user/user.service';
import { HEADER_KEY_IMPERSONATION } from '@ghostfolio/common/config';
import { SubscriptionType } from '@ghostfolio/common/enums';
import { permissions } from '@ghostfolio/common/permissions';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';

import { ScratchpadController } from './scratchpad.controller';
import { ScratchpadService } from './scratchpad.service';

class HttpTestRequest {
  private readonly headers = new Headers();
  private body: string | undefined;

  public constructor(
    private readonly baseUrl: string,
    private readonly method: 'GET' | 'PUT',
    private readonly path: string
  ) {}

  public set(name: string, value: string): this {
    this.headers.set(name, value);

    return this;
  }

  public send(value: unknown): this {
    this.headers.set('Content-Type', 'application/json');
    this.body = JSON.stringify(value);

    return this;
  }

  public async expect(status: number, expectedBody?: unknown): Promise<void> {
    const response = await fetch(new URL(this.path, this.baseUrl), {
      method: this.method,
      headers: this.headers,
      body: this.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(10000)
    });

    const text = await response.text();

    expect({
      status: response.status,
      body: response.status === status ? undefined : text
    }).toEqual({
      status,
      body: undefined
    });

    if (expectedBody !== undefined) {
      const actualBody: unknown = JSON.parse(text);

      expect(actualBody).toEqual(expectedBody);
    }
  }
}

function request(baseUrl: string) {
  return {
    get: (path: string) => new HttpTestRequest(baseUrl, 'GET', path),
    put: (path: string) => new HttpTestRequest(baseUrl, 'PUT', path)
  };
}

interface TestUser {
  id: string;
  role: 'USER';
  permissions: string[];
  settings: {
    settings: {
      baseCurrency: string;
      language: string;
    };
  };
  subscription?: {
    type: SubscriptionType;
  };
}

const describeIntegration =
  process.env.NG_SCRATCHPAD_INTEGRATION_TEST === '1' ? describe : describe.skip;

describeIntegration('Scratchpad HTTP security and persistence', () => {
  const secret = randomBytes(32).toString('hex');
  const jwt = new JwtService({ secret });

  const userA = randomUUID();
  const userB = randomUUID();

  const users = new Map<string, TestUser>();

  let app: INestApplication;
  let baseUrl: string;
  let prisma: PrismaService;
  let subscriptionEnabled = false;
  let fixturesCreated = false;

  function profile(id: string): TestUser {
    return {
      id,
      role: 'USER',
      permissions: [permissions.readScratchpad, permissions.updateScratchpad],
      settings: {
        settings: {
          baseCurrency: 'EUR',
          language: 'en'
        }
      }
    };
  }

  function requireUser(id: string): TestUser {
    const currentUser = users.get(id);

    if (!currentUser) {
      throw new Error('Missing Scratchpad user fixture');
    }

    return currentUser;
  }

  function token(id: string) {
    return jwt.sign({ id });
  }

  function getNote(id: string) {
    return request(baseUrl)
      .get('/scratchpad')
      .set('Authorization', `Bearer ${token(id)}`);
  }

  function putNote(id: string, content: unknown) {
    return request(baseUrl)
      .put('/scratchpad')
      .set('Authorization', `Bearer ${token(id)}`)
      .send({ content });
  }

  async function persisted(id: string) {
    const row = await prisma.scratchpad.findUnique({
      where: { userId: id }
    });

    return row?.content;
  }

  beforeAll(async () => {
    const databaseUrl = process.env.CASH_TEST_DATABASE_URL;

    if (!databaseUrl) {
      throw new Error('Missing isolated Scratchpad test database');
    }

    const url = new URL(databaseUrl);

    if (
      url.protocol !== 'postgresql:' ||
      url.hostname !== '127.0.0.1' ||
      url.port !== '5433' ||
      url.username !== 'ng3107' ||
      url.pathname !== '/cash_test_mwr'
    ) {
      throw new Error('Unsafe Scratchpad test database destination');
    }

    prisma = new PrismaService(
      new ConfigService({
        DATABASE_URL: databaseUrl
      })
    );

    await prisma.$connect();

    const databases = await prisma.$queryRaw<
      { name: string }[]
    >`SELECT current_database() AS name`;

    expect(databases).toEqual([{ name: 'cash_test_mwr' }]);

    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.scratchpad.count()).toBe(0);

    await prisma.user.createMany({
      data: [{ id: userA }, { id: userB }]
    });

    fixturesCreated = true;

    const configuration = {
      get: (key: string) => {
        switch (key) {
          case 'JWT_SECRET_KEY':
            return secret;
          case 'ENABLE_FEATURE_SUBSCRIPTION':
            return subscriptionEnabled;
          default:
            return undefined;
        }
      }
    };

    const userService = {
      user: jest.fn(({ id }: { id: string }) => {
        const currentUser = users.get(id);

        return Promise.resolve(
          currentUser ? structuredClone(currentUser) : undefined
        );
      }),
      isDailyRequestLimitExceeded: jest.fn().mockResolvedValue(false),
      updateAnalytics: jest.fn().mockResolvedValue(undefined)
    };

    const module = await Test.createTestingModule({
      imports: [PassportModule.register({ defaultStrategy: 'jwt' })],
      controllers: [ScratchpadController],
      providers: [
        JwtStrategy,
        HasPermissionGuard,
        ScratchpadService,
        {
          provide: APP_GUARD,
          useClass: ImpersonationWriteGuard
        },
        {
          provide: ConfigurationService,
          useValue: configuration
        },
        {
          provide: UserService,
          useValue: userService
        },
        {
          provide: PrismaService,
          useValue: prisma
        }
      ]
    }).compile();

    app = module.createNestApplication();

    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true
      })
    );

    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  beforeEach(async () => {
    subscriptionEnabled = false;

    users.clear();
    users.set(userA, profile(userA));
    users.set(userB, profile(userB));

    await prisma.scratchpad.deleteMany({
      where: { userId: { in: [userA, userB] } }
    });
  });

  afterAll(async () => {
    try {
      if (fixturesCreated) {
        await prisma.scratchpad.deleteMany({
          where: { userId: { in: [userA, userB] } }
        });

        await prisma.user.deleteMany({
          where: { id: { in: [userA, userB] } }
        });

        expect(await prisma.user.count()).toBe(0);
        expect(await prisma.scratchpad.count()).toBe(0);
      }
    } finally {
      try {
        await app?.close();
      } finally {
        await prisma?.$disconnect();
      }
    }
  });

  it('BE01 rejects unauthenticated GET', async () => {
    await request(baseUrl).get('/scratchpad').expect(401);
  });

  it('BE02 rejects unauthenticated PUT', async () => {
    await request(baseUrl)
      .put('/scratchpad')
      .send({ content: 'Unauthorized' })
      .expect(401);

    expect(await prisma.scratchpad.count()).toBe(0);
  });

  it('BE03 rejects a token with an invalid signature', async () => {
    const invalid = jwt.sign(
      { id: userA },
      { secret: randomBytes(32).toString('hex') }
    );

    await request(baseUrl)
      .get('/scratchpad')
      .set('Authorization', `Bearer ${invalid}`)
      .expect(401);
  });

  it('BE04 rejects an expired token', async () => {
    const expired = jwt.sign({ id: userA }, { expiresIn: -60 });

    await request(baseUrl)
      .get('/scratchpad')
      .set('Authorization', `Bearer ${expired}`)
      .expect(401);
  });

  it('BE05 rejects a token for an unknown user', async () => {
    await getNote(randomUUID()).expect(401);
  });

  it('BE06 rejects reading without read permission', async () => {
    requireUser(userA).permissions = [permissions.updateScratchpad];

    await getNote(userA).expect(403);
  });

  it('BE07 rejects writing without write permission', async () => {
    requireUser(userA).permissions = [permissions.readScratchpad];

    await putNote(userA, 'Forbidden').expect(403);

    expect(await persisted(userA)).toBeUndefined();
  });

  it('BE08 returns empty content for a new user', async () => {
    await getNote(userA).expect(200, { content: '' });
  });

  it('BE09 creates and persists a note', async () => {
    await putNote(userA, 'Private A').expect(200);

    expect(await persisted(userA)).toBe('Private A');

    await getNote(userA).expect(200, {
      content: 'Private A'
    });
  });

  it('BE10 updates an existing note without duplicate rows', async () => {
    await putNote(userA, 'First A').expect(200);
    await putNote(userA, 'Updated A').expect(200);

    expect(await persisted(userA)).toBe('Updated A');

    expect(
      await prisma.scratchpad.count({
        where: { userId: userA }
      })
    ).toBe(1);
  });

  it('BE11 isolates notes belonging to different users', async () => {
    await putNote(userA, 'Private A').expect(200);
    await putNote(userB, 'Private B').expect(200);

    await getNote(userA).expect(200, {
      content: 'Private A'
    });

    await getNote(userB).expect(200, {
      content: 'Private B'
    });
  });

  it('BE12 rejects an arbitrary owner in the request payload', async () => {
    await putNote(userB, 'Protected B').expect(200);

    await request(baseUrl)
      .put('/scratchpad')
      .set('Authorization', `Bearer ${token(userA)}`)
      .send({
        content: 'Owned by A',
        userId: userB
      })
      .expect(400);

    expect(await persisted(userA)).toBeUndefined();
    expect(await persisted(userB)).toBe('Protected B');
  });

  it('BE13 reads the authenticated note with an impersonation header', async () => {
    await putNote(userA, 'Private A').expect(200);
    await putNote(userB, 'Private B').expect(200);

    await getNote(userA)
      .set(HEADER_KEY_IMPERSONATION, userB)
      .expect(200, { content: 'Private A' });
  });

  it('BE14 writes the authenticated note with an impersonation header', async () => {
    await putNote(userB, 'Protected B').expect(200);

    await putNote(userA, 'Updated A')
      .set(HEADER_KEY_IMPERSONATION, userB)
      .expect(200);

    expect(await persisted(userA)).toBe('Updated A');
    expect(await persisted(userB)).toBe('Protected B');
  });

  it('BE15 rejects non-string content', async () => {
    await putNote(userA, 123).expect(400);
    await putNote(userA, null).expect(400);
    await putNote(userA, { value: 'Invalid' }).expect(400);

    expect(await persisted(userA)).toBeUndefined();
  });

  it('BE16 rejects missing content', async () => {
    await request(baseUrl)
      .put('/scratchpad')
      .set('Authorization', `Bearer ${token(userA)}`)
      .send({})
      .expect(400);
  });

  it('BE17 accepts content of exactly 10000 characters', async () => {
    const content = 'x'.repeat(10000);

    await putNote(userA, content).expect(200);

    expect(await persisted(userA)).toBe(content);
  });

  it('BE18 rejects content exceeding 10000 characters', async () => {
    await putNote(userA, 'Protected A').expect(200);

    await putNote(userA, 'x'.repeat(10001)).expect(400);

    expect(await persisted(userA)).toBe('Protected A');
  });

  it('BE19 deletes the note when content is empty', async () => {
    await putNote(userA, 'Private A').expect(200);
    await putNote(userA, '').expect(200);

    expect(await persisted(userA)).toBeUndefined();

    await getNote(userA).expect(200, { content: '' });
  });

  it('BE20 enforces the Basic read restriction and supplied write permissions', async () => {
    await putNote(userA, 'Existing private note').expect(200);

    subscriptionEnabled = true;

    const user = requireUser(userA);

    user.subscription = {
      type: SubscriptionType.Basic
    };

    user.permissions = [permissions.readScratchpad];

    await getNote(userA).expect(200, { content: '' });
    await putNote(userA, 'Forbidden update').expect(403);

    expect(await persisted(userA)).toBe('Existing private note');
  });

  it('BE21 rejects writing with an existing JWT after permission revocation', async () => {
    const existingToken = token(userA);

    await putNote(userA, 'Saved A').expect(200);

    requireUser(userA).permissions = [permissions.readScratchpad];

    await request(baseUrl)
      .put('/scratchpad')
      .set('Authorization', `Bearer ${existingToken}`)
      .send({ content: 'Revoked edit' })
      .expect(403);

    expect(await persisted(userA)).toBe('Saved A');
  });

  it('BE22 preserves another user note when deleting the authenticated note', async () => {
    await putNote(userA, 'Private A').expect(200);
    await putNote(userB, 'Protected B').expect(200);

    await putNote(userA, '').set(HEADER_KEY_IMPERSONATION, userB).expect(200);

    expect(await persisted(userA)).toBeUndefined();
    expect(await persisted(userB)).toBe('Protected B');
  });
});
