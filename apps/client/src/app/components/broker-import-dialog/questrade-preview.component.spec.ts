import type { QuestradePreviewResponse } from '@ghostfolio/common/interfaces/questrade-preview.interface';

import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { provideNoopAnimations } from '@angular/platform-browser/animations';

import {
  formatQuestradeDecimal,
  GfQuestradePreviewComponent
} from './questrade-preview.component';

const GROUP = 'a'.repeat(64),
  INSTRUMENT = 'b'.repeat(64),
  LISTING = 'c'.repeat(64);
const ACCOUNT = '11111111-1111-4111-8111-111111111111',
  TOKEN = '66666666-6666-4666-8666-666666666666';
const endpoint = '/api/v1/import/broker/questrade/preview';
function response(selected = false): QuestradePreviewResponse {
  return {
    preview: {
      format: 'QUESTRADE_ACCOUNT_ACTIVITY',
      executionAllowed: false,
      groups: [
        {
          key: GROUP,
          sourceAccount: '00000000',
          currency: 'CAD',
          accountTypes: ['Margin'],
          rowCount: 1,
          observedNet: '-400',
          destinations: [{ id: ACCOUNT, name: 'CAD', currency: 'CAD' }]
        }
      ],
      report: { rows: [] },
      unassignedLines: [],
      selection: selected
        ? {
            groupKey: GROUP,
            account: { id: ACCOUNT },
            selectionComplete: false,
            issues: [],
            instruments: [
              {
                key: INSTRUMENT,
                ticker: 'XIC',
                currency: 'CAD',
                descriptions: ['iShares'],
                status: 'CONFIRMATION_REQUIRED',
                reason: 'USER_CHOICE',
                candidates: [
                  {
                    key: LISTING,
                    symbol: 'XIC.TO',
                    currency: 'CAD',
                    exchange: 'TOR',
                    name: 'iShares'
                  }
                ]
              }
            ],
            catalog: [{ key: LISTING, status: 'NEW_PROFILE' }],
            totals: {
              currency: 'CAD',
              observedNet: '-400',
              candidateGross: '-400',
              candidateFee: '0',
              candidateNet: '-400',
              excludedNet: '0',
              unresolvedNet: '0'
            }
          }
        : null
    },
    ...(selected
      ? {
          resolution: {
            token: TOKEN,
            total: 26,
            completed: 25,
            pending: 1,
            retryable: 0
          }
        }
      : {})
  };
}
describe('Q07-D1 actual Angular component/HTTP transport', () => {
  let http: HttpTestingController;
  const close = jest.fn();
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [GfQuestradePreviewComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideNoopAnimations(),
        { provide: MatDialogRef, useValue: { close } },
        { provide: MAT_DIALOG_DATA, useValue: { locale: 'it' } }
      ]
    }).compileComponents();
    http = TestBed.inject(HttpTestingController);
    close.mockClear();
  });
  afterEach(() => http.verify({ ignoreCancelled: true }));
  function setup(selected = false) {
    const fixture = TestBed.createComponent(GfQuestradePreviewComponent);
    const c = fixture.componentInstance;
    c.state.request = {
      csv: 'REFERENCE_CSV',
      ...(selected ? { groupKey: GROUP, accountId: ACCOUNT } : {})
    };
    fixture.detectChanges();
    return { fixture, c };
  }
  it('uses the user number format for exact monetary amounts', () => {
    const { c } = setup();
    expect(c.amount('-824.95', 'USD')).toBe('-824,95 USD');
    expect(c.amount('0', 'CAD')).toBe('0,00 CAD');
    expect(c.amount('-0.000000000001', 'CAD')).toBe('-0,000000000001 CAD');
  });

  it('uses the dedicated endpoint without user ID or writer fields', async () => {
    const { fixture, c } = setup();
    const pending = c.refresh();
    const req = http.expectOne(endpoint);
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({
      csv: 'REFERENCE_CSV',
      symbols: {},
      excluded: []
    });
    req.flush(response());
    await pending;
    fixture.detectChanges();
    expect(c.state.response?.preview.groups).toHaveLength(1);
    const button = fixture.nativeElement.querySelector(
      'button[mat-flat-button]'
    ) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    button.click();
    http.expectNone('/api/v1/import/broker');
  });
  it('continues resolution via the server token rather than changing row pages', async () => {
    const { fixture, c } = setup(true);
    const first = c.refresh();
    http.expectOne(endpoint).flush(response(true));
    await first;
    const next = c.resolveNext();
    const req = http.expectOne(endpoint);
    expect(req.request.body.resolution).toEqual({
      token: TOKEN,
      action: 'NEXT'
    });
    req.flush(response(true));
    await next;
    expect(c.state.page).toBe(0);
    expect(c.state.request.resolution).toEqual({ token: TOKEN });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(c.text.resolveNext);
  });
  it('can retry failed/incomplete searches explicitly without an automatic loop', async () => {
    const { c } = setup(true);
    const first = c.refresh();
    http.expectOne(endpoint).flush(response(true));
    await first;
    const next = c.resolveNext(true);
    const req = http.expectOne(endpoint);
    expect(req.request.body.resolution.action).toBe('RETRY');
    req.flush(response(true));
    await next;
    http.expectNone(endpoint);
  });
  it.each([400, 401, 403, 409, 429, 500, 503])(
    'handles HTTP %i without displaying private error details',
    async (status) => {
      const { fixture, c } = setup();
      const pending = c.refresh();
      http
        .expectOne(endpoint)
        .flush(
          { message: 'PRIVATE_SERVER_DETAIL' },
          { status, statusText: 'Test error' }
        );
      await pending;
      fixture.detectChanges();
      expect(c.state.error).toBe('PREVIEW');
      expect(c.state.httpStatus).toBe(status);
      expect(fixture.nativeElement.textContent).not.toContain(
        'PRIVATE_SERVER_DETAIL'
      );
      expect(c.state.response).toBeNull();
    }
  );
  it.each([
    null,
    {},
    {
      preview: { format: 'QUESTRADE_ACCOUNT_ACTIVITY', executionAllowed: true }
    },
    { preview: { ...response().preview, report: { rows: [{}] } } },
    { ...response(), execution: { executionAllowed: true } }
  ])(
    'rejects malformed or execution-capable server responses %j',
    async (value) => {
      const { c } = setup();
      const pending = c.refresh();
      http.expectOne(endpoint).flush(value);
      await pending;
      expect(c.state.error).toBe('PREVIEW');
      expect(c.state.response).toBeNull();
    }
  );
  it('ignores a late result on group/account changes', async () => {
    const { c } = setup(true);
    const pending = c.refresh();
    const req = http.expectOne(endpoint);
    c.state.selectGroup('d'.repeat(64));
    c.state.selectAccount(ACCOUNT);
    req.flush(response(true));
    await pending;
    expect(c.state.response).toBeNull();
    expect(c.state.request.groupKey).toBe('d'.repeat(64));
    expect(c.state.request.resolution).toBeUndefined();
  });
  it('ignores a late result after changing listing confirmation', async () => {
    const { c } = setup(true);
    const pending = c.refresh();
    const req = http.expectOne(endpoint);
    c.state.choose(INSTRUMENT, 'd'.repeat(64));
    req.flush(response(true));
    await pending;
    expect(c.state.response).toBeNull();
    expect(c.state.request.symbols?.[INSTRUMENT]).toBe('d'.repeat(64));
  });
  it('cancels the request and ignores its outcome when the dialog is destroyed', async () => {
    const { fixture, c } = setup();
    const pending = c.refresh();
    const req = http.expectOne(endpoint);
    c.close();
    fixture.destroy();
    await pending;
    expect(req.cancelled).toBe(true);
    expect(close).toHaveBeenCalled();
    expect(c.state.response).toBeNull();
    expect(c.state.request.csv).toBe('');
  });
  it('invalidates old HTTP responses on a file change', async () => {
    const { c } = setup();
    const pending = c.refresh();
    const req = http.expectOne(endpoint);
    await c.state.readFile({
      name: 'new.csv',
      size: 3,
      arrayBuffer: async () => new TextEncoder().encode('NEW').buffer
    });
    req.flush(response());
    await pending;
    expect(c.state.request.csv).toBe('NEW');
    expect(c.state.response).toBeNull();
  });
  it('clears expired continuation/confirmations on 409 and permits a fresh request', async () => {
    const { c } = setup(true);
    c.state.request.resolution = { token: TOKEN };
    c.state.request.symbols = { [INSTRUMENT]: LISTING };
    const pending = c.refresh();
    http.expectOne(endpoint).flush({}, { status: 409, statusText: 'Expired' });
    await pending;
    expect(c.state.request.resolution).toBeUndefined();
    expect(c.state.request.symbols).toBeUndefined();
    const retry = c.refresh();
    const req = http.expectOne(endpoint);
    expect(req.request.body.resolution).toBeUndefined();
    req.flush(response(true));
    await retry;
    expect(c.state.error).toBeNull();
  });
  it('bounds timeouts and cancels the HTTP subscription', async () => {
    jest.useFakeTimers();
    try {
      const { c } = setup();
      const pending = c.refresh();
      const req = http.expectOne(endpoint);
      await jest.advanceTimersByTimeAsync(55001);
      await pending;
      expect(req.cancelled).toBe(true);
      expect(c.state.error).toBe('PREVIEW');
      expect(c.state.busy).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });
  it('exposes keyboard/reader semantics and keeps import disabled in light/dark hosts', async () => {
    const { fixture, c } = setup();
    const pending = c.refresh();
    http.expectOne(endpoint).flush(response());
    await pending;
    fixture.detectChanges();
    for (const theme of ['light-theme', 'dark-theme']) {
      fixture.nativeElement.className = theme;
      expect(
        fixture.nativeElement
          .querySelector('input[type=file]')
          .getAttribute('aria-label')
      ).toBe(c.text.file);
      const select = fixture.nativeElement.querySelector('mat-select');
      expect(select.getAttribute('role')).toBe('combobox');
      select.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          keyCode: 13,
          bubbles: true
        })
      );
      fixture.detectChanges();
      expect(select.getAttribute('aria-expanded')).toBe('true');
      select.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          keyCode: 27,
          bubbles: true
        })
      );
      fixture.detectChanges();
      expect(
        (
          fixture.nativeElement.querySelector(
            'button[mat-flat-button]'
          ) as HTMLButtonElement
        ).disabled
      ).toBe(true);
    }
  });
  describe('E02 execution confirmation', () => {
    const digest = 'd'.repeat(64);
    const executeEndpoint = '/api/v1/import/broker/questrade/execute';
    function ready() {
      const { c } = setup(true);
      c.state.response = {
        ...response(true),
        execution: {
          digest,
          executionAllowed: false,
          reconciliation: {
            currency: 'CAD',
            blocked: false,
            results: [{ sourceLine: 2, status: 'NEW', net: '-400' }],
            totals: {
              candidateNet: '-400',
              newNet: '-400',
              duplicateNet: '0',
              conflictNet: '0'
            }
          },
          projection: {
            finalBalance: '-400',
            minimumBalance: '-400',
            requiresNegativeBalanceConfirmation: true
          }
        }
      };
      return c;
    }
    it('recognizes an all-duplicate replay and disables execution', () => {
      const c = ready();
      c.state.response!.execution!.reconciliation.results = [
        { sourceLine: 2, status: 'DUPLICATE', net: '-400' }
      ];
      c.state.response!.execution!.reconciliation.totals.duplicateNet = '-400';
      c.state.response!.execution!.reconciliation.totals.newNet = '0';
      expect(c.isReplay()).toBe(true);
      expect(c.canImport()).toBe(false);
    });
    it('keeps execution enabled when a batch contains new operations', () => {
      const c = ready();
      c.state.response!.execution!.reconciliation.results = [
        { sourceLine: 2, status: 'NEW', net: '-400' }
      ];
      c.state.response!.execution!.reconciliation.totals.newNet = '-400';
      c.state.response!.execution!.reconciliation.totals.duplicateNet = '0';
      expect(c.isReplay()).toBe(false);
      expect(c.canImport()).toBe(false);
      c.state.response!.execution!.projection!.requiresNegativeBalanceConfirmation = false;
      expect(c.canImport()).toBe(true);
    });
    it('allows new operations whose net cash is exactly zero', () => {
      const c = ready();

      c.state.response!.execution!.reconciliation.results = [
        { sourceLine: 2, status: 'NEW', net: '-500' },
        { sourceLine: 3, status: 'NEW', net: '500' }
      ];
      c.state.response!.execution!.reconciliation.totals.newNet = '0';
      c.state.response!.execution!.reconciliation.totals.duplicateNet = '0';
      c.state.response!.execution!.projection!.requiresNegativeBalanceConfirmation = false;

      expect(c.hasNewOperations()).toBe(true);
      expect(c.isReplay()).toBe(false);
      expect(c.canImport()).toBe(true);
    });
    it('requires the current digest and prevents a second submission', async () => {
      const c = ready();
      await c.commit();
      http.expectNone(executeEndpoint);
      c.confirmedDigest = digest;
      const pending = c.commit();
      await c.commit();
      const req = http.expectOne(executeEndpoint);
      expect(req.request.body).toEqual({
        ...c.state.request,
        digest,
        confirmNegativeBalance: true
      });
      req.flush({ receipt: { imported: 1 } });
      await pending;
      expect(close).toHaveBeenCalledWith(true);
    });
    it('invalidates confirmation on refresh', async () => {
      const c = ready();
      c.confirmedDigest = digest;
      const pending = c.refresh();
      expect(c.confirmedDigest).toBeNull();
      http.expectOne(endpoint).flush(response(true));
      await pending;
      expect(c.canImport()).toBe(false);
    });
    it('requires a new preview after execution conflict', async () => {
      const c = ready();
      c.confirmedDigest = digest;
      const pending = c.commit();
      http
        .expectOne(executeEndpoint)
        .flush({}, { status: 409, statusText: 'Conflict' });
      await pending;
      expect(c.executionError).toBe(true);
      expect(c.state.response).toBeNull();
      expect(c.confirmedDigest).toBeNull();
      expect(close).not.toHaveBeenCalled();
      await c.commit();
      http.expectNone(executeEndpoint);
    });
  });
});

describe('Questrade exact decimal display', () => {
  it('localizes without rounding or losing significant digits', () => {
    expect(formatQuestradeDecimal('-824.95', 'it')).toBe('-824,95');
    expect(formatQuestradeDecimal('0', 'it')).toBe('0,00');
    expect(formatQuestradeDecimal('-0.000000000001', 'en')).toBe(
      '-0.000000000001'
    );
    expect(
      formatQuestradeDecimal('123456789012345678901234.123456789012', 'en')
    ).toBe('123,456,789,012,345,678,901,234.123456789012');
  });
});
