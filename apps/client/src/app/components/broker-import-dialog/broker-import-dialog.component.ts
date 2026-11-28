import { UserService } from '@ghostfolio/client/services/user/user.service';
import {
  BrokerImportInput,
  BrokerImportPreview,
  BrokerSourceRow
} from '@ghostfolio/common/interfaces/broker-import.interface';
import { DataService } from '@ghostfolio/ui/services';

import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  inject,
  signal
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatSelectModule } from '@angular/material/select';
import { firstValueFrom } from 'rxjs';

@Component({
  selector: 'gf-broker-import-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatInputModule,
    MatSelectModule
  ],
  styles: [
    `
      table {
        width: 100%;
        border-collapse: collapse;
        min-width: 48rem;
      }
      td,
      th {
        padding: 0.5rem;
        text-align: left;
        border-bottom: 1px solid #8886;
      }
      .scroll {
        overflow: auto;
        max-height: 28rem;
      }
      mat-form-field {
        width: 100%;
      }
    `
  ],
  template: `
    <h2 i18n="@@brokerImportDirecta" mat-dialog-title>Import from Directa</h2>
    <mat-dialog-content>
      <p i18n="@@brokerImportInstructions">
        Choose a UTF-8 Directa CSV and an existing account with Cash Management
        enabled. The opening balance and account preferences will remain
        unchanged.
      </p>
      <input
        accept=".csv,text/csv"
        aria-label="Directa CSV"
        type="file"
        [disabled]="busy()"
        (change)="readFile($event)"
      />
      <mat-form-field appearance="outline" class="mt-3"
        ><mat-label i18n>Destination account</mat-label>
        <mat-select
          [disabled]="busy()"
          [ngModel]="accountId"
          (ngModelChange)="accountId = $event; invalidate()"
        >
          @for (account of accounts(); track account.id) {
            <mat-option [value]="account.id"
              >{{ account.name }} · {{ account.currency }}</mat-option
            >
          }
        </mat-select>
      </mat-form-field>
      <mat-checkbox
        [disabled]="busy()"
        [ngModel]="useOperationDate"
        (ngModelChange)="useOperationDate = $event; invalidate()"
        ><span i18n="@@brokerImportDatePolicy"
          >Book cash on the operation date. Keep settlement dates as source
          information.</span
        ></mat-checkbox
      >
      <p class="small" i18n="@@brokerImportLimits">
        Foreign-currency legs and unverified instruments are blocked.
        Withholding without an order reference requires an explicit association.
        Cash is never booked twice.
      </p>
      <button
        i18n
        mat-stroked-button
        [disabled]="busy() || !csv || !accountId"
        (click)="loadPreview()"
      >
        Preview import
      </button>
      @if (error()) {
        <p class="text-danger" role="alert">{{ error() }}</p>
      }
      @if (plan(); as preview) {
        <p>
          <span i18n="@@brokerImportRows">Rows read</span>:
          {{ preview.rowsRead }} · <span i18n>Already present:</span>
          {{ preview.duplicates }}
        </p>
        <p>
          @for (count of counts(); track count[0]) {
            {{ count[0] }}: {{ count[1] }} ·
          }
        </p>
        @for (instrument of preview.instruments; track instrument.isin) {
          <mat-form-field appearance="outline"
            ><mat-label
              >{{ instrument.isin }} ·
              <span i18n="@@brokerImportListing"
                >Verified Yahoo listing</span
              ></mat-label
            >
            <input
              matInput
              [disabled]="busy()"
              [ngModel]="
                symbols[instrument.isin] ||
                (instrument.candidates.length === 1
                  ? instrument.candidates[0].symbol
                  : '')
              "
              (ngModelChange)="symbols[instrument.isin] = $event; invalidate()"
            />
            <mat-hint>
              @for (
                candidate of instrument.candidates;
                track candidate.symbol
              ) {
                {{ candidate.symbol }} · {{ candidate.name }}
              }
            </mat-hint>
          </mat-form-field>
        }
        <details class="mt-3" [open]="hasUnresolvedCosts()">
          <summary i18n="@@brokerImportAssociations">Cost associations</summary>
          @for (row of preview.rows; track row.line) {
            @if (row.status !== 'DUPLICATE' && isLinkedCost(row)) {
              <mat-form-field appearance="outline"
                ><mat-label
                  >{{ row.line }} · {{ row.sourceType }} · {{ row.amount }}
                  {{ row.currency }}</mat-label
                >
                <mat-select
                  [disabled]="busy()"
                  [ngModel]="links[row.protocol] || linkedOperation(row.line)"
                  (ngModelChange)="links[row.protocol] = $event; invalidate()"
                >
                  @for (op of candidatesFor(row); track op.id) {
                    @if (op.isin) {
                      <mat-option [value]="op.id"
                        >{{ op.lines.join(', ') }} · {{ op.kind }} ·
                        {{ op.date }} · {{ op.symbol || op.isin }} ·
                        {{ op.gross }}</mat-option
                      >
                    }
                  }
                </mat-select>
              </mat-form-field>
            }
          }
        </details>
        @for (warning of preview.warnings; track warning) {
          <p class="text-body-secondary">{{ warning }}</p>
        }
        @for (message of preview.errors; track $index) {
          <p class="text-danger">{{ message }}</p>
        }
        <h3 i18n="@@brokerImportReconciliation">Cash reconciliation</h3>
        <div class="scroll">
          <table>
            <thead>
              <tr>
                <th i18n>Currency</th>
                <th i18n="@@brokerImportSource">Source</th>
                <th i18n="@@brokerImportPlanned">To import</th>
                <th i18n>Already present:</th>
                <th i18n="@@brokerImportUnresolved">Unresolved</th>
              </tr>
            </thead>
            <tbody>
              @for (total of preview.reconciliation; track total.currency) {
                <tr>
                  <td>{{ total.currency }}</td>
                  <td>{{ total.source }}</td>
                  <td>{{ total.imported }}</td>
                  <td>{{ total.duplicates }}</td>
                  <td>{{ total.unresolved }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        @if (preview.finalBalance !== undefined) {
          <p>
            <span i18n>Expected cash balance:</span>
            {{ preview.finalBalance }} ·
            <span i18n="@@brokerImportMinimum">Minimum balance</span>:
            {{ preview.minimumBalance }}
          </p>
        }
        <div class="scroll mt-3">
          <table>
            <thead>
              <tr>
                <th i18n="@@brokerImportRows">Rows read</th>
                <th i18n>Date</th>
                <th i18n>Type</th>
                <th>ISIN</th>
                <th i18n="@@brokerImportGross">Gross</th>
                <th i18n>Fee</th>
                <th i18n>Tax</th>
                <th i18n="@@brokerImportNet">Net cash</th>
              </tr>
            </thead>
            <tbody>
              @for (op of preview.operations; track op.id) {
                <tr>
                  <td>{{ op.lines.join(', ') }}</td>
                  <td>{{ op.date }}</td>
                  <td>{{ op.kind }}</td>
                  <td>{{ op.isin }}</td>
                  <td>{{ op.gross }}</td>
                  <td>{{ op.fee }}</td>
                  <td>{{ op.tax }}</td>
                  <td>{{ op.net }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        <details class="mt-3">
          <summary i18n="@@brokerImportSourceRows">
            Source rows and diagnostics
          </summary>
          <div class="scroll">
            <table>
              <tbody>
                @for (row of preview.rows; track row.line) {
                  <tr>
                    <td>{{ row.line }}</td>
                    <td>{{ row.operationDate }} / {{ row.valueDate }}</td>
                    <td>{{ row.sourceType }}</td>
                    <td>{{ row.amount }} {{ row.currency }}</td>
                    <td>{{ row.status }} {{ row.message }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </details>
        <mat-checkbox
          class="mt-3"
          [disabled]="busy()"
          [ngModel]="confirmNegativeBalance"
          (ngModelChange)="confirmNegativeBalance = $event; invalidate()"
          ><span i18n="@@brokerImportNegative"
            >Allow a negative cash balance after reviewing the preview.</span
          ></mat-checkbox
        >
        <mat-checkbox
          class="d-block"
          [disabled]="busy()"
          [ngModel]="confirmed"
          (ngModelChange)="confirmed = $event"
          ><span i18n="@@brokerImportConfirm"
            >I reviewed the destination, associations and cash
            reconciliation.</span
          ></mat-checkbox
        >
      }
    </mat-dialog-content>
    <mat-dialog-actions align="end"
      ><button i18n mat-button [disabled]="busy()" (click)="close()">
        Cancel</button
      ><button
        color="primary"
        i18n
        mat-flat-button
        [disabled]="
          busy() ||
          !confirmed ||
          !plan()?.digest ||
          !!plan()?.errors?.length ||
          !plan()?.operations?.length
        "
        (click)="commit()"
      >
        Import Data
      </button></mat-dialog-actions
    >
  `
})
export class GfBrokerImportDialogComponent {
  readonly accounts = signal<
    { id: string; name: string | null; currency: string | null }[]
  >([]);
  readonly plan = signal<BrokerImportPreview | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  accountId = '';
  csv = '';
  symbols: Record<string, string> = {};
  links: Record<string, string> = {};
  useOperationDate = false;
  confirmNegativeBalance = false;
  confirmed = false;
  private readonly http = inject(HttpClient);
  private readonly data = inject(DataService);
  private readonly user = inject(UserService);
  private readonly dialog = inject(MatDialogRef<GfBrokerImportDialogComponent>);
  async ngOnInit() {
    try {
      this.accounts.set(
        (await firstValueFrom(this.data.fetchAccounts())).accounts
      );
    } catch {
      this.error.set($localize`Unable to load accounts.`);
    }
  }
  isLinkedCost(row: BrokerSourceRow) {
    return (
      row.kind === 'FEE' || (row.kind === 'TAX' && row.attachment !== 'NONE')
    );
  }
  hasUnresolvedCosts() {
    return (
      this.plan()?.rows.some(
        (row) => row.status === 'ERROR' && this.isLinkedCost(row)
      ) ?? false
    );
  }
  linkedOperation(line: number) {
    return (
      this.plan()?.operations.find((op) => op.lines.includes(line))?.id ?? ''
    );
  }
  candidatesFor(row: BrokerSourceRow) {
    return (
      this.plan()?.operations.filter(
        (op) =>
          op.date === row.operationDate &&
          (!row.isin || op.isin === row.isin) &&
          (row.attachment === 'DIVIDEND'
            ? op.kind === 'DIVIDEND'
            : row.attachment === 'SALE'
              ? op.kind === 'SELL'
              : ['BUY', 'SELL'].includes(op.kind))
      ) ?? []
    );
  }
  counts() {
    return Object.entries(this.plan()?.counts ?? {});
  }
  invalidate() {
    this.confirmed = false;
    this.plan.update((p) => (p ? { ...p, digest: '' } : null));
  }
  close() {
    this.dialog.close();
  }
  async readFile(event: Event) {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    this.csv = '';
    this.plan.set(null);
    this.symbols = {};
    this.links = {};
    this.confirmed = false;
    this.error.set('');
    this.busy.set(true);
    try {
      if (file.size > 2_000_000 || !file.name.toLowerCase().endsWith('.csv'))
        throw new Error($localize`Choose a CSV under 2 MB.`);
      this.csv = new TextDecoder('utf-8', { fatal: true }).decode(
        await file.arrayBuffer()
      );
    } catch {
      this.error.set($localize`Choose a valid UTF-8 Directa CSV under 2 MB.`);
    } finally {
      this.busy.set(false);
    }
  }
  private payload(): BrokerImportInput {
    return {
      format: 'DIRECTA',
      accountId: this.accountId,
      csv: this.csv,
      symbols: this.symbols,
      links: this.links,
      useOperationDate: this.useOperationDate,
      confirmNegativeBalance: this.confirmNegativeBalance
    };
  }
  async loadPreview() {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.confirmed = false;
    this.plan.set(null);
    try {
      this.plan.set(
        await firstValueFrom(
          this.http.post<BrokerImportPreview>(
            '/api/v1/import/broker/preview',
            this.payload()
          )
        )
      );
    } catch (error) {
      this.showError(error);
    } finally {
      this.busy.set(false);
    }
  }
  async commit() {
    const plan = this.plan();
    if (
      this.busy() ||
      !this.confirmed ||
      !plan?.digest ||
      plan.errors.length ||
      !plan.operations.length
    )
      return;
    this.busy.set(true);
    this.error.set('');
    try {
      await firstValueFrom(
        this.http.post('/api/v1/import/broker', {
          ...this.payload(),
          digest: plan.digest
        })
      );
      await firstValueFrom(this.user.get(true)).catch(() => undefined);
      this.dialog.close(true);
    } catch (error) {
      this.invalidate();
      this.showError(error);
    } finally {
      this.busy.set(false);
    }
  }
  private showError(error: unknown) {
    const value =
      error instanceof HttpErrorResponse ? error.error?.message : undefined;
    this.error.set(
      Array.isArray(value)
        ? value.join(' · ')
        : typeof value === 'string'
          ? value
          : $localize`Unable to import the statement. Preview it again.`
    );
  }
}
