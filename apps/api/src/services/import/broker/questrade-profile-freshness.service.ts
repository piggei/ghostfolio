import {
  ImportProfileBasis,
  MarketDataService
} from '@ghostfolio/api/services/market-data/market-data.service';

import {
  ConflictException,
  Injectable,
  OnApplicationShutdown,
  ServiceUnavailableException
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

function basisKey(basis: ImportProfileBasis): string {
  return JSON.stringify([basis.dataSource, basis.symbol]);
}

function basisEvidence(basis: ImportProfileBasis): string {
  return JSON.stringify([
    basis.dataSource,
    basis.symbol,
    basis.profileId,
    basis.generation,
    basis.seriesGeneration,
    basis.pending,
    basis.profileCurrency,
    basis.profileIsin,
    basis.profileName,
    basis.profileUserId
  ]);
}

@Injectable()
export class QuestradeProfileFreshnessService implements OnApplicationShutdown {
  private readonly reader: PrismaClient;

  constructor(
    config: ConfigService,
    private readonly market: MarketDataService
  ) {
    const connectionString = config.get<string>('DATABASE_URL');

    if (!connectionString) {
      throw new Error('Missing Questrade database configuration');
    }

    this.reader = new PrismaClient({
      adapter: new PrismaPg({
        connectionString,
        max: 2,
        connectionTimeoutMillis: 2000,
        idleTimeoutMillis: 10000,
        statement_timeout: 3000,
        query_timeout: 4000,
        options: '-c default_transaction_read_only=on'
      }),
      errorFormat: 'colorless'
    });
  }

  /**
   * The caller must already own the coordinated market and profile locks.
   *
   * This independent read observes committed state outside the caller's
   * Serializable snapshot. It must not acquire locks or perform writes.
   */
  public async assertCurrent(
    expected: readonly ImportProfileBasis[]
  ): Promise<void> {
    if (!expected.length) {
      return;
    }

    const expectedByKey = new Map(
      expected.map((basis) => [basisKey(basis), basis])
    );

    if (
      expectedByKey.size !== expected.length ||
      expected.some((basis) => basis.pending)
    ) {
      throw new ConflictException('Invalid Questrade profile freshness basis');
    }

    let current: ImportProfileBasis[];

    try {
      current = await this.market.captureImportProfileBases(
        expected.map(({ dataSource, symbol }) => ({
          dataSource,
          symbol
        })),
        this.reader
      );
    } catch {
      throw new ServiceUnavailableException(
        'Questrade profile freshness verification unavailable'
      );
    }

    const currentByKey = new Map(
      current.map((basis) => [basisKey(basis), basis])
    );

    if (
      current.length !== expected.length ||
      currentByKey.size !== expectedByKey.size ||
      expected.some((basis) => {
        const observed = currentByKey.get(basisKey(basis));

        return (
          !observed ||
          observed.pending ||
          basisEvidence(observed) !== basisEvidence(basis)
        );
      })
    ) {
      throw new ConflictException(
        'Questrade profile basis changed. Preview again.'
      );
    }
  }

  public async onApplicationShutdown(): Promise<void> {
    await this.reader.$disconnect();
  }
}
