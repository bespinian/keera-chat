// One conversation: the thread and the composer.
//
// A reply keeps streaming when the person leaves. Its state lives in
// app.live, and whichever view shows that conversation paints it.
//
// A chat with an agent sends only each new message: the agent keeps the
// chat's history itself. Its reply is a task in Keera Agents, which the page
// reads until it is done. The task's id is saved with the reply, so a reply
// still being worked on is picked up again when the chat is opened.

import { render as markdown } from "./markdown.js";
import {
  agentHint,
  agentName,
  agentOf,
  chooseEffort,
  chooseFor,
  chooseNew,
  efforts,
  reader,
  routerHint,
} from "./choice.js";
import { attachFiles, bubbleImages, fileChip, pack, pdfThumb } from "./attach.js";
import { accessNotice, stuckNotice } from "./notices.js";
import { waiting } from "./reply.js";
import { resume, send } from "./send.js";
import { saw } from "./sidebar.js";
import { app } from "./state.js";
import { newID, summary } from "./store.js";
import {
  h,
  icon,
  icons,
  iconButton,
  iconControl,
  imageButton,
  replace,
  toast,
  copyText,
  sentence,
  setTitle,
  svg,
  agentMark,
  menu,
  touch,
  retryButton,
} from "./ui.js";

/** chatView shows conversation id, or a new chat with what was asked for,
 *  { agent } or { model }, if anything. */
