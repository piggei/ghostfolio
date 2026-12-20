import { UserService } from '@ghostfolio/client/services/user/user.service';
import {
  BrokerImportInput,
  BrokerImportPreview,
  BrokerSourceRow,
  BrokerCostAssociation,
  BrokerDiagnosticCode
} from '@ghostfolio/common/interfaces/broker-import.interface';
import { DataService } from '@ghostfolio/ui/services';

import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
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
import { firstValueFrom } from 'rxjs';

import { BROKER_IMPORT_TEXT } from './broker-import.messages';
import { GfIbkrFlexPreviewComponent } from './ibkr-flex-preview.component';
import { GfQuestradePreviewComponent } from './questrade-preview.component';

@Component({
  selector: 'gf-broker-import-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    GfIbkrFlexPreviewComponent,
    GfQuestradePreviewComponent,
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatDialogModule,
    MatFormFieldModule,
    MatSelectModule
  ],
  templateUrl: './broker-import-dialog.html',
  styleUrls: ['./broker-import-dialog.scss']
})
export class GfBrokerImportDialogComponent {
  readonly text = BROKER_IMPORT_TEXT;
  readonly ibkr =
    inject(MAT_DIALOG_DATA, { optional: true })?.format ===
    'IBKR_ACTIVITY_FLEX';
  readonly questrade =
    inject(MAT_DIALOG_DATA, { optional: true })?.format ===
    'QUESTRADE_ACCOUNT_ACTIVITY';
  readonly accounts = signal<
    { id: string; name: string | null; currency: string | null }[]
  >([]);
  readonly plan = signal<BrokerImportPreview | null>(null);
  readonly busy = signal(false);
  readonly committing = signal(false);
  readonly error = signal('');
  readonly fileName = signal('');
  accountId = '';
  csv = '';
  symbols: Record<string, string> = {};
  links: Record<string, string> = {};
  excluded: string[] = [];
  useOperationDate = false;
  confirmNegativeBalance = false;
  confirmed = false;
  statusFilter = 'ALL';
  typeFilter = 'ALL';
  private readonly http = inject(HttpClient);
  private readonly data = inject(DataService);
  private readonly user = inject(UserService);
  private readonly destroy = inject(DestroyRef);
  private readonly dialog = inject(MatDialogRef<GfBrokerImportDialogComponent>);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private alive = true;
  constructor() {
    this.destroy.onDestroy(() => {
      this.alive = false;
      clearTimeout(this.timer);
    });
  }
  async ngOnInit() {
    if (this.ibkr || this.questrade) return;
    try {
      this.accounts.set(
        (
          await firstValueFrom(
            this.data.fetchAccounts().pipe(takeUntilDestroyed(this.destroy))
          )
        ).accounts
      );
    } catch {
      if (this.alive) this.error.set(this.text.loadError);
    }
  }
  invalidate() {
    this.confirmed = false;
    this.plan.update((plan) => (plan ? { ...plan, digest: '' } : null));
  }
  choicesChanged(preserveNegative = false) {
    this.invalidate();
    if (!preserveNegative) this.confirmNegativeBalance = false;
    clearTimeout(this.timer);
    if (this.csv && this.accountId)
      this.timer = setTimeout(() => void this.loadPreview(), 250);
  }
  close() {
    if (!this.committing()) this.dialog.close();
  }
  async readFile(event: Event) {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    clearTimeout(this.timer);
    this.csv = '';
    this.plan.set(null);
    this.symbols = {};
    this.links = {};
    this.excluded = [];
    this.confirmed = false;
    this.confirmNegativeBalance = false;
    this.error.set('');
    this.busy.set(true);
    try {
      if (file.size > 2_000_000 || !file.name.toLowerCase().endsWith('.csv'))
        throw Error();
      this.csv = new TextDecoder('utf-8', { fatal: true }).decode(
        await file.arrayBuffer()
      );
      this.fileName.set(file.name);
    } catch {
      this.error.set(this.text.invalidFile);
    } finally {
      this.busy.set(false);
    }
    if (this.csv && this.accountId) this.choicesChanged();
  }
  private payload(): BrokerImportInput {
    return {
      format: 'DIRECTA',
      accountId: this.accountId,
      csv: this.csv,
      symbols: this.symbols,
      links: this.links,
      excluded: this.excluded,
      useOperationDate: this.useOperationDate,
      confirmNegativeBalance: this.confirmNegativeBalance
    };
  }
  async loadPreview() {
    if (this.busy() || !this.csv || !this.accountId) return;
    clearTimeout(this.timer);
    this.busy.set(true);
    this.error.set('');
    this.invalidate();
    try {
      const response = await firstValueFrom(
        this.http
          .post<BrokerImportPreview>(
            '/api/v1/import/broker/preview',
            this.payload()
          )
          .pipe(takeUntilDestroyed(this.destroy))
      );
      if (this.alive) this.plan.set(response);
    } catch (error) {
      if (this.alive) this.showError(error);
    } finally {
      if (this.alive) this.busy.set(false);
    }
  }
  async commit() {
    if (this.ibkr || this.questrade) return;
    const plan = this.plan();
    if (
      this.busy() ||
      !this.confirmed ||
      !plan?.digest ||
      plan.errors.length ||
      !this.importableCount() ||
      (this.requiresNegative() && !this.confirmNegativeBalance)
    )
      return;
    clearTimeout(this.timer);
    this.busy.set(true);
    this.committing.set(true);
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
      this.committing.set(false);
      this.busy.set(false);
    }
  }
  private showError(error: unknown) {
    this.error.set(
      error instanceof HttpErrorResponse && error.status === 409
        ? this.text.previewAgain
        : error instanceof HttpErrorResponse && error.status === 403
          ? this.text.permission
          : this.text.loadError
    );
  }
  importableCount() {
    return (
      this.plan()?.summary?.importable ??
      this.plan()?.operations.filter(
        (op) => op.status !== 'BLOCKED' && op.status !== 'EXCLUDED'
      ).length ??
      0
    );
  }
  requiresNegative() {
    return Number(this.plan()?.minimumBalance ?? 0) < 0;
  }
  diagnostic(code: BrokerDiagnosticCode) {
    return this.text[code];
  }
  resolutionStatus(status: string) {
    return status === 'AUTOMATIC'
      ? this.text.automatic
      : status === 'CONFIRMED'
        ? this.text.confirmed
        : status === 'CONFIRMATION_REQUIRED'
          ? this.text.choose
          : this.text.unresolved;
  }
  rowStatus(status: string) {
    return status === 'NEW'
      ? this.text.new
      : status === 'DUPLICATE'
        ? this.text.existing
        : status === 'EXCLUDED'
          ? this.text.excluded
          : this.text.blocked;
  }
  operationType(kind: string) {
    return (
      (
        {
          BUY: this.text.buy,
          SELL: this.text.sell,
          DIVIDEND: this.text.dividend,
          FEE: this.text.fee,
          TAX: this.text.tax,
          DEPOSIT: this.text.deposit,
          WITHDRAWAL: this.text.withdrawal,
          EXPENSE: this.text.expense
        } as Record<string, string>
      )[kind] ?? this.text.blocked
    );
  }
  filteredRows() {
    return (
      this.plan()?.rows.filter(
        (row) =>
          (this.statusFilter === 'ALL' || row.status === this.statusFilter) &&
          (this.typeFilter === 'ALL' || row.kind === this.typeFilter)
      ) ?? []
    );
  }
  types() {
    return Object.keys(this.plan()?.counts ?? {});
  }
  pendingCosts() {
    return (
      this.plan()?.costAssociations?.filter((cost) => !cost.targetId) ?? []
    );
  }
  matchedCosts() {
    return (
      this.plan()?.costAssociations?.filter((cost) => !!cost.targetId) ?? []
    );
  }
  costTarget(cost: BrokerCostAssociation) {
    return this.plan()?.operations.find((op) => op.id === cost.targetId);
  }
  includeOperation(id: string, include: boolean) {
    this.excluded = include
      ? this.excluded.filter((value) => value !== id)
      : [...new Set([...this.excluded, id])];
    this.choicesChanged();
  }
  rowMessage(row: BrokerSourceRow & { diagnosticCode?: BrokerDiagnosticCode }) {
    return row.diagnosticCode ? this.diagnostic(row.diagnosticCode) : '';
  }
}
