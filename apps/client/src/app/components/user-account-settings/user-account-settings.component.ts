import { ImpersonationStorageService } from '@ghostfolio/client/services/impersonation-storage.service';
import {
  KEY_STAY_SIGNED_IN,
  KEY_TOKEN,
  SettingsStorageService
} from '@ghostfolio/client/services/settings-storage.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { WebAuthnService } from '@ghostfolio/client/services/web-authn.service';
import {
  DEFAULT_LANGUAGE_CODE,
  E_MAIL_LINE_BREAK,
  LANGUAGE_CODES_COMMUNITY,
  LANGUAGE_CODES_EXPERIMENTAL
} from '@ghostfolio/common/config';
import { ConfirmationDialogType } from '@ghostfolio/common/enums';
import { downloadAsFile } from '@ghostfolio/common/helper';
import { User } from '@ghostfolio/common/interfaces';
import { hasPermission, permissions } from '@ghostfolio/common/permissions';
import { internalRoutes } from '@ghostfolio/common/routes/routes';
import { GfCurrencySelectorComponent } from '@ghostfolio/ui/currency-selector';
import { NotificationService } from '@ghostfolio/ui/notifications';
import { DataService } from '@ghostfolio/ui/services';
import { GfValueComponent } from '@ghostfolio/ui/value';

import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  CUSTOM_ELEMENTS_SCHEMA,
  DestroyRef,
  inject,
  OnInit
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  FormControl,
  FormGroup,
  NonNullableFormBuilder,
  ReactiveFormsModule,
  Validators
} from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCardModule } from '@angular/material/card';
import { MatDialog } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatMenuModule } from '@angular/material/menu';
import { MatSelectModule } from '@angular/material/select';
import {
  MatSlideToggleChange,
  MatSlideToggleModule
} from '@angular/material/slide-toggle';
import { MatSnackBar } from '@angular/material/snack-bar';
import { RouterModule } from '@angular/router';
import { IonIcon } from '@ionic/angular/standalone';
import { format, parseISO } from 'date-fns';
import { addIcons } from 'ionicons';
import { ellipsisVertical, eyeOffOutline, eyeOutline } from 'ionicons/icons';
import ms from 'ms';
import { DeviceDetectorService } from 'ngx-device-detector';
import { EMPTY, Subject, throwError } from 'rxjs';
import { catchError, concatMap, finalize, switchMap } from 'rxjs/operators';

import { GfBrokerImportDialogComponent } from '../broker-import-dialog/broker-import-dialog.component';
import { GfPortfolioRestoreDialogComponent } from '../portfolio-restore-dialog/portfolio-restore-dialog.component';

type OverviewVisibilityKey =
  'hideFearAndGreedIndex' | 'hideOverviewHoldings' | 'hidePnlCalendar';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    GfCurrencySelectorComponent,
    GfValueComponent,
    IonIcon,
    MatButtonModule,
    MatCardModule,
    MatFormFieldModule,
    MatInputModule,
    MatMenuModule,
    MatSelectModule,
    MatSlideToggleModule,
    ReactiveFormsModule,
    RouterModule
  ],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  selector: 'gf-user-account-settings',
  styleUrls: ['./user-account-settings.scss'],
  templateUrl: './user-account-settings.html'
})
export class GfUserAccountSettingsComponent implements OnInit {
  protected readonly appearancePlaceholder = $localize`Auto`;
  protected readonly baseCurrencyForm = new FormGroup({
    baseCurrency: new FormControl<string | null>({
      disabled: true,
      value: null
    })
  });
  protected closeUserAccountMailHref: string;
  protected readonly currencies: string[] = [];
  protected readonly deleteOwnUserForm = inject(NonNullableFormBuilder).group({
    accessToken: ['', Validators.required]
  });
  protected hasImpersonationId: boolean;
  protected hasPermissionToAccessAdminControl: boolean;
  protected hasPermissionToDeleteOwnUser: boolean;
  protected hasPermissionToReplaceData = false;
  protected hasPermissionToEnableGhostfolioAi: boolean;
  protected hasPermissionToRequestOwnUserDeletion: boolean;
  protected hasPermissionToUpdateOwnAccessToken: boolean;
  protected hasPermissionToUpdateViewMode: boolean;
  protected hasPermissionToUpdateUserSettings: boolean;
  protected isAccessTokenHidden = true;
  protected readonly isFingerprintSupported = this.doesBrowserSupportAuthn();
  protected isLoading = true;
  protected readonly pendingOverviewVisibility = new Map<
    OverviewVisibilityKey,
    boolean
  >();
  protected readonly isGhostfolioNg: boolean;
  protected isWebAuthnEnabled: boolean;
  protected readonly language = document.documentElement.lang;
  protected locales = [
    'ca',
    'de',
    'de-CH',
    'en-GB',
    'en-US',
    'es',
    'fr',
    'hu',
    'it',
    // 'ja',
    'ko',
    'nl',
    'pl',
    'pt',
    'sv',
    'tr',
    'uk',
    'zh'
  ];
  protected readonly previewDate = new Date().toISOString();
  protected readonly previewValue = 9999.99;
  protected user: User;

