// The page. / is a new chat, /c/<id> a conversation.

import { api, ApiError, whenSignedOut } from "./api.js";
import { agentHint, agentOf, chatView, efforts, routerHint } from "./chat.js";
import { chats, idPattern } from "./store.js";
import { orgChoices, menuOrgs, recentOrgs, noteRecent, pickOrg } from "./orgpicker.js";
import {
  h,
  icon,
  icons,
  iconButton,
  replace,
  toast,
  menu,
  closeMenu,
  modal,
  confirmDialog,
  theme,
  setTheme,
  initials,
  money,
  day,
  remembered,
  remember,
  oneLine,
  sentence,
  count,
  setTitle,
  idpMark,
  agentIcon,
  externalLink,
  touch,
  retryButton,
} from "./ui.js";

setTheme(theme());
fitScreen();

const root = document.getElementById("root");

/** app is the state shared across the page. */
const app = {
  me: null,
  chats: null,
  conversations: [],
  settings: { instructions: "" },
  // The next message's model, key and effort, { model, key, effort }, or its
  // agent, { agent }.
  choice: null,
  view: null,
  // Streaming replies by conversation id. See chat.js.
  live: new Map(),
  // Unsent messages, { text, attached }, by conversation id, "" for a new
  // chat. Only while the page is open: attachments can be large.
  drafts: new Map(),
  chooseEffort,
  chooseFor,
  chooseNew,
  saw,
  go,
};

/* ------------------------------------------------------------------ boot */

async function boot() {
  keepAsked();
  whenSignedOut(signIn);
  try {
    app.me = await api.me();
    for (const m of app.me.models) m.name ||= m.alias;
    app.chats = chats(app.me.user.id + "|" + app.me.user.org_id);
    await loadChats();
  } catch (err) {
    // whenSignedOut already showed sign-in. Showing it again would lose the
    // sign-in error, which the server sends only once.
    if (err instanceof ApiError && err.code === "signed_out") return;
    if (err instanceof ApiError && err.status === 401) return signIn();
    return fatal(err);
  }
  shell();
  route();
  window.addEventListener("popstate", route);
  // A reply is saved only once complete, so warn before leaving. An agent's
  // task is picked up again on return.
  window.addEventListener("beforeunload", (e) => {
    if ([...app.live.values()].some((l) => !l.reply.task)) e.preventDefault();
  });
}

async function loadChats() {
  [app.conversations, app.settings] = await Promise.all([app.chats.list(), app.chats.settings()]);
}

// A phone keyboard covers the composer. Chrome and Firefox shrink the page
// (interactive-widget in index.html). Safari does not, so we fit the shell to
// the visible height.
function fitScreen() {
  const vv = window.visualViewport;
  if (!vv) return;
  const fit = () => {
    // Times scale, so zooming in does not shrink the page.
    document.documentElement.style.setProperty("--screen-height", `${vv.height * vv.scale}px`);
    // Safari scrolls up to show the field, which hides the top of the shell.
    if (vv.scale === 1) window.scrollTo(0, 0);
  };
  vv.addEventListener("resize", fit);
  fit();
}

function fatal(err) {
  card(
    h("div", { class: "banner banner-bad", role: "alert" }, err.message || String(err)),
    retryButton(() => location.reload()),
  );
}

/** card shows one card under the brand, for sign-in or a failed start. */
function card(...children) {
  root.className = "";
  replace(
    root,
    h(
      "div",
      { class: "signin" },
      h("div", { class: "signin-card" }, h("div", { class: "signin-brand" }, brandMark(28), "Keera Chat"), ...children),
    ),
  );
}

function brandMark(size) {
  return h("img", { src: "/assets/favicon.svg", alt: "", width: size, height: size, class: "brand-mark" });
}

/* --------------------------------------------------------------- sign in */

