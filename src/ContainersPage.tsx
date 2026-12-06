import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { Container, ContainerLine, ContainerStatus, LineCountUnit, StockItem, StockItemUnit } from './types';
import { Button, Card, Modal, Spinner, TrashIcon, SearchIcon } from './components';
import { useAuth } from './App';
import { itemsStore } from './services/itemsStore';
import { containerService, ReceiveIssue } from './services/containerService';
import { exportService } from './services';
import { toLocalDateKey } from './utils/date';
import {
  COUNT_IN_LABEL, discrepancyOf, emptyLine, findExactItem, lineSizes, parsePastedRows,
  rowsToLines, suggestSimilarItems, toPieces
} from './utils/containerImport';

// ---------- shared styles ----------

const control =
  'block w-full h-9 px-3 rounded-md border border-secondary-300 bg-white text-sm text-secondary-900 placeholder-secondary-400 ' +
  'focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-primary-500 disabled:bg-secondary-50 disabled:text-secondary-500';
const numberControl = `${control} text-right tabular-nums`;

// Desktop column layout for container lines (mobile stacks into a labelled card)
const LINE_GRID = 'md:grid-cols-[minmax(0,2.4fr)_minmax(0,1.7fr)_7.5rem_6rem_6rem_8.5rem_2.25rem]';

const formatDate = (iso?: string) => (iso ? new Date(iso).toLocaleDateString() : '—');
const numOrNull = (v: string): number | null => (v.trim() === '' || isNaN(Number(v)) ? null : Number(v));
const isBlankLine = (l: ContainerLine) => !l.name.trim() && l.expectedQty === null && l.receivedQty === null;
const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

// ---------- small presentational pieces ----------