export function chatView(id, asked = null) {
  const view = {
    id,
    el: null,
    render,
    paint,
    retitle,
    focus: () => input.focus(),
    // For send.js.
    load,
    toEnd,
    restoreMessage,
    restoreEdit,
    started: () => !!conv?.messages.length,
    destroy,
  };
  // gone means the view was left.
  let gone = false;
  let conv = id ? null : { id: null, title: "", messages: [] };
  let attached = [];
  let editing = -1;
  // An edit the server refused, shown again in its box.
  let draft = null;

  /* --------------------------------------------------------------- DOM */

  const thread = h("div", {
    class: "thread column",
    role: "log",
    "aria-live": "off",
  });
  const scroll = h("div", { class: "chat-scroll" }, thread);
  const toBottom = iconControl(icons.down, "Scroll to the end", {
    class: "to-bottom",
    hidden: true,
    onClick: () => {
      atEnd = true;
      scroll.scrollTo({ top: scroll.scrollHeight, behavior: "smooth" });
    },
  });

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
      if (e.key === "Escape") live()?.abort.abort();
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
  const sendBtn = iconControl(icons.send, "Send", { class: "composer-send", type: "submit" });
  const stopBtn = iconControl(icons.stop, "Stop the reply", {
    class: "composer-send composer-stop",
    hidden: true,
    onClick: () => live()?.abort.abort(),
  });
  // Context meter. pathLength is 100, so the dash offset is the free share.
  const ring = (cls) =>
    svg("circle", {
      class: cls,
      cx: "10",
      cy: "10",
      r: "7.5",
      pathLength: "100",
    });
  const meterFill = ring("composer-meter-fill");
  // Shown on hover and focus. The ring's label reads it out too.
  const meterPop = h("div", { class: "meter-pop", id: "meter-pop", role: "tooltip" });
  const meter = h(
    "span",
    { class: "composer-meter", role: "img", tabindex: "0", hidden: true, "aria-describedby": "meter-pop" },
    svg("svg", { viewBox: "0 0 20 20", "aria-hidden": "true" }, ring("composer-meter-track"), meterFill),
    meterPop,
  );
  const composer = h(
    "form",
    {
      class: "composer",
      onSubmit: (e) => {
        e.preventDefault();
        submit();
      },
      onClick: (e) => {
        if (e.target === composer) input.focus();
      },
    },
    tray,
    input,
    h("div", { class: "composer-row" }, attachBtn, h("div", { class: "spacer" }), meter, effortBtn, sendBtn, stopBtn),
    picker,
  );
  const note = h("div", { class: "composer-note" }, "Replies can be wrong. Check what matters.");
  const hero = h("div", { class: "hero" });
  const stuckNote = h("div", { class: "dock-stuck", hidden: true });
  const dock = h("div", { class: "dock" }, h("div", { class: "column" }, stuckNote, composer, note));

  const el = h(
    "div",
    {
      class: "chat",
      onDragover: (e) => {
        if ([...(e.dataTransfer?.items || [])].some((i) => i.kind === "file")) {
          e.preventDefault();
          el.classList.add("is-dropping");
        }
      },
      onDragleave: (e) => {
        if (!el.contains(e.relatedTarget)) el.classList.remove("is-dropping");
      },
      onDrop: (e) => {
        el.classList.remove("is-dropping");
        const files = [...(e.dataTransfer?.files || [])];
        if (files.length) {
          e.preventDefault();
          attach(files);
        }
      },
    },
    hero,
    scroll,
    toBottom,
    dock,
  );
  view.el = el;

  // A draft left in this chat, or in a new chat, comes back. It is taken, so
  // destroy keeps it again under the chat's id, which a new chat gets on send.
  const kept = app.drafts.get(id || "");
  app.drafts.delete(id || "");
  if (kept) restore(kept.text, kept.attached);

  /* --------------------------------------------------------- scrolling */

  // atEnd means the reader is at the bottom. Someone who scrolled up is not
  // pulled back down by new tokens.
  let atEnd = true;
  scroll.addEventListener("scroll", () => {
    atEnd = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 48;
    toBottom.hidden = atEnd;
  });
  function stick() {
    if (atEnd) scroll.scrollTop = scroll.scrollHeight;
    toBottom.hidden = atEnd || !conv || !conv.messages.length;
  }
  // The thread also resizes without a redraw, such as when a phone keyboard
  // opens or an image loads. This keeps the end in view. The dock floats
  // over the thread, so the thread leaves room for its height.
  const resized = new ResizeObserver(() => {
    el.style.setProperty("--dock-height", `${dock.offsetHeight}px`);
    stick();
  });
  resized.observe(scroll);
  resized.observe(thread);
  resized.observe(dock);

  /* -------------------------------------------------------- rendering */

  function live() {
    return conv?.id && app.live.get(conv.id);
  }

  function render() {
    const empty = !conv || !conv.messages.length;
    el.classList.toggle("is-empty", empty && !!conv);
    el.classList.toggle("is-no-access", !app.choice);
    // Without a model to send to, the composer could only refuse. A started
    // chat says why in its place.
    const stuck = !app.choice && !empty;
    dock.hidden = !app.choice && empty;
    composer.hidden = !app.choice;
    note.hidden = !app.choice || !empty;
    stuckNote.hidden = !stuck;
    if (stuck) replace(stuckNote, stuckNotice(conv));
    input.placeholder = empty ? "How can I help?" : "Reply…";
    paintHero();
    paintEffort();
    paintSend();
    paintMeter();
    setTitle(conv?.title);
    if (!conv) {
      replace(thread, h("div", { class: "thread-loading" }, h("div", { class: "spinner" })));
      return;
    }
    replace(
      thread,
      conv.messages.map((m, i) => messageEl(m, i)),
    );
    stick();
  }

  function toEnd() {
    atEnd = true;
    render();
  }

  // While a reply streams, only its own node is redrawn, once per frame.
  let queued = false;
  function paint() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const l = live();
      if (!l || !conv) return render();
      const i = conv.messages.indexOf(l.reply);
      const node = thread.children[i];
      if (node) node.replaceWith(messageEl(l.reply, i));
      else render();
    });
  }

  function paintHero() {
    if (!conv || conv.messages.length) {
      hero.replaceChildren();
      return;
    }
    replace(
      hero,
      h(
        "div",
        { class: "hero-inner column" },
        app.choice?.agent
          ? agentMark(app.choice.agent.icon, "hero-mark hero-agent")
          : h("img", {
              class: "hero-mark",
              src: "/assets/keera.png",
              alt: "",
              width: 80,
              height: 80,
            }),
        h("h1", { class: "hero-title" }, greeting(app.me.user)),
        app.choice ? heroLine() : accessNotice(),
      ),
    );
  }

  function paintEffort() {
    const c = app.choice;
    effortBtn.hidden = !c?.model?.reasoning;
    if (effortBtn.hidden) return;
    const e = efforts.find((x) => x.value === c.effort);
    replace(effortBtn, c.effort ? e.label : "Effort", icon(icons.chevronDown));
  }

  function paintSend() {
    const busy = !!live();
    sendBtn.hidden = busy;
    stopBtn.hidden = !busy;
    // No app.choice check: without one, the composer is hidden.
    sendBtn.disabled = !conv || (!input.value.trim() && !attached.length);
  }

  /** paintMeter shows how much of the model's context is used. It hides for
   *  a router (no context of its own), for a count by another model (models
   *  count differently), and after a failed reply (maybe refused as too long). */
  function paintMeter() {
    const model = app.choice?.model;
    const max = model?.context;
    const last = conv?.messages.findLast((m) => m.role === "assistant");
    const counted = conv?.messages.findLast((m) => m.tokens);
    meter.hidden = !max || !counted || !!last.error || counted.model !== model.alias;
    if (meter.hidden) return;
    const used = counted.tokens;
    const share = Math.min(used / max, 1);
    const name = model.name;
    const full = share >= 0.95;
    const pct = share < 0.01 ? "<1%" : `${Math.round(share * 100)}%`;
    const label = full
      ? `${name}'s context is full.`
      : `${share < 0.01 ? "Less than 1%" : `About ${pct}`} of ${name}'s context used.`;
    meter.setAttribute("aria-label", label);
    meter.classList.toggle("is-high", share >= 0.8);
    meterFill.setAttribute("stroke-dashoffset", String(100 - share * 100));
    replace(meterPop, meterStats(counted, { used, max, share, pct, full, name }));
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

  /* --------------------------------------------------------- messages */

  function messageEl(m, i) {
    return m.role === "user" ? userEl(m, i) : replyEl(m, i);
  }

  function userEl(m, i) {
    if (editing === i) return editEl(m, i);
    const busy = !!live();
    return h(
      "div",
      { class: "msg msg-user" },
      h(
        "div",
        { class: "bubble" },
        m.images?.length ? bubbleImages(m) : null,
        m.files?.length
          ? h(
              "div",
              { class: "bubble-files" },
              m.files.map((f) => fileChip(f.name)),
            )
          : null,
        m.content ? h("div", { class: "bubble-text" }, m.content) : null,
      ),
      h(
        "div",
        { class: "msg-actions" },
        copyButton(m),
        // An agent keeps its own history, which an edit cannot change.
        !busy && !conv.agent
          ? iconButton(icons.pencil, "Edit", () => {
              editing = i;
              render();
            })
          : null,
      ),
    );
  }

  /** editEl edits a message. Sending drops every message after it. */
  function editEl(m, i) {
    const cancel = () => {
      editing = -1;
      render();
    };
    const save = () => {
      const text = box.value.trim();
      if (!text && !m.images?.length && !m.files?.length) return;
      editing = -1;
      sendHere({ content: text, images: m.images, pdfs: m.pdfs, files: m.files, edit: i });
    };
    const box = h("textarea", {
      class: "edit-input",
      "aria-label": "Edit your message",
      onKeydown: (e) => {
        if (sends(e)) {
          e.preventDefault();
          save();
        }
        if (e.key === "Escape") cancel();
      },
      onInput: () => autosize(box),
    });
    box.value = draft ?? m.content;
    draft = null;
    queueMicrotask(() => {
      autosize(box);
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });
    return h(
      "div",
      { class: "msg" },
      h(
        "div",
        { class: "edit-box" },
        box,
        h(
          "div",
          { class: "edit-row" },
          h("span", { class: "edit-hint" }, "Sending replaces the replies after this message."),
          h("div", { class: "spacer" }),
          h("button", { class: "btn btn-sm", type: "button", onClick: cancel }, "Cancel"),
          h("button", { class: "btn btn-sm btn-primary", type: "button", onClick: save }, "Send"),
        ),
      ),
    );
  }

  function replyEl(m, i) {
    const last = i === conv.messages.length - 1;
    const canRetry = last && !live() && app.choice;
    const body = h("div", { class: "msg-body" });
    if (m.streaming && !m.content && m.reasoning) {
      // Otherwise a model that is only thinking looks stuck.
      body.append(h("div", { class: "thinking shimmer" }, "Thinking…"));
    } else if ((m.streaming || waiting(m)) && !m.content) {
      body.append(
        h(
          "div",
          { class: "typing" },
          h("i"),
          h("i"),
          h("i"),
          h("span", { class: "visually-hidden" }, "Waiting for the reply"),
        ),
      );
    } else if (m.content) {
      const md = markdown(m.content);
      if (m.streaming) md.classList.add("is-streaming");
      body.append(md);
    }

    return h(
      "div",
      { class: "msg" },
      body,
      // An agent already has the message in its own history, so it is not
      // sent again. The person can write a new one instead.
      m.error ? errorEl(m, canRetry && !m.agent) : null,
      m.trouble ? h("div", { class: "msg-note" }, `Still waiting. ${m.trouble}`) : null,
      m.stopped ? h("div", { class: "msg-note" }, "Stopped.") : null,
      m.finish === "length" ? h("div", { class: "msg-note" }, "The reply reached its length limit.") : null,
      m.agent ? agentTail(m, i, last) : modelTail(m, i, last, canRetry),
    );
  }

  /** modelTail is a model reply's actions and its thought process. */
  function modelTail(m, i, last, canRetry) {
    if (m.streaming) return null;
    return [
      actionsEl(
        last,
        copyButton(m),
        m.reasoning ? foldButton(m, i, "showReasoning", icons.thought, "the thought process") : null,
        canRetry && !m.error ? iconButton(icons.retry, "Regenerate", () => sendHere({ regenerate: true })) : null,
        // An agent keeps its own history, which a copy would not have.
        conv.agent ? null : iconButton(icons.fork, "Fork conversation", () => fork(i)),
        // The gateway shows why a reply was refused.
        m.request && m.error
          ? openIn(
              `${app.me.gateway_url}/requests?request_id=${encodeURIComponent(m.request)}`,
              "Open in Keera Gateway",
            )
          : null,
        newSpeaker(i, "model") ? h("span", { class: "msg-model" }, modelName(m.model)) : null,
      ),
      m.reasoning && m.showReasoning
        ? fold("Thought process", h("div", { class: "reasoning-body" }, m.reasoning))
        : null,
    ];
  }

  /** agentTail is an agent reply's actions and its steps. The task opens in
   *  Keera Agents with everything it did. */
  function agentTail(m, i, last) {
    if (m.streaming || waiting(m)) return null;
    const steps = m.steps?.length ? m.steps : null;
    return [
      actionsEl(
        last,
        copyButton(m),
        steps ? foldButton(m, i, "showSteps", icons.steps, "the steps") : null,
        app.me.agents_url && m.task
          ? openIn(`${app.me.agents_url}/tasks/${encodeURIComponent(m.task)}`, "Open in Keera Agents")
          : null,
        newSpeaker(i, "agent")
          ? h(
              "span",
              { class: "msg-model msg-agent" },
              agentMark(agentOf(m.agent)?.icon, "avatar-sm"),
              agentName(m.agent),
            )
          : null,
      ),
      steps && m.showSteps
        ? fold(
            "Steps",
            h(
              "ol",
              { class: "reasoning-body agent-steps" },
              steps.map((step) => h("li", {}, step)),
            ),
          )
        : null,
    ];
  }

  /** newSpeaker reports whether reply i comes from another model or agent
   *  than the reply before it, so its name is worth showing. key is "model"
   *  or "agent". */
  function newSpeaker(i, key) {
    const prev = conv.messages.slice(0, i).findLast((x) => x.role === "assistant");
    return prev?.[key] !== conv.messages[i][key];
  }

  /** openIn links a reply to where it is seen in full, in a new tab. */
  function openIn(href, title) {
    return iconButton(icons.external, title, undefined, { href });
  }

  function actionsEl(last, ...buttons) {
    return h("div", { class: "msg-actions" + (last ? " is-last" : "") }, ...buttons);
  }

  /** foldButton shows or hides one of a reply's folds, such as m.showSteps. */
  function foldButton(m, i, key, glyph, what) {
    return iconButton(
      glyph,
      `${m[key] ? "Hide" : "Show"} ${what}`,
      (e) => {
        m[key] = !m[key];
        const node = replyEl(m, i);
        e.currentTarget.closest(".msg").replaceWith(node);
        node.querySelector(".reasoning")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      },
      { "aria-expanded": m[key] ? "true" : "false" },
    );
  }

  /** fold goes below the actions, so it opens where the person clicked. */
  function fold(head, body) {
    return h("div", { class: "reasoning" }, h("div", { class: "reasoning-head" }, head), body);
  }

  function errorEl(m, canRetry) {
    return h(
      "div",
      { class: "reply-error", role: "alert" },
      h(
        "div",
        {},
        sentence(m.error),
        // The server's own words only help admins, so they stay folded.
        m.error_detail
          ? h("details", { class: "error-detail" }, h("summary", {}, "Details"), h("div", {}, m.error_detail))
          : null,
      ),
      canRetry ? retryButton(() => sendHere({ regenerate: true }), "btn-sm") : null,
    );
  }

  /* ------------------------------------------------------- attachments */

  async function attach(files) {
    if (!app.choice) return;
    await attachFiles(attached, files, reader(app.choice));
    paintTray();
    paintSend();
    input.focus();
  }

  /* ----------------------------------------------------------- sending */

  function submit() {
    const text = input.value.trim();
    // Without conv, the chat is still loading, so the message waits.
    if (!conv || (!text && !attached.length) || live() || !app.choice) return;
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
    sendHere({ content: text, ...packed, about, sent });
  }

  function sendHere(message) {
    send(view, conv, message);
  }

  /** restoreMessage puts a refused message back in the composer, unless
   *  something was written there meanwhile. */
  function restoreMessage(text, files) {
    if (!input.value) restore(text, files);
  }

  /** restoreEdit opens message i's edit box again, with the refused text. */
  function restoreEdit(i, text) {
    editing = i;
    draft = text;
  }

  /** fork copies the chat up to message i into a new chat and opens it. */
  async function fork(i) {
    const now = new Date().toISOString();
    const copy = {
      ...conv,
      id: newID(),
      title: `${conv.title} (fork)`,
      created_at: now,
      updated_at: now,
      messages: conv.messages.slice(0, i + 1),
    };
    try {
      await app.chats.save(copy);
    } catch (err) {
      toast(err.message, "bad");
      return;
    }
    saw(summary(copy));
    app.go(null, "/c/" + copy.id);
  }

  /** retitle applies a sidebar rename, so the next save keeps it. */
  function retitle(title) {
    if (!conv) return;
    conv.title = title;
    setTitle(title);
  }

  /* ------------------------------------------------------------- setup */

  async function load() {
    let failed = "";
    const l = app.live.get(view.id);
    if (l) {
      conv = l.conv;
    } else {
      try {
        conv = await app.chats.find(view.id);
        if (!conv) failed = "This chat is not in this browser. It was deleted, or kept in another browser.";
      } catch (err) {
        failed = err.message;
      }
      // The page closed while the reply arrived, so it was not saved.
      if (conv && conv.messages.at(-1)?.role === "user") {
        conv.messages.push({
          role: "assistant",
          model: conv.model,
          content: "",
          error: "No reply was kept for this message. The page may have closed while it arrived.",
        });
      }
    }
    if (gone) return;
    if (failed) {
      replace(
        thread,
        h(
          "div",
          { class: "thread-failed" },
          h("p", {}, failed),
          h("a", { class: "btn", href: "/", onClick: (e) => app.go(e, "/") }, "Start a new chat"),
        ),
      );
      dock.hidden = true;
      return;
    }
    chooseFor(conv);
    toEnd();
    const last = conv.messages.at(-1);
    if (!l && last && waiting(last)) resume(conv, last);
  }

  function destroy() {
    gone = true;
    resized.disconnect();
    // A live reply keeps streaming, and an unsent message waits.
    const key = view.id || "";
    if (input.value.trim() || attached.length) app.drafts.set(key, { text: input.value, attached });
  }

  // Before the first paint, which shows the composer only with a model.
  if (!id) chooseNew(asked);
  render();
  if (id) load();
  return view;
}