async function signIn() {
  setTitle("Sign in");
  // The last sign-in error comes with the config, only once.
  let error = "";
  let cfg = null;
  try {
    cfg = await api.authConfig();
    error = sentence(cfg.sign_in_error || "");
  } catch (err) {
    error = err.message;
  }
  // A browser signed in to the gateway's panel comes straight back signed
  // in. Otherwise it comes back here, and the buttons show.
  if (cfg?.silent) {
    location.replace("/auth/login?silent=1");
    return;
  }

  const way = (provider, mark, label) =>
    h("a", { class: "btn btn-signin", href: "/auth/login?provider=" + encodeURIComponent(provider) }, mark, label);
  const ways = (cfg?.providers || []).map((p) =>
    way(p.name, idpMark(p.name) || icon(icons.signout), `Continue with ${p.label || p.name}`),
  );
  if (cfg?.passkeys) ways.push(way("passkey", icon(icons.passkey), "Continue with a passkey"));

  card(
    h("h1", { class: "signin-title" }, "Welcome"),
    h("p", { class: "signin-lead" }, "Sign in with your Keera account to start chatting."),
    error ? h("div", { class: "banner banner-bad", role: "alert" }, error) : null,
    ways.length
      ? h("div", { class: "signin-providers" }, ways)
      : cfg
        ? h(
            "div",
            { class: "banner banner-warn" },
            "This Keera Gateway has no way to sign in set up yet. Ask its administrator.",
          )
        : retryButton(() => signIn()),
  );
}

/* ----------------------------------------------------------------- shell */

const els = {};

function shell() {
  root.className = "";
  const collapsed = remembered("sidebar") === "closed";

  els.search = h("input", {
    class: "search-input",
    type: "search",
    placeholder: "Search chats",
    "aria-label": "Search chats",
    onInput: () => {
      // Search reads every chat's text, so wait for a pause in typing.
      clearTimeout(els.searchTimer);
      els.searchTimer = setTimeout(paintList, 150);
    },
  });
  els.list = h("nav", { class: "conv-list", "aria-label": "Chats" });
  els.account = h("button", {
    class: "account",
    type: "button",
    "aria-haspopup": "menu",
    onClick: (e) => accountMenu(e.currentTarget),
  });
  els.picker = h("button", {
    class: "model-picker",
    type: "button",
    "aria-haspopup": "menu",
    onClick: (e) => modelMenu(e.currentTarget),
  });
  els.main = h("div", { class: "main-body" });
  els.navButton = iconButton(icons.menu, "Open the sidebar", () => setNav(true), { class: "show-narrow" });

  const sidebar = h(
    "aside",
    { class: "sidebar" },
    h(
      "div",
      { class: "sidebar-head" },
      h("a", { class: "brand", href: "/", onClick: (e) => go(e, "/") }, brandMark(24), "Keera Chat"),
      iconButton(icons.collapse, "Close the sidebar", () => toggleSidebar(true), { class: "hide-narrow" }),
      iconButton(icons.close, "Close the sidebar", () => setNav(false), { class: "show-narrow" }),
    ),
    h(
      "a",
      { class: "new-chat", href: "/", onClick: (e) => go(e, "/") },
      icon(icons.newChat),
      "New chat",
      h("kbd", { class: "hide-narrow" }, shortcutLabel("O", true)),
    ),
    h(
      "div",
      { class: "search" },
      icon(icons.search),
      els.search,
      h("kbd", { class: "hide-narrow" }, shortcutLabel("K")),
    ),
    els.list,
    h(
      "p",
      { class: "conv-hint" },
      app.me.agents.length
        ? "For privacy, your chats are stored in this browser."
        : "For privacy, your chats are stored in this browser and never on the server.",
    ),
    h("div", { class: "sidebar-foot" }, els.account),
  );

  els.shell = h(
    "div",
    { class: "shell" + (collapsed ? " is-sidebar-collapsed" : "") },
    sidebar,
    h("div", { class: "nav-scrim", onClick: () => setNav(false) }),
    h(
      "main",
      { class: "main" },
      h(
        "header",
        { class: "topbar" },
        els.navButton,
        iconButton(icons.expand, "Open the sidebar", () => toggleSidebar(false), {
          class: "when-collapsed",
        }),
        iconButton(icons.newChat, "New chat", () => go(null, "/"), { class: "when-collapsed-or-narrow" }),
        els.picker,
        h("div", { class: "spacer" }),
      ),
      els.main,
    ),
  );
  replace(root, els.shell);
  paintAccount();
  paintList();

  document.addEventListener("keydown", (e) => {
    // Ctrl/Cmd+Shift+O starts a new chat, as in ChatGPT.
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "o") {
      e.preventDefault();
      go(null, "/");
    }
    // Ctrl/Cmd+K searches the chats, as in ChatGPT and Claude.
    if (
      (e.ctrlKey || e.metaKey) &&
      !e.shiftKey &&
      !e.altKey &&
      e.key.toLowerCase() === "k" &&
      !document.querySelector("dialog[open]")
    ) {
      e.preventDefault();
      focusSearch();
    }
    // Escape closes the drawer, unless it closes something in it first: a
    // menu, a dialog, a rename or the search.
    if (
      e.key === "Escape" &&
      !e.defaultPrevented &&
      els.shell.classList.contains("is-nav-open") &&
      !document.querySelector(".menu, dialog[open]") &&
      !(e.target === els.search && els.search.value)
    ) {
      setNav(false);
      els.navButton.focus();
    }
  });
}