  protected readonly deviceType = computed(
    () => this.deviceDetectorService.deviceInfo().deviceType
  );

  private readonly changeDetectorRef = inject(ChangeDetectorRef);
  private readonly dataService = inject(DataService);
  private readonly deviceDetectorService = inject(DeviceDetectorService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly impersonationStorageService = inject(
    ImpersonationStorageService
  );
  private readonly notificationService = inject(NotificationService);
  private readonly settingsStorageService = inject(SettingsStorageService);
  private readonly snackBar = inject(MatSnackBar);
  private readonly userService = inject(UserService);
  private readonly webAuthnService = inject(WebAuthnService);

  private readonly overviewVisibilityChanges = new Subject<{
    key: OverviewVisibilityKey;
    hidden: boolean;
    userId: string;
  }>();

  public constructor() {
    const { currencies, isGhostfolioNg } = this.dataService.fetchInfo();
    this.isGhostfolioNg = isGhostfolioNg === true;

    this.currencies = currencies;

    this.impersonationStorageService
      .onChangeHasImpersonation()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((impersonationId) => {
        this.hasImpersonationId = !!impersonationId;

        this.updateBaseCurrencyFormState();

        this.changeDetectorRef.markForCheck();
      });

    this.userService.stateChanged
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((state) => {
        if (state?.user) {
          this.user = state.user;

          const userDetailUrl = [
            window.location.origin,
            DEFAULT_LANGUAGE_CODE,
            internalRoutes.adminControl.path,
            internalRoutes.adminControl.subRoutes.users.path,
            this.user.id
          ].join('/');

          this.closeUserAccountMailHref = `mailto:hi@ghostfol.io?subject=Delete Account&body=${[
            'Hello',
            '',
            'Please delete my Ghostfolio account.',
            '',
            `User ID: ${this.user.id}`,
            '',
            'Kind regards',
            '',
            '',
            '---',
            userDetailUrl
          ].join(E_MAIL_LINE_BREAK)}`;

          this.hasPermissionToAccessAdminControl = hasPermission(
            this.user.permissions,
            permissions.accessAdminControl
          );

          this.hasPermissionToDeleteOwnUser = hasPermission(
            this.user.permissions,
            permissions.deleteOwnUser
          );

          this.hasPermissionToReplaceData = [
            permissions.createAccount,
            permissions.createActivity,
            permissions.deleteAccount,
            permissions.deleteActivity
          ].every((permission) =>
            hasPermission(this.user.permissions, permission)
          );

          this.hasPermissionToEnableGhostfolioAi = hasPermission(
            this.user.permissions,
            permissions.enableGhostfolioAi
          );

          this.hasPermissionToRequestOwnUserDeletion = hasPermission(
            this.user.permissions,
            permissions.requestOwnUserDeletion
          );

          this.hasPermissionToUpdateOwnAccessToken = hasPermission(
            this.user.permissions,
            permissions.updateOwnAccessToken
          );

          this.hasPermissionToUpdateUserSettings = hasPermission(
            this.user.permissions,
            permissions.updateUserSettings
          );

          this.hasPermissionToUpdateViewMode = hasPermission(
            this.user.permissions,
            permissions.updateViewMode
          );

          this.baseCurrencyForm.setValue({
            baseCurrency: this.user.settings.baseCurrency ?? null
          });

          this.updateBaseCurrencyFormState();

          if (this.user.settings.locale) {
            this.locales.push(this.user.settings.locale);
          }

          this.locales = Array.from(new Set(this.locales)).sort();

          this.isLoading = false;

          this.changeDetectorRef.markForCheck();
        }
      });

    this.baseCurrencyForm.controls.baseCurrency.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((value) => {
        // The currency selector emits null while the user is typing and only
        // emits a currency once an option has been selected
        if (value && value !== this.user?.settings.baseCurrency) {
          this.onChangeUserSetting('baseCurrency', value);
        }
      });

    this.overviewVisibilityChanges
      .pipe(
        concatMap(({ key, hidden, userId }) => {
          if (
            this.user?.id !== userId ||
            !this.hasPermissionToUpdateUserSettings
          ) {
            this.pendingOverviewVisibility.delete(key);
            this.changeDetectorRef.markForCheck();

            return EMPTY;
          }

          return this.dataService.putUserSetting({ [key]: hidden }).pipe(
            switchMap(() => this.userService.get(true)),
            catchError(() => {
              this.snackBar.open(
                $localize`Oops! Something went wrong.`,
                undefined,
                { duration: ms('3 seconds') }
              );

              return EMPTY;
            }),
            finalize(() => {
              this.pendingOverviewVisibility.delete(key);
              this.changeDetectorRef.markForCheck();
            })
          );
        }),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe((user) => {
        this.user = user;
        this.changeDetectorRef.markForCheck();
      });

    addIcons({ ellipsisVertical, eyeOffOutline, eyeOutline });
  }

  public ngOnInit() {
    this.update();
  }

  protected isCommunityLanguage() {
    return (LANGUAGE_CODES_COMMUNITY as readonly string[]).includes(
      this.language
    );
  }

  protected isLanguageAvailable(aLanguageCode: string) {
    return (
      !(LANGUAGE_CODES_EXPERIMENTAL as readonly string[]).includes(
        aLanguageCode
      ) || this.user?.settings?.isExperimentalFeatures
    );
  }

  protected onChangeUserSetting(aKey: string, aValue: string) {
    this.dataService
      .putUserSetting({ [aKey]: aValue })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.userService
          .get(true)
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe((user) => {
            this.user = user;

            this.changeDetectorRef.markForCheck();

            if (aKey === 'language') {
              if (aValue) {
                window.location.href = `../${aValue}/${internalRoutes.account.path}`;
              } else {
                window.location.href = '../';
              }
            }
          });
      });
  }

