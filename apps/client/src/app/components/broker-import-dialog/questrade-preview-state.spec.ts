import { QuestradePreviewState } from './questrade-preview-state';
import type {
  QuestradePreviewTransport,
  QuestradeView
} from './questrade-preview-state';

const view = (): QuestradeView => ({
  format: 'QUESTRADE_ACCOUNT_ACTIVITY',
  executionAllowed: false,
  groups: [],
  report: { rows: [] },
  unassignedLines: [],
  selection: null
});
const file = (name = 'report.csv', content = 'CSV') => ({
  name,
  size: content.length,
  arrayBuffer: async () => new TextEncoder().encode(content).buffer
});
const state = () => {
  const s = new QuestradePreviewState();
  s.request = { csv: 'CSV' };
  return s;
};
const transport: QuestradePreviewTransport = async () => ({ preview: view() });

describe('Questrade preview state', () => {
  it('accepts UTF-8 CSV without interpreting financial data', async () => {
    const s = state();
    await s.readFile(file('REPORT.CSV', 'é'));
    expect(s.request.csv).toBe('é');
    expect(s.fileName).toBe('REPORT.CSV');
    s.selectGroup('a');
    expect(s.fileName).toBe('REPORT.CSV');
  });
  it('rejects xlsx and clears old choices', async () => {
    const s = state();
    s.selectGroup('a');
    await s.readFile(file('report.xlsx'));
    expect(s.request).toEqual({ csv: '' });
    expect(s.error).toBe('FILE');
    expect(s.fileName).toBe('');
  });
  it('rejects oversized files before reading', async () => {
    const s = state();
    const f = { ...file(), size: 2_000_001, arrayBuffer: jest.fn() };
    await s.readFile(f);
    expect(f.arrayBuffer).not.toHaveBeenCalled();
    expect(s.error).toBe('FILE');
  });
  it('rejects malformed UTF-8', async () => {
    const s = state();
    await s.readFile({
      ...file(),
      arrayBuffer: async () => new Uint8Array([255]).buffer
    });
    expect(s.error).toBe('FILE');
  });
  it('loads read-only overview', async () => {
    const s = state();
    await s.refresh(transport);
    expect(s.response?.preview.executionAllowed).toBe(false);
    expect(s.busy).toBe(false);
  });
  it('clears choices and date confirmation on group change', () => {
    const s = state();
    s.selectGroup('a');
    s.selectAccount('x');
    s.choose('i', 'l');
    s.exclude('r', true);
    s.datePolicy(true);
    s.selectGroup('b');
    expect(s.request).toEqual({ csv: 'CSV', groupKey: 'b' });
  });
  it('clears choices on account change', () => {
    const s = state();
    s.selectGroup('a');
    s.selectAccount('x');
    s.choose('i', 'l');
    s.selectAccount('y');
    expect(s.request).toEqual({ csv: 'CSV', groupKey: 'a', accountId: 'y' });
  });
  it('invalidates a previous response on any choice', async () => {
    const s = state();
    await s.refresh(transport);
    s.datePolicy(true);
    expect(s.response).toBeNull();
  });
  it('ignores a stale response after selecting another group', async () => {
    const s = state();
    let resolve!: (value: { preview: QuestradeView }) => void;
    const pending = s.refresh(
      () =>
        new Promise((r) => {
          resolve = r;
        })
    );
    s.selectGroup('b');
    resolve({ preview: view() });
    await pending;
    expect(s.response).toBeNull();
    expect(s.request.groupKey).toBe('b');
  });
  it('ignores a late response after disposal', async () => {
    const s = state();
    let resolve!: (value: { preview: QuestradeView }) => void;
    const pending = s.refresh(
      () =>
        new Promise((r) => {
          resolve = r;
        })
    );
    s.dispose();
    resolve({ preview: view() });
    await pending;
    expect(s.response).toBeNull();
    expect(s.request.csv).toBe('');
  });
  it('rejects mismatched group responses', async () => {
    const s = state();
    s.selectGroup('b');
    await s.refresh(transport);
    expect(s.error).toBe('PREVIEW');
    expect(s.response).toBeNull();
  });
  it('does not expose failed previews', async () => {
    const s = state();
    await s.refresh(async () => {
      throw Error('private data');
    });
    expect(s.error).toBe('PREVIEW');
    expect(s.response).toBeNull();
  });
  it('deduplicates explicit exclusions', () => {
    const s = state();
    s.exclude('r', true);
    s.exclude('r', true);
    expect(s.request.excluded).toEqual(['r']);
    s.exclude('r', false);
    expect(s.request.excluded).toEqual([]);
  });
  it('clears instrument choice explicitly', () => {
    const s = state();
    s.choose('i', 'l');
    s.choose('i', '');
    expect(s.request.symbols).toEqual({});
  });
});