/** shortcutLabel spells out Ctrl/Cmd and a key the way the system does. */
function shortcutLabel(key, shift = false) {
  return /Mac|iPhone|iPad/.test(navigator.userAgent)
    ? (shift ? "⇧" : "") + "⌘" + key
    : "Ctrl+" + (shift ? "Shift+" : "") + key;
}

/** focusSearch shows the sidebar if it is hidden and focuses its search. */
function focusSearch() {
  // The menu button shows on narrow screens, where the sidebar is a drawer.
  if (els.navButton.checkVisibility()) {
    setNav(true);
  } else {
    toggleSidebar(false);
  }
  els.search.focus();
  // So typing replaces the last search.
  els.search.select();
}

function toggleSidebar(close) {
  els.shell.classList.toggle("is-sidebar-collapsed", close);
  remember("sidebar", close ? "closed" : "");
}

/** setNav opens or closes the sidebar drawer on narrow screens. */
function setNav(open) {
  els.shell.classList.toggle("is-nav-open", open);
  // Not on touch screens, where focus opens the keyboard over the list.
  if (open && !touch()) els.search.focus();
}

/* ---------------------------------------------------------------- routing */

function go(e, path) {
  if (e) {
    // Let a modifier click open a new tab.
    if (e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
  }
  closeMenu();
  if (location.pathname !== path) history.pushState(null, "", path);
  route();
}

function route() {
  const rest = location.pathname.match(/^\/c\/(.+)$/)?.[1];
  const id = idPattern.test(rest) ? rest : null;
  if (!id && location.pathname !== "/") history.replaceState(null, "", "/");
  else if (location.search) history.replaceState(null, "", location.pathname);
  setNav(false);
  // Already shown: a new chat that just got its id, or the same link.
  if (app.view && id && app.view.id === id) return;
  if (app.view) app.view.destroy();
  app.view = chatView(app, id, id ? null : takeAsked());
  replace(els.main, app.view.el);
  paintList();
  // Not on touch screens, where focus opens the keyboard.
  if (!touch()) app.view.focus();
}

// A link such as /?agent=<id>, from an agent's page in Keera Agents, or
// /?model=<alias>, from a model's page in Keera Gateway, starts a chat with
// it. The sign-in drops the query, so the ask waits in this tab's session
// storage until a new chat takes it.
const askedKey = "keera.chat.asked";
// askedHere holds the ask when session storage cannot.
let askedHere = null;

function keepAsked() {
  const q = new URLSearchParams(location.search);
  const agent = q.get("agent");
  const model = q.get("model");
  const asked = agent ? { agent } : model ? { model } : null;
  if (!asked) return;
  try {
    sessionStorage.setItem(askedKey, JSON.stringify(asked));
  } catch {
    // Without storage, the link only works when already signed in.
    askedHere = asked;
  }
}

/** takeAsked returns { agent } or { model } once, or null. */
function takeAsked() {
  let asked = askedHere;
  askedHere = null;
  try {
    const kept = sessionStorage.getItem(askedKey);
    sessionStorage.removeItem(askedKey);
    asked ||= JSON.parse(kept);
  } catch {
    // See keepAsked.
  }
  return asked;
}

/* ------------------------------------------------------------------ model */

/** choose sets the model, key and effort for the next message: the ones
 *  asked for if still allowed, else the last picked, else the first. An
 *  effort of undefined means the last picked for that model. Someone with
 *  agents but no model gets the first agent. */
function choose(alias, keyID, effort) {
  const models = app.me.models;
  if (!models.length) {
    app.choice = app.me.agents.length ? { agent: app.me.agents[0] } : null;
    paintPicker();
    return;
  }
  const model =
    models.find((m) => m.alias === alias) || models.find((m) => m.alias === remembered("model")) || models[0];
  const keys = keysFor(model.alias);
  const key =
    keys.find((k) => k.id === keyID) || keys.find((k) => k.id === remembered("key:" + model.alias)) || keys[0];
  effort ??= remembered("effort:" + model.alias);
  if (!model.reasoning || !efforts.some((e) => e.value === effort)) effort = "";
  app.choice = { model, key, effort };
  paintPicker();
}

/** chooseAgent sends the next message to an agent. One no longer offered
 *  falls back to a model. */
function chooseAgent(id) {
  const agent = agentOf(app, id);
  if (!agent) return choose(null, null);
  app.choice = { agent };
  paintPicker();
}

/** chooseNew picks where a new chat's first message goes: what a link asked
 *  for, else the agent of the chat just left, else the last pick. */
function chooseNew(asked) {
  if (asked) return asked.agent ? chooseAgent(asked.agent) : choose(asked.model);
  const agent = app.choice?.agent?.id || remembered("agent");
  agent ? chooseAgent(agent) : choose();
}

/** chooseEffort sets how hard the chosen model thinks, and remembers it for
 *  that model. */
function chooseEffort(effort) {
  const c = app.choice;
  remember("effort:" + c.model.alias, effort);
  choose(c.model.alias, c.key.id, effort);
}

/** chooseFor picks where a started chat's next message goes. An agent keeps
 *  the chat's history itself, so a chat stays with its agent, and a chat
 *  with models stays with models. When that is not offered, such as while
 *  Keera Agents is out of reach, nothing is chosen and the chat says why. */
function chooseFor(conv) {
  if (!conv.agent && app.me.models.length) return choose(conv.model, conv.key_id, conv.effort);
  const agent = conv.agent && agentOf(app, conv.agent);
  app.choice = agent ? { agent } : null;
  paintPicker();
}

function keysFor(alias) {
  return app.me.keys.filter((k) => k.models.includes(alias));
}

function paintPicker() {
  const c = app.choice;
  els.picker.hidden = !c;
  if (!c) return;
  replace(
    els.picker,
    c.agent ? icon(agentIcon(c.agent.icon)) : null,
    h("span", { class: "model-picker-name" }, (c.agent || c.model).name),
    icon(icons.chevronDown),
  );
}

/** modelMenu offers the models, and in a new chat the agents too. An agent
 *  keeps a chat's history itself, so a chat stays with the agent it began
 *  with, and a chat with a model stays with models. */
function modelMenu(anchor) {
  const c = app.choice;
  if (!c) return;
  const started = app.view?.started();
  if (started && c.agent) {
    menu(
      anchor,
      [
        { heading: `This chat is with ${c.agent.name}` },
        { label: "New chat", icon: icons.newChat, onClick: () => go(null, "/") },
      ],
      { wide: true },
    );
    return;
  }
  const items = app.me.models.map((m) => ({
    label: m.name,
    hint: m.description || (m.router ? routerHint : m.name !== m.alias ? m.alias : ""),
    icon: m.router ? icons.route : icons.sparkle,
    checked: m.alias === c.model?.alias,
    onClick: () => {
      remember("model", m.alias);
      remember("agent", "");
      choose(m.alias);
      app.view?.render();
    },
  }));
  if (!started && app.me.agents.length) {
    if (items.length) items.push({ separator: true });
    items.push({ heading: "Agents" });
    for (const a of app.me.agents) {
      items.push({
        label: a.name,
        hint: a.description || agentHint,
        icon: agentIcon(a.icon),
        checked: a.id === c.agent?.id,
        onClick: () => {
          remember("agent", a.id);
          chooseAgent(a.id);
          app.view?.render();
        },
      });
    }
  }
  // With several keys, the person picks which one pays. Each has its own
  // budget and rules.
  const keys = c.model ? keysFor(c.model.alias) : [];
  if (keys.length > 1) {
    items.push({ separator: true }, { heading: "Send with key" });
    for (const k of keys) {
      items.push({
        label: k.name,
        hint: k.project || "",
        icon: icons.keys,
        checked: k.id === c.key.id,
        onClick: () => {
          remember("key:" + c.model.alias, k.id);
          choose(c.model.alias, k.id, c.effort);
        },
      });
    }
  }
  menu(anchor, items, { wide: true });
}

/* ------------------------------------------------------------------- list */

/** saw moves a conversation to the top of the sidebar. */
function saw(summary) {
  const i = app.conversations.findIndex((c) => c.id === summary.id);
  const prev = i >= 0 ? app.conversations.splice(i, 1)[0] : {};
  app.conversations.unshift({ ...prev, ...summary });
  paintList();
}

// Counts paints, so a slow search does not paint over a newer one.
let paints = 0;

async function paintList() {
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
        onClick: (e) => go(e, "/c/" + c.id),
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
        if (app.view?.id === c.id) go(null, "/");
        else paintList();
        // After leaving it, which keeps its draft.
        app.drafts.delete(c.id);
      }),
    },
  ]);
}

