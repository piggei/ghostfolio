import { ImpersonationStorageService } from '@ghostfolio/client/services/impersonation-storage.service';
import { SettingsStorageService } from '@ghostfolio/client/services/settings-storage.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { WebAuthnService } from '@ghostfolio/client/services/web-authn.service';
import { requiredTestValue } from '@ghostfolio/client/testing/required-test-value';
import { UserSettings } from '@ghostfolio/common/interfaces';
import { permissions } from '@ghostfolio/common/permissions';
import { PerformanceCalculationType } from '@ghostfolio/common/types/performance-calculation-type.type';
import { GfCurrencySelectorComponent } from '@ghostfolio/ui/currency-selector';
import { NotificationService } from '@ghostfolio/ui/notifications';
import { DataService } from '@ghostfolio/ui/services';
import { GfValueComponent } from '@ghostfolio/ui/value';

import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatSelect } from '@angular/material/select';
import { MatSlideToggle } from '@angular/material/slide-toggle';
import { MatSnackBar } from '@angular/material/snack-bar';
import { By } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { IonIcon } from '@ionic/angular/standalone';
import { DeviceDetectorService } from 'ngx-device-detector';
import { Subject, of } from 'rxjs';

import { GfUserAccountSettingsComponent } from './user-account-settings.component';

jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));
jest.mock('ionicons/icons', () => ({
  arrowForwardOutline: '',
  ellipsisVertical: '',
  eyeOffOutline: '',
  eyeOutline: ''
}));
jest.mock(
  '../portfolio-restore-dialog/portfolio-restore-dialog.component',
  () => ({ GfPortfolioRestoreDialogComponent: class {} })
);

