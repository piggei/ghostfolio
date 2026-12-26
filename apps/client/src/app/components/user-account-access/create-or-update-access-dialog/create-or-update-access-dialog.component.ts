import { UserService } from '@ghostfolio/client/services/user/user.service';
import {
  DEFAULT_ACCESS_EXPIRATION_IN_MONTHS,
  MCP_ENDPOINT
} from '@ghostfolio/common/config';
import { CreateAccessDto, UpdateAccessDto } from '@ghostfolio/common/dtos';
import { canApplyFiltersToAccess } from '@ghostfolio/common/helper';
import { Filter, PortfolioPosition } from '@ghostfolio/common/interfaces';
import { hasPermission, permissions } from '@ghostfolio/common/permissions';
import {
  Scope,
  canGrantRestrictedWriteAccess,
  canGrantUnrestrictedReadAccess,
  getAccessLevel,
  getScopesOfAccess,
  getScopesOfAccessLevel,
  hasScope,
  scopes
} from '@ghostfolio/common/scopes';
import { AccessLevel, AccountWithPlatform } from '@ghostfolio/common/types';
import { validateObjectForForm } from '@ghostfolio/common/utils';
import { AccessType } from '@ghostfolio/prisma/enums';
import { GfAccessLevelIconComponent } from '@ghostfolio/ui/access-level-icon';
import { NotificationService } from '@ghostfolio/ui/notifications';
import {
  GfPortfolioFilterFormComponent,
  getAssetClassFilters,
  getFiltersFromPortfolioFilterFormValue,
  getHoldingsForFilter,
  getPortfolioFilterFormValue,
  getTagFilters
} from '@ghostfolio/ui/portfolio-filter-form';
import { DataService } from '@ghostfolio/ui/services';

import { JsonPipe } from '@angular/common';
import type { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  inject,
  OnInit,
  signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  FormBuilder,
  FormGroup,
  FormsModule,
  ReactiveFormsModule,
  Validators
} from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDatepickerModule } from '@angular/material/datepicker';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { IonIcon } from '@ionic/angular/standalone';
import { addDays, addMonths, endOfDay, isValid, startOfDay } from 'date-fns';
import { StatusCodes } from 'http-status-codes';
import { addIcons } from 'ionicons';
import { calendarClearOutline } from 'ionicons/icons';
import { EMPTY, catchError, finalize } from 'rxjs';

import { CreateOrUpdateAccessDialogParams } from './interfaces/interfaces';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'h-100' },
  imports: [
    FormsModule,
    GfAccessLevelIconComponent,
    GfPortfolioFilterFormComponent,
    IonIcon,
    JsonPipe,
    MatButtonModule,
    MatCheckboxModule,
    MatDatepickerModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule,
    ReactiveFormsModule
  ],
  selector: 'gf-create-or-update-access-dialog',
  styleUrls: ['./create-or-update-access-dialog.scss'],
  templateUrl: 'create-or-update-access-dialog.html'
})
export class GfCreateOrUpdateAccessDialogComponent implements OnInit {
  public accounts: AccountWithPlatform[] = [];
  public assetClasses: Filter[] = [];
  public holdings: PortfolioPosition[] = [];
  public tags: Filter[] = [];

  protected accessForm: FormGroup;
  protected readonly baseUrl = window.location.origin;
  protected readonly isSubmitting = signal(false);
  protected minExpiresAt: Date;
  protected readonly mode: 'create' | 'update';
  protected readonly today = startOfDay(new Date());

  private hasPermissionToEnableMcp = false;

  private readonly changeDetectorRef = inject(ChangeDetectorRef);

  private readonly data =
    inject<CreateOrUpdateAccessDialogParams>(MAT_DIALOG_DATA);

  private readonly dataService = inject(DataService);
  private readonly destroyRef = inject(DestroyRef);

  private readonly dialogRef =
    inject<MatDialogRef<GfCreateOrUpdateAccessDialogComponent>>(MatDialogRef);

  private readonly formBuilder = inject(FormBuilder);
  private readonly notificationService = inject(NotificationService);
  private readonly userService = inject(UserService);

  public constructor() {
    this.mode = this.data.access ? 'update' : 'create';

    addIcons({ calendarClearOutline });
  }

  public get canApplyFilters() {
    return canApplyFiltersToAccess({ type: this.accessType });
  }

  public get canGrantMcpAccess() {
    return this.hasPermissionToEnableMcp;
  }

  public get canGrantRestrictedWriteAccess() {
    return canGrantRestrictedWriteAccess({ type: this.accessType });
  }

  public get canGrantUnrestrictedReadAccess() {
    return canGrantUnrestrictedReadAccess({ type: this.accessType });
  }

