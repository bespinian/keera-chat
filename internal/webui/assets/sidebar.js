// The list of chats in the sidebar, and what can be done with each.

import { app, els } from "./state.js";
import { icons } from "./icons.js";
import { h, replace, iconButton, toast, guarded, download, confirmDialog, menu, oneLine } from "./ui.js";

/** loadChats reads the chats and settings kept in this browser. */
export async function loadChats() {
  [app.conversations, app.settings] = await Promise.all([app.chats.list(), app.chats.settings()]);
}

/** saw moves a conversation to the top of the sidebar. */
export function saw(summary) {
  const i = app.conversations.findIndex((c) => c.id === summary.id);
  const prev = i >= 0 ? app.conversations.splice(i, 1)[0] : {};
  app.conversations.unshift({ ...prev, ...summary });
  paintList();
}

// Counts paints, so a slow search does not paint over a newer one.
let paints = 0;

export async function paintList() {
  const n = ++paints;
  const q = els.search.value.trim().toLowerCase();
  // By id, a snippet of each chat whose messages match.
  let hits = new Map();
  if (q) {
    try {
      hits = await app.chats.search(q);
    } catch (err) {
      toast(err.message, "bad");
    }
    if (n !== paints) return;
  }
  const inTitle = (c) => (c.title || "").toLowerCase().includes(q);
  const shown = app.conversations.filter((c) => !q || inTitle(c) || hits.has(c.id));
  if (!shown.length) {
    replace(els.list, h("div", { class: "conv-empty" }, q ? "No matching chats." : "Your chats will show here."));
    return;
  }
  // Pinned chats come first.
  const groups = new Map(shown.some((c) => c.pinned) ? [["Pinned", []]] : []);
  for (const c of shown) {
    const g = c.pinned ? "Pinned" : bucket(c.updated_at);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(c);
  }
  const current = app.view?.id;
  replace(
    els.list,
    [...groups].map(([label, convs]) =>
      h(
        "div",
        { class: "conv-group" },
        h("div", { class: "conv-group-label" }, label),
        convs.map((c) => convItem(c, c.id === current, inTitle(c) ? null : hits.get(c.id))),
      ),
    ),
  );
}

/** convItem is a chat in the list. A snippet shows why it matched a search. */
function convItem(c, current, snippet) {
  const streaming = app.live.has(c.id);
  const title = h("span", { class: "conv-title" }, c.title || "New chat");
  const item = h(
    "div",
    { class: "conv-item" + (current ? " is-current" : "") },
    h(
      "a",
      {
        class: "conv-link",
        href: "/c/" + c.id,
        "aria-current": current ? "page" : null,
        title: c.title,
        onClick: (e) => app.go(e, "/c/" + c.id),
      },
      snippet
        ? h(
            "span",
            { class: "conv-text" },
            title,
            h("span", { class: "conv-snippet" }, snippet.before, h("mark", null, snippet.match), snippet.after),
          )
        : title,
      streaming
        ? h(
            "span",
            { class: "conv-live", title: "A reply is arriving" },
            h("span", { class: "visually-hidden" }, "A reply is arriving"),
          )
        : null,
    ),
    iconButton(icons.more, "More", (e) => convMenu(e.currentTarget, c, item), {
      class: "conv-more",
      "aria-haspopup": "menu",
    }),
  );
  return item;
}

function convMenu(anchor, c, item) {
  menu(anchor, [
    c.pinned
      ? { label: "Unpin", icon: icons.unpin, onClick: () => pin(c, false) }
      : { label: "Pin", icon: icons.pin, onClick: () => pin(c, true) },
    { label: "Rename", icon: icons.pencil, onClick: () => renameInline(c, item) },
    { label: "Export", icon: icons.download, onClick: () => exportChat(c) },
    {
      label: "Delete",
      icon: icons.trash,
      danger: true,
      onClick: guarded(async () => {
        const ok = await confirmDialog(
          "Delete this chat?",
          `“${c.title}” will be deleted. This cannot be undone.`,
          "Delete",
        );
        if (!ok) return;
        drop(app.live.get(c.id));
        await app.chats.remove(c.id);
        app.conversations = app.conversations.filter((x) => x.id !== c.id);
        if (app.view?.id === c.id) app.go(null, "/");
        else paintList();
        // After leaving it, which keeps its draft.
        app.drafts.delete(c.id);
      }),
    },
  ]);
}

const pin = guarded(async (c, pinned) => {
  await app.chats.pin(c.id, pinned);
  c.pinned = pinned;
  paintList();
});

/** drop stops the reply of a deleted conversation, so it does not save it
 *  again. */
export function drop(live) {
  if (!live) return;
  live.deleted = true;
  live.abort.abort();
}

const rename = guarded(async (c, title) => {
  await app.chats.rename(c.id, title);
  c.title = title;
  // The open view and a live reply save the whole conversation, so update
  // their title too.
  const l = app.live.get(c.id);
  if (l) l.conv.title = title;
  if (app.view?.id === c.id) app.view.retitle(title);
});

function renameInline(c, item) {
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const title = oneLine(field.value, 200);
    if (save && title && title !== c.title) await rename(c, title);
    paintList();
  };
  const field = h("input", {
    class: "input conv-rename",
    value: c.title,
    "aria-label": "Chat title",
    onKeydown: (e) => {
      if (e.key === "Enter") finish(true);
      if (e.key === "Escape") {
        // Only the rename, not the drawer around it.
        e.preventDefault();
        finish(false);
      }
    },
    onBlur: () => finish(true),
  });
  replace(item, field);
  field.focus();
  field.select();
}

/** bucket returns the sidebar group for a date. */
function bucket(iso) {
  const then = new Date(iso);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  // Rounded, since a day across a clock change is not 24 hours.
  const days = Math.round((today - new Date(then).setHours(0, 0, 0, 0)) / 864e5);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return "Previous 7 days";
  if (days < 30) return "Previous 30 days";
  return then.toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

/** exportChat saves one chat to a file, to share it or move it. A model's
 *  reply still arriving is left out. An agent's is kept, waiting on its task. */
const exportChat = guarded(async (c) => {
  const file = await app.chats.exportOne(c.id);
  const slug = (c.title || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  download(file, `keera-chat-${slug || "chat"}.json`);
  toast("Exported this chat. Anyone with the file can read it.", "good");
});
