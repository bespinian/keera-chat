// Conversations, kept in this browser's IndexedDB. The server keeps none.
//
// A browser may be shared, so everything belongs to an owner: one person in
// one organisation. Small summaries let the sidebar skip loading images, and
// the text of each chat lets search skip them too.

import { newID } from "./limits.js";
import { exportFile, parseExport } from "./transfer.js";

const name = "keera-chat";

let opening = null;

function database() {
  opening ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 2);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (e.oldVersion < 1) {
        db.createObjectStore("conversations", { keyPath: "id" });
        db.createObjectStore("summaries", { keyPath: "id" }).createIndex("owner", "owner");
        db.createObjectStore("settings", { keyPath: "owner" });
      }
      if (e.oldVersion < 2) {
        const texts = db.createObjectStore("texts", { keyPath: "id" });
        texts.createIndex("owner", "owner");
        // Fill it from the chats kept so far, one at a time, as images make
        // them large.
        req.transaction.objectStore("conversations").openCursor().onsuccess = (ev) => {
          const cur = ev.target.result;
          if (!cur) return;
          texts.put(textOf(cur.value));
          cur.continue();
        };
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // Let a newer page in another tab upgrade the database.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  }).catch((err) => {
    opening = null;
    throw new Error("This browser does not let Keera Chat keep chats here, so it cannot start. " + reason(err));
  });
  return opening;
}

/** run runs fn in one transaction and resolves with its request's result
 *  once the transaction completes. */
async function run(stores, mode, fn) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    const req = fn(t);
    t.oncomplete = () => resolve(req?.result);
    t.onerror = t.onabort = () => reject(new Error(reason(t.error)));
  });
}

function reason(err) {
  if (err?.name === "QuotaExceededError") {
    return "This browser has no room left for chats. Delete some you no longer need.";
  }
  return "The browser said: " + (err?.message || "no reason given") + ".";
}

// The stores that keep and forget write. A transaction that calls them
// needs all of them.
const chatStores = ["conversations", "summaries", "texts"];

/** keep writes a conversation with its summary and text, so they match. */
function keep(t, c) {
  if (!c.pinned) delete c.pinned;
  t.objectStore("conversations").put(c);
  t.objectStore("summaries").put({ ...summary(c), pinned: !!c.pinned, owner: c.owner });
  t.objectStore("texts").put(textOf(c));
}

function forget(t, id) {
  for (const store of chatStores) t.objectStore(store).delete(id);
}

/** textOf is what search looks through: the messages and the names of their
 *  files, but not the files themselves. */
function textOf(c) {
  const parts = [];
  for (const m of c.messages || []) {
    parts.push(m.content, ...(m.files || []).map((f) => f.name), ...(m.pdfs || []).map((p) => p.name));
  }
  return { id: c.id, owner: c.owner, text: parts.filter(Boolean).join("\n") };
}

/** snippet is the text around a match at [at, at+n), on one line. */
function snippet(text, at, n) {
  const line = (s) => s.replace(/\s+/g, " ");
  const start = Math.max(0, at - 30);
  return {
    before: (start ? "…" : "") + line(text.slice(start, at)).trimStart(),
    match: text.slice(at, at + n),
    after: line(text.slice(at + n, at + n + 120)),
  };
}

const newestFirst = (a, b) => (a.updated_at < b.updated_at ? 1 : -1);

