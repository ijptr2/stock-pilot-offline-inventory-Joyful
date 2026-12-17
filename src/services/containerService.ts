// Import containers: prepare a draft (expected quantities from the supplier), count on arrival
// (received quantities), then receive: new items are created and every line becomes a stock-in
// transaction linked to the container.
//
// Free plan: a draft is ONE document (lines stored inside it), so saving costs 1 write and the
// list page reads at most 50 documents. Receiving costs about 2 writes per line.

import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit as limitTo,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc
} from 'firebase/firestore';
import { Container, ContainerLine, ContainerStatus, StockItem, StockItemUnit, TransactionType } from '../types';
import { COLLECTIONS, getFirebase, invalidateTransactionCache, reportFirestoreError, timestampToISO } from '../utils/firebaseUtils';
import { applyMovement, emptyStats, readStats, statsFields } from '../utils/stockStats';
import { discrepancyOf, findExactItem, toPieces } from '../utils/containerImport';
import { itemsStore } from './itemsStore';
import { logger } from '../utils/logger';

// Lines per Firestore transaction while receiving (each line ≈ 2 writes; limit is 500)
const RECEIVE_CHUNK = 100;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const toContainer = (id: string, d: any): Container => ({
  id,
  reference: d.reference || '',
  supplier: d.supplier || '',
  expectedArrival: d.expectedArrival || '',
  notes: d.notes || '',
  status: d.status === ContainerStatus.RECEIVED ? ContainerStatus.RECEIVED : ContainerStatus.DRAFT,
  lines: Array.isArray(d.lines) ? d.lines : [],
  createdBy: d.createdBy || '',
  createdAt: timestampToISO(d.createdAt),
  updatedAt: timestampToISO(d.updatedAt),
  receivedAt: d.receivedAt ? timestampToISO(d.receivedAt) : undefined,
  receivedBy: d.receivedBy || undefined,
  lineCount: d.lineCount ?? (Array.isArray(d.lines) ? d.lines.length : 0),
  discrepancyCount: d.discrepancyCount ?? 0
});

// Firestore rejects `undefined` values: drop them from each line
const cleanLines = (lines: ContainerLine[]): ContainerLine[] =>
  lines.map(line => Object.fromEntries(Object.entries(line).filter(([, v]) => v !== undefined)) as unknown as ContainerLine);

const summary = (lines: ContainerLine[]) => ({
  lineCount: lines.length,
  discrepancyCount: lines.filter(l => { const d = discrepancyOf(l); return d !== null && d !== 0; }).length
});

export interface ReceiveIssue {
  lineId: string;
  message: string;
}

