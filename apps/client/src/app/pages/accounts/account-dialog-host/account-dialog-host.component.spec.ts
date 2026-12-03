import { ImpersonationStorageService } from '@ghostfolio/client/services/impersonation-storage.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { permissions } from '@ghostfolio/common/permissions';
import { scopes } from '@ghostfolio/common/scopes';
import { NotificationService } from '@ghostfolio/ui/notifications';
import { DataService } from '@ghostfolio/ui/services';

import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';
import { DeviceDetectorService } from 'ngx-device-detector';
import { NEVER, of } from 'rxjs';

import { GfAccountDialogHostComponent } from './account-dialog-host.component';

jest.mock('@ionic/angular/standalone', () => ({ IonIcon: class {} }));
jest.mock('ionicons', () => ({ addIcons: jest.fn() }));
jest.mock('ionicons/icons', () => ({}));
jest.mock(
  '@ghostfolio/client/components/account-detail-dialog/account-detail-dialog.component',
  () => ({ GfAccountDetailDialogComponent: class {} })
);
jest.mock(
  '../create-or-update-account-dialog/create-or-update-account-dialog.component',
  () => ({ GfCreateOrUpdateAccountDialogComponent: class {} })
);
jest.mock('../transfer-balance/transfer-balance-dialog.component', () => ({
  GfTransferBalanceDialogComponent: class {}
}));

describe('Account dialog host cash metadata', () => {
  it('passes current cash values and revision from the account API to the edit dialog', async () => {
    const cashManagement = {
      defaultUpdateCash: true,
      includeCashInPortfolio: false,
      revision: 9,
      openingDate: '2026-01-01'
    };
    const open = jest
      .fn()
      .mockReturnValue({ afterClosed: () => NEVER, close: jest.fn() });
    await TestBed.configureTestingModule({
      imports: [GfAccountDialogHostComponent],
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { data: { mode: 'update' } },
            paramMap: of(convertToParamMap({ accountId: 'account' }))
          }
        },
        { provide: Router, useValue: { navigate: jest.fn() } },
        { provide: MatDialog, useValue: { open } },
        {
          provide: DeviceDetectorService,
          useValue: { deviceInfo: () => ({ deviceType: 'desktop' }) }
        },
        {
          provide: ImpersonationStorageService,
          useValue: { getId: () => undefined }
        },
        { provide: NotificationService, useValue: {} },
        {
          provide: UserService,
          useValue: {
            get: () =>
              of({
                permissions: [permissions.updateAccount],
                scopes: [scopes.accountUpdate, scopes.portfolioReadValues],
                settings: {}
              })
          }
        },
        {
          provide: DataService,
          useValue: {
            fetchAccount: () =>
              of({
                id: 'account',
                name: 'Synthetic',
                currency: 'USD',
                balance: 0,
                cashManagement
              })
          }
        }
      ]
    }).compileComponents();
    const fixture = TestBed.createComponent(GfAccountDialogHostComponent);
    fixture.detectChanges();
    expect(open).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        data: expect.objectContaining({
          account: expect.objectContaining({ cashManagement })
        })
      })
    );
    fixture.destroy();
  });
});
