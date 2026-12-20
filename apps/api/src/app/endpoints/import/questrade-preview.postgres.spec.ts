import type { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';
import { HasPermissionGuard } from '@ghostfolio/api/guards/has-permission.guard';
import { ImpersonationGuard } from '@ghostfolio/api/guards/impersonation.guard';
import { ScopeGuard } from '@ghostfolio/api/guards/scope.guard';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { ImpersonationService } from '@ghostfolio/api/services/impersonation/impersonation.service';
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
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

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

/** Explicit opt-in: only the disposable PostgreSQL provisioned for Q07-D1.
 * Identity lookup and public quote responses are fixtures; SQL, REST, guards,
 * financial preview and reconciliation execute their actual implementations. */
const isolated =
  process.env.Q07_READONLY_DATABASE_URL && process.env.Q07_AUDIT_DATABASE_URL
    ? describe
    : describe.skip;
isolated('Q07-D1 actual PostgreSQL read-only REST qualification', () => {
  let app: NestExpressApplication;
  let base: string;
  let reader: PrismaService;
  let auditor: PrismaService;
  let before: Awaited<ReturnType<typeof fingerprints>>;
  const secret = 'Q07-D1-disposable-db-test-only';
  const jwt = new JwtService({ secret });
  const provider = listingProvider();
  async function fingerprints() {
    const tables = await auditor.$queryRaw<
      { tablename: string }[]
    >`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`;
    const result: Record<string, { count: number; sha256: string }> = {};
    for (const { tablename } of tables) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(tablename))
        throw Error('Unexpected isolated table');
      const rows = await auditor.$queryRawUnsafe<{ row: unknown }[]>(
        `SELECT to_jsonb(t) AS row FROM "${tablename}" t ORDER BY to_jsonb(t)::text`
      );
      result[tablename] = {
        count: rows.length,
        sha256: createHash('sha256').update(JSON.stringify(rows)).digest('hex')
      };
    }
    return result;
  }
  beforeAll(async () => {
    const url = new URL(process.env.Q07_READONLY_DATABASE_URL!);
    if (
      !['postgresql:', 'postgres:'].includes(url.protocol) ||
      url.hostname !== '127.0.0.1' ||
      !url.port ||
      url.pathname !== '/q07_preview' ||
      url.username !== 'q07_readonly'
    )
      throw Error('Dedicated read-only database required');
    const auditUrl = new URL(process.env.Q07_AUDIT_DATABASE_URL!);
    if (
      auditUrl.protocol !== url.protocol ||
      auditUrl.hostname !== url.hostname ||
      auditUrl.port !== url.port ||
      auditUrl.pathname !== url.pathname ||
      !auditUrl.username ||
      auditUrl.searchParams.has('host') ||
      url.searchParams.has('host')
    )
      throw Error('Dedicated audit database required');
    reader = new PrismaService(
      new ConfigService({ DATABASE_URL: url.toString(), LOG_LEVELS: '[]' })
    );
    auditor = new PrismaService(
      new ConfigService({
        DATABASE_URL: auditUrl.toString(),
        LOG_LEVELS: '[]'
      })
    );
    await reader.$connect();
    await auditor.$connect();
    before = await fingerprints();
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
              key === 'JWT_SECRET_KEY' ? secret : key === 'GHOSTFOLIO_NG'
          }
        },
        {
          provide: UserService,
          useValue: {
            user: async ({ id }: { id: string }) =>
              id === OWNER || id === OTHER
                ? {
                    id,
                    permissions: ['createActivity', 'updateAccount'],
                    settings: {
                      settings: { baseCurrency: 'CAD', language: 'en' }
                    }
                  }
                : null
          }
        },
        {
          provide: ImpersonationService,
          useValue: {
            resolve: async ({ user }: { user: { id: string } }) => ({
              userId: user.id,
              isActive: false,
              scopes: [
                scopes.activityCreate,
                scopes.accountUpdate,
                scopes.portfolioReadValues
              ]
            })
          }
        },
        { provide: PrismaService, useValue: reader },
        {
          provide: BrokerImportService,
          useValue: new BrokerImportService(
            {} as PrismaService,
            {} as CashManagementService,
            {} as BrokerInstrumentResolver,
            {} as EventEmitter2
          )
        },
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
  afterAll(async () => {
    await app?.close();
    await reader?.$disconnect();
    await auditor?.$disconnect();
  });
  async function request(body: unknown, owner = OWNER, auth = true) {
    const response = await fetch(
      base + '/api/v1/import/broker/questrade/preview',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(auth
            ? { Authorization: 'Bearer ' + jwt.sign({ id: owner }) }
            : {})
        },
        body: JSON.stringify(body)
      }
    );
    return {
      status: response.status,
      body: (await response.json()) as QuestradePreviewResponse
    };
  }
  it('uses a SELECT-only role with PostgreSQL read-only transactions', async () => {
    const [mode] = await reader.$queryRaw<
      {
        readonly: string;
        role: string;
        insertAllowed: boolean;
        updateAllowed: boolean;
        deleteAllowed: boolean;
      }[]
    >`SELECT current_setting('default_transaction_read_only') AS readonly, current_user AS role, has_table_privilege(current_user, '"Order"', 'INSERT') AS "insertAllowed", has_table_privilege(current_user, '"AccountCashState"', 'UPDATE') AS "updateAllowed", has_table_privilege(current_user, '"CashEvent"', 'DELETE') AS "deleteAllowed"`;
    expect(mode).toEqual({
      readonly: 'on',
      role: 'q07_readonly',
      insertAllowed: false,
      updateAllowed: false,
      deleteAllowed: false
    });
  });
  it('completes both reference groups and exact reconciliation through actual SQL and HTTP', async () => {
    const parsed = await request({ csv: REFERENCE_CSV });
    expect(parsed.status).toBe(200);
    expect(parsed.body.preview.report.rows).toHaveLength(5);
    expect(
      parsed.body.preview.groups
        .map((g) => [g.currency, g.rowCount, g.observedNet])
        .sort()
    ).toEqual([
      ['CAD', 4, '-437'],
      ['USD', 1, '-824.95']
    ]);
    for (const currency of ['CAD', 'USD']) {
      const group = parsed.body.preview.groups.find(
        (g) => g.currency === currency
      )!;
      expect(group.destinations.every((a) => a.id !== FOREIGN)).toBe(true);
      const input = {
        csv: REFERENCE_CSV,
        groupKey: group.key,
        accountId: currency === 'CAD' ? CAD : USD,
        useOperationDate: true
      };
      const first = await request(input);
      expect(first.status).toBe(200);
      const instruments = first.body.preview.selection!.instruments;
      expect(
        instruments.every((i) => i.status === 'CONFIRMATION_REQUIRED')
      ).toBe(true);
      const confirmed = await request({
        ...input,
        resolution: { token: first.body.resolution!.token },
        symbols: Object.fromEntries(
          instruments.map((i) => [i.key, i.candidates[0].key])
        )
      });
      expect(confirmed.status).toBe(200);
      expect(confirmed.body.preview.selection?.selectionComplete).toBe(true);
      expect(confirmed.body.execution?.reconciliation.totals.newNet).toBe(
        currency === 'CAD' ? '-437' : '-824.95'
      );
      expect(confirmed.body.execution?.reconciliation.results).toHaveLength(
        currency === 'CAD' ? 4 : 1
      );
      expect(confirmed.body.execution?.projection).toBeNull();
      expect(confirmed.body.execution?.executionAllowed).toBe(false);
      expect(JSON.stringify(confirmed.body)).not.toMatch(
        /selectionDigest|ledgerDigest|profileDigest|accountRevision|PRIVATE_PROFILE_NAME|CA_PRIVATE_ISIN/
      );
    }
  });
  it('preserves actual account ownership and protects a foreign private profile', async () => {
    const csv = REFERENCE_CSV.replaceAll(',XIC,', ',PRIVATE,');
    const parsed = await request({ csv });
    const groupKey = parsed.body.preview.groups.find(
      (g) => g.currency === 'CAD'
    )!.key;
    const foreign = await request({ csv, groupKey, accountId: FOREIGN });
    expect(foreign.body.preview.selection?.account).toBeNull();
    const first = await request({
      csv,
      groupKey,
      accountId: CAD,
      useOperationDate: true
    });
    const item = first.body.preview.selection!.instruments[0];
    const confirmed = await request({
      csv,
      groupKey,
      accountId: CAD,
      useOperationDate: true,
      resolution: { token: first.body.resolution!.token },
      symbols: { [item.key]: item.candidates[0].key }
    });
    expect(confirmed.body.preview.selection?.catalog[0].status).toBe(
      'PROFILE_CONFLICT'
    );
    expect(confirmed.body.preview.selection?.selectionComplete).toBe(false);
    expect(JSON.stringify(confirmed.body)).not.toMatch(
      /UNSHARED_OWNER_NAME|PRIVATE_PROFILE_NAME|CA_PRIVATE_ISIN|55555555/
    );
    expect((await request({ csv }, OWNER, false)).status).toBe(401);
  });
  it('advances 51 identities across actual REST requests without financial writes', async () => {
    const csv = syntheticCsv(51);
    const parsed = await request({ csv });
    const input = {
      csv,
      groupKey: parsed.body.preview.groups[0].key,
      accountId: CAD
    };
    let result = await request(input);
    expect(result.body.resolution?.completed).toBe(25);
    for (const expected of [50, 51]) {
      result = await request({
        ...input,
        resolution: { token: result.body.resolution!.token, action: 'NEXT' }
      });
      expect(result.body.resolution?.completed).toBe(expected);
    }
    expect(result.body.preview.executionAllowed).toBe(false);
  });
  it('leaves every public PostgreSQL table byte-for-byte unchanged', async () => {
    const after = await fingerprints();
    expect(after).toEqual(before);
    expect(after.Order.count).toBe(0);
    expect(after.CashEvent.count).toBe(0);
    expect(after.BrokerImportRecord.count).toBe(0);
    expect(after.MarketData.count).toBe(0);
    const path = process.env.Q07_FINGERPRINT_EVIDENCE;
    if (path)
      writeFileSync(
        path,
        JSON.stringify(
          {
            database: 'q07_preview',
            role: 'q07_readonly',
            financialWrites: 0,
            before,
            after,
            equal: true
          },
          null,
          2
        )
      );
  });
});
