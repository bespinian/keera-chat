// The organisation switcher in the account menu, for someone in several. It
// matches the one in Keera Gateway, without what only operators see there.

import { icon, icons } from "./icons.js";
import { h, modal, remember, remembered } from "./ui.js";

/** MENU_MAX is how many organisations the account menu lists in full. With
 *  more, it lists the ones used last and opens a searchable list for the
 *  rest. */
const MENU_MAX = 6;
const RECENT_MAX = 3;
const RECENT_KEY = "recent-orgs";

/** orgChoices is every organisation the person can switch to, with theirs
 *  marked current. It is empty when there is nothing to switch between. The
 *  control plane sorts them by name, and the server leaves invitations out. */
export function orgChoices(user) {
  if (user.orgs.length < 2) return [];
  return user.orgs.map((o) => ({ id: o.id, name: o.name, current: o.id === user.org_id }));
}

/** menuOrgs is what the account menu shows of choices: all of them when
 *  they fit, or else the current one and the ones used last, with more set
 *  to say the rest are a search away. */
export function menuOrgs(choices, recent) {
  if (choices.length <= MENU_MAX) return { shown: choices, more: false };
  const byID = new Map(choices.map((o) => [o.id, o]));
  const current = choices.find((o) => o.current);
  const shown = current ? [current] : [];
  for (const id of recent) {
    const o = byID.get(id);
    if (o && !shown.includes(o)) shown.push(o);
    if (shown.length > RECENT_MAX) break;
  }
  return { shown, more: true };
}

/** fold makes a name searchable: "zürich" is found by "zurich". */
function fold(s) {
  return String(s).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** matchOrgs is the choices whose name holds q, in their order. */
function matchOrgs(choices, q) {
  const want = fold(q.trim());
  if (!want) return choices;
  return choices.filter((o) => fold(o.name).includes(want));
}

/** recentOrgs is the organisations picked last, newest first. */
export function recentOrgs() {
  try {
    const ids = JSON.parse(remembered(RECENT_KEY) || "[]");
    return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** noteRecent puts id first among the organisations picked last. */
export function noteRecent(id) {
  if (!id) return;
  const ids = [id, ...recentOrgs().filter((x) => x !== id)].slice(0, 10);
  remember(RECENT_KEY, JSON.stringify(ids));
}

/** pickOrg opens a searchable list of choices and calls onPick with the id
 *  of the one picked. Typing filters, the arrow keys move, Enter picks. */
export async function pickOrg(choices, onPick) {
  let shown = choices;
  let active = Math.max(
    0,
    choices.findIndex((o) => o.current),
  );

  const listID = "org-list-" + Math.random().toString(36).slice(2, 8);
  const list = h("div", {
    class: "org-list",
    id: listID,
    role: "listbox",
    "aria-label": "Organisations",
  });
  const input = h("input", {
    class: "input",
    type: "search",
    placeholder: "Search organisations",
    "aria-label": "Search organisations",
    "aria-controls": listID,
    autocomplete: "off",
    spellcheck: "false",
    onInput: () => {
      shown = matchOrgs(choices, input.value);
      active = 0;
      draw();
    },
    onKeydown: (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (!shown.length) return;
        const step = e.key === "ArrowDown" ? 1 : -1;
        active = (active + step + shown.length) % shown.length;
        mark();
      } else if (e.key === "Enter" && !shown.length) {
        // Nothing to pick, and the list already says so.
        e.preventDefault();
      }
    },
  });

  function draw() {
    if (!shown.length) {
      list.replaceChildren(h("div", { class: "org-list-none" }, "No organisation matches."));
      input.removeAttribute("aria-activedescendant");
      return;
    }
    list.replaceChildren(
      ...shown.map((o, i) =>
        h(
          "div",
          {
            class: "org-option",
            id: `${listID}-${i}`,
            role: "option",
            // A press would move focus out of the search box.
            onMousedown: (e) => e.preventDefault(),
            onClick: () => {
              active = i;
              list.closest("form").requestSubmit();
            },
            onMousemove: () => {
              if (active !== i) {
                active = i;
                mark({ scroll: false });
              }
            },
          },
          h("span", { class: "org-option-name" }, o.name),
          // aria-selected follows the keys, so the current one says so in words.
          o.current ? [icon(icons.check), h("span", { class: "visually-hidden" }, "(current)")] : null,
        ),
      ),
    );
    mark();
  }

  // mark shows the active option, which the screen reader follows through
  // aria-activedescendant while focus stays in the search box.
  function mark({ scroll = true } = {}) {
    list.querySelectorAll(".org-option").forEach((el, i) => {
      el.classList.toggle("is-active", i === active);
      el.setAttribute("aria-selected", String(i === active));
      if (i === active) {
        input.setAttribute("aria-activedescendant", el.id);
        if (scroll) el.scrollIntoView({ block: "nearest" });
      }
    });
  }

  draw();
  const open = modal({
    title: "Switch organisation",
    body: h("div", { class: "org-picker" }, input, list),
    submit: "Switch",
    onSubmit: () => shown[active] || null,
  });
  // Scroll to the current one, now the list is on screen.
  mark();
  const picked = await open;
  if (picked && !picked.current) onPick(picked.id);
}
