import type { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';
import { HasPermissionGuard } from '@ghostfolio/api/guards/has-permission.guard';
import { ImpersonationGuard } from '@ghostfolio/api/guards/impersonation.guard';
import { ScopeGuard } from '@ghostfolio/api/guards/scope.guard';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { ImpersonationService } from '@ghostfolio/api/services/impersonation/impersonation.service';
import { QuestradeFixtureStore } from '@ghostfolio/api/services/import/broker/__fixtures__/questrade-store';
import {
  CAD,
  USD,
  FOREIGN,
  OWNER,
  OTHER,
  REFERENCE_CSV,
  listingProvider,
  syntheticCsv
} from '@ghostfolio/api/services/import/broker/__fixtures__/questrade.synthetic';
import { BrokerImportService } from '@ghostfolio/api/services/import/broker/broker-import.service';
import type { BrokerInstrumentResolver } from '@ghostfolio/api/services/import/broker/broker-instrument-resolver.service';
import { QuestradePreviewService } from '@ghostfolio/api/services/import/broker/questrade-preview.service';
import { QuestradeProgressiveResolutionService } from '@ghostfolio/api/services/import/broker/questrade-progressive-resolution.service';
import { QuestradeYahooListingProvider } from '@ghostfolio/api/services/import/broker/questrade-yahoo-listing-provider';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { UserService } from '@ghostfolio/api/services/user/user.service';
import type { QuestradePreviewResponse } from '@ghostfolio/common/interfaces/questrade-preview.interface';
import { scopes } from '@ghostfolio/common/scopes';

import { VersioningType, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';

import { JwtStrategy } from '../auth/jwt.strategy';
import { BrokerImportController } from './broker-import.controller';

jest.mock('@ghostfolio/api/services/user/user.service', () => ({
  UserService: class {}
}));
jest.mock(
  '@ghostfolio/api/services/impersonation/impersonation.service',
  () => ({ ImpersonationService: class {} })
);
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

const required = [
  scopes.activityCreate,
  scopes.accountUpdate,
  scopes.portfolioReadValues
];
const secret = 'Q07-D1-isolated-test-key-not-a-runtime-credential';
describe('Q07-D1 real loopback HTTP with JWT and actual guards (fixture DAO)', () => {
  let app: NestExpressApplication;
  let base: string;
  let db: QuestradeFixtureStore;
  let enabled = true;
  let restricted = false;
  let impersonating = false;
  let granted: string[];
  let grantedScopes: string[];
  let legacy: BrokerImportService;
  const provider = listingProvider();
  const search = jest.spyOn(provider, 'search');
  const jwt = new JwtService({ secret });
  const actor = (id: string) => ({
    id,
    permissions: granted,
    settings: {
      settings: {
        baseCurrency: 'CAD',
        language: 'en',
        isRestrictedView: restricted
      }
    },
    testScopes: grantedScopes
  });
  beforeAll(async () => {
    db = new QuestradeFixtureStore();
    legacy = new BrokerImportService(
      {} as PrismaService,
      {} as CashManagementService,
      {} as BrokerInstrumentResolver,
      {} as EventEmitter2
    );
    const module = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [BrokerImportController],
      providers: [
        Reflector,
        HasPermissionGuard,
        ImpersonationGuard,
        ScopeGuard,
        JwtStrategy,
        QuestradePreviewService,
        QuestradeProgressiveResolutionService,
        {
          provide: ConfigurationService,
          useValue: {
            get: (key: string) =>
              key === 'JWT_SECRET_KEY'
                ? secret
                : key === 'GHOSTFOLIO_NG'
                  ? enabled
                  : false
          }
        },
        {
          provide: UserService,
          useValue: {
            user: async ({ id }: { id: string }) =>
              id === OWNER || id === OTHER ? actor(id) : null
          }
        },
        {
          provide: ImpersonationService,
          useValue: {
            resolve: async ({ user }: { user: ReturnType<typeof actor> }) => ({
              userId: user.id,
              isActive: impersonating,
              scopes: user.testScopes
            })
          }
        },
        { provide: PrismaService, useValue: db },
        { provide: BrokerImportService, useValue: legacy },
        {
          provide: QuestradeYahooListingProvider,
          useValue: {
            enabled: () => true,
            search: (args: Parameters<typeof provider.search>[0]) =>
              provider.search(args),
            getListingQuote: (args: {
              symbol: string;
              requestTimeout: number;
            }) => provider.getListingQuote!(args)
          }
        }
      ]
    }).compile();
    app = module.createNestApplication<NestExpressApplication>({
      logger: false
    });
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true
      })
    );
    app.useBodyParser('json', { limit: '10mb' });
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  });
  afterAll(async () => app?.close());
  beforeEach(() => {
    enabled = true;
    restricted = false;
    impersonating = false;
    granted = ['createActivity', 'updateAccount'];
    grantedScopes = [...required];
    search.mockClear();
    db.profiles.length = 0;
    db.orders.length = 0;
    db.records.length = 0;
    db.events.length = 0;
    db.calls.length = 0;
  });
  async function request(
    body: unknown,
    options: {
      owner?: string;
      token?: string;
      auth?: boolean;
      path?: string;
    } = {}
  ) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };
    if (options.auth !== false)
      headers.Authorization =
        'Bearer ' + (options.token ?? jwt.sign({ id: options.owner ?? OWNER }));
    const response = await fetch(
      base + (options.path ?? '/api/v1/import/broker/questrade/preview'),
      { method: 'POST', headers, body: JSON.stringify(body) }
    );
    return {
      status: response.status,
      body: (await response.json()) as QuestradePreviewResponse
    };
  }
  async function input(
    currency = 'CAD',
    accountId = currency === 'CAD' ? CAD : USD
  ) {
    const start = await request({ csv: REFERENCE_CSV });
    expect(start.status).toBe(200);
    const group = start.body.preview.groups.find(
      (g) => g.currency === currency
    )!;
    return {
      csv: REFERENCE_CSV,
      groupKey: group.key,
      accountId,
      useOperationDate: true
    };
  }
  it('exposes an authenticated read-only full reference flow via HTTP', async () => {
    const before = JSON.stringify({
      accounts: db.accounts,
      profiles: db.profiles,
      orders: db.orders,
      events: db.events,
      records: db.records
    });
    for (const currency of ['CAD', 'USD']) {
      const payload = await input(currency);
      const first = await request(payload);
      expect(first.status).toBe(200);
      const instruments = first.body.preview.selection!.instruments;
      expect(
        instruments.every((i) => i.status === 'CONFIRMATION_REQUIRED')
      ).toBe(true);
      const confirmed = await request({
        ...payload,
        resolution: { token: first.body.resolution!.token },
        symbols: Object.fromEntries(
          instruments.map((i) => [i.key, i.candidates[0].key])
        )
      });
      expect(confirmed.status).toBe(200);
      expect(confirmed.body.execution?.executionAllowed).toBe(false);
      expect(confirmed.body.execution?.projection).toBeNull();
      expect(confirmed.body.execution?.reconciliation.totals.newNet).toBe(
        currency === 'CAD' ? '-437' : '-824.95'
      );
    }
    expect(
      JSON.stringify({
        accounts: db.accounts,
        profiles: db.profiles,
        orders: db.orders,
        events: db.events,
        records: db.records
      })
    ).toBe(before);
  });
  it.each([undefined, 'invalid.signature.token'])(
    'rejects missing/invalid JWT %s',
    async (token) => {
      expect(
        (
          await request(
            { csv: REFERENCE_CSV },
            { auth: token !== undefined, token }
          )
        ).status
      ).toBe(401);
      expect(search).not.toHaveBeenCalled();
    }
  );
  it.each(['createActivity', 'updateAccount'])(
    'enforces permission %s with real guards/controller',
    async (permission) => {
      granted = granted.filter((p) => p !== permission);
      expect((await request({ csv: REFERENCE_CSV })).status).toBe(403);
      expect(db.calls).toHaveLength(0);
    }
  );
  it.each(required)('enforces actual scope guard for %s', async (scope) => {
    grantedScopes = grantedScopes.filter((s) => s !== scope);
    expect((await request({ csv: REFERENCE_CSV })).status).toBe(403);
    expect(db.calls).toHaveLength(0);
  });
  it.each(['NG', 'restricted', 'impersonation'])(
    'rejects %s access',
    async (mode) => {
      if (mode === 'NG') enabled = false;
      if (mode === 'restricted') restricted = true;
      if (mode === 'impersonation') impersonating = true;
      expect((await request({ csv: REFERENCE_CSV })).status).toBe(403);
      expect(db.calls).toHaveLength(0);
    }
  );
  it('never obtains foreign accounts through a guessed ID', async () => {
    const result = await request(await input('CAD', FOREIGN));
    expect(result.status).toBe(200);
    expect(result.body.preview.selection?.account).toBeNull();
    expect(JSON.stringify(result.body)).not.toContain('UNSHARED_OWNER_NAME');
    expect(search).not.toHaveBeenCalled();
  });
  it('rejects unknown groups', async () =>
    expect(
      (await request({ csv: REFERENCE_CSV, groupKey: 'a'.repeat(64) })).status
    ).toBe(400));
  it('rejects incompatible currency as a non-complete selection', async () => {
    const response = await request(await input('CAD', USD));
    expect(
      response.body.preview.selection?.issues.map((i) => i.code)
    ).toContain('ACCOUNT_INCOMPATIBLE');
    expect(response.body.execution).toBeUndefined();
  });
  it('rejects forged choices and unknown IDs without interpreting them as evidence', async () => {
    const payload = await input();
    const first = await request(payload);
    const key = first.body.preview.selection!.instruments[0].key;
    const response = await request({
      ...payload,
      resolution: { token: first.body.resolution!.token },
      symbols: { [key]: 'b'.repeat(64) }
    });
    expect(response.body.preview.selection!.instruments[0].reason).toBe(
      'INVALID_CHOICE'
    );
    expect(response.body.execution).toBeUndefined();
    expect(
      (
        await request({
          ...payload,
          symbols: { ['c'.repeat(64)]: 'b'.repeat(64) }
        })
      ).status
    ).toBe(400);
  });
  it('does not accept cross-user resolution state', async () => {
    const payload = await input();
    const first = await request(payload);
    const response = await request(
      {
        ...payload,
        accountId: FOREIGN,
        resolution: { token: first.body.resolution!.token }
      },
      { owner: OTHER }
    );
    expect(response.status).toBe(409);
    expect(JSON.stringify(response.body)).not.toContain(OWNER);
  });
  it.each(['__proto__', 'constructor', 'prototype', 'userId'])(
    'rejects unknown/special raw key %s',
    async (key) => {
      const body = JSON.parse(`{"csv":"x","${key}":{}}`);
      expect((await request(body)).status).toBe(400);
      expect(search).not.toHaveBeenCalled();
    }
  );
  it('enforces the actual byte limit and collection bound', async () => {
    expect((await request({ csv: 'é'.repeat(1_000_001) })).status).toBe(400);
    const payload = await input();
    expect(
      (
        await request({
          ...payload,
          excluded: new Array(5001).fill('a'.repeat(64))
        })
      ).status
    ).toBe(400);
  });
  it.each(['QUESTRADE_ACCOUNT_ACTIVITY', 'DIRECTA', 'IBKR_ACTIVITY_FLEX'])(
    'cannot commit Questrade CSV through the legacy endpoint as %s',
    async (format) => {
      const result = await request(
        { format, csv: REFERENCE_CSV, accountId: CAD, useOperationDate: true },
        { path: '/api/v1/import/broker' }
      );
      expect(result.status).toBe(400);
      expect(db.orders).toHaveLength(0);
    }
  );
  it('does not expose a Questrade execution route', async () =>
    expect(
      (
        await request(
          { csv: REFERENCE_CSV },
          { path: '/api/v1/import/broker/questrade' }
        )
      ).status
    ).toBe(404));
  it('can continue fifty-one identities through HTTP rather than UI pagination', async () => {
    const csv = syntheticCsv(51);
    const start = await request({ csv });
    const payload = {
      csv,
      groupKey: start.body.preview.groups[0].key,
      accountId: CAD
    };
    let first = await request(payload);
    expect(first.body.resolution?.completed).toBe(25);
    first = await request({
      ...payload,
      resolution: { token: first.body.resolution!.token, action: 'NEXT' }
    });
    expect(first.body.resolution?.completed).toBe(50);
    first = await request({
      ...payload,
      resolution: { token: first.body.resolution!.token, action: 'NEXT' }
    });
    expect(first.body.resolution?.completed).toBe(51);
  });
  describe('E01 execution HTTP contract', () => {
    const path = '/api/v1/import/broker/questrade/execute';
    const body = {
      csv: REFERENCE_CSV,
      digest: 'a'.repeat(64),
      confirmNegativeBalance: false
    };
    it('forwards only validated input and authenticated identity', async () => {
      const spy = jest
        .spyOn(QuestradePreviewService.prototype, 'execute')
        .mockResolvedValue({
          receipt: { imported: 1 }
        } as QuestradePreviewResponse);
      try {
        const result = await request(body, { path });
        expect(result.status).toBe(200);
        expect(result.body.receipt).toEqual({ imported: 1 });
        expect(spy).toHaveBeenCalledWith({ csv: REFERENCE_CSV }, OWNER, {
          digest: body.digest,
          confirmNegativeBalance: false
        });
      } finally {
        spy.mockRestore();
      }
    });
    it.each([
      'auth',
      'permission',
      'scope',
      'NG',
      'restricted',
      'impersonation'
    ])('rejects execution without %s access', async (mode) => {
      if (mode === 'permission') granted = ['createActivity'];
      if (mode === 'scope') grantedScopes = [];
      if (mode === 'NG') enabled = false;
      if (mode === 'restricted') restricted = true;
      if (mode === 'impersonation') impersonating = true;
      const spy = jest.spyOn(QuestradePreviewService.prototype, 'execute');
      try {
        expect(
          (await request(body, { path, auth: mode !== 'auth' })).status
        ).toBe(mode === 'auth' ? 401 : 403);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });
    it.each([
      { digest: 'invalid' },
      { confirmNegativeBalance: 'true' },
      { userId: OTHER },
      { operations: [] },
      { digest: undefined }
    ])('rejects invalid execution fields %j', async (override) => {
      const spy = jest.spyOn(QuestradePreviewService.prototype, 'execute');
      try {
        expect((await request({ ...body, ...override }, { path })).status).toBe(
          400
        );
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    });
  });
});