/** chats is one owner's conversations and settings. */
export function chats(owner) {
  /** withOwn calls fn with the transaction and one of this owner's
   *  conversations, if there is one. */
  const withOwn = (id, fn) =>
    run(chatStores, "readwrite", (t) => {
      const req = t.objectStore("conversations").get(id);
      req.onsuccess = () => {
        if (req.result?.owner === owner) fn(t, req.result);
      };
    });

  /** change applies fn to one of this owner's conversations and keeps it. */
  const change = (id, fn) =>
    withOwn(id, (t, c) => {
      fn(c);
      keep(t, c);
    });

  return {
    /** list returns summaries, newest first. */
    async list() {
      const all = await run(["summaries"], "readonly", (t) => t.objectStore("summaries").index("owner").getAll(owner));
      return all.sort(newestFirst);
    },

    /** search returns, by id, a snippet of each chat whose text contains q,
     *  ignoring case. */
    async search(q) {
      const all = await run(["texts"], "readonly", (t) => t.objectStore("texts").index("owner").getAll(owner));
      const needle = q.toLowerCase();
      const hits = new Map();
      for (const { id, text } of all) {
        const at = text.toLowerCase().indexOf(needle);
        if (at >= 0) hits.set(id, snippet(text, at, needle.length));
      }
      return hits;
    },

    /** find returns a conversation, or null if this owner has none. */
    async find(id) {
      const c = await run(["conversations"], "readonly", (t) => t.objectStore("conversations").get(id));
      return c && c.owner === owner ? c : null;
    },

    async save(conv) {
      const kept = {
        id: conv.id,
        owner,
        title: conv.title,
        model: conv.model,
        key_id: conv.key_id,
        effort: conv.effort,
        agent: conv.agent,
        created_at: conv.created_at,
        updated_at: conv.updated_at,
        // Drop view-only fields.
        messages: conv.messages.map(({ streaming, showReasoning, showSteps, ...m }) => m),
      };
      // The sidebar pins a chat, not the open view, so keep the stored pin.
      await run(chatStores, "readwrite", (t) => {
        const req = t.objectStore("conversations").get(kept.id);
        req.onsuccess = () => {
          const here = req.result;
          keep(t, { ...kept, pinned: here?.owner === owner && here.pinned });
        };
      });
      keepForGood();
    },

    /** rename keeps updated_at, so the chat keeps its place in the list. */
    rename(id, title) {
      return change(id, (c) => (c.title = title));
    },

    /** pin keeps updated_at too. Pinned chats show first. */
    pin(id, pinned) {
      return change(id, (c) => (c.pinned = pinned));
    },

    remove(id) {
      return withOwn(id, (t) => forget(t, id));
    },

    /** removeAll deletes all of the owner's chats but keeps settings. */
    removeAll() {
      return run(chatStores, "readwrite", (t) => {
        const req = t.objectStore("summaries").index("owner").getAllKeys(owner);
        req.onsuccess = () => {
          for (const id of req.result) forget(t, id);
        };
      });
    },

    /** exportAll returns the owner's chats and instructions as a file. */
    async exportAll() {
      const all = [];
      // Use the owner index so other people's chats are never read.
      const settings = await run(["summaries", "conversations", "settings"], "readonly", (t) => {
        const ids = t.objectStore("summaries").index("owner").getAllKeys(owner);
        ids.onsuccess = () => {
          for (const id of ids.result) {
            const req = t.objectStore("conversations").get(id);
            req.onsuccess = () => req.result && all.push(req.result);
          }
        };
        return t.objectStore("settings").get(owner);
      });
      return exportFile(all.sort(newestFirst), settings?.instructions);
    },

    /** exportOne returns one chat as a file, without instructions. */
    async exportOne(id) {
      const c = await this.find(id);
      if (!c) throw new Error("This chat is not in this browser anymore.");
      return exportFile([c]);
    },

    /** importAll adds the chats of an exported file's text. A chat is
     *  replaced only by a newer copy, so importing twice adds nothing. Ids in
     *  skip are left alone. Instructions are taken only if the owner has
     *  none. ids lists the chats added or updated. */
    async importAll(text, skip) {
      const { conversations, instructions } = parseExport(text);
      const result = { added: 0, updated: [], ids: [] };
      // A file may hold one chat twice. The newest copy wins.
      const newest = new Map();
      for (const c of conversations) {
        if (!(newest.get(c.id)?.updated_at >= c.updated_at)) newest.set(c.id, c);
      }
      await run([...chatStores, "settings"], "readwrite", (t) => {
        for (const c of newest.values()) {
          if (skip.has(c.id)) continue;
          const req = t.objectStore("conversations").get(c.id);
          req.onsuccess = () => {
            const here = req.result;
            if (here && here.owner === owner) {
              if (here.updated_at >= c.updated_at) return;
              result.updated.push(c.id);
              // A pin made here stays.
              c.pinned ||= here.pinned;
            } else {
              // Another owner in this browser has the same chat.
              if (here) c.id = newID();
              result.added++;
            }
            result.ids.push(c.id);
            keep(t, { ...c, owner });
          };
        }
        if (instructions) {
          const req = t.objectStore("settings").get(owner);
          req.onsuccess = () => {
            if (req.result?.instructions) return;
            t.objectStore("settings").put({ ...req.result, instructions, owner });
            result.instructions = true;
          };
        }
      });
      if (result.added || result.updated.length) keepForGood();
      return result;
    },

    async settings() {
      const s = await run(["settings"], "readonly", (t) => t.objectStore("settings").get(owner));
      return { instructions: s?.instructions || "" };
    },

    async saveSettings(settings) {
      await run(["settings"], "readwrite", (t) => t.objectStore("settings").put({ ...settings, owner }));
      return settings;
    },
  };
}

/** summary is what the sidebar shows of a conversation. */
export function summary(c) {
  return { id: c.id, title: c.title, updated_at: c.updated_at };
}

/** exclusive runs fn unless another tab is replying in the same chat, then
 *  calls busy. Without Web Locks (plain http, not localhost), fn just runs. */
export function exclusive(id, fn, busy) {
  if (!navigator.locks) return fn();
  return navigator.locks.request("keera.chat.reply." + id, { ifAvailable: true }, (lock) => (lock ? fn() : busy()));
}

let persisting = false;

/** keepForGood asks for persistent storage. Some browsers prompt, so it
 *  waits until a chat is saved. */
function keepForGood() {
  if (persisting || !navigator.storage?.persist) return;
  persisting = true;
  navigator.storage
    .persisted()
    .then((done) => done || navigator.storage.persist())
    .catch(() => {});
}