  protected onCloseAccount() {
    this.notificationService.confirm({
      confirmFn: () => {
        this.dataService
          .deleteOwnUser(
            this.hasPermissionToUpdateOwnAccessToken
              ? {
                  accessToken: this.deleteOwnUserForm.controls.accessToken.value
                }
              : {}
          )
          .pipe(
            catchError(() => {
              this.notificationService.alert({
                title: this.hasPermissionToUpdateOwnAccessToken
                  ? $localize`Oops! Incorrect Security Token.`
                  : $localize`Oops! Something went wrong.`
              });

              return EMPTY;
            }),
            takeUntilDestroyed(this.destroyRef)
          )
          .subscribe(() => {
            this.userService.signOut();

            document.location.href = `/${document.documentElement.lang}`;
          });
      },
      confirmType: ConfirmationDialogType.Warn,
      title: $localize`Do you really want to close your Ghostfolio account?`
    });
  }

  protected isOverviewVisible(key: OverviewVisibilityKey): boolean {
    return !(
      this.pendingOverviewVisibility.get(key) ?? this.user.settings[key]
    );
  }

  protected onOverviewVisibilityChange(
    key: OverviewVisibilityKey,
    event: MatSlideToggleChange
  ) {
    if (
      !this.hasPermissionToUpdateUserSettings ||
      this.pendingOverviewVisibility.has(key)
    ) {
      event.source.checked = this.isOverviewVisible(key);

      return;
    }

    const hidden = !event.checked;

    this.pendingOverviewVisibility.set(key, hidden);
    this.changeDetectorRef.markForCheck();

    this.overviewVisibilityChanges.next({
      key,
      hidden,
      userId: this.user.id
    });
  }

  private readonly restoreDialog = inject(MatDialog);

  protected get canImportQuestrade() {
    return (
      hasPermission(this.user?.permissions, permissions.createActivity) &&
      hasPermission(this.user?.permissions, permissions.updateAccount)
    );
  }

  protected onImportBroker(
    format:
      | 'DIRECTA'
      | 'IBKR_ACTIVITY_FLEX'
      | 'QUESTRADE_ACCOUNT_ACTIVITY' = 'DIRECTA'
  ) {
    if (
      !this.isGhostfolioNg ||
      this.hasImpersonationId ||
      this.user?.settings?.isRestrictedView
    )
      return;
    if (format === 'QUESTRADE_ACCOUNT_ACTIVITY' && !this.canImportQuestrade)
      return;
    const dialogRef = this.restoreDialog.open(GfBrokerImportDialogComponent, {
      data:
        format === 'QUESTRADE_ACCOUNT_ACTIVITY'
          ? { format, locale: this.user?.settings?.locale }
          : { format },
      width: '64rem',
      maxWidth: '96vw',
      disableClose: true
    });

    dialogRef
      .afterClosed()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((imported) => {
        if (imported === true) {
          this.userService
            .get(true)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe((user) => {
              this.user = user;
              this.changeDetectorRef.markForCheck();
            });
        }
      });
  }

