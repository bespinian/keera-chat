// The composer: the message being written, its attachments, and the buttons
// around them.

import { attachFiles, fileChip, pack, pdfThumb } from "./attach.js";
import { chooseEffort, efforts, reader } from "./choice.js";
import { icon, icons } from "./icons.js";
import { contextMeter } from "./meter.js";
import { app } from "./state.js";
import { h, iconButton, iconControl, imageButton, menu, replace, toast, touch } from "./ui.js";

/** messageComposer returns the composer's element and what the chat does with
 *  it. ready says whether the chat has loaded, busy whether a reply is being
 *  written. onSend gets the message, onStop ends the reply. */
export function messageComposer({ ready, busy, onSend, onStop }) {
  let attached = [];

  const input = h("textarea", {
    class: "composer-input",
    rows: "1",
    "aria-label": "Message",
    onInput: () => {
      autosize(input);
      paintSend();
    },
    onKeydown: (e) => {
      if (sends(e)) {
        e.preventDefault();
        submit();
      }
      if (e.key === "Escape") onStop();
    },
    onPaste: (e) => {
      const files = [...(e.clipboardData?.files || [])];
      if (files.length) {
        e.preventDefault();
        attach(files);
      }
    },
  });

  const picker = h("input", {
    // No accept list: text files can have any name, so attach checks content.
    type: "file",
    multiple: true,
    hidden: true,
    onChange: () => {
      const files = [...picker.files];
      // Clear, so picking the same file again still fires change.
      picker.value = "";
      attach(files);
    },
  });
  const tray = h("div", { class: "composer-tray", hidden: true });
  const attachBtn = iconButton(icons.plus, "Attach files", () => picker.click(), { class: "composer-attach" });
  // How hard the model thinks, for a model that takes a reasoning effort.
  const effortBtn = h("button", {
    class: "composer-effort",
    type: "button",
    title: "Effort",
    "aria-haspopup": "menu",
    hidden: true,
    onClick: () =>
      menu(
        effortBtn,
        efforts.map((e) => ({
          label: e.label,
          hint: e.hint,
          checked: e.value === app.choice.effort,
          onClick: () => {
            chooseEffort(e.value);
            paintEffort();
          },
        })),
        { wide: true },
      ),
  });
  const meter = contextMeter();
  const sendBtn = iconControl(icons.send, "Send", { class: "composer-send", type: "submit" });
  const stopBtn = iconControl(icons.stop, "Stop the reply", {
    class: "composer-send composer-stop",
    hidden: true,
    onClick: onStop,
  });
  const el = h(
    "form",
    {
      class: "composer",
      onSubmit: (e) => {
        e.preventDefault();
        submit();
      },
      onClick: (e) => {
        if (e.target === el) input.focus();
      },
    },
    tray,
    input,
    h(
      "div",
      { class: "composer-row" },
      attachBtn,
      h("div", { class: "spacer" }),
      meter.el,
      effortBtn,
      sendBtn,
      stopBtn,
    ),
    picker,
  );

  /** paint updates the composer for the chosen model and the chat's messages.
   *  Without a model to send to, it could only refuse, so it hides. */
  function paint(messages) {
    el.hidden = !app.choice;
    input.placeholder = messages?.length ? "Reply…" : "How can I help?";
    paintEffort();
    paintSend();
    meter.paint(app.choice?.model, messages);
  }

  function paintEffort() {
    const c = app.choice;
    effortBtn.hidden = !c?.model?.reasoning;
    if (effortBtn.hidden) return;
    const e = efforts.find((x) => x.value === c.effort);
    replace(effortBtn, c.effort ? e.label : "Effort", icon(icons.chevronDown));
  }

  function paintSend() {
    const writing = busy();
    sendBtn.hidden = writing;
    stopBtn.hidden = !writing;
    // No app.choice check: without one, the composer is hidden.
    sendBtn.disabled = !ready() || (!input.value.trim() && !attached.length);
  }

  function restore(text, files) {
    input.value = text;
    attached = files;
    paintTray();
    // Once on the page, which has the height to measure.
    queueMicrotask(() => autosize(input));
  }

  function paintTray() {
    tray.hidden = attached.length === 0;
    replace(
      tray,
      attached.map((a) =>
        h(
          "div",
          {
            class: a.url || a.pages ? "thumb" : "thumb thumb-file",
            title: a.pages ? null : a.name,
          },
          a.pages ? pdfThumb(a.name, a.pages) : a.url ? imageButton(a.url, a.name) : fileChip(a.name),
          iconControl(icons.close, `Remove ${a.name}`, {
            class: "thumb-remove",
            onClick: () => {
              attached = attached.filter((x) => x !== a);
              paintTray();
              paintSend();
              input.focus();
            },
          }),
        ),
      ),
    );
  }

  async function attach(files) {
    if (!app.choice) return;
    await attachFiles(attached, files, reader(app.choice));
    paintTray();
    paintSend();
    input.focus();
  }

  function submit() {
    const text = input.value.trim();
    // Until ready, the chat is still loading, so the message waits.
    if (!ready() || (!text && !attached.length) || busy() || !app.choice) return;
    let packed;
    try {
      packed = pack(attached, reader(app.choice));
    } catch (err) {
      toast(err.message, "bad");
      return;
    }
    // A chat started with only a document is named after it.
    const about = attached.find((a) => !a.url)?.name;
    const sent = attached;
    input.value = "";
    autosize(input);
    attached = [];
    paintTray();
    onSend({ content: text, ...packed, about, sent });
  }

  /** restoreMessage puts a refused message back, unless something was written
   *  here meanwhile. */
  function restoreMessage(text, files) {
    if (!input.value) restore(text, files);
  }

  /** draft is the unsent message, as restore takes it, or null. */
  function draft() {
    return input.value.trim() || attached.length ? { text: input.value, attached } : null;
  }

  return { el, paint, attach, restore, restoreMessage, draft, focus: () => input.focus() };
}

/** sends: Enter sends, Shift+Enter adds a line. A touch keyboard has no
 *  Shift, so there Enter adds a line and the button sends. */
export function sends(e) {
  return e.key === "Enter" && !e.shiftKey && !e.isComposing && !touch();
}

/** autosize fits a text field to its text, up to a limit. */
export function autosize(el) {
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 320) + "px";
}