/* --------------------------------------------------------------- helpers */

/** sends: Enter sends, Shift+Enter adds a line. A touch keyboard has no
 *  Shift, so there Enter adds a line and the button sends. */
function sends(e) {
  return e.key === "Enter" && !e.shiftKey && !e.isComposing && !touch();
}

function copyButton(m) {
  return m.content ? iconButton(icons.copy, "Copy", () => copyText(m.content)) : null;
}

/** meterStats is the context meter's popover: how full the context is,
 *  then what the reply m read, wrote and took, as far as it is known. */
function meterStats(m, { used, max, share, pct, full, name }) {
  const row = (term, value) =>
    value ? h("div", { class: "meter-pop-row" }, h("dt", {}, term), h("dd", {}, value)) : null;
  const tokens = (n) => (n ? `${n.toLocaleString()} ${n === 1 ? "token" : "tokens"}` : "");
  const secs = (ms) => (!ms ? "" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
  // Writing starts with the first token, so the wait before it is left out.
  const writing = m.duration_ms - m.first_token_ms;
  const speed = m.output_tokens && writing > 0 ? `${Math.round(m.output_tokens / (writing / 1000))} tokens/s` : "";
  const stats = [
    row("Read", tokens(m.input_tokens)),
    row("Wrote", tokens(m.output_tokens)),
    row("First token", secs(m.first_token_ms)),
    row("Speed", speed),
    row("Total time", secs(m.duration_ms)),
  ].filter(Boolean);
  return [
    h("div", { class: "meter-pop-head" }, h("span", {}, "Context"), h("span", { class: "meter-pop-pct" }, pct)),
    h("div", { class: "meter" }, h("div", { class: "meter-fill", style: { width: `${share * 100}%` } })),
    h("div", { class: "meter-pop-note" }, `${used.toLocaleString()} of ${max.toLocaleString()} tokens`),
    full
      ? h(
          "div",
          { class: "meter-pop-warn" },
          `${name}'s context is full. Start a new chat, or choose a model that can read more.`,
        )
      : null,
    stats.length ? h("div", { class: "meter-pop-title" }, "Last reply") : null,
    stats.length ? h("dl", { class: "meter-pop-stats" }, ...stats) : null,
  ];
}

function greeting(user) {
  const hour = new Date().getHours();
  const part = hour < 5 || hour >= 18 ? "Good evening" : hour < 12 ? "Good morning" : "Good afternoon";
  const first = (user.name || "").trim().split(/\s+/)[0];
  return first ? `${part}, ${first}` : part;
}

/** heroLine names the model or agent before its description. A description
 *  alone reads as if it were about chat itself. A model with nothing to say
 *  gets no line: the picker already names it. */
function heroLine() {
  const a = app.choice.agent;
  const m = app.choice.model;
  const about = a ? a.description || agentHint : m.description || (m.router ? routerHint : "");
  if (!about) return null;
  return h("p", { class: "hero-sub" }, (a || m).name, ": ", sentence(about));
}

function modelName(alias) {
  const m = app.me.models.find((x) => x.alias === alias);
  return m?.name || alias || "";
}

function autosize(el) {
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 320) + "px";
}