  protected onImportData() {
    this.openRestoreDialog('IMPORT');
  }

  protected onReplaceData() {
    if (
      this.hasImpersonationId ||
      this.user?.settings?.isRestrictedView ||
      !this.hasPermissionToReplaceData
    ) {
      return;
    }

    this.openRestoreDialog('REPLACE');
  }

  private openRestoreDialog(mode: 'IMPORT' | 'REPLACE') {
    this.restoreDialog.open(GfPortfolioRestoreDialogComponent, {
      width: '52rem',
      maxWidth: '96vw',
      disableClose: true,
      data: { mode }
    });
  }

  protected onExport() {
    this.dataService
      .fetchExport()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((data) => {
        downloadAsFile({
          content: data,
          fileName: `ghostfolio-export-${format(
            parseISO(data.meta.date),
            'yyyyMMddHHmm'
          )}.json`,
          format: 'json'
        });
      });
  }

  protected onGhostfolioAiChange(aEvent: MatSlideToggleChange) {
    this.dataService
      .putUserSetting({ isGhostfolioAiEnabled: aEvent.checked })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.userService
          .get(true)
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe((user) => {
            this.user = user;

            this.changeDetectorRef.markForCheck();
          });
      });
  }

  protected onRestrictedViewChange(aEvent: MatSlideToggleChange) {
    this.dataService
      .putUserSetting({ isRestrictedView: aEvent.checked })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.userService
          .get(true)
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe((user) => {
            this.user = user;

            this.changeDetectorRef.markForCheck();
          });
      });
  }

  protected async onSignInWithFingerprintChange(aEvent: MatSlideToggleChange) {
    if (aEvent.checked) {
      try {
        await this.registerDevice();
      } catch {
        aEvent.source.checked = false;

        this.changeDetectorRef.markForCheck();
      }
    } else {
      this.notificationService.confirm({
        confirmFn: () => {
          this.deregisterDevice();
        },
        discardFn: () => {
          this.update();
        },
        confirmType: ConfirmationDialogType.Warn,
        title: $localize`Do you really want to remove this sign in method?`
      });
    }
  }

  protected onViewModeChange(aEvent: MatSlideToggleChange) {
    this.dataService
      .putUserSetting({ viewMode: aEvent.checked === true ? 'ZEN' : 'DEFAULT' })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => {
        this.userService
          .get(true)
          .pipe(takeUntilDestroyed(this.destroyRef))
          .subscribe((user) => {
            this.user = user;

            this.changeDetectorRef.markForCheck();
          });
      });
  }

  private deregisterDevice() {
    this.webAuthnService
      .deregister()
      .pipe(
        catchError(() => {
          this.update();

          return EMPTY;
        }),
        takeUntilDestroyed(this.destroyRef)
      )
      .subscribe(() => {
        this.update();
      });
  }

  private doesBrowserSupportAuthn() {
    // Authn is built on top of PublicKeyCredential: https://stackoverflow.com/a/55868189
    return typeof PublicKeyCredential !== 'undefined';
  }

  private registerDevice(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.webAuthnService
        .register()
        .pipe(
          catchError((error: Error) => {
            this.snackBar.open(
              $localize`Oops! There was an error setting up biometric authentication.`,
              undefined,
              {
                duration: ms('3 seconds')
              }
            );

            return throwError(() => {
              return error;
            });
          }),
          takeUntilDestroyed(this.destroyRef)
        )
        .subscribe({
          next: () => {
            this.settingsStorageService.removeSetting(KEY_STAY_SIGNED_IN);
            this.settingsStorageService.removeSetting(KEY_TOKEN);

            this.update();
            resolve();
          },
          error: (error) => {
            reject(error);
          }
        });
    });
  }

  private update() {
    this.isWebAuthnEnabled = this.webAuthnService.isEnabled() ?? false;

    this.changeDetectorRef.markForCheck();
  }

  private updateBaseCurrencyFormState() {
    // The base currency belongs to the impersonated user while a change would be
    // applied to the authenticated user
    if (!this.hasImpersonationId && this.hasPermissionToUpdateUserSettings) {
      this.baseCurrencyForm.enable({ emitEvent: false });
    } else {
      this.baseCurrencyForm.disable({ emitEvent: false });
    }
  }
}