/** guarded wraps fn so that an error shows as a toast instead of being lost. */
function guarded(fn) {
  return async (...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      toast(err.message, "bad");
    }
  };
}

const pin = guarded(async (c, pinned) => {
  await app.chats.pin(c.id, pinned);
  c.pinned = pinned;
  paintList();
});

/** drop stops the reply of a deleted conversation, so it does not save it
 *  again. */
function drop(live) {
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

/* ---------------------------------------------------------------- account */

function paintAccount() {
  const u = app.me.user;
  replace(
    els.account,
    h("span", { class: "avatar", "aria-hidden": "true" }, initials(u.name, u.email)),
    h(
      "span",
      { class: "account-id" },
      h("span", { class: "account-name" }, u.name || u.email),
      h("span", { class: "account-org" }, u.org_name || u.email),
    ),
    icon(icons.more),
  );
}

function accountMenu(anchor) {
  const u = app.me.user;
  const items = [
    h("div", { class: "menu-who" }, h("strong", {}, u.name || u.email), u.name ? h("span", {}, u.email) : null),
  ];
  const b = app.choice?.key?.budget;
  if (b) items.push(budgetEl(b));
  items.push({ separator: true });

  items.push(...orgItems());

  items.push(
    { label: "Custom instructions", icon: icons.sliders, onClick: instructions },
    themeRow(),
    {
      label: "Keera Gateway",
      icon: icons.shield,
      href: app.me.gateway_url + "/access",
    },
    app.me.agents_url ? { label: "Keera Agents", icon: agentIcon(), href: app.me.agents_url } : null,
    { label: "Help", icon: icons.docs, href: "https://docs.keera.ch/use/chat" },
    { separator: true },
    { label: "Export chats", icon: icons.download, onClick: exportChats },
    { label: "Import chats", icon: icons.upload, onClick: importChats },
    { label: "Delete all chats", icon: icons.trash, danger: true, onClick: deleteAll },
    { separator: true },
    { label: "Sign out", icon: icons.signout, onClick: signOut },
  );
  menu(anchor, items, { up: true, wide: true });
}

/** themeRow picks the theme in the account menu. The three choices sit side
 *  by side, and the menu stays open, so each can be seen before choosing. */
function themeRow() {
  const names = { system: "System", light: "Light", dark: "Dark" };
  const choices = Object.entries(names).map(([value, label]) =>
    h(
      "button",
      {
        class: "theme-choice",
        type: "button",
        role: "menuitemradio",
        "data-value": value,
        onClick: () => {
          setTheme(value);
          mark();
        },
      },
      label,
    ),
  );
  const mark = () => {
    for (const c of choices) c.setAttribute("aria-checked", String(c.dataset.value === theme()));
  };
  mark();
  return h(
    "div",
    { class: "menu-theme", role: "group", "aria-label": "Theme" },
    icon(icons.theme),
    h("span", { class: "menu-theme-label" }, "Theme"),
    h("div", { class: "theme-choices" }, choices),
  );
}

/** budgetEl shows the spend of the tightest budget above the key, so a
 *  refusal is no surprise. It opens the person's usage in the gateway. */
function budgetEl(b) {
  const share = Math.min(1, b.spend_micros / b.budget_micros);
  const period = { day: "today", week: "this week", month: "this month" }[b.period] || "";
  // Whose budget, so the person knows whom to ask for more.
  const owner = { org: "Organisation", project: "Project", key: "Key" }[b.scope] || "";
  return externalLink(
    app.me.gateway_url + "/usage",
    {
      class: "menu-budget",
      role: "menuitem",
      title: "See your usage in Keera Gateway",
      onClick: closeMenu,
    },
    h(
      "div",
      { class: "menu-budget-row" },
      h("span", {}, `Budget ${period}`.trim()),
      h("span", { class: "menu-budget-num" }, `${money(b.spend_micros)} of ${money(b.budget_micros)}`),
    ),
    h(
      "div",
      { class: "meter" + (share >= 0.9 ? " is-high" : "") },
      h("div", { class: "meter-fill", style: { width: (share * 100).toFixed(1) + "%" } }),
    ),
    h(
      "div",
      { class: "menu-budget-reset" },
      [b.name ? `${owner} ${b.name}` : owner, b.resets_at ? `starts again on ${day(b.resets_at)}` : ""]
        .filter(Boolean)
        .join(" · "),
    ),
  );
}

/** orgItems is the account menu's organisation section. It is empty when
 *  there is no other organisation to switch to. */
function orgItems() {
  const choices = orgChoices(app.me.user);
  if (!choices.length) return [];
  const { shown, more } = menuOrgs(choices, recentOrgs());
  return [
    { heading: "Organisation" },
    ...shown.map((o) => ({
      label: o.name,
      icon: icons.orgs,
      checked: o.current,
      onClick: () => switchOrg(o.id),
    })),
    more
      ? {
          label: "Search organisations",
          hint: `${choices.length} in all`,
          icon: icons.search,
          onClick: () => pickOrg(choices, switchOrg),
        }
      : null,
    { separator: true },
  ];
}

const switchOrg = guarded(async (id) => {
  if (id === app.me.user.org_id) return;
  await api.switchOrg(id);
  noteRecent(id);
  // Keys, models and chats belong to the organisation, so start over.
  location.href = "/";
});

async function instructions() {
  const field = h("textarea", {
    class: "input",
    rows: "8",
    maxlength: "8000",
    placeholder: "I work in hospital administration in Bern. Answer in German, and keep it short.",
  });
  field.value = app.settings.instructions;
  const saved = await modal({
    title: "Custom instructions",
    body: h(
      "div",
      {},
      h(
        "p",
        { class: "modal-text" },
        "What should every reply take into account? This is sent ahead of each chat. ",
        "Your organisation may add instructions of its own.",
      ),
      field,
    ),
    onSubmit: () => app.chats.saveSettings({ instructions: field.value.trim() }),
  });
  if (saved) {
    app.settings = saved;
    toast("Saved. New messages follow these instructions.", "good");
  }
}

/** exportChats saves this organisation's chats to a file, to move them to
 *  another browser. */
const exportChats = guarded(async () => {
  const file = await app.chats.exportAll();
  if (!file.conversations.length) return toast("You have no chats to export yet.");
  download(file, `keera-chats-${file.exported_at.slice(0, 10)}.json`);
  toast(`Exported ${count(file.conversations.length, "chat")}. Anyone with the file can read them.`, "good");
});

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

function download(file, name) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: "application/json" }));
  h("a", { href: url, download: name }).click();
  // The browser reads the file a little after the click.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function importChats() {
  const picker = h("input", {
    type: "file",
    accept: ".json,application/json",
    onChange: () => picker.files[0] && importFile(picker.files[0]),
  });
  picker.click();
}

