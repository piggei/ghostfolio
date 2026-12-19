import { getRedisConnectionUrl } from '@ghostfolio/api/helper/redis.helper';
import { ConfigurationModule } from '@ghostfolio/api/services/configuration/configuration.module';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { PrismaModule } from '@ghostfolio/api/services/prisma/prisma.module';

import { createKeyv } from '@keyv/redis';
import { CacheModule } from '@nestjs/cache-manager';
import { Module } from '@nestjs/common';

import { PortfolioSnapshotRevisionService } from './portfolio-snapshot-revision.service';
import { RedisCacheService } from './redis-cache.service';

@Module({
  exports: [PortfolioSnapshotRevisionService, RedisCacheService],
  imports: [
    CacheModule.registerAsync({
      imports: [ConfigurationModule],
      inject: [ConfigurationService],
      useFactory: async (configurationService: ConfigurationService) => {
        // Financial changes must not wait for offline Redis commands to replay.
        // Keep the native reconnect strategy enabled for subsequent requests.
        const store = createKeyv(
          {
            url: getRedisConnectionUrl(configurationService),
            disableOfflineQueue: true,
            // Bound queued commands and close an unresponsive connection.
            // A ping keeps a healthy idle socket from timing out.
            commandsQueueMaxLength: 1024,
            pingInterval: 1000,
            socket: {
              connectTimeout: 2000,
              socketTimeout: 2000,
              // The native default stops reconnecting after a socket timeout.
              reconnectStrategy: (retries) =>
                Math.min(50 * 2 ** Math.min(retries, 6), 2000) +
                Math.floor(Math.random() * 200)
            }
          },
          { throwOnErrors: true }
        );
        store.throwOnErrors = true;

        return {
          stores: [store],
          ttl: configurationService.get('CACHE_TTL')
        };
      }
    }),
    ConfigurationModule,
    PrismaModule
  ],
  providers: [PortfolioSnapshotRevisionService, RedisCacheService]
})
export class RedisCacheModule {}
