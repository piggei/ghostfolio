import type {
  QuestradePreviewRequest,
  QuestradePreviewTransport
} from '@ghostfolio/common/interfaces/questrade-preview.interface';
import { isQuestradePreviewResponse } from '@ghostfolio/common/questrade-preview-validation';

export type {
  QuestradePreviewRequest,
  QuestradePreviewTransport,
  QuestradeView,
  QuestradeExecutionView
} from '@ghostfolio/common/interfaces/questrade-preview.interface';

export class QuestradePreviewState {
  private generation = 0;
  private disposed = false;
  request: QuestradePreviewRequest = { csv: '' };
  response: Awaited<ReturnType<QuestradePreviewTransport>> | null = null;
  busy = false;
  fileName = '';
  error: 'FILE' | 'PREVIEW' | null = null;
  private catalog = new Map<string, string>();
  private results = new Map<
    number,
    { sourceLine: number; status: string; net: string }
  >();
  httpStatus: number | null = null;
  page = 0;
  constructor(private readonly changed: () => void = () => undefined) {}
  private invalidate() {
    this.generation++;
    this.response = null;
    this.busy = false;
    this.error = null;
    this.httpStatus = null;
    this.page = 0;
    this.catalog.clear();
    this.results.clear();
  }
  dispose() {
    this.disposed = true;
    this.fileName = '';
    this.invalidate();
    this.request = { csv: '' };
  }
  async readFile(file: Pick<File, 'name' | 'size' | 'arrayBuffer'>) {
    if (this.disposed) return;
    this.invalidate();
    this.request = { csv: '' };
    this.fileName = '';
    const generation = this.generation;
    this.busy = true;
    this.changed();
    try {
      if (file.size > 2_000_000 || !file.name.toLowerCase().endsWith('.csv'))
        throw Error();
      const bytes = await file.arrayBuffer();
      if (bytes.byteLength > 2_000_000) throw Error();
      const csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (!csv.trim()) throw Error();
      if (generation === this.generation) {
        this.request = { csv };
        this.fileName = file.name;
      }
    } catch {
      if (generation === this.generation) this.error = 'FILE';
    } finally {
      if (generation === this.generation) {
        this.busy = false;
        this.changed();
      }
    }
  }
  selectGroup(groupKey: string) {
    this.invalidate();
    this.request = { csv: this.request.csv, ...(groupKey ? { groupKey } : {}) };
    this.changed();
  }
  selectAccount(accountId: string) {
    this.invalidate();
    this.request = {
      csv: this.request.csv,
      groupKey: this.request.groupKey,
      ...(accountId ? { accountId } : {})
    };
    this.changed();
  }
  choose(key: string, value: string) {
    const symbols = { ...this.request.symbols };
    if (value) symbols[key] = value;
    else delete symbols[key];
    this.invalidate();
    this.request = { ...this.request, symbols };
    this.changed();
  }
  exclude(key: string, excluded: boolean) {
    const keys = new Set(this.request.excluded ?? []);
    if (excluded) keys.add(key);
    else keys.delete(key);
    this.invalidate();
    this.request = { ...this.request, excluded: [...keys].sort() };
    this.changed();
  }
  datePolicy(value: boolean) {
    this.invalidate();
    this.request = { ...this.request, useOperationDate: value };
    this.changed();
  }
  async refresh(transport: QuestradePreviewTransport) {
    if (this.disposed || !this.request.csv || this.busy) return;
    this.invalidate();
    const generation = this.generation;
    const request = {
      ...this.request,
      symbols: { ...this.request.symbols },
      excluded: [...(this.request.excluded ?? [])]
    };
    this.busy = true;
    this.changed();
    try {
      const result = await transport(request);
      if (generation !== this.generation) return;
      if (!isQuestradePreviewResponse(result)) throw Error();
      if (
        result.preview.format !== 'QUESTRADE_ACCOUNT_ACTIVITY' ||
        result.preview.executionAllowed !== false ||
        (result.preview.selection?.groupKey ?? undefined) !==
          request.groupKey ||
        (result.preview.selection?.account &&
          result.preview.selection.account.id !== request.accountId) ||
        (result.execution &&
          (result.execution.executionAllowed !== false ||
            !result.preview.selection?.selectionComplete))
      )
        throw Error();
      this.response = result;
      this.catalog = new Map(
        result.preview.selection?.catalog.map((entry) => [
          entry.key,
          entry.status
        ])
      );
      this.results = new Map(
        result.execution?.reconciliation.results.map((entry) => [
          entry.sourceLine,
          entry
        ])
      );
      if (result.resolution)
        this.request = {
          ...this.request,
          resolution: { token: result.resolution.token }
        };
      else {
        const request = { ...this.request };
        delete request.resolution;
        this.request = request;
      }
    } catch (error) {
      if (generation === this.generation) {
        this.error = 'PREVIEW';
        if (
          error &&
          typeof error === 'object' &&
          'status' in error &&
          typeof error.status === 'number'
        ) {
          this.httpStatus = error.status;
          if (error.status === 409) {
            const request = { ...this.request };
            delete request.resolution;
            delete request.symbols;
            this.request = request;
          }
        }
      }
    } finally {
      if (generation === this.generation) {
        this.busy = false;
        this.changed();
      }
    }
  }
  resolutionNext(retry = false) {
    const token = this.request.resolution?.token;
    if (!token || this.disposed || this.busy) return;
    this.invalidate();
    this.request = {
      ...this.request,
      resolution: { token, action: retry ? 'RETRY' : 'NEXT' }
    };
    this.changed();
  }
  catalogStatus(key: string) {
    return this.catalog.get(key);
  }
  resultFor(line: number) {
    return this.results.get(line);
  }
  rows() {
    return (
      this.response?.preview.report.rows.filter(
        (row) =>
          !this.request.groupKey ||
          row.groupKey === this.request.groupKey ||
          !row.groupKey
      ) ?? []
    );
  }
  pageCount() {
    return Math.max(1, Math.ceil(this.rows().length / 100));
  }
  visibleRows() {
    return this.rows().slice(this.page * 100, (this.page + 1) * 100);
  }
  setPage(page: number) {
    this.page = Math.max(0, Math.min(this.pageCount() - 1, page));
    this.changed();
  }
}
