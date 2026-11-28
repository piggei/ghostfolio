import { UserService } from '@ghostfolio/client/services/user/user.service';
import { BrokerImportPreview } from '@ghostfolio/common/interfaces/broker-import.interface';
import { DataService } from '@ghostfolio/ui/services';

import { provideHttpClient } from '@angular/common/http';
import {
  provideHttpClientTesting,
  HttpTestingController
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TextDecoder } from 'node:util';
import { of, throwError } from 'rxjs';

import { GfBrokerImportDialogComponent } from './broker-import-dialog.component';

jest.mock('@ghostfolio/client/services/user/user.service', () => ({
  UserService: class UserService {}
}));
jest.mock('@ghostfolio/ui/services', () => ({
  DataService: class DataService {}
}));
Object.defineProperty(globalThis, 'TextDecoder', {
  value: TextDecoder,
  configurable: true
});

describe('Directa preview dialog', () => {
  let component: GfBrokerImportDialogComponent, http: HttpTestingController;
  const close = jest.fn(),
    get = jest.fn(() => of({}));
  const plan = (): BrokerImportPreview => ({
    format: 'DIRECTA',
    digest: 'a'.repeat(64),
    rowsRead: 1,
    counts: { DEPOSIT: 1 },
    duplicates: 0,
    rows: [],
    instruments: [],
    reconciliation: [],
    errors: [],
    warnings: [],
    operations: [
      {
        id: 'P1',
        lines: [1],
        date: '2026-01-01',
        valueDates: ['2026-01-01'],
        kind: 'DEPOSIT',
        isin: '',
        quantity: '0',
        gross: '10',
        fee: '0',
        tax: '0',
        net: '10'
      }
    ]
  });
  beforeEach(async () => {
    close.mockClear();
    get.mockReturnValue(of({}));
    await TestBed.configureTestingModule({
      imports: [GfBrokerImportDialogComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNoopAnimations(),
        { provide: MatDialogRef, useValue: { close } },
        { provide: UserService, useValue: { get } },
        {
          provide: DataService,
          useValue: {
            fetchAccounts: () =>
              of({
                accounts: [
                  { id: 'account', name: 'Synthetic', currency: 'EUR' }
                ]
              })
          }
        }
      ]
    }).compileComponents();
    component = TestBed.createComponent(
      GfBrokerImportDialogComponent
    ).componentInstance;
    http = TestBed.inject(HttpTestingController);
    component.accountId = 'account';
    component.csv = 'synthetic CSV';
  });
  afterEach(() => http.verify());
  it('requires an explicit valid preview and confirmation before any write', async () => {
    await component.commit();
    http.expectNone('/api/v1/import/broker');
    const pending = component.loadPreview();
    const request = http.expectOne('/api/v1/import/broker/preview');
    expect(request.request.body.useOperationDate).toBe(false);
    request.flush(plan());
    await pending;
    await component.commit();
    http.expectNone('/api/v1/import/broker');
  });
  it('invalidates the digest and confirmation whenever choices change', () => {
    component.plan.set(plan());
    component.confirmed = true;
    component.invalidate();
    expect(component.plan().digest).toBe('');
    expect(component.confirmed).toBe(false);
  });
  it('does not turn a committed import into a retry when refreshing the profile fails', async () => {
    component.plan.set(plan());
    component.confirmed = true;
    get.mockReturnValue(throwError(() => new Error('refresh')));
    const pending = component.commit();
    http.expectOne('/api/v1/import/broker').flush({ restored: true });
    await pending;
    expect(close).toHaveBeenCalledWith(true);
    expect(component.error()).toBe('');
  });
  it('rejects non-UTF8 files and clears previous choices', async () => {
    component.plan.set(plan());
    component.symbols = { old: 'old' };
    const file = {
      name: 'synthetic.csv',
      size: 2,
      arrayBuffer: async () => new Uint8Array([255, 255]).buffer
    };
    await component.readFile({ target: { files: [file] } } as unknown as Event);
    expect(component.csv).toBe('');
    expect(component.plan()).toBeNull();
    expect(component.symbols).toEqual({});
    expect(component.error()).not.toBe('');
  });
});
