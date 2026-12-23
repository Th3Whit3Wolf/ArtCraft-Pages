// What Sculta keeps in this browser: scripts and settings in localStorage,
// model files (for load("…")) in IndexedDB.
const KEY = "sculta.scripts", PREFS = "sculta.prefs";

export function load() {
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && typeof s.scripts === "object") return s; } catch { /* none yet */ }
  return { scripts: {}, current: "" };
}
export function save(state) { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* storage full or blocked */ } }
export function prefs() { try { return JSON.parse(localStorage.getItem(PREFS)) ?? {}; } catch { return {}; } }
export function setPrefs(p) { try { localStorage.setItem(PREFS, JSON.stringify(p)); } catch { /* blocked */ } }

let dbp = null;
function db() {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open("sculta", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("assets");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch(() => null);
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  if (!d) return null;
  return new Promise((resolve, reject) => {
    const t = d.transaction("assets", mode);
    const r = fn(t.objectStore("assets"));
    t.oncomplete = () => resolve(r?.result);
    t.onerror = () => reject(t.error);
  });
}
export async function addAsset(name, bytes) { await tx("readwrite", (s) => s.put(bytes, name)); }
export async function removeAsset(name) { await tx("readwrite", (s) => s.delete(name)); }
export async function assetNames() { return (await tx("readonly", (s) => s.getAllKeys())) ?? []; }
export async function assets() {
  const names = await assetNames();
  const out = [];
  for (const name of names) out.push({ name, bytes: await tx("readonly", (s) => s.get(name)) });
  return out;
}
