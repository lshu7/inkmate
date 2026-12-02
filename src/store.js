// IndexedDB persistence for practice pages. Only a downscaled warped sheet and
// the numeric result are kept — never the original camera photo.

const DB_NAME = 'inkmate';
const DB_VERSION = 1;
const STORE = 'pages';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const os = db.createObjectStore(STORE, { keyPath: 'id' });
        os.createIndex('date', 'date');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(mode) {
  return openDb().then((db) => db.transaction(STORE, mode).objectStore(STORE));
}

export function stripCell(c) {
  return {
    i: c.i, id: c.id, rect: c.rect, score: c.score, subs: c.subs,
    issues: c.issues, verdict: c.verdict, positive: c.positive, region: c.region,
    strength: c.strength, issue: c.issue, aiConfidence: c.aiConfidence,
    recognitionConfidence: c.recognitionConfidence, candidates: c.candidates,
    referenceType: c.referenceType,
    meta: { i: c.meta.i, char: c.meta.char, pinyin: c.meta.pinyin },
  };
}

export async function savePage(record) {
  const os = await tx('readwrite');
  return new Promise((resolve, reject) => {
    const req = os.put(record);
    req.onsuccess = () => resolve(record.id);
    req.onerror = () => reject(req.error);
  });
}

export async function listPages() {
  const os = await tx('readonly');
  return new Promise((resolve, reject) => {
    const out = [];
    const req = os.openCursor(null, 'prev');
    req.onsuccess = () => {
      const cur = req.result;
      if (cur) { out.push(cur.value); cur.continue(); }
      else resolve(out);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function getPage(id) {
  const os = await tx('readonly');
  return new Promise((resolve, reject) => {
    const req = os.get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function clearPages() {
  const os = await tx('readwrite');
  return new Promise((resolve, reject) => {
    const req = os.clear();
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}