const StatusBadge: React.FC<{ status: ContainerStatus }> = ({ status }) => (
  <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
    status === ContainerStatus.RECEIVED ? 'bg-green-100 text-green-800' : 'bg-yellow-100 text-yellow-800'
  }`}>
    {status === ContainerStatus.RECEIVED ? 'Received' : 'Draft'}
  </span>
);

const Field: React.FC<{ label: string; required?: boolean; children: React.ReactNode }> = ({ label, required, children }) => (
  <label className="block">
    <span className="block mb-1 text-sm font-medium text-secondary-700">
      {label}{required && <span className="text-red-500"> *</span>}
    </span>
    {children}
  </label>
);

// Label shown above a value on phones only (desktop uses the column header)
const MobileLabel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="block mb-1 text-xs font-medium text-secondary-500 md:hidden">{children}</span>
);

const Difference: React.FC<{ diff: number | null; unit: LineCountUnit }> = ({ diff, unit }) => {
  if (diff === null) return <span className="text-sm text-secondary-400">—</span>;
  if (diff === 0) return <span className="text-sm font-medium text-green-700">Matches</span>;
  return (
    <span className={`text-sm font-medium ${diff < 0 ? 'text-red-600' : 'text-orange-600'}`}>
      {diff > 0 ? '+' : '−'}{Math.abs(diff)} {COUNT_IN_LABEL[unit]} {diff < 0 ? 'short' : 'extra'}
    </span>
  );
};

const Stat: React.FC<{ label: string; value: number; tone?: 'default' | 'red' | 'orange' | 'purple' }> = ({ label, value, tone = 'default' }) => {
  const color = { default: 'text-secondary-900', red: 'text-red-600', orange: 'text-orange-600', purple: 'text-purple-700' }[tone];
  return (
    <div className="bg-white rounded-lg shadow px-4 py-3">
      <div className={`text-2xl font-semibold tabular-nums ${value ? color : 'text-secondary-900'}`}>{value}</div>
      <div className="text-sm text-secondary-500">{label}</div>
    </div>
  );
};

// ======================= List =======================

type StatusFilter = 'ALL' | ContainerStatus;

const ContainerList: React.FC = () => {
  const navigate = useNavigate();
  const [containers, setContainers] = useState<Container[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');

  useEffect(() => {
    containerService.listContainers()
      .then(setContainers)
      .catch(e => setError(
        (e as { code?: string })?.code === 'permission-denied'
          ? 'Access to containers is blocked by the Firestore security rules. Publish the "containers" rule, then reload this page.'
          : e instanceof Error ? e.message : 'Failed to load containers'
      ))
      .finally(() => setIsLoading(false));
  }, []);

  const visible = containers.filter(c => {
    if (statusFilter !== 'ALL' && c.status !== statusFilter) return false;
    const q = search.trim().toLowerCase();
    return !q || c.reference.toLowerCase().includes(q) || c.supplier.toLowerCase().includes(q) ||
      c.lines.some(l => l.name.toLowerCase().includes(q));
  });

  const counts = {
    ALL: containers.length,
    [ContainerStatus.DRAFT]: containers.filter(c => c.status === ContainerStatus.DRAFT).length,
    [ContainerStatus.RECEIVED]: containers.filter(c => c.status === ContainerStatus.RECEIVED).length
  };

  const dateText = (c: Container) =>
    c.status === ContainerStatus.RECEIVED ? `Received ${formatDate(c.receivedAt)}`
      : c.expectedArrival ? `Expected ${formatDate(c.expectedArrival)}` : 'No arrival date';

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-secondary-900">Containers</h1>
          <p className="mt-1 text-sm text-secondary-600">Prepare incoming shipments, count them on arrival and receive them into stock.</p>
        </div>
        <Button onClick={() => navigate('/containers/new')} className="w-full sm:w-auto">New container</Button>
      </div>

      <Card>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <span className="absolute inset-y-0 left-0 flex items-center pl-3 text-secondary-400 pointer-events-none"><SearchIcon /></span>
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search container number, supplier or item" className={`${control} pl-9`} />
          </div>
          <div className="flex gap-1 rounded-md bg-secondary-100 p-1 text-sm">
            {(['ALL', ContainerStatus.DRAFT, ContainerStatus.RECEIVED] as StatusFilter[]).map(f => (
              <button
                key={f}
                onClick={() => setStatusFilter(f)}
                className={`flex-1 sm:flex-none px-3 py-1.5 rounded font-medium transition-colors ${
                  statusFilter === f ? 'bg-white text-secondary-900 shadow-sm' : 'text-secondary-600 hover:text-secondary-900'
                }`}
              >
                {f === 'ALL' ? 'All' : f === ContainerStatus.DRAFT ? 'Drafts' : 'Received'} <span className="text-secondary-400">{counts[f]}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4">
          {isLoading ? (
            <div className="py-10"><Spinner /></div>
          ) : error ? (
            <p className="rounded-md bg-red-50 border border-red-200 p-3 text-sm text-red-800">{error}</p>
          ) : visible.length === 0 ? (
            <div className="py-12 text-center">
              <p className="text-secondary-900 font-medium">{containers.length ? 'No containers match.' : 'No containers yet'}</p>
              {!containers.length && <p className="mt-1 text-sm text-secondary-500">Create one to start recording an import.</p>}
            </div>
          ) : (
            <>
              {/* Phones: cards */}
              <ul className="space-y-3 md:hidden">
                {visible.map(c => (
                  <li key={c.id}>
                    <button onClick={() => navigate(`/containers/${c.id}`)} className="w-full text-left rounded-lg border border-secondary-200 p-4 hover:bg-secondary-50">
                      <div className="flex items-start justify-between gap-3">
                        <span className="font-medium text-secondary-900 break-all">{c.reference || 'No number'}</span>
                        <StatusBadge status={c.status} />
                      </div>
                      <p className="mt-1 text-sm text-secondary-600">{c.supplier || 'No supplier'}</p>
                      <p className="mt-2 text-sm text-secondary-500">
                        {plural(c.lineCount, 'line')}
                        {c.discrepancyCount > 0 && <span className="text-red-600"> · {plural(c.discrepancyCount, 'discrepancy', 'discrepancies')}</span>}
                        {' · '}{dateText(c)}
                      </p>
                    </button>
                  </li>
                ))}
              </ul>

              {/* Tablets and up: table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="min-w-full text-sm">
                  <thead>
                    <tr className="border-b border-secondary-200 text-left text-xs font-medium uppercase tracking-wider text-secondary-500">
                      <th className="py-3 pr-4">Container</th>
                      <th className="py-3 pr-4">Supplier</th>
                      <th className="py-3 pr-4">Status</th>
                      <th className="py-3 pr-4 text-right">Lines</th>
                      <th className="py-3 pr-4 text-right">Discrepancies</th>
                      <th className="py-3">Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-secondary-100">
                    {visible.map(c => (
                      <tr key={c.id} onClick={() => navigate(`/containers/${c.id}`)} className="cursor-pointer hover:bg-secondary-50">
                        <td className="py-3 pr-4 font-medium text-primary-700">{c.reference || 'No number'}</td>
                        <td className="py-3 pr-4 text-secondary-700">{c.supplier || '—'}</td>
                        <td className="py-3 pr-4"><StatusBadge status={c.status} /></td>
                        <td className="py-3 pr-4 text-right tabular-nums">{c.lineCount}</td>
                        <td className={`py-3 pr-4 text-right tabular-nums ${c.discrepancyCount ? 'text-red-600 font-medium' : 'text-secondary-400'}`}>{c.discrepancyCount || '—'}</td>
                        <td className="py-3 text-secondary-600">{dateText(c)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {containers.length >= 50 && <p className="mt-3 text-xs text-secondary-500">Showing the 50 most recent containers.</p>}
            </>
          )}
        </div>
      </Card>
    </div>
  );
};

// ======================= Editor / detail =======================

interface Draft {
  id?: string;
  reference: string;
  supplier: string;
  expectedArrival: string;
  notes: string;
  lines: ContainerLine[];
}

const ContainerEditor: React.FC<{ containerId: string }> = ({ containerId }) => {
  const navigate = useNavigate();
  const { currentUser } = useAuth();
  const isNew = containerId === 'new';

  const [items, setItems] = useState<StockItem[]>([]);
  const [container, setContainer] = useState<Container | null>(null);
  const [draft, setDraft] = useState<Draft>({ reference: '', supplier: '', expectedArrival: '', notes: '', lines: [emptyLine()] });
  const [isLoading, setIsLoading] = useState(!isNew);
  const [isSaving, setIsSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [focusLineId, setFocusLineId] = useState<string | null>(null);

  const [showPaste, setShowPaste] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [showCopy, setShowCopy] = useState(false);
  const [previous, setPrevious] = useState<Container[] | null>(null);
  const [showReceive, setShowReceive] = useState(false);
  const [receiveDate, setReceiveDate] = useState(toLocalDateKey());
  const [isReceiving, setIsReceiving] = useState(false);
  const [receiveProgress, setReceiveProgress] = useState('');
  const [showDelete, setShowDelete] = useState(false);

  useEffect(() => itemsStore.subscribe(setItems), []);

  useEffect(() => {
    if (isNew) return;
    containerService.getContainer(containerId)
      .then(c => {
        if (!c) { setMessage({ type: 'error', text: 'Container not found.' }); return; }
        setContainer(c);
        setDraft({
          id: c.id, reference: c.reference, supplier: c.supplier, expectedArrival: c.expectedArrival, notes: c.notes,
          lines: c.status === ContainerStatus.DRAFT ? [...c.lines, emptyLine()] : c.lines
        });
      })
      .catch(e => setMessage({ type: 'error', text: e instanceof Error ? e.message : 'Failed to load container.' }))
      .finally(() => setIsLoading(false));
  }, [containerId, isNew]);

  // Warn before closing the tab with unsaved changes
  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const itemsById = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);
  const activeItems = useMemo(() => items.filter(i => !i.archived), [items]);
  const readOnly = container?.status === ContainerStatus.RECEIVED;
  const realLines = draft.lines.filter(l => !isBlankLine(l));

  // ---------- editing ----------

  const update = (patch: Partial<Draft>) => { setDraft(d => ({ ...d, ...patch })); setDirty(true); };

  const withTrailingBlank = (lines: ContainerLine[]) =>
    lines.length && !isBlankLine(lines[lines.length - 1]) ? [...lines, emptyLine()] : lines.length ? lines : [emptyLine()];

  const updateLine = (id: string, patch: Partial<ContainerLine>) => {
    setDraft(d => ({ ...d, lines: withTrailingBlank(d.lines.map(l => (l.id === id ? { ...l, ...patch } : l))) }));
    setDirty(true);
  };

  // Typing a name links to an existing item on an exact match; anything else is a new item
  const setLineName = (line: ContainerLine, name: string) => {
    const match = findExactItem(name, activeItems);
    updateLine(line.id, match
      ? { name, itemId: match.id, unit: undefined, packingPerUnit: undefined, cartonSize: undefined, boxSize: undefined }
      : { name, itemId: null, unit: line.unit ?? StockItemUnit.PCS, packingPerUnit: line.packingPerUnit ?? 1 });
  };

  const linkToItem = (line: ContainerLine, item: StockItem) =>
    updateLine(line.id, { name: item.name, itemId: item.id, unit: undefined, packingPerUnit: undefined, cartonSize: undefined, boxSize: undefined });

  const removeLine = (id: string) => {
    setDraft(d => ({ ...d, lines: withTrailingBlank(d.lines.filter(l => l.id !== id)) }));
    setDirty(true);
  };

  const addLine = () => {
    const line = emptyLine();
    setDraft(d => ({ ...d, lines: [...d.lines.filter(l => !isBlankLine(l)), line] }));
    setFocusLineId(line.id);
  };

  const onRowKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); addLine(); }
  };

  const appendLines = (lines: ContainerLine[]) => {
    setDraft(d => ({ ...d, lines: [...d.lines.filter(l => !isBlankLine(l)), ...lines, emptyLine()] }));
    setDirty(true);
  };

  const parsed = useMemo(() => parsePastedRows(pasteText), [pasteText]);

  const applyPaste = () => {
    appendLines(rowsToLines(parsed.rows, activeItems));
    setPasteText('');
    setShowPaste(false);
  };

  const openCopy = async () => {
    setShowCopy(true);
    if (!previous) {
      try {
        setPrevious((await containerService.listContainers(20)).filter(c => c.id !== draft.id));
      } catch {
        setPrevious([]);
      }
    }
  };

  const copyFrom = (source: Container) => {
    appendLines(source.lines.map(l => {
      const known = l.itemId ? itemsById.get(l.itemId) : undefined;
      return {
        ...emptyLine(),
        itemId: known ? known.id : null,
        name: known?.name ?? l.name,
        unit: known ? undefined : l.unit,
        packingPerUnit: known ? undefined : l.packingPerUnit,
        cartonSize: known ? undefined : l.cartonSize,
        boxSize: known ? undefined : l.boxSize,
        countIn: l.countIn,
        expectedQty: l.expectedQty
      };
    }));
    setShowCopy(false);
  };

  const unfilledCount = realLines.filter(l => l.receivedQty === null && l.expectedQty !== null).length;
  const fillReceivedFromExpected = () => {
    setDraft(d => ({ ...d, lines: d.lines.map(l => (l.receivedQty === null && l.expectedQty !== null ? { ...l, receivedQty: l.expectedQty } : l)) }));
    setDirty(true);
  };

  const lineKey = (l: ContainerLine) => `${l.itemId ?? l.name.trim().toLowerCase().replace(/\s+/g, ' ')}|${l.countIn}`;
  const hasDuplicates = new Set(realLines.map(lineKey)).size < realLines.length;
  const mergeDuplicates = () => {
    setDraft(d => {
      const merged: ContainerLine[] = [];
      const byKey = new Map<string, ContainerLine>();
      for (const l of d.lines.filter(x => !isBlankLine(x))) {
        const existing = byKey.get(lineKey(l));
        if (existing) {
          existing.expectedQty = existing.expectedQty === null && l.expectedQty === null ? null : (existing.expectedQty ?? 0) + (l.expectedQty ?? 0);
          existing.receivedQty = existing.receivedQty === null && l.receivedQty === null ? null : (existing.receivedQty ?? 0) + (l.receivedQty ?? 0);
        } else {
          const copy = { ...l };
          byKey.set(lineKey(l), copy);
          merged.push(copy);
        }
      }
      return { ...d, lines: [...merged, emptyLine()] };
    });
    setDirty(true);
  };

  // ---------- saving / receiving ----------

  const save = async (options: { navigateToNew?: boolean } = { navigateToNew: true }): Promise<string | null> => {
    if (!currentUser) return null;
    if (!draft.reference.trim()) {
      setMessage({ type: 'error', text: 'Enter the container or shipment number before saving.' });
      return null;
    }
    setIsSaving(true);
    setMessage(null);
    try {
      const id = await containerService.saveDraft(draft, currentUser.id);
      setDirty(false);
      setMessage({ type: 'success', text: 'Draft saved.' });
      if (!draft.id) {
        setDraft(d => ({ ...d, id }));
        if (options.navigateToNew) navigate(`/containers/${id}`, { replace: true });
      }
      return id;
    } catch (e) {
      setMessage({ type: 'error', text: e instanceof Error ? e.message : 'Failed to save.' });
      return null;
    } finally {
      setIsSaving(false);
    }
  };

  const issues: ReceiveIssue[] = useMemo(
    () => (readOnly ? [] : containerService.validateForReceive(realLines, items)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draft.lines, items, readOnly]
  );

  const stats = useMemo(() => ({
    lines: realLines.length,
    newItems: realLines.filter(l => !l.itemId && !findExactItem(l.name, activeItems)).length,
    short: realLines.filter(l => (discrepancyOf(l) ?? 0) < 0).length,
    extra: realLines.filter(l => (discrepancyOf(l) ?? 0) > 0).length
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [draft.lines, activeItems]);

  const receive = async () => {
    if (!currentUser) return;
    setIsReceiving(true);
    setMessage(null);
    try {
      const id = await save({ navigateToNew: false });
      if (!id) return;
      const [y, m, d] = receiveDate.split('-').map(Number);
      const now = new Date();
      const date = receiveDate === toLocalDateKey(now) ? now : new Date(y, m - 1, d, 12, 0, 0);
      const done = await containerService.receive(id, currentUser.id, date, setReceiveProgress);
      setContainer(done);
      setDraft(dr => ({ ...dr, lines: done.lines }));
      setDirty(false);
      setShowReceive(false);
      setMessage({ type: 'success', text: `Container received. ${plural(done.lines.filter(l => (l.receivedPieces ?? 0) > 0).length, 'line')} added to stock.` });
      if (isNew) navigate(`/containers/${id}`, { replace: true });
    } catch (e) {
      setMessage({ type: 'error', text: `Receiving stopped: ${e instanceof Error ? e.message : 'unknown error'}. Lines already received are kept; run Receive again to finish.` });
    } finally {
      setIsReceiving(false);
      setReceiveProgress('');
    }
  };

  const remove = async () => {
    if (!draft.id) { navigate('/containers'); return; }
    try {
      await containerService.deleteDraft(draft.id);
      setDirty(false);
      navigate('/containers');
    } catch (e) {
      setMessage({ type: 'error', text: e instanceof Error ? e.message : 'Failed to delete.' });
    }
  };

  const exportCsv = () => {
    const rows = realLines.map(l => ({
      item: itemsById.get(l.itemId ?? '')?.name ?? l.name,
      countIn: COUNT_IN_LABEL[l.countIn],
      expected: l.expectedQty ?? '',
      received: l.receivedQty ?? '',
      difference: discrepancyOf(l) ?? '',
      piecesAddedToStock: l.receivedPieces ?? ''
    }));
    exportService.downloadFile(
      `container_${(draft.reference || 'draft').replace(/[^\w-]+/g, '_')}.csv`,
      exportService.convertToCSV(rows, ['item', 'countIn', 'expected', 'received', 'difference', 'piecesAddedToStock'])
    );
  };

  if (isLoading) return <div className="flex justify-center py-16"><Spinner size="lg" /></div>;

  const subtitle = readOnly
    ? `Received ${formatDate(container?.receivedAt)}${draft.supplier ? ` · ${draft.supplier}` : ''}`
    : isNew ? 'Enter the shipment details and the items it contains.'
      : `Draft${draft.supplier ? ` · ${draft.supplier}` : ''}${draft.expectedArrival ? ` · expected ${formatDate(draft.expectedArrival)}` : ''}`;

  return (
    <div className="space-y-6">
      <datalist id="stock-item-names">
        {activeItems.map(i => <option key={i.id} value={i.name} />)}
      </datalist>

      {/* Header */}
      <div>
        <Link to="/containers" className="text-sm font-medium text-primary-600 hover:text-primary-700">← Containers</Link>
        <div className="mt-2 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-2xl font-bold text-secondary-900 break-all">{isNew ? 'New container' : draft.reference || 'Container'}</h1>
              {container && <StatusBadge status={container.status} />}
            </div>
            <p className="mt-1 text-sm text-secondary-600">{subtitle}</p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:shrink-0">
            {readOnly ? (
              <Button variant="secondary" onClick={exportCsv} className="w-full sm:w-auto">Download CSV</Button>
            ) : (
              <>
                <Button variant="secondary" onClick={() => save()} isLoading={isSaving} className="w-full sm:w-auto">Save draft</Button>
                <Button onClick={() => setShowReceive(true)} disabled={realLines.length === 0} className="w-full sm:w-auto">Receive into stock</Button>
              </>
            )}
          </div>
        </div>
      </div>

      {message && (
        <div className={`rounded-md border p-3 text-sm ${message.type === 'success' ? 'bg-green-50 border-green-200 text-green-800' : 'bg-red-50 border-red-200 text-red-800'}`}>
          {message.text}
        </div>
      )}

      {/* Details */}
      <Card title="Shipment details">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Container / shipment no." required>
            <input className={control} value={draft.reference} disabled={readOnly} placeholder="e.g. MSKU1234567" onChange={e => update({ reference: e.target.value })} />
          </Field>
          <Field label="Supplier">
            <input className={control} value={draft.supplier} disabled={readOnly} onChange={e => update({ supplier: e.target.value })} />
          </Field>
          <Field label="Expected arrival">
            <input type="date" className={control} value={draft.expectedArrival} disabled={readOnly} onChange={e => update({ expectedArrival: e.target.value })} />
          </Field>
          <Field label="Notes">
            <input className={control} value={draft.notes} disabled={readOnly} onChange={e => update({ notes: e.target.value })} />
          </Field>
        </div>
      </Card>

      {/* Summary */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="Lines" value={stats.lines} />
        <Stat label={readOnly ? 'Matched' : 'New items'} value={readOnly ? realLines.filter(l => discrepancyOf(l) === 0).length : stats.newItems} tone={readOnly ? 'default' : 'purple'} />
        <Stat label="Short" value={stats.short} tone="red" />
        <Stat label="Extra" value={stats.extra} tone="orange" />
      </div>

      {/* Lines */}
      <div className="bg-white shadow rounded-lg">
        <div className="flex flex-col gap-3 border-b border-secondary-200 px-4 py-4 sm:px-6 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h3 className="text-lg font-medium text-secondary-900">Items</h3>
            {!readOnly && (
              <p className="mt-0.5 text-sm text-secondary-500">
                Existing items are matched by name; anything else is created when you receive. Press Enter to add a row.
              </p>
            )}
          </div>
          {!readOnly && (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={() => setShowPaste(true)}>Paste from Excel</Button>
              <Button variant="secondary" size="sm" onClick={openCopy}>Copy previous</Button>
              {unfilledCount > 0 && (
                <Button variant="secondary" size="sm" onClick={fillReceivedFromExpected}>Fill received ({unfilledCount})</Button>
              )}
              {hasDuplicates && (
                <Button variant="secondary" size="sm" onClick={mergeDuplicates}>Merge duplicates</Button>
              )}
            </div>
          )}
        </div>

        {/* Column headers (desktop) */}
        <div className={`hidden md:grid ${LINE_GRID} gap-3 px-6 py-2 bg-secondary-50 text-xs font-medium uppercase tracking-wider text-secondary-500`}>
          <span>Item</span>
          <span>Unit / pack size</span>
          <span>Count in</span>
          <span className="text-right">Expected</span>
          <span className="text-right">Received</span>
          <span>Difference</span>
          <span className="sr-only">Remove</span>
        </div>

        <ul className="divide-y divide-secondary-100">
          {draft.lines.map(line => {
            const item = line.itemId ? itemsById.get(line.itemId) : undefined;
            const blank = isBlankLine(line);
            if (readOnly && blank) return null;
            const similar = !item && !readOnly && line.name.trim() ? suggestSimilarItems(line.name, activeItems) : [];
            const sizes = lineSizes(line, item);
            const pieces = readOnly ? line.receivedPieces ?? null : toPieces(line.receivedQty, line, item);
            const hasIssue = !blank && issues.some(i => i.lineId === line.id);

            if (blank) {
              return (
                <li key={line.id} className="px-4 py-3 sm:px-6">
                  <div className={`grid grid-cols-1 gap-3 ${LINE_GRID}`}>
                    <input
                      className={control}
                      list="stock-item-names"
                      value={line.name}
                      placeholder="Add an item…"
                      aria-label="Add an item"
                      autoFocus={focusLineId === line.id}
                      onChange={e => setLineName(line, e.target.value)}
                      onKeyDown={onRowKeyDown}
                    />
                  </div>
                </li>
              );
            }

            return (
              <li key={line.id} className={`px-4 py-4 sm:px-6 md:py-3 ${hasIssue ? 'bg-red-50/60' : ''}`}>
                <div className={`grid grid-cols-2 gap-3 ${LINE_GRID} md:items-start`}>
                  {/* Item */}
                  <div className="col-span-2 md:col-span-1 min-w-0">
                    <MobileLabel>Item</MobileLabel>
                    <div className="flex items-start gap-2">
                      {readOnly ? (
                        <span className="py-2 text-sm font-medium text-secondary-900 break-words">{item?.name ?? line.name}</span>
                      ) : (
                        <input
                          className={control}
                          list="stock-item-names"
                          value={line.name}
                          placeholder={blank ? 'Add an item…' : ''}
                          autoFocus={focusLineId === line.id}
                          onChange={e => setLineName(line, e.target.value)}
                          onKeyDown={onRowKeyDown}
                        />
                      )}
                      {!readOnly && !blank && (
                        <button type="button" onClick={() => removeLine(line.id)} aria-label="Remove line"
                          className="md:hidden h-9 w-9 shrink-0 inline-flex items-center justify-center rounded-md text-secondary-400 hover:text-red-600 hover:bg-red-50">
                          <TrashIcon />
                        </button>
                      )}
                    </div>
                    {!blank && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {readOnly && typeof line.stockBefore === 'number' ? (
                          <span className="text-xs text-secondary-500 tabular-nums">
                            Stock {line.stockBefore} → <span className="font-medium text-secondary-700">{line.stockBefore + (line.receivedPieces ?? 0)}</span>
                            {line.stockBefore === 0 && (line.receivedPieces ?? 0) > 0 ? ' (first stock)' : ''}
                          </span>
                        ) : item && !readOnly ? (
                          <span className="text-xs text-secondary-500">{item.quantity} in stock now</span>
                        ) : !readOnly && line.name.trim() ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-purple-100 text-purple-800">New item</span>
                        ) : null}
                        {similar.map(s => (
                          <button key={s.id} type="button" onClick={() => linkToItem(line, s)}
                            className="inline-flex items-center px-2 py-0.5 rounded border border-primary-200 text-xs text-primary-700 hover:bg-primary-50">
                            Use “{s.name}”
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Unit / pack size */}
                  <div className="col-span-2 md:col-span-1 min-w-0">
                    {!blank && <MobileLabel>Unit / pack size</MobileLabel>}
                    {blank ? null : item || readOnly ? (
                      <p className="py-2 text-sm text-secondary-600">
                        {item?.unit ?? line.unit}
                        {sizes.carton ? ` · carton ${sizes.carton}` : ''}
                        {sizes.box ? ` · box ${sizes.box}` : ''}
                      </p>
                    ) : (
                      <div className="grid grid-cols-3 gap-2">
                        <select className={control} value={line.unit ?? StockItemUnit.PCS} aria-label="Unit"
                          onChange={e => updateLine(line.id, { unit: e.target.value as StockItemUnit })}>
                          {Object.values(StockItemUnit).map(u => <option key={u} value={u}>{u}</option>)}
                        </select>
                        <input className={numberControl} type="number" min="0" placeholder="Ctn" aria-label="Pieces per carton" title="Pieces per carton"
                          value={line.cartonSize ?? ''} onChange={e => updateLine(line.id, { cartonSize: numOrNull(e.target.value) ?? undefined })} />
                        <input className={numberControl} type="number" min="0" placeholder="Box" aria-label="Pieces per box" title="Pieces per box"
                          value={line.boxSize ?? ''} onChange={e => updateLine(line.id, { boxSize: numOrNull(e.target.value) ?? undefined })} />
                      </div>
                    )}
                  </div>

                  {/* Count in */}
                  <div className="col-span-2 md:col-span-1">
                    {!blank && <MobileLabel>Count in</MobileLabel>}
                    {blank ? null : readOnly ? (
                      <p className="py-2 text-sm text-secondary-700">{COUNT_IN_LABEL[line.countIn]}</p>
                    ) : (
                      <select className={control} value={line.countIn} aria-label="Count in"
                        onChange={e => updateLine(line.id, { countIn: e.target.value as LineCountUnit })}>
                        <option value="PIECE">Pieces</option>
                        <option value="BOX" disabled={!sizes.box}>Boxes{sizes.box ? ` (${sizes.box})` : ''}</option>
                        <option value="CARTON" disabled={!sizes.carton}>Cartons{sizes.carton ? ` (${sizes.carton})` : ''}</option>
                      </select>
                    )}
                  </div>

                  {/* Expected */}
                  <div>
                    {!blank && <MobileLabel>Expected</MobileLabel>}
                    {readOnly ? (
                      <p className="py-2 text-sm text-right tabular-nums text-secondary-700">{line.expectedQty ?? '—'}</p>
                    ) : !blank && (
                      <input className={numberControl} type="number" min="0" aria-label="Expected quantity" value={line.expectedQty ?? ''}
                        onKeyDown={onRowKeyDown} onChange={e => updateLine(line.id, { expectedQty: numOrNull(e.target.value) })} />
                    )}
                  </div>

                  {/* Received */}
                  <div>
                    {!blank && <MobileLabel>Received</MobileLabel>}
                    {readOnly ? (
                      <p className="py-2 text-sm text-right tabular-nums font-medium text-secondary-900">{line.receivedQty ?? '—'}</p>
                    ) : !blank && (
                      <input className={numberControl} type="number" min="0" aria-label="Received quantity" value={line.receivedQty ?? ''}
                        onKeyDown={onRowKeyDown} onChange={e => updateLine(line.id, { receivedQty: numOrNull(e.target.value) })} />
                    )}
                  </div>

                  {/* Difference */}
                  <div className="col-span-2 md:col-span-1">
                    {!blank && (
                      <>
                        <MobileLabel>Difference</MobileLabel>
                        <div className="md:py-2">
                          <Difference diff={discrepancyOf(line)} unit={line.countIn} />
                          {pieces !== null && line.countIn !== 'PIECE' && (
                            <p className="text-xs text-secondary-500 tabular-nums">{pieces} pcs{readOnly ? ' added' : ''}</p>
                          )}
                        </div>
                      </>
                    )}
                  </div>

                  {/* Remove (desktop) */}
                  <div className="hidden md:flex justify-end">
                    {!readOnly && !blank && (
                      <button type="button" onClick={() => removeLine(line.id)} aria-label="Remove line"
                        className="h-9 w-9 inline-flex items-center justify-center rounded-md text-secondary-400 hover:text-red-600 hover:bg-red-50">
                        <TrashIcon />
                      </button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>

        {!readOnly && (
          <div className="flex items-center justify-between border-t border-secondary-200 px-4 py-3 sm:px-6">
            <Button variant="secondary" size="sm" onClick={addLine}>Add line</Button>
            <span className="text-xs text-secondary-500">{dirty ? 'Unsaved changes' : draft.id ? 'All changes saved' : ''}</span>
          </div>
        )}
      </div>

      {!readOnly && draft.id && (
        <div className="flex justify-end">
          <button className="text-sm font-medium text-red-600 hover:text-red-700" onClick={() => setShowDelete(true)}>Delete draft</button>
        </div>
      )}

      {/* Paste */}
      <Modal isOpen={showPaste} onClose={() => setShowPaste(false)} title="Paste from Excel" size="lg">
        <div className="space-y-4 text-sm">
          <p className="text-secondary-600">
            Copy the rows from Excel or Google Sheets with the <span className="font-medium text-secondary-900">item name</span> and{' '}
            <span className="font-medium text-secondary-900">quantity</span>, and optionally a unit (pcs, boxes, cartons). Quantities are added as{' '}
            <span className="font-medium text-secondary-900">Expected</span>. Lines copied from a PDF also work, one item per line.
          </p>
          <textarea
            className="block w-full h-48 p-3 rounded-md border border-secondary-300 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
            value={pasteText}
            onChange={e => setPasteText(e.target.value)}
            placeholder={'Latex Gloves\t200\tcartons\nPacking Tape\t50\nA4 Paper\t30\tboxes'}
            autoFocus
          />
          {pasteText.trim() && (
            <div className="rounded-md bg-secondary-50 border border-secondary-200 p-3 text-secondary-700">
              <p>
                <span className="font-medium text-secondary-900">{plural(parsed.rows.length, 'row')}</span> recognised
                {parsed.rows.length > 0 && <>: {parsed.rows.filter(r => findExactItem(r.name, activeItems)).length} existing, {parsed.rows.filter(r => !findExactItem(r.name, activeItems)).length} new</>}
              </p>
              {parsed.skipped.length > 0 && (
                <p className="mt-1 text-orange-700">{plural(parsed.skipped.length, 'row')} skipped (no quantity), e.g. “{parsed.skipped[0]}”</p>
              )}
            </div>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={() => setShowPaste(false)}>Cancel</Button>
            <Button onClick={applyPaste} disabled={parsed.rows.length === 0}>Add {parsed.rows.length > 0 ? plural(parsed.rows.length, 'line') : 'lines'}</Button>
          </div>
        </div>
      </Modal>

      {/* Copy previous */}
      <Modal isOpen={showCopy} onClose={() => setShowCopy(false)} title="Copy from a previous container">
        {!previous ? (
          <div className="py-6"><Spinner /></div>
        ) : previous.length === 0 ? (
          <p className="text-sm text-secondary-500">There are no previous containers yet.</p>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-secondary-600">Items and expected quantities are copied. Received quantities start empty.</p>
            <ul className="max-h-96 overflow-y-auto divide-y divide-secondary-100 rounded-md border border-secondary-200">
              {previous.map(c => (
                <li key={c.id}>
                  <button onClick={() => copyFrom(c)} className="w-full text-left px-4 py-3 hover:bg-secondary-50">
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-medium text-secondary-900 break-all">{c.reference || 'No number'}</span>
                      <StatusBadge status={c.status} />
                    </div>
                    <p className="text-sm text-secondary-500">{c.supplier || 'No supplier'} · {plural(c.lineCount, 'line')}</p>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Modal>

      {/* Receive */}
      <Modal isOpen={showReceive} onClose={() => !isReceiving && setShowReceive(false)} title="Receive into stock">
        <div className="space-y-4 text-sm">
          <dl className="grid grid-cols-2 gap-3">
            {[
              ['Lines', stats.lines, 'text-secondary-900'],
              ['New items', stats.newItems, 'text-purple-700'],
              ['Short', stats.short, stats.short ? 'text-red-600' : 'text-secondary-900'],
              ['Extra', stats.extra, stats.extra ? 'text-orange-600' : 'text-secondary-900']
            ].map(([label, value, color]) => (
              <div key={label as string} className="rounded-md bg-secondary-50 px-3 py-2">
                <dt className="text-secondary-500">{label}</dt>
                <dd className={`text-lg font-semibold tabular-nums ${color}`}>{value}</dd>
              </div>
            ))}
          </dl>
          <Field label="Date received">
            <input type="date" className={control} value={receiveDate} max={toLocalDateKey()} onChange={e => setReceiveDate(e.target.value)} />
          </Field>
          {issues.length > 0 ? (
            <div className="rounded-md bg-red-50 border border-red-200 p-3 text-red-800">
              <p className="font-medium">Fix these first:</p>
              <ul className="mt-1 list-disc pl-5 space-y-0.5">{issues.slice(0, 6).map(i => <li key={i.lineId + i.message}>{i.message}</li>)}</ul>
              {issues.length > 6 && <p className="mt-1">and {issues.length - 6} more.</p>}
            </div>
          ) : (
            <p className="text-secondary-600">
              Received quantities are added to stock and recorded against this container. The container can't be edited afterwards.
            </p>
          )}
          {receiveProgress && <p className="text-primary-700">{receiveProgress}</p>}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={() => setShowReceive(false)} disabled={isReceiving}>Cancel</Button>
            <Button onClick={receive} isLoading={isReceiving} disabled={issues.length > 0}>Receive into stock</Button>
          </div>
        </div>
      </Modal>

      {/* Delete */}
      <Modal isOpen={showDelete} onClose={() => setShowDelete(false)} title="Delete draft">
        <div className="space-y-4 text-sm">
          <p className="text-secondary-700">Delete <span className="font-medium text-secondary-900">{draft.reference || 'this draft'}</span>? Nothing has been added to stock yet.</p>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={() => setShowDelete(false)}>Cancel</Button>
            <Button variant="danger" onClick={remove}>Delete</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

const ContainersPage: React.FC = () => {
  const { containerId } = useParams<{ containerId: string }>();
  return containerId ? <ContainerEditor key={containerId} containerId={containerId} /> : <ContainerList />;
};

export default ContainersPage;
