// The account menu: budget, organisation, settings, and all chats at once.

import { app, els } from "./state.js";
import { loadChats, paintList, drop } from "./sidebar.js";
import { api } from "./api.js";
import { orgChoices, menuOrgs, recentOrgs, noteRecent, pickOrg } from "./orgpicker.js";
import { icon, icons, agentIcon } from "./icons.js";
import {
  h,
  replace,
  externalLink,
  toast,
  guarded,
  download,
  modal,
  confirmDialog,
  menu,
  closeMenu,
  money,
  count,
  sentence,
  day,
  initials,
  theme,
  setTheme,
} from "./ui.js";

export function paintAccount() {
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

export function accountMenu(anchor) {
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

/** orgItems is the account menu's organisation section. */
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
    app.go(null, location.pathname);
  }
  const done = [];
  if (result.added) done.push(`added ${count(result.added, "chat")}`);
  if (result.updated.length) done.push(`updated ${count(result.updated.length, "chat")}`);
  let message = done.length ? sentence(done.join(" and ")) : "These chats are all here already.";
  if (result.instructions) message += " Your custom instructions came with them.";
  toast(message, "good");
  // A single chat is opened, so it can be read at once.
  if (result.ids.length === 1) app.go(null, "/c/" + result.ids[0]);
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
  app.go(null, "/");
  // A new chat's draft stays: it is not one of the chats.
  for (const id of app.drafts.keys()) if (id) app.drafts.delete(id);
});

// On failure the person is still signed in: only the server clears the cookie.
const signOut = guarded(async () => {
  await api.logout();
  location.href = "/";
});
