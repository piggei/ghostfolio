/** Opt-in qualification with private exports. Only a fresh disposable cash_test_ database is allowed.
 * No source-account data or transaction references are emitted in logs/reports.
 * A market choice simulates a test user's explicit confirmation; it is never automatic discovery.
 */
import { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';
import { YahooFinanceDataEnhancerService } from '@ghostfolio/api/services/data-provider/data-enhancer/yahoo-finance/yahoo-finance.service';
import { YahooFinanceService } from '@ghostfolio/api/services/data-provider/yahoo-finance/yahoo-finance.service';
import { BrokerImportService } from '@ghostfolio/api/services/import/broker/broker-import.service';
import { BrokerInstrumentResolver } from '@ghostfolio/api/services/import/broker/broker-instrument-resolver.service';
import { DirectaAdapter } from '@ghostfolio/api/services/import/broker/directa.adapter';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';

import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Big } from 'big.js';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

async function main() {
  const url = process.env.CASH_TEST_DATABASE_URL!;
  if (
    !url ||
    new URL(url).hostname !== '127.0.0.1' ||
    !new URL(url).pathname.startsWith('/cash_test_')
  )
    throw Error('DISPOSABLE_DATABASE_REQUIRED');
  const prisma = new PrismaService(
    new ConfigService({ DATABASE_URL: url, LOG_LEVELS: '[]' })
  );
  await prisma.$connect();
  const users: string[] = [];
  const createdProfiles: string[] = [];
  try {
    if (!process.env.DIRECTA_CSV_PATH || !process.env.DIRECTA_REPORT_PATH)
      throw Error('DIRECTA_CSV_PATH_AND_DIRECTA_REPORT_PATH_REQUIRED');
    const csv = await readFile(process.env.DIRECTA_CSV_PATH, 'utf8');
    const parsed = new DirectaAdapter().parse(csv);
    const ids = [
      ...new Set(parsed.rows.map((row) => row.isin).filter(Boolean))
    ];
    const catalogIds = new Set(
      (await prisma.symbolProfile.findMany({ select: { id: true } })).map(
        (profile) => profile.id
      )
    );
    const initialProfiles = await prisma.symbolProfile.findMany({
      where: { isin: { in: ids } }
    });
    if (initialProfiles.length && process.env.DIRECTA_ALLOW_CATALOG !== 'true')
      throw Error('FRESH_CATALOG_REQUIRED');
    const crypto = { isCryptocurrency: () => false };
    const enhancer = new YahooFinanceDataEnhancerService(crypto as never);
    const yahoo = new YahooFinanceService(crypto as never, enhancer);
    const registry = { getDataProvider: () => yahoo };
    const fetcher = {
      fetch: (input: RequestInfo | URL, options?: RequestInit) =>
        fetch(input, options)
    };
    const resolver = new BrokerInstrumentResolver(
      prisma,
      registry as never,
      fetcher as never
    );
    const emitter = new EventEmitter2();
    const cash = new CashManagementService(emitter, prisma);
    const service = new BrokerImportService(prisma, cash, resolver, emitter);
    const userId = randomUUID();
    users.push(userId);
    await prisma.user.create({ data: { id: userId } });
    const earliest = parsed.rows.map((row) => row.operationDate).sort()[0];
    const before = new Date(earliest + 'T00:00:00Z');
    before.setUTCDate(before.getUTCDate() - 1);
    const account = await prisma.account.create({
      data: {
        userId,
        name: 'Disposable real-file qualification',
        currency: 'EUR'
      }
    });
    await cash.open({
      accountId: account.id,
      userId,
      date: before.toISOString().slice(0, 10),
      balance: '0'
    });
    const input = {
      format: 'DIRECTA' as const,
      accountId: account.id,
      csv,
      symbols: {} as Record<string, string>,
      links: {},
      useOperationDate: true
    };
    const ledgerBaseline = JSON.stringify(
      await cash.getPersisted({ accountId: account.id, userId })
    );
    const accountBaseline = JSON.stringify(
      await prisma.account.findFirst({ where: { id: account.id, userId } })
    );
    const profileBaseline = await prisma.symbolProfile.count();
    const baseline = await Promise.all([
      prisma.order.count({ where: { userId } }),
      prisma.cashEvent.count({ where: { userId } }),
      prisma.brokerImportRecord.count({ where: { userId } })
    ]);
    const started = Date.now();
    const first = await service.run(input, userId, true);
    const after = await Promise.all([
      prisma.order.count({ where: { userId } }),
      prisma.cashEvent.count({ where: { userId } }),
      prisma.brokerImportRecord.count({ where: { userId } })
    ]);
    if (
      JSON.stringify(
        await cash.getPersisted({ accountId: account.id, userId })
      ) !== ledgerBaseline ||
      JSON.stringify(
        await prisma.account.findFirst({ where: { id: account.id, userId } })
      ) !== accountBaseline
    )
      throw Error('PREVIEW_CHANGED_CASH_OR_ACCOUNT');
    if ((await prisma.symbolProfile.count()) !== profileBaseline)
      throw Error('PREVIEW_CREATED_PROFILES');
    if (JSON.stringify(baseline) !== JSON.stringify(after))
      throw Error('PREVIEW_WROTE_DATA');
    const report: any = {
      sourceRows: parsed.rows.length,
      seconds: (Date.now() - started) / 1000,
      previewNoWrites: true,
      catalogInitiallyEmpty: initialProfiles.length === 0,
      first: first.summary,
      instruments: first.instruments,
      withholding: first.costAssociations
        ?.filter(
          (association) =>
            parsed.rows.find((row) => row.line === association.line)
              ?.attachment === 'DIVIDEND'
        )
        .map((association) => ({
          status: association.status,
          candidateCount: association.candidates.length
        })),
      initialReconciliation: first.reconciliation,
      initialDiagnostics: first.diagnostics
    };
    for (const item of first.instruments)
      if (item.status === 'CONFIRMATION_REQUIRED') {
        const candidates = item.candidates.filter(
          (candidate) =>
            candidate.exchange === process.env.DIRECTA_CONFIRM_MARKET &&
            candidate.currency === account.currency
        );
        if (candidates.length === 1)
          input.symbols[item.isin] = candidates[0].key;
      }
    const plan = await service.run(input, userId, true);
    report.testConfirmationMarket = process.env.DIRECTA_CONFIRM_MARKET ?? null;
    report.afterVerifiedChoices = plan.summary;
    report.reconciliation = plan.reconciliation;
    report.diagnostics = plan.diagnostics;
    report.finalBalance = plan.finalBalance;
    report.minimumBalance = plan.minimumBalance;
    await writeFile(
      process.env.DIRECTA_REPORT_PATH!,
      JSON.stringify(report, null, 2)
    );
    console.log(
      JSON.stringify({
        stage: 'REAL_PREVIEW',
        rows: report.sourceRows,
        seconds: report.seconds,
        initial: report.first,
        afterChoices: report.afterVerifiedChoices,
        withholding: report.withholding?.reduce(
          (out: any, item: any) => (
            (out[item.status] = (out[item.status] ?? 0) + 1),
            out
          ),
          {}
        ),
        reconciliation: report.reconciliation,
        diagnosticCodes: report.diagnostics.map((item: any) => item.code),
        minimumBalance: plan.minimumBalance
      })
    );
    if (process.env.DIRECTA_COMMIT !== 'true') return;
    if (plan.errors.length) throw Error('PREVIEW_BLOCKED');
    const accepted = {
      ...input,
      confirmNegativeBalance: process.env.DIRECTA_CONFIRM_NEGATIVE === 'true'
    };
    const acceptedPlan = await service.run(accepted, userId, true);
    if (Number(plan.minimumBalance ?? 0) < 0) {
      const beforeFailure = await Promise.all([
        prisma.order.count({ where: { userId } }),
        prisma.cashEvent.count({ where: { userId } }),
        prisma.brokerImportRecord.count({ where: { userId } }),
        prisma.symbolProfile.count()
      ]);
      let rejected = false;
      try {
        await service.run({ ...input, digest: plan.digest }, userId, false);
      } catch {
        rejected = true;
      }
      const afterFailure = await Promise.all([
        prisma.order.count({ where: { userId } }),
        prisma.cashEvent.count({ where: { userId } }),
        prisma.brokerImportRecord.count({ where: { userId } }),
        prisma.symbolProfile.count()
      ]);
      if (
        !rejected ||
        JSON.stringify(beforeFailure) !== JSON.stringify(afterFailure)
      )
        throw Error('REAL_NEGATIVE_ROLLBACK_FAILED');
      if (
        JSON.stringify(
          await cash.getPersisted({ accountId: account.id, userId })
        ) !== ledgerBaseline ||
        JSON.stringify(
          await prisma.account.findFirst({ where: { id: account.id, userId } })
        ) !== accountBaseline
      )
        throw Error('ROLLBACK_CHANGED_CASH_OR_ACCOUNT');
      report.rollbackNoWrites = true;
    }
    await service.run(
      { ...accepted, digest: acceptedPlan.digest },
      userId,
      false
    );
    createdProfiles.push(
      ...(
        await prisma.order.findMany({
          where: { userId },
          select: { symbolProfileId: true }
        })
      )
        .map((order) => order.symbolProfileId)
        .filter((id) => !catalogIds.has(id))
    );
    const counts = await Promise.all([
      prisma.order.count({ where: { userId } }),
      prisma.cashEvent.count({ where: { userId } }),
      prisma.brokerImportRecord.count({ where: { userId } })
    ]);
    const again = await service.run(input, userId, true);
    if (again.errors.length || again.duplicates !== parsed.rows.length)
      throw Error('REIMPORT_NOT_IDEMPOTENT');
    await service.run({ ...input, digest: again.digest }, userId, false);
    const same = await Promise.all([
      prisma.order.count({ where: { userId } }),
      prisma.cashEvent.count({ where: { userId } }),
      prisma.brokerImportRecord.count({ where: { userId } })
    ]);
    if (JSON.stringify(counts) !== JSON.stringify(same))
      throw Error('REIMPORT_CHANGED_COUNTS');
    const state = await cash.getPersisted({ accountId: account.id, userId });
    const source = parsed.rows.reduce(
      (sum, row) => sum.plus(row.amount),
      new Big(0)
    );
    if (!source.eq(state!.balances.at(-1)!.value))
      throw Error('PERSISTED_BALANCE_MISMATCH');
    report.persistence = {
      orders: counts[0],
      cashEvents: counts[1],
      provenance: counts[2],
      reimportDuplicates: again.duplicates,
      reimportNoChanges: true,
      finalBalance: state!.balances.at(-1)!.value
    };
    await writeFile(
      process.env.DIRECTA_REPORT_PATH!,
      JSON.stringify(report, null, 2)
    );
    console.log(
      JSON.stringify({
        stage: 'REAL_COMMIT_AND_REIMPORT',
        ...report.persistence
      })
    );
  } finally {
    await prisma.cashEvent.deleteMany({ where: { userId: { in: users } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.symbolProfile.deleteMany({
      where: { id: { in: [...new Set(createdProfiles)] } }
    });
    await prisma.$disconnect();
  }
}
main().catch((error) => {
  console.error('QUALIFICATION_FAILED', error.name);
  process.exitCode = 1;
});