export const containerService = {
  /** Most recent containers (newest first). At most `max` reads. */
  async listContainers(max = 50): Promise<Container[]> {
    try {
      const snapshot = await getDocs(query(collection(getFirebase().db, COLLECTIONS.CONTAINERS), orderBy('createdAt', 'desc'), limitTo(max)));
      return snapshot.docs.map(d => toContainer(d.id, d.data()));
    } catch (error) {
      logger.error('Error listing containers:', error);
      reportFirestoreError(error);
      throw error;
    }
  },

  async getContainer(id: string): Promise<Container | null> {
    try {
      const snap = await getDoc(doc(getFirebase().db, COLLECTIONS.CONTAINERS, id));
      return snap.exists() ? toContainer(snap.id, snap.data()) : null;
    } catch (error) {
      reportFirestoreError(error);
      throw error;
    }
  },

  /** Create or update a draft. Returns the container id. 1 write. */
  async saveDraft(
    draft: Pick<Container, 'reference' | 'supplier' | 'expectedArrival' | 'notes' | 'lines'> & { id?: string },
    userId: string
  ): Promise<string> {
    const lines = cleanLines(draft.lines.filter(l => l.name.trim() || l.expectedQty !== null || l.receivedQty !== null));
    const data = {
      reference: draft.reference.trim(),
      supplier: draft.supplier.trim(),
      expectedArrival: draft.expectedArrival,
      notes: draft.notes,
      lines,
      ...summary(lines),
      updatedAt: serverTimestamp()
    };
    try {
      const db = getFirebase().db;
      if (draft.id) {
        await updateDoc(doc(db, COLLECTIONS.CONTAINERS, draft.id), data);
        return draft.id;
      }
      const ref = await addDoc(collection(db, COLLECTIONS.CONTAINERS), {
        ...data,
        status: ContainerStatus.DRAFT,
        createdBy: userId,
        createdAt: serverTimestamp()
      });
      return ref.id;
    } catch (error) {
      logger.error('Error saving container:', error);
      reportFirestoreError(error);
      throw error;
    }
  },

  async deleteDraft(id: string): Promise<void> {
    try {
      await deleteDoc(doc(getFirebase().db, COLLECTIONS.CONTAINERS, id));
    } catch (error) {
      reportFirestoreError(error);
      throw error;
    }
  },

  /** Problems that block receiving (missing counts, unknown sizes, duplicate items, new items without a unit) */
  validateForReceive(lines: ContainerLine[], items: StockItem[]): ReceiveIssue[] {
    const issues: ReceiveIssue[] = [];
    const byId = new Map(items.map(i => [i.id, i]));
    const seen = new Map<string, string>();

    for (const line of lines) {
      if (line.received) continue;
      const item = line.itemId ? byId.get(line.itemId) : findExactItem(line.name, items);
      const label = line.name.trim() || '(unnamed line)';
      if (!line.name.trim()) issues.push({ lineId: line.id, message: 'Line has no item name' });
      if (line.receivedQty === null || line.receivedQty < 0) {
        issues.push({ lineId: line.id, message: `${label}: enter the received quantity (0 if nothing arrived)` });
      } else if (toPieces(line.receivedQty, line, item) === null) {
        issues.push({ lineId: line.id, message: `${label}: ${line.countIn === 'CARTON' ? 'carton' : 'box'} size is not set, so it can't be converted to pieces` });
      }
      if (!item && !line.unit) issues.push({ lineId: line.id, message: `${label}: choose a unit for this new item` });

      const key = item ? `id:${item.id}` : `new:${line.name.trim().toLowerCase().replace(/\s+/g, ' ')}`;
      if (seen.has(key)) issues.push({ lineId: line.id, message: `${label} appears more than once. Merge the lines first.` });
      else seen.set(key, line.id);
    }
    return issues;
  },

  /**
   * Receive a container: create new items, add stock for each line (STOCK_IN transactions linked
   * to the container) and record expected vs received. Runs in chunks; each chunk is atomic and
   * marks its lines as received, so an interrupted receive can simply be run again without
   * double-counting.
   */
  async receive(containerId: string, userId: string, receivedDate: Date, onProgress?: (message: string) => void): Promise<Container> {
    const db = getFirebase().db;
    const containerRef = doc(db, COLLECTIONS.CONTAINERS, containerId);
    const now = new Date();

    try {
      const start = await this.getContainer(containerId);
      if (!start) throw new Error('Container not found');
      if (start.status === ContainerStatus.RECEIVED) return start;

      const items = await itemsStore.getAll();
      const issues = this.validateForReceive(start.lines, items);
      if (issues.length) throw new Error(issues.map(i => i.message).join('\n'));

      const pendingIds = start.lines.filter(l => !l.received).map(l => l.id);
      for (let i = 0; i < pendingIds.length; i += RECEIVE_CHUNK) {
        const chunkIds = new Set(pendingIds.slice(i, i + RECEIVE_CHUNK));
        onProgress?.(`Receiving lines ${i + 1}–${Math.min(i + RECEIVE_CHUNK, pendingIds.length)} of ${pendingIds.length}…`);
        const activeItems = (await itemsStore.getAll()).filter(it => !it.archived);

        await runTransaction(db, async (tx) => {
          // ---- reads ----
          const containerSnap = await tx.get(containerRef);
          if (!containerSnap.exists()) throw new Error('Container not found');
          const container = toContainer(containerSnap.id, containerSnap.data());
          const lines = container.lines.map(l => ({ ...l }));
          const todo = lines.filter(l => chunkIds.has(l.id) && !l.received);

          // Link new lines to an item that now exists with the same name (avoids duplicates)
          for (const line of todo) {
            if (!line.itemId) {
              const existing = findExactItem(line.name, activeItems);
              if (existing) line.itemId = existing.id;
            }
          }

          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const itemData = new Map<string, any>();
          for (const id of new Set(todo.filter(l => l.itemId).map(l => l.itemId as string))) {
            const snap = await tx.get(doc(db, COLLECTIONS.STOCK_ITEMS, id));
            if (!snap.exists()) throw new Error('An item in this container no longer exists');
            itemData.set(id, snap.data());
          }

          // ---- writes ----
          for (const line of todo) {
            const existing = line.itemId ? itemData.get(line.itemId) : undefined;
            const pieces = toPieces(line.receivedQty, line, existing ? ({ unitHierarchy: existing.unitHierarchy } as StockItem) : undefined) ?? 0;

            if (pieces <= 0) {
              // Nothing arrived for this line: record it, but no stock movement
              Object.assign(line, { received: true, receivedPieces: 0, stockBefore: existing?.quantity ?? 0 });
              continue;
            }

            const txnRef = doc(collection(db, COLLECTIONS.STOCK_TRANSACTIONS));
            let itemId = line.itemId;
            let previousQuantity = 0;

            if (existing && itemId) {
              previousQuantity = existing.quantity ?? 0;
              const stats = statsFields(applyMovement(readStats(existing), { type: TransactionType.STOCK_IN, quantity: pieces, date: receivedDate }, 1, now));
              const updated = { ...existing, ...stats, quantity: previousQuantity + pieces };
              itemData.set(itemId, updated);
              tx.update(doc(db, COLLECTIONS.STOCK_ITEMS, itemId), {
                quantity: updated.quantity,
                lastUpdated: serverTimestamp(),
                ...stats
              });
            } else {
              const newRef = doc(collection(db, COLLECTIONS.STOCK_ITEMS));
              itemId = newRef.id;
              const hierarchy = [
                line.cartonSize ? { name: 'carton', size: line.cartonSize } : null,
                line.boxSize ? { name: 'box', size: line.boxSize } : null
              ].filter(Boolean);
              const stats = statsFields(applyMovement(emptyStats(), { type: TransactionType.STOCK_IN, quantity: pieces, date: receivedDate }, 1, now));
              tx.set(newRef, {
                name: line.name.trim(),
                quantity: pieces,
                unit: line.unit || StockItemUnit.PCS,
                packingPerUnit: line.packingPerUnit || 1,
                salesCount: 0,
                archived: false,
                createdAt: serverTimestamp(),
                lastUpdated: serverTimestamp(),
                ...(hierarchy.length ? { unitHierarchy: [...hierarchy, { name: 'piece', size: 1 }] } : {}),
                ...stats
              });
              line.itemId = itemId;
            }

            tx.set(txnRef, {
              stockItemId: itemId,
              type: TransactionType.STOCK_IN,
              quantity: pieces,
              previousQuantity,
              newQuantity: previousQuantity + pieces,
              reason: `Container ${container.reference || containerId}`,
              createdBy: userId,
              createdAt: receivedDate,
              containerId,
              containerRef: container.reference || containerId
            });
            Object.assign(line, { received: true, receivedPieces: pieces, stockBefore: previousQuantity, transactionId: txnRef.id });
          }

          tx.update(containerRef, { lines: cleanLines(lines), ...summary(lines), updatedAt: serverTimestamp() });
        });
      }

      await updateDoc(containerRef, {
        status: ContainerStatus.RECEIVED,
        receivedAt: receivedDate,
        receivedBy: userId,
        updatedAt: serverTimestamp()
      });
      invalidateTransactionCache();

      const done = await this.getContainer(containerId);
      if (!done) throw new Error('Container not found');
      return done;
    } catch (error) {
      logger.error('Error receiving container:', error);
      reportFirestoreError(error);
      throw error;
    }
  }
};
