import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import {
  PROPERTY_CURRENCIES,
  PROPERTY_IS_USER_SIGNUP_ENABLED
} from '@ghostfolio/common/config';
import { PropertyKey } from '@ghostfolio/common/types';

import { Injectable, Optional } from '@nestjs/common';
import { Prisma, Property } from '@prisma/client';
import { addMilliseconds, isBefore } from 'date-fns';
import ms from 'ms';

import { PropertyValue } from './interfaces/interfaces';
import {
  isSharedProperty,
  lockSharedProperties,
  putSharedProperty,
  stageSharedPropertyRevision
} from './property-coordination';

@Injectable()
export class PropertyService {
  private static readonly CACHE_TTL = ms('1 minute');

  private cachedProperties?: Promise<Property[]>;
  private cachedPropertiesExpiresAt?: Date;

  public constructor(
    private readonly prismaService: PrismaService,
    @Optional() private readonly configurationService?: ConfigurationService
  ) {}

  public get isSharedPropertyCoordinationEnabled(): boolean {
    return (
      this.configurationService?.get('GHOSTFOLIO_NG') === true &&
      this.configurationService?.get(
        'ENABLE_FEATURE_SPLIT_ADJUSTMENT_COORDINATION'
      ) === true
    );
  }

  /** The callback must contain only database operations. No provider or
   * Redis calls are allowed while holding the shared property lock. */
  public async withSharedPropertyTransaction<T>(
    write: (prisma: Prisma.TransactionClient) => Promise<T>
  ): Promise<T> {
    const result = await this.prismaService.$transaction(
      async (prisma) => {
        await lockSharedProperties(prisma);
        return write(prisma);
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        timeout: 15000
      }
    );
    this.invalidateCache();
    return result;
  }

  public async delete({ key }: { key: PropertyKey }) {
    if (this.isSharedPropertyCoordinationEnabled && isSharedProperty(key)) {
      return this.withSharedPropertyTransaction(async (prisma) => {
        const property = await prisma.property.delete({ where: { key } });
        await stageSharedPropertyRevision(prisma);
        return property;
      });
    }
    const property = await this.prismaService.property.delete({
      where: { key }
    });

    this.invalidateCache();

    return property;
  }

  public async get({ skipCache = false } = {}) {
    const response: {
      [key: string]: PropertyValue;
    } = {
      [PROPERTY_CURRENCIES]: []
    };

    const properties = await this.getProperties({ skipCache });

    for (const property of properties) {
      let value = property.value;

      try {
        value = JSON.parse(property.value);
      } catch {}

      response[property.key] = value;
    }

    return response;
  }

  public async getByKey<TValue extends PropertyValue>(
    aKey: PropertyKey,
    { skipCache = false } = {}
  ) {
    const properties = await this.get({
      skipCache:
        skipCache ||
        (this.isSharedPropertyCoordinationEnabled && isSharedProperty(aKey))
    });
    return properties[aKey] as TValue;
  }

  public async isUserSignupEnabled() {
    return (
      (await this.getByKey<boolean>(PROPERTY_IS_USER_SIGNUP_ENABLED)) ?? true
    );
  }

  public async put({ key, value }: { key: PropertyKey; value: string }) {
    if (this.isSharedPropertyCoordinationEnabled && isSharedProperty(key)) {
      return this.withSharedPropertyTransaction((prisma) =>
        putSharedProperty(prisma, { key, value })
      );
    }
    const property = await this.prismaService.property.upsert({
      create: { key, value },
      update: { value },
      where: { key }
    });

    this.invalidateCache();

    return property;
  }

  /**
   * Returns the properties from the in-memory cache, falling back to the
   * database. Shared property read-modify-write operations must use the
   * coordinated transaction, not a read followed by a separate put.
   */
  private async getProperties({ skipCache = false } = {}) {
    if (skipCache) {
      return this.prismaService.property.findMany();
    }

    if (
      this.cachedProperties &&
      this.cachedPropertiesExpiresAt &&
      isBefore(new Date(), this.cachedPropertiesExpiresAt)
    ) {
      return this.cachedProperties;
    }

    const properties = this.prismaService.property.findMany().catch((error) => {
      if (this.cachedProperties === properties) {
        this.invalidateCache();
      }

      throw error;
    });

    this.cachedProperties = properties;
    this.cachedPropertiesExpiresAt = addMilliseconds(
      new Date(),
      PropertyService.CACHE_TTL
    );

    return this.cachedProperties;
  }

  /** Invalidate after a caller commits a transactional property mutation. */
  public invalidateCache() {
    this.cachedProperties = undefined;
    this.cachedPropertiesExpiresAt = undefined;
  }
}
