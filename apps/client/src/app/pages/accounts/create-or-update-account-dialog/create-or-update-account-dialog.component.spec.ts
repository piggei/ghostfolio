import { ImpersonationStorageService } from '@ghostfolio/client/services/impersonation-storage.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { requiredTestValue } from '@ghostfolio/client/testing/required-test-value';
import { scopes } from '@ghostfolio/common/scopes';
import { GfCurrencySelectorComponent } from '@ghostfolio/ui/currency-selector';
import { DataService } from '@ghostfolio/ui/services';
import { GfTagsSelectorComponent } from '@ghostfolio/ui/tags-selector';

import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideRouter } from '@angular/router';
import { IonIcon } from '@ionic/angular/standalone';
import { of } from 'rxjs';

import { GfCreateOrUpdateAccountDialogComponent } from './create-or-update-account-dialog.component';

jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));
jest.mock('ionicons/icons', () => ({
  arrowForwardOutline: '',
  addCircleOutline: '',
  closeOutline: ''
}));

async function create(
  options: {
    managed?: boolean;
    impersonated?: boolean;
    restricted?: boolean;
    readValues?: boolean;
  } = {}
) {
  const close = jest.fn();
  await TestBed.configureTestingModule({
    imports: [GfCreateOrUpdateAccountDialogComponent],
    providers: [
      provideNoopAnimations(),
      provideRouter([]),
      {
        provide: MAT_DIALOG_DATA,
        useValue: {
          account: {
            id: options.managed ? 'account-id' : null,
            name: options.managed ? 'Existing' : null,
            currency: 'USD',
            comment: null,
            platformId: null,
            tags: [],
            balance: 0,
            ...(options.managed
              ? {
                  cashManagement: {
                    defaultUpdateCash: true,
                    includeCashInPortfolio: false,
                    revision: 7,
                    openingDate: '2026-01-01'
                  }
                }
              : {})
          },
          user: {
            id: 'owner',
            permissions: [],
            tags: [],
            scopes:
              options.readValues === false ? [] : [scopes.portfolioReadValues],
            settings: { isRestrictedView: !!options.restricted }
          }
        }
      },
      { provide: MatDialogRef, useValue: { close } },
      {
        provide: DataService,
        useValue: {
          fetchInfo: () => ({ currencies: ['USD'] }),
          fetchPlatforms: () => of({ platforms: [] })
        }
      },
      {
        provide: ImpersonationStorageService,
        useValue: {
          getId: () => (options.impersonated ? 'other-user' : undefined)
        }
      },
      { provide: UserService, useValue: { get: () => of({}) } }
    ]
  })
    .overrideComponent(GfCurrencySelectorComponent, {
      remove: { imports: [IonIcon] }
    })
    .overrideComponent(GfTagsSelectorComponent, {
      remove: { imports: [IonIcon] }
    })
    .compileComponents();
  const fixture = TestBed.createComponent(
    GfCreateOrUpdateAccountDialogComponent
  );
  fixture.detectChanges();
  const form = fixture.componentInstance['accountForm'];
  const change = (field: string, value: unknown) => {
    requiredTestValue(form.get(field)).setValue(value);
    requiredTestValue(form.get(field)).markAsDirty();
    fixture.detectChanges();
  };
  return {
    fixture,
    form,
    close,
    change,
    save: () => fixture.componentInstance['onSubmit']()
  };
}
describe('Account dialog cash preferences', () => {
  it('shows the existing cash labels and defaults without activating anything on open or cancel', async () => {
    const { fixture, form, close } = await create();
    expect(requiredTestValue(form.get('defaultUpdateCash')).value).toBe(false);
    expect(requiredTestValue(form.get('includeCashInPortfolio')).value).toBe(
      true
    );
    expect(fixture.nativeElement.textContent).toContain(
      'Update Cash Balance by default for new activities'
    );
    expect(fixture.nativeElement.textContent).toContain(
      "Consider this account's cash in analyses and allocations"
    );
    expect(fixture.nativeElement.querySelectorAll('mat-checkbox')).toHaveLength(
      2
    );
    expect(close).not.toHaveBeenCalled();
    fixture.componentInstance['onCancel']();
    expect(close).toHaveBeenCalledWith();
  });
  it('submits the initial preference chosen through a checkbox with the new account', async () => {
    const { fixture, change, close, save } = await create();
    change('name', 'New account');
    fixture.nativeElement.querySelector('input[type="checkbox"]').click();
    fixture.detectChanges();
    await save();
    expect(close).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'New account',
        currency: 'USD',
        cashPreferences: { expectedRevision: 0, defaultUpdateCash: true }
      })
    );
    expect(close.mock.calls[0][0].id).toBeUndefined();
  });
  it('preserves the default account creation payload when neither option changes', async () => {
    const { change, close, save } = await create();
    change('name', 'New account');
    await save();
    expect(close.mock.calls[0][0].cashPreferences).toBeUndefined();
  });
  it('does not activate cash management when a checkbox is toggled back to its original value', async () => {
    const { change, close, save } = await create();
    change('name', 'New account');
    change('defaultUpdateCash', true);
    change('defaultUpdateCash', false);
    await save();
    expect(close.mock.calls[0][0].cashPreferences).toBeUndefined();
  });
  it('loads stored values and the currency lock, then sends an explicit false without changing the other flag', async () => {
    const { form, change, close, save } = await create({ managed: true });
    expect(requiredTestValue(form.get('currency')).disabled).toBe(true);
    expect(requiredTestValue(form.get('defaultUpdateCash')).value).toBe(true);
    expect(requiredTestValue(form.get('includeCashInPortfolio')).value).toBe(
      false
    );
    change('defaultUpdateCash', false);
    await save();
    expect(close).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'account-id',
        currency: 'USD',
        cashPreferences: { expectedRevision: 7, defaultUpdateCash: false }
      })
    );
  });
  it('does not overwrite cash settings when only the account name changes', async () => {
    const { change, close, save } = await create({ managed: true });
    change('name', 'Renamed');
    await save();
    expect(close.mock.calls[0][0].name).toBe('Renamed');
    expect(close.mock.calls[0][0].cashPreferences).toBeUndefined();
  });
  it('can exclude the cash of a new account without changing activity defaults', async () => {
    const { change, close, save } = await create();
    change('name', 'New account');
    change('includeCashInPortfolio', false);
    await save();
    expect(close.mock.calls[0][0].cashPreferences).toEqual({
      expectedRevision: 0,
      includeCashInPortfolio: false
    });
  });
  it.each([
    { impersonated: true },
    { restricted: true },
    { readValues: false }
  ])(
    'does not expose or submit cash changes in a restricted context (%p)',
    async (options) => {
      const { fixture, change, close, save } = await create(options);
      expect(
        fixture.nativeElement.querySelectorAll('mat-checkbox')
      ).toHaveLength(0);
      change('name', 'New account');
      change('defaultUpdateCash', true);
      await save();
      expect(close.mock.calls[0][0].cashPreferences).toBeUndefined();
    }
  );
});
