/**
 * 基于 IndexedDB 的文件 Blob 存储
 * —— localStorage 只有 5MB 上限，PDF/DWG 动辄几十 MB
 * —— IndexedDB 默认配额 50MB（Chromium）到 500MB（Firefox）
 * —— 以 drawing.id 作为 key，支持 put / get / delete / listKeys
 *
 * 接后端时：把 put/get 换成 fetch('/api/files/:id', ...) 即可，调用点不动
 */

const DB_NAME = 'geoforge-studio'
const STORE = 'files'
const DB_VERSION = 1

let _db: IDBDatabase | null = null

function openDB(): Promise<IDBDatabase> {
  if (_db) return Promise.resolve(_db)
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'id' })
      }
    }
    req.onsuccess = () => {
      _db = req.result
      resolve(req.result)
    }
    req.onerror = () => reject(req.error)
  })
}

export interface FileEntry {
  id: string
  blob: Blob
  name: string
  mime: string
  size: number
  createdAt: number
}

export async function putFile(
  id: string,
  file: File | Blob,
  name = '',
): Promise<void> {
  const db = await openDB()
  const entry: FileEntry = {
    id,
    blob: file instanceof Blob ? file : new Blob([file]),
    name: name || (file instanceof File ? file.name : id),
    mime: file.type || 'application/octet-stream',
    size: file.size,
    createdAt: Date.now(),
  }
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(entry)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

export async function getFile(id: string): Promise<FileEntry | null> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(id)
    req.onsuccess = () => resolve((req.result as FileEntry | undefined) ?? null)
    req.onerror = () => reject(req.error)
  })
}

export async function deleteFile(id: string): Promise<void> {
  const db = await openDB()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).delete(id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

export async function listKeys(): Promise<string[]> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAllKeys()
    req.onsuccess = () => resolve((req.result as string[]) ?? [])
    req.onerror = () => reject(req.error)
  })
}

/** 释放 Blob URL（避免内存泄漏） */
export function revokeBlobUrl(url: string | null | undefined) {
  if (url && url.startsWith('blob:')) URL.revokeObjectURL(url)
}
