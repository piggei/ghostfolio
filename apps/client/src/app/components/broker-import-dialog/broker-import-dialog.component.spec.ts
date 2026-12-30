import { UserService } from '@ghostfolio/client/services/user/user.service';
import { requiredTestValue } from '@ghostfolio/client/testing/required-test-value';
import { BrokerImportPreview } from '@ghostfolio/common/interfaces/broker-import.interface';
import { DataService } from '@ghostfolio/ui/services';

import { provideHttpClient } from '@angular/common/http';
import {
  provideHttpClientTesting,
  HttpTestingController
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
  it('requires separate consent for a previewed negative balance before writing', async () => {
    component.plan.set({ ...plan(), minimumBalance: '-2.37' });
    component.confirmed = true;
    await component.commit();
    http.expectNone('/api/v1/import/broker');
  });
  it('invalidates the digest and confirmation whenever choices change', () => {
    component.plan.set(plan());
    component.confirmed = true;
    component.invalidate();
    expect(requiredTestValue(component.plan()).digest).toBe('');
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
  it('filters source diagnostics and exposes only verified market alternatives', () => {
    const preview = plan();
    preview.rows = [
      {
        line: 1,
        status: 'ERROR',
        kind: 'BUY',
        diagnosticCode: 'INSTRUMENT_CHOICE'
      },
      { line: 2, status: 'NEW', kind: 'DEPOSIT' }
    ] as never;
    preview.instruments = [
      {
        isin: 'XX0000000002',
        name: 'Synthetic shares',
        status: 'CONFIRMATION_REQUIRED',
        reason: 'MULTIPLE_LISTINGS',
        affectedOperations: 1,
        candidates: [
          {
            key: 'YAHOO:SYN.MI',
            isin: 'XX0000000002',
            symbol: 'SYN.MI',
            dataSource: 'YAHOO',
            name: 'Synthetic shares',
            exchange: 'Borsa Italiana',
            currency: 'EUR',
            sources: ['Synthetic source']
          }
        ]
      }
    ];
    component.plan.set(preview);
    component.statusFilter = 'ERROR';
    expect(component.filteredRows().map((row) => row.line)).toEqual([1]);
    component.typeFilter = 'DEPOSIT';
    expect(component.filteredRows()).toEqual([]);
    component.statusFilter = 'ALL';
    expect(component.filteredRows().map((row) => row.line)).toEqual([2]);
    expect(component.rowMessage(preview.rows[0])).toBe(
      component.text.INSTRUMENT_CHOICE
    );
    expect(component.resolutionStatus('CONFIRMATION_REQUIRED')).toBe(
      component.text.choose
    );
  });
  it('groups automatic costs separately and invalidates confirmation and overdraft consent after exclusions', () => {
    const preview = plan();
    preview.costAssociations = [
      {
        sourceId: 'T',
        line: 3,
        kind: 'TAX',
        status: 'AUTOMATIC',
        targetId: 'P1',
        candidates: []
      },
      {
        sourceId: 'F',
        line: 4,
        kind: 'FEE',
        status: 'UNRESOLVED',
        candidates: []
      }
    ];
    component.plan.set(preview);
    expect(component.matchedCosts().map((item) => item.sourceId)).toEqual([
      'T'
    ]);
    expect(component.pendingCosts().map((item) => item.sourceId)).toEqual([
      'F'
    ]);
    component.confirmed = true;
    component.confirmNegativeBalance = true;
    component.csv = '';
    component.includeOperation('P1', false);
    expect(component.excluded).toEqual(['P1']);
    expect(requiredTestValue(component.plan()).digest).toBe('');
    expect(component.confirmed).toBe(false);
    expect(component.confirmNegativeBalance).toBe(false);
  });
  it('does not display English API exception messages', async () => {
    const pending = component.loadPreview();
    http
      .expectOne('/api/v1/import/broker/preview')
      .flush(
        { message: 'PRIVATE RAW ENGLISH ERROR' },
        { status: 400, statusText: 'Bad Request' }
      );
    await pending;
    expect(component.error()).toBe(component.text.loadError);
    expect(component.error()).not.toContain('PRIVATE');
  });
  it('has every new message translated in every supported locale', () => {
    const sources = readFileSync(
      join(__dirname, 'broker-import.messages.ts'),
      'utf8'
    );
    const ids = [...sources.matchAll(/@@(broker2_\w+):/g)].map(
      (match) => match[1]
    );
    expect(ids).toHaveLength(76);
    const english = readFileSync(
      join(__dirname, '../../../locales/messages.xlf'),
      'utf8'
    );
    for (const id of ids) {
      expect(english).toContain(`id="${id}"`);
    }
    const workspace = resolve(__dirname, '../../../../../..');
    const project = JSON.parse(
      readFileSync(join(workspace, 'apps/client/project.json'), 'utf8')
    ) as { i18n: { locales: Record<string, { translation: string }> } };
    const catalogPaths = Object.values(project.i18n.locales).map(
      ({ translation }) => resolve(workspace, translation)
    );
    for (const file of catalogPaths) {
      const xlf = readFileSync(file, 'utf8');
      for (const id of ids) {
        const unit = new RegExp(
          `<trans-unit id="${id}"[\\s\\S]*?</trans-unit>`
        ).exec(xlf)?.[0];
        expect(unit).toBeDefined();
        expect(unit).toMatch(/<target state="translated">[^<]+<\/target>/);
      }
    }
  });
  it('opens the IBKR branch without Directa confirmation controls and refuses programmatic commits', async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [GfBrokerImportDialogComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNoopAnimations(),
        {
          provide: MAT_DIALOG_DATA,
          useValue: { format: 'IBKR_ACTIVITY_FLEX' }
        },
        { provide: MatDialogRef, useValue: { close } },
        { provide: UserService, useValue: { get } },
        {
          provide: DataService,
          useValue: {
            fetchAccounts: () => {
              throw Error('No account query allowed');
            }
          }
        }
      ]
    }).compileComponents();
    const fixture = TestBed.createComponent(GfBrokerImportDialogComponent);
    fixture.detectChanges();
    const instance = fixture.componentInstance;
    instance.plan.set(plan());
    instance.confirmed = true;
    await instance.commit();
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('gf-ibkr-flex-preview')
    ).not.toBeNull();
    expect(fixture.nativeElement.querySelector('mat-checkbox')).toBeNull();
    TestBed.inject(HttpTestingController).expectNone('/api/v1/import/broker');
  });
});

describe('Questrade shell remains preview-only', () => {
  it('refuses programmatic commit even with a fabricated ready Directa plan', async () => {
    await TestBed.configureTestingModule({
      imports: [GfBrokerImportDialogComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: MAT_DIALOG_DATA,
          useValue: { format: 'QUESTRADE_ACCOUNT_ACTIVITY' }
        },
        { provide: MatDialogRef, useValue: { close: jest.fn() } },
        { provide: DataService, useValue: {} },
        { provide: UserService, useValue: {} }
      ]
    }).compileComponents();
    const fixture = TestBed.createComponent(GfBrokerImportDialogComponent);
    expect(fixture.componentInstance.questrade).toBe(true);
    await fixture.componentInstance.commit();
    TestBed.inject(HttpTestingController).expectNone('/api/v1/import/broker');
  });
});