const importFile = guarded(async (f) => {
  // Skip chats with a live reply. The reply saves them when it ends.
  const result = await app.chats.importAll(await f.text(), new Set(app.live.keys()));
  await loadChats();
  paintList();
  // The chat on screen may have been replaced by a newer copy.
  if (app.view && result.updated.includes(app.view.id)) {
    app.view.destroy();
    app.view = null;
    route();
  }
  const done = [];
  if (result.added) done.push(`added ${count(result.added, "chat")}`);
  if (result.updated.length) done.push(`updated ${count(result.updated.length, "chat")}`);
  let message = done.length ? sentence(done.join(" and ")) : "These chats are all here already.";
  if (result.instructions) message += " Your custom instructions came with them.";
  toast(message, "good");
  // A single chat is opened, so it can be read at once.
  if (result.ids.length === 1) go(null, "/c/" + result.ids[0]);
});

const deleteAll = guarded(async () => {
  const ok = await confirmDialog(
    "Delete all chats?",
    `Every chat you have in ${app.me.user.org_name || "this organisation"} in this browser will be deleted. This cannot be undone.`,
    "Delete all",
  );
  if (!ok) return;
  for (const l of app.live.values()) drop(l);
  await app.chats.removeAll();
  app.conversations = [];
  go(null, "/");
  // A new chat's draft stays: it is not one of the chats.
  for (const id of app.drafts.keys()) if (id) app.drafts.delete(id);
});

// On failure the person is still signed in: only the server clears the cookie.
const signOut = guarded(async () => {
  await api.logout();
  location.href = "/";
});

boot();
