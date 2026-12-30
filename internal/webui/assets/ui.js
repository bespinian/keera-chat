// DOM helpers, menus, dialogs and formatting. h() mirrors the gateway panel's.
// Children become text nodes, so user or model text is never parsed as markup.

import { icon, icons } from "./icons.js";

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

export function replace(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

/* --------------------------------------------------------------- buttons */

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