describe('NG benchmark settings selector', () => {
  async function create(
    ng: boolean,
    experimental: boolean | undefined = undefined,
    options: {
      userPermissions?: string[];
      impersonated?: boolean;
      restricted?: boolean;
      settings?: UserSettings;
    } = {}
  ) {
    const user = {
      id: 'user',
      permissions: options.userPermissions ?? [],
      settings: {
        baseCurrency: 'EUR',
        isExperimentalFeatures: experimental,
        isRestrictedView: options.restricted ?? false,
        performanceCalculationType: PerformanceCalculationType.ROAI,
        ...options.settings
      }
    };
    const putUserSetting = jest.fn().mockReturnValue(of({}));
    await TestBed.configureTestingModule({
      imports: [GfUserAccountSettingsComponent],
      providers: [
        provideRouter([]),
        provideNoopAnimations(),
        {
          provide: DataService,
          useValue: {
            fetchInfo: () => ({ currencies: ['EUR'], isGhostfolioNg: ng }),
            putUserSetting
          }
        },
        {
          provide: UserService,
          useValue: { stateChanged: of({ user }), get: () => of(user) }
        },
        {
          provide: ImpersonationStorageService,
          useValue: {
            onChangeHasImpersonation: () => of(options.impersonated ?? false)
          }
        },
        {
          provide: SettingsStorageService,
          useValue: { getSetting: () => undefined }
        },
        { provide: WebAuthnService, useValue: { isEnabled: () => false } },
        {
          provide: DeviceDetectorService,
          useValue: { deviceInfo: () => ({ deviceType: 'desktop' }) }
        },
        { provide: NotificationService, useValue: {} },
        { provide: MatSnackBar, useValue: { open: jest.fn() } }
      ]
    })
      .overrideComponent(GfUserAccountSettingsComponent, {
        remove: { imports: [IonIcon, GfValueComponent] }
      })
      .overrideComponent(GfCurrencySelectorComponent, {
        remove: { imports: [IonIcon] }
      })
      .compileComponents();
    const dialogOpen = jest
      .spyOn(TestBed.inject(MatDialog), 'open')
      .mockImplementation(() => ({ afterClosed: () => of(undefined) }) as any);

    const fixture = TestBed.createComponent(GfUserAccountSettingsComponent);
    fixture.detectChanges();
    const element = fixture.debugElement.query(
      By.css('mat-select[name="benchmarkComparisonMode"]')
    );
    return {
      fixture,
      user,
      putUserSetting,
      dialogOpen,
      select: element?.componentInstance as MatSelect | undefined
    };
  }

  it('hides NG methods in the standard distribution', async () => {
    const { select: selection } = await create(false);
    const select = requiredTestValue(selection);
    expect(select.options.map(({ value }) => value)).toEqual([
      'TRADITIONAL',
      'ACTIVITY_MATCHED_ROI',
      'ACTIVITY_MATCHED_ROAI'
    ]);
  });

  it.each([undefined, false])(
    'shows financial selectors without the legacy flag (%s)',
    async (experimental) => {
      const { fixture, select: selection } = await create(true, experimental);
      const select = requiredTestValue(selection);
      expect(select.options.map(({ value }) => value)).toEqual([
        'TRADITIONAL',
        'ACTIVITY_MATCHED_ROI',
        'ACTIVITY_MATCHED_ROAI',
        'ACTIVITY_MATCHED_MWR',
        'ACTIVITY_MATCHED_TWR'
      ]);
      expect(
        fixture.debugElement.query(
          By.css('mat-select[name="performanceCalculationType"]')
        )
      ).not.toBeNull();
    }
  );

  it.each([undefined, false, true])(
    'keeps Russian unavailable and preserves experimental language gating (%s)',
    async (experimental) => {
      const { fixture, putUserSetting } = await create(true, experimental, {
        userPermissions: [permissions.updateUserSettings]
      });
      const language = requiredTestValue(
        fixture.debugElement.query(By.css('mat-select[name="language"]'))
          ?.componentInstance as MatSelect | undefined
      );
      const values = language.options.map(({ value }) => value);

      expect(values).not.toContain('ru');
      expect(values).not.toContain('ja');
      expect(values).toEqual(
        expect.arrayContaining(['de', 'en', 'it', 'fr', 'es', 'ko', 'zh'])
      );
      for (const code of ['ca', 'hu', 'sv', 'uk']) {
        expect(values.includes(code)).toBe(experimental === true);
      }
      expect(putUserSetting).not.toHaveBeenCalled();
    }
  );

  it.each([
    { language: 'it', community: true },
    { language: 'en', community: false },
    { language: 'ru', community: false }
  ])(
    'shows the translation contribution hint only for community languages: %p',
    async ({ language, community }) => {
      const originalLanguage = document.documentElement.lang;
      document.documentElement.lang = language;

      try {
        const { fixture } = await create(true, false);
        const page = fixture.nativeElement as HTMLElement;
        expect(
          page.querySelector(
            'a[href*="/apps/client/src/locales/messages."]'
          ) !== null
        ).toBe(community);
      } finally {
        document.documentElement.lang = originalLanguage;
      }
    }
  );

  function visibilityToggle(
    fixture: Awaited<ReturnType<typeof create>>['fixture'],
    name: string
  ): MatSlideToggle {
    const toggle = fixture.debugElement
      .queryAll(By.directive(MatSlideToggle))
      .map((element) => element.componentInstance as MatSlideToggle)
      .find((component) => component.name === name);

    if (!toggle) {
      throw new Error(`Visibility toggle not found: ${name}`);
    }

    return toggle;
  }

  it.each([
    { ng: true, impersonated: false },
    { ng: true, impersonated: true },
    { ng: false, impersonated: false }
  ])(
    'keeps web controls and omits the mobile section: %p',
    async ({ ng, impersonated }) => {
      const { fixture, putUserSetting, user } = await create(ng, false, {
        impersonated,
        userPermissions: [
          permissions.updateUserSettings,
          permissions.updateViewMode
        ],
        settings: {
          isRestrictedView: true,
          viewMode: 'ZEN',
          spookyfolio: { showPnl: false, showTargets: true }
        }
      });
      const page = fixture.nativeElement as HTMLElement;
      expect(page.textContent).not.toContain('Spookyfolio');
      expect(
        page.querySelector('#spookyfolioPnl-label, #spookyfolioTargets-label')
      ).toBeNull();
      expect(visibilityToggle(fixture, 'showOverviewHoldings').checked).toBe(
        true
      );
      expect(visibilityToggle(fixture, 'showPnlCalendar').checked).toBe(true);
      expect(putUserSetting).not.toHaveBeenCalled();

      const sharedToggles = ['Presenter View', 'Zen Mode'].map((label) => {
        const element = fixture.debugElement
          .queryAll(By.directive(MatSlideToggle))
          .find(({ nativeElement }) =>
            (nativeElement as HTMLElement)
              .closest('.row')
              ?.textContent.includes(label)
          );
        return requiredTestValue(element).componentInstance as MatSlideToggle;
      });

      for (const toggle of sharedToggles) {
        expect(toggle.checked).toBe(true);
        expect(toggle.disabled).toBe(false);
        toggle.change.emit({ source: toggle, checked: false });
      }

      expect(putUserSetting.mock.calls).toEqual([
        [{ isRestrictedView: false }],
        [{ viewMode: 'DEFAULT' }]
      ]);
      expect(user.settings.spookyfolio).toEqual({
        showPnl: false,
        showTargets: true
      });
    }
  );

  it('defaults both visibility toggles to on and writes independent inverse settings', async () => {
    const { fixture, putUserSetting } = await create(true, false, {
      userPermissions: [permissions.updateUserSettings]
    });
    const holdings = visibilityToggle(fixture, 'showOverviewHoldings');
    const calendar = visibilityToggle(fixture, 'showPnlCalendar');
    expect(holdings.checked).toBe(true);
    expect(calendar.checked).toBe(true);
    expect(holdings.disabled).toBe(false);
    expect(calendar.disabled).toBe(false);
    holdings.change.emit({ source: holdings, checked: false });
    calendar.change.emit({ source: calendar, checked: false });
    expect(putUserSetting.mock.calls).toEqual([
      [{ hideOverviewHoldings: true }],
      [{ hidePnlCalendar: true }]
    ]);
  });

  it('keeps unrelated visibility switches enabled during a pending update', async () => {
    const { fixture, putUserSetting } = await create(true, false, {
      userPermissions: [permissions.updateUserSettings]
    });

    const pending = new Subject<object>();
    putUserSetting.mockReturnValueOnce(pending.asObservable());

    const holdings = visibilityToggle(fixture, 'showOverviewHoldings');
    const calendar = visibilityToggle(fixture, 'showPnlCalendar');
    const sentiment = visibilityToggle(fixture, 'showFearAndGreedIndex');

    holdings.change.emit({ source: holdings, checked: false });
    fixture.detectChanges();

    expect(holdings.disabled).toBe(true);
    expect(calendar.disabled).toBe(false);
    expect(sentiment.disabled).toBe(false);
    expect(calendar.checked).toBe(true);
    expect(sentiment.checked).toBe(true);

    pending.next({});
    pending.complete();
    fixture.detectChanges();

    expect(holdings.disabled).toBe(false);
    expect(calendar.disabled).toBe(false);
    expect(sentiment.disabled).toBe(false);
  });

  it('queues independent visibility changes without resetting pending choices', async () => {
    const { fixture, putUserSetting, user } = await create(true, false, {
      userPermissions: [permissions.updateUserSettings]
    });

    const first = new Subject<object>();
    const second = new Subject<object>();

    putUserSetting
      .mockReturnValueOnce(first.asObservable())
      .mockReturnValueOnce(second.asObservable());

    const holdings = visibilityToggle(fixture, 'showOverviewHoldings');
    const calendar = visibilityToggle(fixture, 'showPnlCalendar');
    const sentiment = visibilityToggle(fixture, 'showFearAndGreedIndex');

    holdings.change.emit({ source: holdings, checked: false });
    calendar.change.emit({ source: calendar, checked: false });
    fixture.detectChanges();

    expect(putUserSetting.mock.calls).toEqual([
      [{ hideOverviewHoldings: true }]
    ]);

    expect(holdings.checked).toBe(false);
    expect(calendar.checked).toBe(false);
    expect(sentiment.checked).toBe(true);
    expect(sentiment.disabled).toBe(false);

    Object.assign(user.settings, { hideOverviewHoldings: true });

    first.next({});
    first.complete();
    fixture.detectChanges();

    expect(putUserSetting.mock.calls).toEqual([
      [{ hideOverviewHoldings: true }],
      [{ hidePnlCalendar: true }]
    ]);

    expect(holdings.disabled).toBe(false);
    expect(calendar.disabled).toBe(true);
    expect(calendar.checked).toBe(false);

    Object.assign(user.settings, { hidePnlCalendar: true });

    second.next({});
    second.complete();
    fixture.detectChanges();

    expect(holdings.checked).toBe(false);
    expect(calendar.checked).toBe(false);
    expect(sentiment.checked).toBe(true);

    expect(holdings.disabled).toBe(false);
    expect(calendar.disabled).toBe(false);
    expect(sentiment.disabled).toBe(false);
  });

  it('restores a failed visibility update and continues processing the queue', async () => {
    const { fixture, putUserSetting, user } = await create(true, false, {
      userPermissions: [permissions.updateUserSettings]
    });

    const first = new Subject<object>();
    const second = new Subject<object>();

    putUserSetting
      .mockReturnValueOnce(first.asObservable())
      .mockReturnValueOnce(second.asObservable());

    const holdings = visibilityToggle(fixture, 'showOverviewHoldings');
    const calendar = visibilityToggle(fixture, 'showPnlCalendar');
    const sentiment = visibilityToggle(fixture, 'showFearAndGreedIndex');

    holdings.change.emit({ source: holdings, checked: false });
    calendar.change.emit({ source: calendar, checked: false });
    fixture.detectChanges();

    expect(holdings.checked).toBe(false);
    expect(calendar.checked).toBe(false);
    expect(sentiment.checked).toBe(true);

    first.error(new Error('Settings update failed'));
    fixture.detectChanges();

    expect(TestBed.inject(MatSnackBar).open).toHaveBeenCalledTimes(1);

    expect(putUserSetting.mock.calls).toEqual([
      [{ hideOverviewHoldings: true }],
      [{ hidePnlCalendar: true }]
    ]);

    expect(holdings.checked).toBe(true);
    expect(holdings.disabled).toBe(false);
    expect(calendar.checked).toBe(false);
    expect(calendar.disabled).toBe(true);
    expect(sentiment.checked).toBe(true);
    expect(sentiment.disabled).toBe(false);

    Object.assign(user.settings, { hidePnlCalendar: true });

    second.next({});
    second.complete();
    fixture.detectChanges();

    expect(holdings.checked).toBe(true);
    expect(calendar.checked).toBe(false);
    expect(sentiment.checked).toBe(true);

    expect(holdings.disabled).toBe(false);
    expect(calendar.disabled).toBe(false);
    expect(sentiment.disabled).toBe(false);
  });

  it('shows the NG sentiment toggle by default and persists the inverse preference', async () => {
    const { fixture, putUserSetting } = await create(true, false, {
      userPermissions: [permissions.updateUserSettings]
    });
    const toggle = visibilityToggle(fixture, 'showFearAndGreedIndex');
    expect(toggle.checked).toBe(true);
    expect(toggle.disabled).toBe(false);
    toggle.change.emit({ source: toggle, checked: false });
    expect(putUserSetting).toHaveBeenCalledWith({
      hideFearAndGreedIndex: true
    });
  });

  it('retains the hidden sentiment preference in Zen and allows it to be restored', async () => {
    const { fixture, putUserSetting } = await create(true, false, {
      userPermissions: [permissions.updateUserSettings],
      settings: { hideFearAndGreedIndex: true, viewMode: 'ZEN' }
    });
    const toggle = visibilityToggle(fixture, 'showFearAndGreedIndex');
    expect(toggle.checked).toBe(false);
    toggle.change.emit({ source: toggle, checked: true });
    expect(putUserSetting).toHaveBeenCalledWith({
      hideFearAndGreedIndex: false
    });
  });

  it('omits the NG sentiment toggle in standard mode', async () => {
    const { fixture } = await create(false);
    expect(
      fixture.debugElement.query(
        By.css('mat-slide-toggle[name="showFearAndGreedIndex"]')
      )
    ).toBeNull();
  });

  it('retains the saved preferences in Zen mode and restores visibility independently', async () => {
    const { fixture, putUserSetting } = await create(true, false, {
      userPermissions: [permissions.updateUserSettings],
      settings: { hideOverviewHoldings: true, viewMode: 'ZEN' }
    });
    const holdings = visibilityToggle(fixture, 'showOverviewHoldings');
    const calendar = visibilityToggle(fixture, 'showPnlCalendar');
    expect(holdings.checked).toBe(false);
    expect(calendar.checked).toBe(true);
    expect(putUserSetting).not.toHaveBeenCalled();
    holdings.change.emit({ source: holdings, checked: true });
    expect(putUserSetting.mock.calls).toEqual([
      [{ hideOverviewHoldings: false }]
    ]);
  });

  it('disables both visibility toggles without settings permission', async () => {
    const { fixture, putUserSetting } = await create(true);
    const holdings = visibilityToggle(fixture, 'showOverviewHoldings');
    const calendar = visibilityToggle(fixture, 'showPnlCalendar');
    expect(holdings.disabled).toBe(true);
    expect(calendar.disabled).toBe(true);
    holdings.change.emit({ source: holdings, checked: false });
    expect(putUserSetting).not.toHaveBeenCalled();
  });

  it('shows annualized MWR and cumulative TWR only in NG without changing portfolio performance', async () => {
    const {
      fixture,
      select: selection,
      user,
      putUserSetting
    } = await create(true);
    const select = requiredTestValue(selection);
    expect(select.options.map(({ value }) => value)).toEqual([
      'TRADITIONAL',
      'ACTIVITY_MATCHED_ROI',
      'ACTIVITY_MATCHED_ROAI',
      'ACTIVITY_MATCHED_MWR',
      'ACTIVITY_MATCHED_TWR'
    ]);
    expect(
      requiredTestValue(
        select.options.find(({ value }) => value === 'ACTIVITY_MATCHED_MWR')
      ).viewValue
    ).toContain('annualized');
    expect(
      requiredTestValue(
        select.options.find(({ value }) => value === 'ACTIVITY_MATCHED_TWR')
      ).viewValue
    ).toContain('cumulative');
    select.selectionChange.emit({
      source: select,
      value: 'ACTIVITY_MATCHED_TWR'
    });
    fixture.detectChanges();
    expect(putUserSetting).toHaveBeenCalledWith({
      benchmarkComparisonMode: 'ACTIVITY_MATCHED_TWR'
    });
    expect(user.settings.performanceCalculationType).toBe(
      PerformanceCalculationType.ROAI
    );
  });

  const replacementPermissions = [
    permissions.createAccount,
    permissions.createActivity,
    permissions.deleteAccount,
    permissions.deleteActivity
  ];

  function actionButton(
    fixture: Awaited<ReturnType<typeof create>>['fixture'],
    label: string
  ): HTMLButtonElement | undefined {
    return Array.from(
      fixture.nativeElement.querySelectorAll(
        'button'
      ) as NodeListOf<HTMLButtonElement>
    ).find((button) => button.textContent?.trim() === label);
  }

  it('opens the original import dialog in IMPORT mode', async () => {
    const { fixture, dialogOpen } = await create(true);

    const button = actionButton(fixture, 'Import Data');

    expect(button).toBeDefined();
    button!.click();

    expect(dialogOpen).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        disableClose: true,
        data: { mode: 'IMPORT' }
      })
    );
  });

  it('shows and opens Replace Data for an authorized user', async () => {
    const { fixture, dialogOpen } = await create(true, true, {
      userPermissions: replacementPermissions
    });

    expect(actionButton(fixture, 'Export Data')).toBeDefined();
    expect(actionButton(fixture, 'Import Data')).toBeDefined();

    const button = actionButton(fixture, 'Replace Data');

    expect(button).toBeDefined();
    button!.click();

    expect(dialogOpen).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        disableClose: true,
        data: { mode: 'REPLACE' }
      })
    );
  });

  it('hides replacement when a required permission is missing', async () => {
    for (const missingPermission of replacementPermissions) {
      const { fixture, dialogOpen } = await create(true, true, {
        userPermissions: replacementPermissions.filter(
          (permission) => permission !== missingPermission
        )
      });

      expect(actionButton(fixture, 'Export Data')).toBeDefined();
      expect(actionButton(fixture, 'Import Data')).toBeDefined();
      expect(actionButton(fixture, 'Replace Data')).toBeUndefined();

      fixture.componentInstance['onReplaceData']();

      expect(dialogOpen).not.toHaveBeenCalled();

      TestBed.resetTestingModule();
    }
  });

  it('hides import and replacement during impersonation', async () => {
    const { fixture, dialogOpen } = await create(true, true, {
      userPermissions: replacementPermissions,
      impersonated: true
    });

    expect(actionButton(fixture, 'Export Data')).toBeDefined();
    expect(actionButton(fixture, 'Import Data')).toBeUndefined();
    expect(actionButton(fixture, 'Replace Data')).toBeUndefined();

    fixture.componentInstance['onReplaceData']();

    expect(dialogOpen).not.toHaveBeenCalled();
  });

  it('hides import and replacement in restricted view', async () => {
    const { fixture, dialogOpen } = await create(true, true, {
      userPermissions: replacementPermissions,
      restricted: true
    });

    expect(actionButton(fixture, 'Export Data')).toBeDefined();
    expect(actionButton(fixture, 'Import Data')).toBeUndefined();
    expect(actionButton(fixture, 'Replace Data')).toBeUndefined();

    fixture.componentInstance['onReplaceData']();

    expect(dialogOpen).not.toHaveBeenCalled();
  });
  it('offers the source split menu only in NG and opens the Directa dialog', async () => {
    const { fixture, dialogOpen } = await create(true);
    const trigger = fixture.nativeElement.querySelector(
      '[aria-label="Import source"]'
    ) as HTMLButtonElement;
    expect(trigger).not.toBeNull();
    trigger.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const buttons = Array.from(
      document.querySelectorAll('button[mat-menu-item]')
    ) as HTMLButtonElement[];
    expect(buttons.map((button) => button.textContent.trim())).toEqual([
      'Import from Ghostfolio',
      'Import from Directa',
      'Import from Interactive Brokers'
    ]);
    buttons[1].click();
    expect(dialogOpen).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        data: { format: 'DIRECTA' },
        width: '64rem',
        disableClose: true
      })
    );
  });
  it('retains the single original import action outside NG', async () => {
    const { fixture } = await create(false);
    expect(
      fixture.nativeElement.querySelector('[aria-label="Import source"]')
    ).toBeNull();
    expect(actionButton(fixture, 'Import Data')).toBeDefined();
  });
});
