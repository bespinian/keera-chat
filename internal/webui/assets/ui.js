// DOM helpers, icons, menus, dialogs and formatting. h() mirrors the
// gateway panel's. Children become text nodes, so user or model text is
// never parsed as markup.

export function h(tag, props, ...children) {
  return build(document.createElement(tag), props, children);
}

/** svg is h() for SVG elements. */
export function svg(tag, props, ...children) {
  return build(document.createElementNS("http://www.w3.org/2000/svg", tag), props, children);
}

function build(el, props, children) {
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    // The CSP silently blocks a style attribute. An object, set through the
    // DOM, is allowed.
    if (k === "style" && typeof v !== "object") throw new TypeError("h: style must be an object");
    if (k === "style") Object.assign(el.style, v);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(4)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** idpMarks are identity provider logos, keyed by the names in the gateway's
 *  KEERA_OIDC_PROVIDERS. idpAliases maps other common spellings. */
const idpMarks = {
  google: {
    viewBox: "0 0 24 24",
    path: "M12.24 10.285V14.4h6.806c-.275 1.765-2.056 5.174-6.806 5.174-4.095 0-7.439-3.389-7.439-7.574s3.344-7.574 7.439-7.574c2.33 0 3.891.989 4.785 1.849l3.254-3.138C18.189 1.186 15.479 0 12.24 0c-6.635 0-12 5.365-12 12s5.365 12 12 12c6.926 0 11.52-4.869 11.52-11.726 0-.788-.085-1.39-.189-1.989H12.24z",
  },
  microsoft: {
    viewBox: "0 0 23 23",
    path: "M0 0h11v11H0zM12 0h11v11H12zM0 12h11v11H0zM12 12h11v11H12z",
  },
  github: {
    viewBox: "0 0 24 24",
    path: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12",
  },
};

const idpAliases = {
  workspace: "google",
  gsuite: "google",
  entra: "microsoft",
  entraid: "microsoft",
  azure: "microsoft",
  azuread: "microsoft",
  m365: "microsoft",
};

/** idpMark returns a provider's logo, or null. */
export function idpMark(name) {
  const key = String(name || "").toLowerCase();
  const mark = idpMarks[idpAliases[key] || key];
  if (!mark) return null;
  return svg(
    "svg",
    { viewBox: mark.viewBox, fill: "currentColor", "aria-hidden": "true" },
    svg("path", { d: mark.path }),
  );
}

export function replace(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

/* ----------------------------------------------------------------- icons */

export function icon(path) {
  return svg(
    "svg",
    {
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    },
    svg("path", { d: path }),
  );
}

export const icons = {
  // Pen on a page, unlike pencil, which edits a message.
  newChat: "M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.4 2.6a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z",
  send: "M12 19V5M5 12l7-7 7 7",
  stop: "M7 7h10v10H7z",
  plus: "M12 5v14M5 12h14",
  close: "M18 6L6 18M6 6l12 12",
  file: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6",
  copy: "M20 9h-9a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2zM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1",
  check: "M20 6L9 17l-5-5",
  pencil: "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z",
  trash: "M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6",
  retry: "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5",
  fork: "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  menu: "M3 6h18M3 12h18M3 18h18",
  collapse: "M11 17l-5-5 5-5M18 17l-5-5 5-5",
  expand: "M13 17l5-5-5-5M6 17l5-5-5-5",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3",
  chevronDown: "M6 9l6 6 6-6",
  chevronLeft: "M15 18l-6-6 6-6",
  chevronRight: "M9 18l6-6-6-6",
  down: "M12 5v14M19 12l-7 7-7-7",
  signout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  theme: "M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9z",
  sliders: "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6",
  pin: "M12 17v5M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2v.8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.8l-1.8-.9a2 2 0 0 1-1.1-1.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z",
  unpin:
    "M12 17v5M15 9.3V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.9M2 2l20 20M9 9v1.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2v.8a1 1 0 0 0 1 1h11",
  download: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3",
  upload: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4",
  docs: "M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2zM22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z",
  orgs: "M3 21h18M5 21V7l7-4 7 4v14M9 9h.01M9 13h.01M9 17h.01M15 9h.01M15 13h.01M15 17h.01",
  passkey:
    "M2.6 17.4A2 2 0 0 0 2 18.8V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.2a2 2 0 0 0 1.4-.6l.8-.8a6.5 6.5 0 1 0-4-4zM16.5 7.5h.01",
  // A house key: a round head with a hole, and a blade with teeth.
  keys:
    "M10.7 10.47L16.95 4.22h2.83v2.83l-1.06 1.06.35 1.77-1.77-.35.71 2.12" +
    "-2.12-.71.71 2.12-2.13-.71-.94.95A6 6 0 1 1 10.7 10.47zM7.4 16.6h.01",
  // One request in, one of several models out: a router.
  route: "M3 12h4c3.5 0 4.5-7 9-7h5M3 12h4c3.5 0 4.5 7 9 7h5M18 2l3 3-3 3M18 16l3 3-3 3",
  sparkle:
    "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z",
  // A checklist: the tools an agent used.
  steps: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
  external: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14L21 3",
  thought: "M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.3h6c0-1 .4-1.8 1-2.3A7 7 0 0 0 12 2z",
};

/** iconButton is iconControl in the common look. */
export function iconButton(path, label, onClick, { class: cls = "", ...props } = {}) {
  return iconControl(path, label, { class: "icon-btn " + cls, onClick, ...props });
}

/** iconControl is an icon-only button with a look of its own, labelled the
 *  same for screen readers and hover. An href makes it a link that opens in
 *  a new tab. Other props go to the element. */
export function iconControl(path, label, { href, ...props } = {}) {
  const attrs = { title: label, "aria-label": label, ...props };
  return href ? externalLink(href, attrs, icon(path)) : h("button", { type: "button", ...attrs }, icon(path));
}

/** retryButton is a "Try again" button. */
export function retryButton(onClick, cls = "") {
  return h("button", { class: ("btn " + cls).trim(), type: "button", onClick }, icon(icons.retry), "Try again");
}

/** externalLink opens href in a new tab, which gets no hold on this page. */
export function externalLink(href, props, ...children) {
  return h("a", { ...props, href, target: "_blank", rel: "noopener noreferrer" }, ...children);
}

/* ---------------------------------------------------------------- toasts */

let toastHost = null;

export function toast(message, tone = "") {
  if (!toastHost) {
    toastHost = h("div", {
      class: "toasts",
      role: "status",
    });
    document.body.append(toastHost);
  }
  const el = h("div", { class: "toast" + (tone ? " is-" + tone : "") }, message);
  toastHost.append(el);
  setTimeout(() => el.remove(), tone === "bad" ? 7000 : 3000);
}

export async function copyText(text, what = "Copied.") {
  try {
    await navigator.clipboard.writeText(text);
    toast(what, "good");
    return true;
  } catch {
    // The clipboard needs a secure context, which plain http is not.
    toast("This browser did not allow copying here. Select the text instead.", "bad");
    return false;
  }
}

/** guarded wraps fn so that an error shows as a toast instead of being lost. */
export function guarded(fn) {
  return async (...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      toast(err.message, "bad");
    }
  };
}

/** download saves data to a JSON file. */
export function download(data, name) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
  h("a", { href: url, download: name }).click();
  // The browser reads the file a little after the click.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/* ----------------------------------------------------------------- modal */

/** showDialog opens dialog as a modal and returns a close function. The
 *  browser closes it on Escape, keeps focus inside and restores it after.
 *  Closing passes its value, or null, to onClose. */
function showDialog(dialog, onClose = () => {}) {
  let value = null;
  dialog.addEventListener("close", () => {
    dialog.remove();
    onClose(value);
  });
  document.body.append(dialog);
  dialog.showModal();
  return (v) => {
    value = v;
    dialog.close();
  };
}

/** modal resolves with what onSubmit returns, or null if dismissed.
 *  onSubmit may throw to keep the dialog open. */
export function modal({ title, body, submit = "Save", danger = false, onSubmit }) {
  return new Promise((resolve) => {
    const error = h("div", { class: "banner banner-bad", role: "alert", hidden: true });
    const okBtn = h("button", { class: "btn " + (danger ? "btn-bad" : "btn-primary"), type: "submit" }, submit);
    const form = h(
      "form",
      {
        class: "modal",
        onSubmit: async (e) => {
          e.preventDefault();
          okBtn.disabled = true;
          try {
            close(onSubmit ? await onSubmit() : true);
          } catch (err) {
            error.textContent = err.message || String(err);
            error.hidden = false;
            okBtn.disabled = false;
          }
        },
      },
      h("div", { class: "modal-head" }, h("h2", {}, title)),
      h("div", { class: "modal-body" }, error, body),
      h(
        "div",
        { class: "modal-foot" },
        h("button", { class: "btn", type: "button", onClick: () => close(null) }, "Cancel"),
        okBtn,
      ),
    );
    const overlay = h(
      "dialog",
      {
        class: "overlay",
        "aria-label": title,
        onMousedown: (e) => {
          if (e.target === overlay) close(null);
        },
      },
      form,
    );
    const close = showDialog(overlay, resolve);
    const first = form.querySelector("textarea, input, select") || okBtn;
    first.focus();
  });
}

export function confirmDialog(title, text, submit) {
  return modal({ title, body: h("p", { class: "modal-text" }, text), submit, danger: true });
}

/** viewImage shows images full size, starting at index. Arrow keys flip
 *  through them, such as PDF pages. A click or Escape closes it. */
function viewImage(srcs, index, alt = "") {
  const img = h("img", { alt });
  const count = h("div", { class: "viewer-count", "aria-live": "polite" });
  const step = (by) => (e) => {
    e?.stopPropagation();
    show(index + by);
  };
  const prev = iconButton(icons.chevronLeft, "Previous", step(-1), { class: "viewer-nav viewer-prev" });
  const next = iconButton(icons.chevronRight, "Next", step(1), { class: "viewer-nav viewer-next" });
  function show(i) {
    index = Math.min(Math.max(i, 0), srcs.length - 1);
    img.src = srcs[index];
    count.textContent = `${index + 1} / ${srcs.length}`;
    prev.disabled = index === 0;
    next.disabled = index === srcs.length - 1;
  }
  const many = srcs.length > 1;
  const closeBtn = iconButton(icons.close, "Close", () => close(), { class: "viewer-close" });
  const overlay = h(
    "dialog",
    {
      class: "overlay viewer",
      "aria-label": alt || "Image",
      onClick: () => close(),
      onKeydown: (e) => {
        if (many && e.key === "ArrowLeft") step(-1)(e);
        if (many && e.key === "ArrowRight") step(1)(e);
      },
    },
    img,
    many ? [prev, next, count] : null,
    closeBtn,
  );
  show(index);
  const close = showDialog(overlay);
  closeBtn.focus();
}

/** imageButton is a preview that opens the viewer on gallery at index at. */
export function imageButton(src, alt = "", { gallery = [src], at = 0 } = {}) {
  return h(
    "button",
    {
      class: "image-open",
      type: "button",
      title: alt ? `Enlarge ${alt}` : "Enlarge image",
      "aria-label": alt ? `Enlarge ${alt}` : "Enlarge image",
      onClick: () => viewImage(gallery, at, alt),
    },
    h("img", { src, alt }),
  );
}

/* ------------------------------------------------------------------ menu */

let openMenu = null;

/** MENU_ITEMS are what the arrow keys move between, including a node passed
 *  in with one of these roles. */
const MENU_ITEMS = '[role="menuitem"], [role="menuitemradio"]';

/** menu opens a list of actions next to anchor. Each item is
 *  { label, icon, onClick, href, danger, checked, hint }, { separator: true },
 *  { heading }, a node, or null, which is skipped. href opens in a new tab.
 *  A second click on the anchor closes it. */
export function menu(anchor, items, { up = false, wide = false } = {}) {
  if (openMenu && anchor.getAttribute("aria-expanded") === "true") {
    closeMenu();
    return;
  }
  closeMenu();
  const list = h("div", {
    class: "menu" + (wide ? " menu-wide" : ""),
    role: "menu",
  });
  for (const item of items) {
    if (!item) continue;
    if (item instanceof Node) {
      list.append(item);
      continue;
    }
    if (item.separator) {
      list.append(h("div", { class: "menu-sep", role: "separator" }));
      continue;
    }
    if (item.heading) {
      list.append(h("div", { class: "menu-heading" }, item.heading));
      continue;
    }
    const attrs = {
      class: "menu-item" + (item.danger ? " menu-bad" : ""),
      role: item.checked === undefined ? "menuitem" : "menuitemradio",
      "aria-checked": item.checked === undefined ? null : String(!!item.checked),
      onClick: (e) => {
        closeMenu();
        item.onClick?.(e);
      },
    };
    const content = [
      item.icon ? icon(item.icon) : h("span", { class: "menu-icon-space" }),
      h(
        "span",
        { class: "menu-label" },
        h("span", {}, item.label),
        item.hint ? h("span", { class: "menu-hint" }, item.hint) : null,
      ),
      item.checked ? h("span", { class: "menu-check" }, icon(icons.check)) : null,
    ];
    list.append(
      item.href ? externalLink(item.href, attrs, content) : h("button", { type: "button", ...attrs }, content),
    );
  }
  document.body.append(list);
  place(list, anchor, up);
  anchor.setAttribute("aria-expanded", "true");

  const onDown = (e) => {
    if (!list.contains(e.target) && !anchor.contains(e.target)) closeMenu();
  };
  const onKey = (e) => {
    if (e.key === "Escape") {
      closeMenu();
      anchor.focus();
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const items = [...list.querySelectorAll(MENU_ITEMS)];
      const i = items.indexOf(document.activeElement);
      const next = e.key === "ArrowDown" ? i + 1 : i - 1;
      items[(next + items.length) % items.length]?.focus();
    }
  };
  const onResize = () => closeMenu();
  setTimeout(() => document.addEventListener("mousedown", onDown), 0);
  document.addEventListener("keydown", onKey);
  window.addEventListener("resize", onResize);
  openMenu = () => {
    list.remove();
    anchor.setAttribute("aria-expanded", "false");
    document.removeEventListener("mousedown", onDown);
    document.removeEventListener("keydown", onKey);
    window.removeEventListener("resize", onResize);
  };
  // The first action, not a node passed in, such as the budget.
  list.querySelector(".menu-item")?.focus({ preventScroll: true });
}

export function closeMenu() {
  if (openMenu) {
    const close = openMenu;
    openMenu = null;
    close();
  }
}

/** place puts el beside its anchor, kept on screen. */
function place(el, anchor, up) {
  const a = anchor.getBoundingClientRect();
  const m = el.getBoundingClientRect();
  const gap = 6;
  let top = up ? a.top - m.height - gap : a.bottom + gap;
  if (!up && top + m.height > window.innerHeight - 8) top = a.top - m.height - gap;
  if (top < 8) top = 8;
  const left = Math.max(8, Math.min(a.left, window.innerWidth - m.width - 8));
  el.style.top = top + "px";
  el.style.left = left + "px";
}

/* ------------------------------------------------------------ formatting */

/** money formats the gateway's micro-francs. */
export function money(micros) {
  const v = (micros || 0) / 1e6;
  const s = v === 0 ? "0.00" : Math.abs(v) >= 1 ? v.toFixed(2) : v.toPrecision(2);
  return `CHF ${s}`;
}

/** count puts n before noun, plural unless n is 1. */
export function count(n, noun) {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

export function setTitle(title) {
  document.title = title ? `${title} · Keera Chat` : "Keera Chat";
}

/** sentence capitalizes s and ends it with a full stop. */
export function sentence(s) {
  if (!s) return s;
  s = s[0].toUpperCase() + s.slice(1);
  return /[.!?…]$/.test(s) ? s : s + ".";
}

/** oneLine collapses whitespace and cuts to max characters, at a word if it can. */
export function oneLine(s, max) {
  s = s.trim().split(/\s+/).join(" ");
  const chars = [...s];
  if (chars.length <= max) return s;
  let cut = chars.slice(0, max - 1).join("");
  const i = cut.lastIndexOf(" ");
  if (i > max / 2) cut = cut.slice(0, i);
  return cut.replace(/[\s\p{P}]+$/u, "") + "…";
}

export function day(iso) {
  return new Date(iso).toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
  });
}

