// How a reply arrives: a model's as a stream, an agent's as a task read until
// it is done.

import { api, ApiError } from "./api.js";
import { count } from "./ui.js";

const cutOff = "The reply was cut off before it finished. Try again.";

// How often an agent's task is read while it works.
const followEvery = 1500;
// The longest wait between reads while they fail.
const followMax = 60_000;

/** turn is a message for the server. Failed replies are marked so the
 *  server leaves them out. A model that does not read images refuses them,
 *  so it is told they were left out instead. */
export function turn(m, vision) {
  const t = { role: m.role, content: m.content || "" };
  if (m.images?.length && vision) t.images = m.images;
  else if (m.images?.length) {
    const note = `[${count(m.images.length, "image")} left out here: this model reads text only]`;
    t.content = t.content ? `${note}\n\n${t.content}` : note;
  }
  if (m.files?.length) t.files = m.files;
  if (m.error) t.failed = true;
  return t;
}

/** readReply fills in a model's reply as it streams. The last event says how
 *  it ended. It times the reply from sentAt, a performance.now() reading. */
export async function readReply(stream, reply, paint, sentAt) {
  let raw = "";
  let thought = "";
  let done = false;
  const since = () => Math.round(performance.now() - sentAt);
  for await (const { event, data } of stream) {
    if (event === "delta") {
      reply.first_token_ms ??= since();
      raw += data.content || "";
      thought += data.reasoning || "";
      const split = splitThink(raw);
      reply.content = split.content;
      reply.reasoning = [thought, split.reasoning].filter(Boolean).join("\n\n");
      paint();
    } else if (event === "done") {
      Object.assign(reply, data);
      reply.duration_ms = since();
      done = true;
    }
  }
  // The server always ends with "done", even on refusal. Without it, the
  // stream was cut, such as by a proxy.
  if (!done) reply.error = cutOff;
}

/** endedBy marks a reply the server accepted but that did not finish:
 *  stopped by the person, or cut off. */
export function endedBy(reply, err) {
  if (err?.name === "AbortError") {
    reply.stopped = true;
    // The agent may have finished meanwhile, so a failure is ignored.
    if (reply.task) api.cancelAgentTask(reply.task).catch(() => {});
  } else {
    // Browser errors like "network error" only help admins.
    reply.error = cutOff;
    reply.error_detail = err?.message;
  }
}

/** waiting reports whether an agent's reply is still being worked on. */
export function waiting(m) {
  return !!m.task && !m.content && !m.error && !m.stopped;
}

/** follow reads an agent's task until it is done, and fills in the reply.
 *  It gives up only when Keera Agents no longer has the task. Any other
 *  failure may pass, such as Keera Agents out of reach or refusing the
 *  sign-in for a while, and the agent works on meanwhile. So it keeps trying
 *  and shows why it is still waiting. Only stopping throws. */
export async function follow(state, paint, name) {
  const { reply } = state;
  const signal = state.abort.signal;
  let after = 0;
  let failures = 0;
  for (;;) {
    let t;
    try {
      t = await api.agentTask(reply.task, after, signal);
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      // The page shows sign-in. The reply stays waiting, so it is picked up
      // again after signing in, and the agent's work is not lost.
      if (err instanceof ApiError && err.code === "signed_out") return;
      // Keera Agents' own answer: the task is gone, or not this person's.
      if (err instanceof ApiError && err.code === "not_found") {
        reply.error = "This reply is no longer in Keera Agents.";
        reply.error_detail = err.message;
        return;
      }
      reply.trouble = err?.message || "The reply could not be read.";
      paint();
      failures++;
      await pause(Math.min(followEvery * 2 ** (failures + 1), followMax), signal);
      continue;
    }
    if (reply.trouble) {
      delete reply.trouble;
      paint();
    }
    failures = 0;
    after = t.after;
    if (t.steps.length) {
      reply.steps.push(...t.steps);
      paint();
    }
    if (t.done) {
      reply.content = t.result || "";
      if (t.state === "succeeded") reply.content ||= "Done.";
      else if (t.state === "cancelled") reply.stopped = true;
      else {
        reply.error = `${name} could not finish this.`;
        reply.error_detail = t.error;
      }
      return;
    }
    await pause(followEvery, signal);
  }
}

/** pause waits ms, or rejects as soon as signal aborts. */
function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new DOMException("Stopped", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
}

/** splitThink takes inline <think>…</think> out of a reply, also one still
 *  streaming. Some chat templates open the tag in the prompt, so the reply
 *  only closes it. */
export function splitThink(text) {
  const open = text.match(/^\s*<think>/);
  const end = text.indexOf("</think>");
  if (!open && end < 0) return { content: text, reasoning: "" };
  const from = open ? open[0].length : 0;
  if (end < 0) return { content: "", reasoning: text.slice(from).trim() };
  return {
    content: text.slice(end + "</think>".length).trimStart(),
    reasoning: text.slice(from, end).trim(),
  };
}
