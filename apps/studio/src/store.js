// Projects and their files, kept in this browser's IndexedDB.
//   projects: { id, name, main, created, updated, tabs, active }
//   files:    { projectId, path, text?, blob?, updated }   key: [projectId, path]

const DB_NAME = "studio";
let dbp = null;

function db() {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore("projects", { keyPath: "id" });
      const files = d.createObjectStore("files", { keyPath: ["projectId", "path"] });
      files.createIndex("byProject", "projectId");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function tx(stores, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    let result;
    Promise.resolve(fn(t)).then((r) => { result = r; }, reject);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error("transaction aborted"));
  });
}
const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

export const listProjects = () => tx(["projects"], "readonly", (t) => req(t.objectStore("projects").getAll()));
export const getProject = (id) => tx(["projects"], "readonly", (t) => req(t.objectStore("projects").get(id)));
export const putProject = (p) => tx(["projects"], "readwrite", (t) => { t.objectStore("projects").put({ ...p, updated: Date.now() }); });

export const listFiles = (projectId) =>
  tx(["files"], "readonly", (t) => req(t.objectStore("files").index("byProject").getAll(projectId)));
export const putFile = (f) => tx(["files"], "readwrite", (t) => { t.objectStore("files").put({ ...f, updated: Date.now() }); });
export const deleteFile = (projectId, path) => tx(["files"], "readwrite", (t) => { t.objectStore("files").delete([projectId, path]); });

export async function renameFile(projectId, from, to) {
  await tx(["files"], "readwrite", async (t) => {
    const s = t.objectStore("files");
    const f = await req(s.get([projectId, from]));
    if (!f) return;
    s.delete([projectId, from]);
    s.put({ ...f, path: to, updated: Date.now() });
  });
}

export async function deleteProject(id) {
  await tx(["projects", "files"], "readwrite", async (t) => {
    t.objectStore("projects").delete(id);
    const keys = await req(t.objectStore("files").index("byProject").getAllKeys(id));
    for (const k of keys) t.objectStore("files").delete(k);
  });
}

// Ask the browser not to evict this site's storage under pressure.
export async function persist() {
  try { return await navigator.storage?.persist?.(); } catch { return false; }
}
