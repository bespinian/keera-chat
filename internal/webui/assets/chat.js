// One conversation: the thread, with the composer below it.
//
// A reply keeps streaming when the person leaves. Its state lives in
// app.live, and whichever view shows that conversation paints it.
//
// A chat with an agent sends only each new message: the agent keeps the
// chat's history itself. Its reply is a task in Keera Agents, which the page
// reads until it is done. The task's id is saved with the reply, so a reply
// still being worked on is picked up again when the chat is opened.

import { agentHint, chooseFor, chooseNew, routerHint } from "./choice.js";
import { bubbleImages, fileChip } from "./attach.js";
import { autosize, messageComposer, sends } from "./composer.js";
import { copyButton, replyEl } from "./messages.js";
import { accessNotice, stuckNotice } from "./notices.js";
import { waiting } from "./reply.js";
import { resume, send } from "./send.js";
import { saw } from "./sidebar.js";
import { app } from "./state.js";
import { newID } from "./limits.js";
import { summary } from "./store.js";
import { icons, agentMark } from "./icons.js";
import { h, iconButton, iconControl, replace, sentence, setTitle, guarded } from "./ui.js";

/** chatView shows conversation id, or a new chat with what was asked for,
 *  { agent } or { model }, if anything. */
export function chatView(id, asked = null) {
  const view = {
    id,
    el: null,
    render,
    paint,
    retitle,
    focus: () => composer.focus(),
    // For send.js.
    load,
    toEnd,
    restoreMessage: (text, files) => composer.restoreMessage(text, files),
    restoreEdit,
    started: () => !!conv?.messages.length,
    destroy,
  };
  // gone means the view was left.
  let gone = false;
  let conv = id ? null : { id: null, title: "", messages: [] };
  let editing = -1;
  // An edit the server refused, shown again in its box.
  let refusedEdit = null;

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

  const composer = messageComposer({
    ready: () => !!conv,
    busy: () => !!live(),
    onSend: sendHere,
    onStop: () => live()?.abort.abort(),
  });
  const note = h("div", { class: "composer-note" }, "Replies can be wrong. Check what matters.");
  const hero = h("div", { class: "hero" });
  const stuckNote = h("div", { class: "dock-stuck", hidden: true });
  const dock = h("div", { class: "dock" }, h("div", { class: "column" }, stuckNote, composer.el, note));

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
          composer.attach(files);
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
  if (kept) composer.restore(kept.text, kept.attached);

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
    note.hidden = !app.choice || !empty;
    stuckNote.hidden = !stuck;
    if (stuck) replace(stuckNote, stuckNotice(conv));
    composer.paint(conv?.messages);
    paintHero();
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

  /* --------------------------------------------------------- messages */

  function messageEl(m, i) {
    if (m.role === "user") return userEl(m, i);
    return replyEl(conv, i, {
      busy: () => !!live(),
      onRetry: () => sendHere({ regenerate: true }),
      onFork: fork,
    });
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
    box.value = refusedEdit ?? m.content;
    refusedEdit = null;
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

  /* ----------------------------------------------------------- sending */

  function sendHere(message) {
    send(view, conv, message);
  }

  /** restoreEdit opens message i's edit box again, with the refused text. */
  function restoreEdit(i, text) {
    editing = i;
    refusedEdit = text;
  }

  /** fork copies the chat up to message i into a new chat and opens it. */
  const fork = guarded(async (i) => {
    const now = new Date().toISOString();
    const copy = {
      ...conv,
      id: newID(),
      title: `${conv.title} (fork)`,
      created_at: now,
      updated_at: now,
      messages: conv.messages.slice(0, i + 1),
    };
    await app.chats.save(copy);
    saw(summary(copy));
    app.go(null, "/c/" + copy.id);
  });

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
    const unsent = composer.draft();
    if (unsent) app.drafts.set(view.id || "", unsent);
  }

  // Before the first paint, which shows the composer only with a model.
  if (!id) chooseNew(asked);
  render();
  if (id) load();
  return view;
}

/* --------------------------------------------------------------- helpers */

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
