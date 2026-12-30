// The page. / is a new chat, /c/<id> a conversation.

import { app, els } from "./state.js";
import { modelMenu } from "./choice.js";
import { loadChats, paintList } from "./sidebar.js";
import { paintAccount, accountMenu } from "./account.js";
import { chatView } from "./chat.js";
import { api, ApiError, whenSignedOut } from "./api.js";
import { idPattern } from "./limits.js";
import { chats } from "./store.js";
import { idpMark, icon, icons } from "./icons.js";
import {
  h,
  replace,
  iconButton,
  retryButton,
  closeMenu,
  setTitle,
  sentence,
  touch,
  theme,
  setTheme,
  remembered,
  remember,
} from "./ui.js";

// Not imported by the modules that use it, as app.js imports them.
app.go = go;

setTheme(theme());
fitScreen();

const root = document.getElementById("root");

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
  app.view = chatView(id, id ? null : takeAsked());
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

boot();