/** AGENT_ICONS are the icons people give their agents in Keera Agents, by
 *  name. They match its panel's; change them in both. The first, a robot, is
 *  the default, also for a name this list does not know. */
const AGENT_ICONS = {
  "": "M12 2v3M8 5h8a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3zM9.5 10.5h.01M14.5 10.5h.01M9.5 14.5h5M2 10v4M22 10v4M9 18v3M15 18v3",
  sparkles:
    "M12 3l1.8 4.7 4.7 1.8-4.7 1.8L12 16l-1.8-4.7-4.7-1.8 4.7-1.8zM19 15l.8 2.2 2.2.8-2.2.8L19 21l-.8-2.2-2.2-.8 2.2-.8z",
  chat: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  mail: "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM22 6l-10 7L2 6",
  megaphone: "M3 11v3a1 1 0 0 0 1 1h3l6 4V6l-6 4H4a1 1 0 0 0-1 1zM17 9a4 4 0 0 1 0 6M20 6a8 8 0 0 1 0 12",
  person: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8z",
  code: "M16 18l6-6-6-6M8 6l-6 6 6 6",
  terminal: "M4 17l6-6-6-6M12 19h8",
  tool: "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94z",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
  chart: "M18 20V10M12 20V4M6 20v-6",
  money: "M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6",
  briefcase:
    "M4 7h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16",
  cart: "M9 21a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM20 21a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6",
  calendar: "M8 2v4M16 2v4M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM3 10h18",
  file: icons.file,
  folder: "M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z",
  book: icons.docs,
  search: "M11 3a8 8 0 1 1 0 16 8 8 0 0 1 0-16zM21 21l-4.35-4.35",
  globe:
    "M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zM2 12h20M12 2a15 15 0 0 1 4 10 15 15 0 0 1-4 10 15 15 0 0 1-4-10 15 15 0 0 1 4-10z",
  bolt: "M13 2L3 14h9l-1 8 10-12h-9z",
  heart:
    "M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1 7.8 7.8 7.8-7.8 1-1.1a5.5 5.5 0 0 0 0-7.8z",
  leaf: "M11 20A7 7 0 0 1 4 13c0-6 7-10 16-10 0 9-4 16-9 17zM4 21c4-6 8-9 12-11",
  star: "M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8-6.2-3.2-6.2 3.2L7 14.2 2 9.3l6.9-1z",
};

