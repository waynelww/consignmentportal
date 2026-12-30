// Kiosk till phone storage (browser only): the offline queue, a cache of the
// catalogue / session / last result, product photos and this device's sales.
// Raw IndexedDB, no extra dependency. Never import this from server code.
import { currentKiosk } from './client-kiosk'
import { DEFAULT_KIOSK } from './kiosks'
import type { CmCatalog, CmStaff, CmState, LastResult, QueueItem, SaleRecord } from './client-types'

// One database per kiosk, so two kiosk tills on one phone never share a queue or a cache.
// Central Market keeps the name it had before kiosks ('xcms-cm-pos'), so its queue carries over.
const dbName = () => {
  const k = currentKiosk()
  return k === DEFAULT_KIOSK ? 'xcms-cm-pos' : `xcms-cm-pos-${k}`
}
const DB_VERSION = 1
const KEY_PATH = { queue: 'id', cache: 'key', photos: 'url', sales: 'client_id' } as const
type StoreName = keyof typeof KEY_PATH

let dbp: Promise<IDBDatabase> | null = null

function db(): Promise<IDBDatabase> {
  if (!dbp) {
    dbp = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName(), DB_VERSION)
      req.onupgradeneeded = () => {
        for (const name of Object.keys(KEY_PATH) as StoreName[]) {
          if (!req.result.objectStoreNames.contains(name)) {
            req.result.createObjectStore(name, { keyPath: KEY_PATH[name] })
          }
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    }).catch((err) => {
      dbp = null
      throw err
    })
  }
  return dbp
}

function op<T>(store: StoreName, mode: IDBTransactionMode, make: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return db().then((d) => new Promise<T>((resolve, reject) => {
    const tx = d.transaction(store, mode)
    const req = make(tx.objectStore(store))
    tx.oncomplete = () => resolve(req.result as T)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
  }))
}

const getAll = <T>(store: StoreName) => op<T[]>(store, 'readonly', (s) => s.getAll())
const getOne = <T>(store: StoreName, key: string) => op<T | undefined>(store, 'readonly', (s) => s.get(key))
const put = (store: StoreName, value: unknown) => op<unknown>(store, 'readwrite', (s) => s.put(value))
const del = (store: StoreName, key: string) => op<unknown>(store, 'readwrite', (s) => s.delete(key))

// ── Queue (writes waiting for the server, in createdAt order) ──────────────
export const queueAll = () => getAll<QueueItem>('queue').then((rows) => rows.sort((a, b) => a.createdAt - b.createdAt))
export const queuePut = (item: QueueItem) => put('queue', item).then(() => undefined)
export const queueDelete = (id: string) => del('queue', id).then(() => undefined)

// ── Cache (catalogue, session state, staff tiles, last shift result) ───────
type CacheRow<T> = { key: string; value: T }
type CacheKey = 'me' | 'state' | 'catalog' | 'staff' | 'lastResult' | 'parked'
export const cacheGet = async <T>(key: CacheKey): Promise<T | undefined> => {
  const row = await getOne<CacheRow<T>>('cache', key)
  return row?.value
}
export const cachePut = (key: CacheKey, value: unknown) =>
  put('cache', { key, value }).then(() => undefined)

export type CachedValues = { me: CmStaff | null; state: CmState; catalog: CmCatalog; staff: CmStaff[]; lastResult: LastResult }

// ── Photos (tile images kept as blobs so they show with no connection) ─────
export const photoHas = (url: string) => getOne<{ url: string }>('photos', url).then((r) => r !== undefined)
export const photoPut = (url: string, blob: Blob) => put('photos', { url, blob }).then(() => undefined)
export const photoAll = () => getAll<{ url: string; blob: Blob }>('photos')

// ── Sales made on this device (for the void list and the "today" figures) ──
export const salesAll = () => getAll<SaleRecord>('sales').then((rows) => rows.sort((a, b) => a.createdAt - b.createdAt))
export const salesPut = (rec: SaleRecord) => put('sales', rec).then(() => undefined)
export const salesDelete = (clientId: string) => del('sales', clientId).then(() => undefined)
