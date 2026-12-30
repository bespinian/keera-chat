// A reply as the thread shows it: its text, actions, folds and errors.

import { render as markdown } from "./markdown.js";
import { agentName, agentOf } from "./choice.js";
import { icons, agentMark } from "./icons.js";
import { waiting } from "./reply.js";
import { app } from "./state.js";
import { h, iconButton, copyText, sentence, retryButton } from "./ui.js";

/** replyEl shows reply i of conv. chat is what the view lends it: busy says
 *  whether a reply is being written, onRetry asks again for the last reply,
 *  and onFork copies the chat up to a message. */
export function replyEl(conv, i, chat) {
  const m = conv.messages[i];
  const last = i === conv.messages.length - 1;
  const canRetry = last && !chat.busy() && app.choice;
  const body = h("div");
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
    m.error ? errorEl(m, canRetry && !m.agent ? chat.onRetry : null) : null,
    m.trouble ? h("div", { class: "msg-note" }, `Still waiting. ${m.trouble}`) : null,
    m.stopped ? h("div", { class: "msg-note" }, "Stopped.") : null,
    m.finish === "length" ? h("div", { class: "msg-note" }, "The reply reached its length limit.") : null,
    m.agent ? agentTail(conv, i, last, chat) : modelTail(conv, i, last, canRetry, chat),
  );
}

/** modelTail is a model reply's actions and its thought process. */
function modelTail(conv, i, last, canRetry, chat) {
  const m = conv.messages[i];
  if (m.streaming) return null;
  return [
    actionsEl(
      last,
      copyButton(m),
      m.reasoning ? foldButton(conv, i, chat, "showReasoning", icons.thought, "the thought process") : null,
      canRetry && !m.error ? iconButton(icons.retry, "Regenerate", chat.onRetry) : null,
      // An agent keeps its own history, which a copy would not have.
      conv.agent ? null : iconButton(icons.fork, "Fork conversation", () => chat.onFork(i)),
      // The gateway shows why a reply was refused.
      m.request && m.error
        ? openIn(`${app.me.gateway_url}/requests?request_id=${encodeURIComponent(m.request)}`, "Open in Keera Gateway")
        : null,
      newSpeaker(conv, i, "model") ? h("span", { class: "msg-model" }, modelName(m.model)) : null,
    ),
    m.reasoning && m.showReasoning ? fold("Thought process", h("div", { class: "reasoning-body" }, m.reasoning)) : null,
  ];
}

/** agentTail is an agent reply's actions and its steps. The task opens in
 *  Keera Agents with everything it did. */
function agentTail(conv, i, last, chat) {
  const m = conv.messages[i];
  if (m.streaming || waiting(m)) return null;
  const steps = m.steps?.length ? m.steps : null;
  return [
    actionsEl(
      last,
      copyButton(m),
      steps ? foldButton(conv, i, chat, "showSteps", icons.steps, "the steps") : null,
      app.me.agents_url && m.task
        ? openIn(`${app.me.agents_url}/tasks/${encodeURIComponent(m.task)}`, "Open in Keera Agents")
        : null,
      newSpeaker(conv, i, "agent")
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

/** newSpeaker reports whether reply i of conv comes from another model or agent
 *  than the reply before it, so its name is worth showing. key is "model"
 *  or "agent". */
function newSpeaker(conv, i, key) {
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
function foldButton(conv, i, chat, key, glyph, what) {
  const m = conv.messages[i];
  return iconButton(
    glyph,
    `${m[key] ? "Hide" : "Show"} ${what}`,
    (e) => {
      m[key] = !m[key];
      const node = replyEl(conv, i, chat);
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

/** errorEl says why a reply failed, with a retry button if onRetry is set. */
function errorEl(m, onRetry) {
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
    onRetry ? retryButton(onRetry, "btn-sm") : null,
  );
}

/** copyButton copies a message's text. It is null without any. */
export function copyButton(m) {
  return m.content ? iconButton(icons.copy, "Copy", () => copyText(m.content)) : null;
}

function modelName(alias) {
  const m = app.me.models.find((x) => x.alias === alias);
  return m?.name || alias || "";
}