  public ngOnInit() {
    const access = this.data?.access;
    const isPrivate = (access?.type ?? 'PRIVATE') === 'PRIVATE';

    const { globalPermissions } = this.dataService.fetchInfo();

    this.hasPermissionToEnableMcp = hasPermission(
      globalPermissions,
      permissions.enableMcp
    );

    this.accessForm = this.formBuilder.group({
      accessLevel: getAccessLevel(access?.scopes),
      allowScratchpad: [
        access?.type === 'MCP' &&
          hasScope(access?.scopes, scopes.portfolioReadValues) &&
          hasScope(access?.scopes, scopes.scratchpadRead)
      ],
      alias: [access?.alias ?? ''],
      expiresAt: [
        access?.expiresAt
          ? new Date(access.expiresAt)
          : addMonths(this.today, DEFAULT_ACCESS_EXPIRATION_IN_MONTHS),
        Validators.required
      ],
      filters: [null],
      granteeUserId: [
        isPrivate ? (access?.grantee ?? null) : null,
        isPrivate ? Validators.required : null
      ],
      type: [
        { disabled: this.mode === 'update', value: access?.type ?? 'PRIVATE' },
        Validators.required
      ]
    });

    this.assetClasses = getAssetClassFilters();

    this.minExpiresAt = addDays(this.today, 1);

    this.userService
      .get()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(({ accounts, tags }) => {
        this.accounts = accounts;
        this.tags = getTagFilters(tags);

        this.changeDetectorRef.markForCheck();
      });

    this.accessForm
      .get('type')
      ?.valueChanges.pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((accessType: AccessType) => {
        this.accessForm.get('allowScratchpad')?.setValue(false);

        const granteeUserIdControl = this.accessForm.get('granteeUserId');

        if (accessType === 'PRIVATE') {
          granteeUserIdControl?.setValidators(Validators.required);
        } else {
          granteeUserIdControl?.clearValidators();
          granteeUserIdControl?.setValue(null);
        }

        // Narrow the permission to the scopes which the type permits and drop
        // the monetary values, which have to be granted after the type
        this.accessForm.get('accessLevel')?.setValue(
          getAccessLevel(
            getScopesOfAccess({
              scopes: getScopesOfAccessLevel(this.accessLevel).filter(
                (scope) => {
                  return scope !== scopes.portfolioReadValues;
                }
              ),
              type: accessType
            })
          )
        );

        if (!canApplyFiltersToAccess({ type: accessType })) {
          this.accessForm.get('filters')?.setValue(null);
        }

        granteeUserIdControl?.updateValueAndValidity();

        this.changeDetectorRef.markForCheck();
      });

    this.accessForm
      .get('accessLevel')
      ?.valueChanges.pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        if (!this.canGrantScratchpadAccess) {
          this.accessForm.get('allowScratchpad')?.setValue(false);
        }
      });

    this.loadHoldings();
  }

  protected get accessId() {
    return this.data.access?.id;
  }

  protected get accessLevel(): AccessLevel {
    return this.accessForm?.get('accessLevel')?.value as AccessLevel;
  }

  protected get accessType(): AccessType {
    return this.accessForm?.get('type')?.value as AccessType;
  }

  protected get isOAuthManagedAccess(): boolean {
    return Boolean(this.data.access?.settings?.oauth);
  }

  protected canSelectAccessLevel(level: AccessLevel): boolean {
    if (!this.isOAuthManagedAccess) {
      return true;
    }

    const existingScopes = this.data.access?.scopes ?? [];

    // Preserve custom scope sets when the level is unchanged.
    if (level === getAccessLevel(existingScopes)) {
      return true;
    }

    const requestedScopes = getScopesOfAccess({
      scopes: getScopesOfAccessLevel(level),
      type: 'MCP'
    });

    return requestedScopes.every((scope) => {
      return existingScopes.includes(scope);
    });
  }

  protected get canGrantScratchpadAccess(): boolean {
    return (
      this.accessType === 'MCP' &&
      (!this.isOAuthManagedAccess ||
        hasScope(this.data.access?.scopes, scopes.scratchpadRead)) &&
      (this.accessLevel === 'READ' ||
        this.accessLevel === 'CREATE_READ_UPDATE_DELETE')
    );
  }

  private get allowsScratchpad(): boolean {
    return (
      this.canGrantScratchpadAccess &&
      this.accessForm.get('allowScratchpad')?.value === true
    );
  }

  protected get isPublicAccess() {
    return this.accessType === 'PUBLIC';
  }

  protected get mcpConfiguration() {
    return {
      headers: {
        Authorization: `Bearer ${this.accessId}`
      },
      type: 'http',
      url: `${this.baseUrl}${MCP_ENDPOINT}`
    };
  }

  protected get showExpiresAtErrorMessage() {
    return this.accessForm?.get('expiresAt')?.invalid === true;
  }

  protected get showMcpDetails() {
    return (
      this.canGrantMcpAccess &&
      this.isMcpAccess &&
      this.mode === 'update' &&
      !this.data.access?.settings?.oauth
    );
  }

  protected get showPublicDetails() {
    return this.isPublicAccess && this.mode === 'update';
  }

  protected onCancel() {
    this.dialogRef.close();
  }

  protected async onSubmit() {
    if (this.mode === 'create') {
      await this.createAccess();
    } else {
      await this.updateAccess();
    }
  }

  private get isMcpAccess() {
    return this.accessType === 'MCP';
  }

  private async createAccess() {
    const filters = this.getFilters();

    const access: CreateAccessDto = {
      allowScratchpad: this.allowsScratchpad,
      alias: this.accessForm.get('alias')?.value,
      expiresAt: this.getExpiresAt(),
      filters: filters.length > 0 ? filters : undefined,
      granteeUserId: this.accessForm.get('granteeUserId')?.value,
      scopes: this.getScopes(),
      type: this.accessForm.get('type')?.value
    };

    try {
      await validateObjectForForm({
        classDto: CreateAccessDto,
        form: this.accessForm,
        object: access
      });

      this.isSubmitting.set(true);

      this.dataService
        .postAccess(access)
        .pipe(
          catchError((error: HttpErrorResponse) => {
            if (error.status === StatusCodes.BAD_REQUEST) {
              this.notificationService.alert({
                title: $localize`Oops! Could not grant access.`
              });
            }

            return EMPTY;
          }),
          finalize(() => {
            this.isSubmitting.set(false);
          }),
          takeUntilDestroyed(this.destroyRef)
        )
        .subscribe(() => {
          this.dialogRef.close(access);
        });
    } catch (error) {
      console.error(error);
    }
  }

  private getExpiresAt() {
    const expiresAtControl = this.accessForm.get('expiresAt');
    const expiresAtOfAccess = this.data.access?.expiresAt;

    if (
      this.mode === 'update' &&
      !expiresAtControl?.dirty &&
      expiresAtOfAccess
    ) {
      return new Date(expiresAtOfAccess).toISOString();
    }

    const expiresAt = expiresAtControl?.value as Date;

    return isValid(expiresAt) ? endOfDay(expiresAt).toISOString() : '';
  }

  private getFilters(): Filter[] {
    return getFiltersFromPortfolioFilterFormValue(
      this.accessForm.get('filters')?.value
    );
  }

  private getScopes(): Scope[] {
    const scopesOfAccess = this.data.access?.scopes ?? [];

    if (
      scopesOfAccess.length > 0 &&
      this.accessLevel === getAccessLevel(scopesOfAccess)
    ) {
      const preservedScopes = Object.values(scopes).filter((scope) => {
        return (
          scope !== scopes.scratchpadRead && hasScope(scopesOfAccess, scope)
        );
      });

      return [
        ...preservedScopes,
        ...(this.allowsScratchpad ? [scopes.scratchpadRead] : [])
      ];
    }

    return [
      ...getScopesOfAccessLevel(this.accessLevel),
      ...(this.allowsScratchpad ? [scopes.scratchpadRead] : [])
    ];
  }

  private loadHoldings() {
    this.dataService
      .fetchPortfolioHoldings({
        filters: [{ id: 'ACTIVE', type: 'HOLDING_TYPE' }]
      })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(({ holdings }) => {
        this.holdings = getHoldingsForFilter(holdings);

        this.updateFiltersFormControl(this.data.access?.settings?.filters);

        this.changeDetectorRef.markForCheck();
      });
  }

  private async updateAccess() {
    const accessId = this.accessId;

    if (!accessId) {
      return;
    }

    const filters = this.getFilters();

    const access: UpdateAccessDto = {
      allowScratchpad: this.allowsScratchpad,
      alias: this.accessForm.get('alias')?.value,
      expiresAt: this.getExpiresAt(),
      filters: filters.length > 0 ? filters : undefined,
      granteeUserId: this.accessForm.get('granteeUserId')?.value,
      id: accessId,
      scopes: this.getScopes()
    };

    try {
      await validateObjectForForm({
        classDto: UpdateAccessDto,
        form: this.accessForm,
        object: access
      });

      this.isSubmitting.set(true);

      this.dataService
        .putAccess(access)
        .pipe(
          catchError(({ status }: HttpErrorResponse) => {
            if (status === StatusCodes.CONFLICT) {
              this.notificationService.alert({
                title: $localize`:@@ngMcpAccessConcurrentUpdate:Access changed. Close and reopen this dialog before trying again.`
              });
            } else if (status === StatusCodes.FORBIDDEN) {
              this.notificationService.alert({
                title: $localize`:@@ngMcpOAuthAdditionalPermissions:Additional permissions require a new OAuth authorization.`
              });
            } else if (status === StatusCodes.BAD_REQUEST) {
              this.notificationService.alert({
                title: $localize`Oops! Could not update access.`
              });
            }

            return EMPTY;
          }),
          finalize(() => {
            this.isSubmitting.set(false);
          }),
          takeUntilDestroyed(this.destroyRef)
        )
        .subscribe(() => {
          this.dialogRef.close(access);
        });
    } catch (error) {
      console.error(error);
    }
  }

  private updateFiltersFormControl(filters: Filter[] | undefined) {
    if (!filters?.length) {
      return;
    }

    this.accessForm
      .get('filters')
      ?.setValue(getPortfolioFilterFormValue(filters, this.holdings));
  }
}
