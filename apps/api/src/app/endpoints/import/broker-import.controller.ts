import { HasPermission } from '@ghostfolio/api/decorators/has-permission.decorator';
import { RequiresScope } from '@ghostfolio/api/decorators/requires-scope.decorator';
import { HasPermissionGuard } from '@ghostfolio/api/guards/has-permission.guard';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { BrokerImportDto } from '@ghostfolio/api/services/import/broker/broker-import.dto';
import { BrokerImportService } from '@ghostfolio/api/services/import/broker/broker-import.service';
import { hasPermission, permissions } from '@ghostfolio/common/permissions';
import { scopes } from '@ghostfolio/common/scopes';
import type { RequestWithUser } from '@ghostfolio/common/types';

import {
  Body,
  BadRequestException,
  Controller,
  ForbiddenException,
  Inject,
  Post,
  UseGuards
} from '@nestjs/common';
import { REQUEST } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';

@Controller('import/broker')
@UseGuards(AuthGuard('jwt'), HasPermissionGuard)
export class BrokerImportController {
  constructor(
    private readonly service: BrokerImportService,
    private readonly config: ConfigurationService,
    @Inject(REQUEST) private readonly request: RequestWithUser
  ) {}
  @Post('preview')
  @RequiresScope(
    scopes.activityCreate,
    scopes.accountUpdate,
    scopes.portfolioReadValues
  )
  @HasPermission(permissions.createActivity)
  preview(@Body() input: BrokerImportDto) {
    return this.run(input, true);
  }
  @Post()
  @RequiresScope(
    scopes.activityCreate,
    scopes.accountUpdate,
    scopes.portfolioReadValues
  )
  @HasPermission(permissions.createActivity)
  import(@Body() input: BrokerImportDto) {
    return this.run(input, false);
  }
  private run(input: BrokerImportDto, preview: boolean) {
    if (
      !hasPermission(
        this.request.user.permissions,
        permissions.updateAccount
      ) ||
      !this.config.get('GHOSTFOLIO_NG') ||
      this.request.impersonation?.isActive ||
      this.request.user.settings?.settings?.isRestrictedView
    )
      throw new ForbiddenException(
        'Broker import requires your own unrestricted NG profile.'
      );
    if (!preview && input.format === 'IBKR_ACTIVITY_FLEX')
      throw new BadRequestException('IBKR is preview-only.');
    return this.service.run(input, this.request.user.id, preview);
  }
}
