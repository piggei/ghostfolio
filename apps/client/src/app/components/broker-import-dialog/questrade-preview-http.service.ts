import type {
  QuestradePreviewRequest,
  QuestradePreviewResponse
} from '@ghostfolio/common/interfaces/questrade-preview.interface';
import { isQuestradePreviewResponse } from '@ghostfolio/common/questrade-preview-validation';

import { HttpClient } from '@angular/common/http';
import { DestroyRef, Injectable, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { firstValueFrom, timeout } from 'rxjs';

@Injectable({ providedIn: 'root' })
export class QuestradePreviewHttpService {
  private readonly http = inject(HttpClient);
  async execute(
    input: QuestradePreviewRequest,
    digest: string,
    confirmNegativeBalance: boolean
  ) {
    const value = await firstValueFrom(
      this.http.post<{ receipt?: { imported: number } }>(
        '/api/v1/import/broker/questrade/execute',
        { ...input, digest, confirmNegativeBalance }
      )
    );
    if (
      !value.receipt ||
      !Number.isSafeInteger(value.receipt.imported) ||
      value.receipt.imported < 0
    )
      throw new Error('Invalid Questrade receipt');
    return value.receipt;
  }
  async preview(
    input: QuestradePreviewRequest,
    destroy: DestroyRef
  ): Promise<QuestradePreviewResponse> {
    const value = await firstValueFrom(
      this.http
        .post<unknown>('/api/v1/import/broker/questrade/preview', input)
        .pipe(timeout(55_000), takeUntilDestroyed(destroy))
    );
    if (!isQuestradePreviewResponse(value))
      throw new Error('Invalid Questrade preview response');
    return value;
  }
}
