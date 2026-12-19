import { ConfigurationModule } from '@ghostfolio/api/services/configuration/configuration.module';
import { PrismaModule } from '@ghostfolio/api/services/prisma/prisma.module';

import { Module } from '@nestjs/common';

import { PropertyService } from './property.service';

@Module({
  exports: [PropertyService],
  imports: [ConfigurationModule, PrismaModule],
  providers: [PropertyService]
})
export class PropertyModule {}
