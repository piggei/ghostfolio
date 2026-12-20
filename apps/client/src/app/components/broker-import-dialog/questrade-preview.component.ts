import { getLocale } from '@ghostfolio/common/helper';

import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  inject,
  input
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import {
  MAT_DIALOG_DATA,
  MatDialogModule,
  MatDialogRef
} from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatSelectModule } from '@angular/material/select';

import { BROKER_IMPORT_TEXT } from './broker-import.messages';
import { QuestradePreviewHttpService } from './questrade-preview-http.service';
import { QuestradePreviewState } from './questrade-preview-state';
import type { QuestradePreviewTransport } from './questrade-preview-state';
import { QUESTRADE_PREVIEW_TEXT } from './questrade-preview.messages';

@Component({
  selector: 'gf-questrade-preview',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatSelectModule
  ],
  templateUrl: './questrade-preview.html',
  styleUrls: ['./broker-import-dialog.scss'],
  styles: [
    `
      .questrade-totals {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
        gap: 0.75rem 1.5rem;
        margin-block: 1rem;
      }
      .questrade-totals dd {
        margin: 0;
        font-variant-numeric: tabular-nums;
        overflow-wrap: anywhere;
      }
      .questrade-totals dt {
        font-weight: 500;
      }
      .questrade-file {
        overflow-wrap: anywhere;
      }
    `
  ]
})
export class GfQuestradePreviewComponent {
  private readonly destroy = inject(DestroyRef);
  private readonly http = inject(QuestradePreviewHttpService);
  readonly transport = input<QuestradePreviewTransport>((request) =>
    this.http.preview(request, this.destroy)
  );
  private readonly locale = (() => {
    const locale = inject<{ locale?: string | null }>(MAT_DIALOG_DATA, {
      optional: true
    })?.locale?.trim();

    return locale === '' ? getLocale() : (locale ?? getLocale());
  })();
  readonly text = QUESTRADE_PREVIEW_TEXT;
  readonly common = BROKER_IMPORT_TEXT;
  private readonly changeDetector = inject(ChangeDetectorRef);
  private readonly dialog = inject(MatDialogRef);
  readonly state = new QuestradePreviewState(() =>
    this.changeDetector.markForCheck()
  );
  constructor() {
    inject(DestroyRef).onDestroy(() => this.state.dispose());
  }
  async readFile(event: Event) {
    const target = event.target as HTMLInputElement;
    const file = target.files?.[0];
    target.value = '';
    if (!file) return;
    await this.state.readFile(file);
    await this.refresh();
  }
  refresh() {
    return this.state.refresh(this.transport());
  }
  group(key: string) {
    this.state.selectGroup(key);
    return this.refresh();
  }
  account(id: string) {
    this.state.selectAccount(id);
    return this.refresh();
  }
  choice(key: string, value: string) {
    this.state.choose(key, value);
    return this.refresh();
  }
  exclusion(key: string, value: boolean) {
    this.state.exclude(key, value);
    return this.refresh();
  }
  datePolicy(value: boolean) {
    this.state.datePolicy(value);
    return this.refresh();
  }
  resolveNext(retry = false) {
    this.state.resolutionNext(retry);
    return this.refresh();
  }
  label(value: string) {
    return Object.hasOwn(this.text.labels, value)
      ? this.text.labels[value]
      : this.text.unknown;
  }
  amount(value: string | null, currency: string, minimum = 2) {
    if (value === null) return '—';
    return `${formatQuestradeDecimal(value, this.locale, minimum)} ${currency}`;
  }
  entries(values: Record<string, string>) {
    return Object.entries(values);
  }
  close() {
    this.state.dispose();
    this.dialog.close();
  }
}

/** Display only: retain every source decimal digit, without Number coercion. */
export function formatQuestradeDecimal(
  value: string,
  locale: string,
  minimum = 2
) {
  const [whole, fraction = ''] = value.split('.');
  const negative = whole.startsWith('-');
  const integer = BigInt(whole);
  const formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const parts = formatter.formatToParts(
    negative && integer === 0n ? -0 : integer
  );
  const digits = fraction.padEnd(minimum, '0');
  if (!digits) return parts.map((part) => part.value).join('');
  const separator =
    new Intl.NumberFormat(locale)
      .formatToParts(1.1)
      .find((part) => part.type === 'decimal')?.value ?? '.';
  const digitFormatter = new Intl.NumberFormat(locale, { useGrouping: false });
  const localized = [...digits]
    .map((digit) => digitFormatter.format(BigInt(digit)))
    .join('');
  const last = parts.map((part) => part.type).lastIndexOf('integer');
  parts.splice(
    last + 1,
    0,
    { type: 'decimal', value: separator },
    { type: 'fraction', value: localized }
  );
  return parts.map((part) => part.value).join('');
}
