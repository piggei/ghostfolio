import { BrokerImportPreview } from '@ghostfolio/common/interfaces/broker-import.interface';
import {
  BrokerReportPreview,
  BrokerReportAmount
} from '@ghostfolio/common/interfaces/broker-report.interface';

import { HttpClient } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MatButtonModule } from '@angular/material/button';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';

import { BROKER_IMPORT_TEXT } from './broker-import.messages';
import { IBKR_PREVIEW_TEXT } from './ibkr-flex-preview.messages';

@Component({
  selector: 'gf-ibkr-flex-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButtonModule, MatDialogModule],
  templateUrl: './ibkr-flex-preview.html',
  styleUrls: ['./broker-import-dialog.scss']
})
export class GfIbkrFlexPreviewComponent {
  readonly text = IBKR_PREVIEW_TEXT;
  readonly common = BROKER_IMPORT_TEXT;
  readonly report = signal<BrokerReportPreview | null>(null);
  readonly busy = signal(false);
  readonly page = signal(0);
  readonly evidencePage = signal(0);
  readonly error = signal('');
  csv = '';
  private readonly http = inject(HttpClient);
  private readonly destroy = inject(DestroyRef);
  private readonly dialog = inject(MatDialogRef);
  private generation = 0;

  constructor() {
    this.destroy.onDestroy(() => {
      this.generation++;
    });
  }
  async readFile(event: Event) {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file || this.busy()) return;
    const generation = ++this.generation;
    this.busy.set(true);
    this.csv = '';
    this.report.set(null);
    this.error.set('');
    try {
      if (file.size > 2_000_000 || !file.name.toLowerCase().endsWith('.csv'))
        throw Error();
      const csv = new TextDecoder('utf-8', { fatal: true }).decode(
        await file.arrayBuffer()
      );
      if (generation !== this.generation) return;
      this.csv = csv;
    } catch {
      if (generation === this.generation) this.error.set(this.text.invalidFile);
      return;
    } finally {
      if (generation === this.generation) this.busy.set(false);
    }
    await this.preview();
  }
  async preview() {
    if (!this.csv || this.busy()) return;
    const generation = ++this.generation;
    this.page.set(0);
    this.evidencePage.set(0);
    this.report.set(null);
    this.busy.set(true);
    this.error.set('');
    try {
      const response = await firstValueFrom(
        this.http
          .post<BrokerImportPreview>('/api/v1/import/broker/preview', {
            format: 'IBKR_ACTIVITY_FLEX',
            accountId: '',
            csv: this.csv,
            useOperationDate: false
          })
          .pipe(takeUntilDestroyed(this.destroy))
      );
      if (generation === this.generation)
        this.report.set(response.report ?? null);
    } catch {
      if (generation === this.generation) this.error.set(this.common.loadError);
    } finally {
      if (generation === this.generation) this.busy.set(false);
    }
  }
  label(value: string) {
    return (
      (
        {
          ...this.text,
          UNKNOWN: this.text.unknown,
          MISSING: this.text.COUNTERPART_MISSING,
          AMBIGUOUS: this.text.COUNTERPART_AMBIGUOUS,
          CURRENCY_CONFLICT: this.text.CURRENCY,
          AMOUNT_DIFFERENCE: this.text.CASH_DIFFERENCE,
          COMPATIBLE: this.text.compatible,
          PARTIAL: this.text.partial,
          INCOMPATIBLE: this.text.incompatible,
          SUPPORTED: this.text.supported,
          UNSUPPORTED: this.text.unsupported,
          INVALID: this.text.invalid,
          VERIFIED: this.text.verified,
          MULTIPLE: this.text.multiple,
          INSUFFICIENT: this.text.insufficient,
          BUY: this.common.buy,
          SELL: this.common.sell
        } as Record<string, string>
      )[value] ?? this.text.unknown
    );
  }
  diagnostic(code: string) {
    return (
      (this.text as Record<string, string>)[
        code === 'MISSING_IDENTITY' ? 'MISSING_FIELDS' : code
      ] ?? this.text.unknown
    );
  }
  amount(amount: BrokerReportAmount) {
    return `${amount.value ?? this.text.unknown} (${amount.origin === 'SOURCE' ? this.common.source : amount.origin === 'DERIVED' ? this.text.derived : this.text.unknown})`;
  }
  entries(values: Record<string, string>) {
    return Object.entries(values);
  }
  visibleOperations() {
    return (
      this.report()?.operations.slice(
        this.page() * 100,
        (this.page() + 1) * 100
      ) ?? []
    );
  }
  visibleEvidence() {
    return (
      this.report()?.evidence?.slice(
        this.evidencePage() * 100,
        (this.evidencePage() + 1) * 100
      ) ?? []
    );
  }
  evidencePageCount() {
    return Math.max(1, Math.ceil((this.report()?.evidence?.length ?? 0) / 100));
  }
  pageCount() {
    return Math.max(
      1,
      Math.ceil((this.report()?.operations.length ?? 0) / 100)
    );
  }
  close() {
    this.generation++;
    this.dialog.close();
  }
}
