import { requiredTestValue } from '@ghostfolio/client/testing/required-test-value';
import { BrokerReportPreview } from '@ghostfolio/common/interfaces/broker-report.interface';

import { provideHttpClient } from '@angular/common/http';
import {
  provideHttpClientTesting,
  HttpTestingController
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { TextDecoder } from 'node:util';

import { GfIbkrFlexPreviewComponent } from './ibkr-flex-preview.component';

Object.defineProperty(globalThis, 'TextDecoder', {
  value: TextDecoder,
  configurable: true
});

const report = (): BrokerReportPreview => ({
  broker: 'IBKR',
  format: 'IBKR_ACTIVITY_FLEX',
  profile: 'NG_IBKR_ACTIVITY_FLEX_V1',
  mode: 'PREVIEW_ONLY',
  compatibility: 'PARTIAL',
  accountingCoverage: 'UNVERIFIED',
  sourceAccounts: ['SYNTHETIC-ACCOUNT'],
  accountCurrencies: ['USD'],
  sections: [{ code: 'TRNT', fields: ['Symbol'], rows: 0 }],
  missingSections: ['STFU'],
  operations: [],
  diagnostics: [
    {
      code: 'MISSING_SECTIONS',
      severity: 'WARNING',
      section: null,
      fields: ['STFU'],
      lines: []
    }
  ],
  counts: { parsed: 0, supported: 0, unsupported: 0, invalid: 0 }
});
describe('IBKR preview-only interface', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [GfIbkrFlexPreviewComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNoopAnimations(),
        { provide: MatDialogRef, useValue: { close: jest.fn() } }
      ]
    }).compileComponents();
  });
  afterEach(() => TestBed.inject(HttpTestingController).verify());
  it('loads the read-only API without accounts, date consent or a persistence action', async () => {
    const fixture = TestBed.createComponent(GfIbkrFlexPreviewComponent);
    const component = fixture.componentInstance;
    component.csv = 'synthetic flex';
    const pending = component.preview();
    const http = TestBed.inject(HttpTestingController);
    const request = http.expectOne('/api/v1/import/broker/preview');
    expect(request.request.body).toEqual({
      format: 'IBKR_ACTIVITY_FLEX',
      csv: 'synthetic flex',
      accountId: '',
      useOperationDate: false
    });
    request.flush({ report: report() });
    await pending;
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    expect(page.textContent).toContain('Experimental preview only');
    expect(page.textContent).toContain('SYNTHETIC-ACCOUNT');
    expect(page.textContent).toContain('Partial');
    expect(page.textContent).toContain('STFU');
    expect(page.querySelectorAll('mat-checkbox')).toHaveLength(0);
    expect(
      Array.from(page.querySelectorAll('button')).map((button) =>
        button.textContent.trim()
      )
    ).toEqual(['Refresh preview', 'Cancel']);
    http.expectNone('/api/v1/import/broker');
    http.expectNone((request) => request.url.includes('account'));
  });
  it('shows capability limits and evidence roles without any import action', () => {
    const fixture = TestBed.createComponent(GfIbkrFlexPreviewComponent);
    fixture.componentInstance.report.set({
      ...report(),
      capabilities: [
        {
          name: 'TRADES',
          status: 'AVAILABLE',
          sections: ['TRNT'],
          missingFields: [],
          lines: [4]
        },
        {
          name: 'CASH_RECONCILIATION',
          status: 'UNAVAILABLE',
          sections: [],
          missingFields: [],
          lines: []
        }
      ],
      evidence: [
        {
          section: 'STFU',
          line: 10,
          role: 'RECONCILIATION_EVIDENCE',
          sourceAccount: 'SYNTHETIC',
          transactionId: 'ID',
          tradeId: null,
          currency: 'EUR',
          amount: '5',
          balance: '10',
          date: '2026-01-05',
          settlementDate: null,
          activityCode: 'DEP',
          relatedOperationLine: null,
          sourceValues: { Description: '<script>unsafe</script>' }
        }
      ]
    });
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    expect(page.textContent).toContain('Trades: Available');
    expect(page.textContent).toContain('Cash reconciliation: Unavailable');
    expect(page.textContent).toContain('Reconciliation evidence');
    expect(page.querySelector('script')).toBeNull();
    expect(page.querySelectorAll('button')).toHaveLength(2);
  });
  it('paginates cash evidence without hiding access to later source rows', () => {
    const fixture = TestBed.createComponent(GfIbkrFlexPreviewComponent);
    fixture.componentInstance.report.set({
      ...report(),
      evidence: Array.from({ length: 101 }, (_, index) => ({
        section: 'STFU',
        line: index + 10,
        role: 'RECONCILIATION_EVIDENCE',
        sourceAccount: 'SYNTHETIC',
        transactionId: 'ID-' + index,
        tradeId: null,
        currency: 'USD',
        amount: '1',
        balance: null,
        date: '2026-01-05',
        settlementDate: null,
        activityCode: 'DEP',
        relatedOperationLine: null,
        sourceValues: { Description: 'Evidence-' + index }
      }))
    });
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    expect(page.querySelectorAll('details')).toHaveLength(100);
    expect(page.textContent).not.toContain('Evidence-100');
    requiredTestValue(
      Array.from(page.querySelectorAll('button')).find(
        (button) => button.textContent.trim() === 'Next'
      )
    ).click();
    fixture.detectChanges();
    expect(page.querySelectorAll('details')).toHaveLength(1);
    expect(page.textContent).toContain('Evidence-100');
  });
  it('keeps incompatible reports and grouped blocking diagnostics inspectable', () => {
    const fixture = TestBed.createComponent(GfIbkrFlexPreviewComponent);
    fixture.componentInstance.report.set({
      ...report(),
      compatibility: 'INCOMPATIBLE',
      diagnostics: [
        {
          code: 'STRUCTURE',
          severity: 'ERROR',
          section: 'TRNT',
          fields: [],
          lines: [3, 5]
        }
      ]
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Incompatible');
    expect(fixture.nativeElement.textContent).toContain('Check CSV quoting');
    expect(fixture.nativeElement.querySelectorAll('li')).toHaveLength(1);
  });
  it('shows unknown and derived amounts explicitly and escapes source text', () => {
    const fixture = TestBed.createComponent(GfIbkrFlexPreviewComponent);
    const component = fixture.componentInstance;
    expect(component.amount({ value: null, origin: 'UNKNOWN' })).toBe(
      'Unknown (Unknown)'
    );
    expect(component.amount({ value: '-10', origin: 'DERIVED' })).toBe(
      '-10 (Derived)'
    );
    component.report.set({
      ...report(),
      sourceAccounts: ['<img src=x onerror=alert(1)>']
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('img')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('<img src=x');
  });
  it('retains a localized network error without sending a write request', async () => {
    const fixture = TestBed.createComponent(GfIbkrFlexPreviewComponent);
    fixture.componentInstance.csv = 'synthetic';
    const pending = fixture.componentInstance.preview();
    const http = TestBed.inject(HttpTestingController);
    http
      .expectOne('/api/v1/import/broker/preview')
      .flush({}, { status: 503, statusText: 'Unavailable' });
    await pending;
    expect(fixture.componentInstance.error()).toBeTruthy();
    http.expectNone('/api/v1/import/broker');
  });
  it('decodes a UTF-8 upload and sends only a preview request', async () => {
    const fixture = TestBed.createComponent(GfIbkrFlexPreviewComponent);
    const component = fixture.componentInstance;
    const bytes = new Uint8Array([72, 69, 65, 68, 69, 82]);
    const event = {
      target: {
        files: [
          {
            name: 'synthetic.csv',
            size: bytes.length,
            arrayBuffer: async () => bytes.buffer
          }
        ]
      }
    } as unknown as Event;
    const pending = component.readFile(event);
    await Promise.resolve();
    const http = TestBed.inject(HttpTestingController);
    const request = http.expectOne('/api/v1/import/broker/preview');
    expect(request.request.body.csv).toBe('HEADER');
    request.flush({ report: report() });
    await pending;
    expect(component.busy()).toBe(false);
    http.expectNone('/api/v1/import/broker');
  });
  it('rejects malformed UTF-8 and oversize files without making requests', async () => {
    const fixture = TestBed.createComponent(GfIbkrFlexPreviewComponent);
    const component = fixture.componentInstance;
    for (const file of [
      {
        name: 'invalid.csv',
        size: 2,
        arrayBuffer: async () => new Uint8Array([255, 255]).buffer
      },
      {
        name: 'large.csv',
        size: 2000001,
        arrayBuffer: async () => {
          throw Error('Must not read');
        }
      }
    ]) {
      await component.readFile({
        target: { files: [file] }
      } as unknown as Event);
      expect(component.error()).toContain('UTF-8');
      expect(component.busy()).toBe(false);
    }
    TestBed.inject(HttpTestingController).expectNone(
      '/api/v1/import/broker/preview'
    );
  });
  it('does not start discovery when closed before file decoding completes', async () => {
    const fixture = TestBed.createComponent(GfIbkrFlexPreviewComponent);
    const pendingDecode: { finish?: (value: ArrayBuffer) => void } = {};
    const buffer = new Promise<ArrayBuffer>((resolve) => {
      pendingDecode.finish = resolve;
    });
    const pending = fixture.componentInstance.readFile({
      target: {
        files: [{ name: 'synthetic.csv', size: 1, arrayBuffer: () => buffer }]
      }
    } as unknown as Event);
    fixture.componentInstance.close();
    requiredTestValue(pendingDecode.finish)(new Uint8Array([65]).buffer);
    await pending;
    TestBed.inject(HttpTestingController).expectNone(
      '/api/v1/import/broker/preview'
    );
  });
});