export function agentIcon(name) {
  return Object.hasOwn(AGENT_ICONS, name) ? AGENT_ICONS[name] : AGENT_ICONS[""];
}

/** agentMark is an agent's icon in a round mark, as Keera Agents shows it. */
export function agentMark(name, cls = "") {
  return h("span", { class: "avatar avatar-agent " + cls, "aria-hidden": "true" }, icon(agentIcon(name)));
}

export function initials(name, email) {
  const words = (name || "").trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[words.length - 1][0]).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (email || "?").slice(0, 2).toUpperCase();
}

/** touch reports whether the screen is used by touch, with no mouse to
 *  hover. Focusing a field there opens the keyboard, and Enter is the only
 *  way to start a new line. */
export function touch() {
  return matchMedia("(hover: none) and (pointer: coarse)").matches;
}

/* ----------------------------------------------------------------- theme */

export function theme() {
  return remembered("theme") || "system";
}

export function setTheme(t) {
  if (t === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", t);
  remember("theme", t === "system" ? "" : t);
}

/** remembered and remember keep small per-browser choices. Storage may be
 *  blocked, so both fail quietly. */
export function remembered(key) {
  try {
    return localStorage.getItem("keera.chat." + key) || "";
  } catch {
    return "";
  }
}

export function remember(key, value) {
  try {
    if (value) localStorage.setItem("keera.chat." + key, value);
    else localStorage.removeItem("keera.chat." + key);
  } catch {
    // See remembered.
  }
}
