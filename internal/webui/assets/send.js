// Sending a message and seeing its reply through: accepted or refused, saved,
// stopped, or picked up again after a reload.
//
// A reply outlives the view it was sent from, so this works on the
// conversation. The view is asked only to show things.

import { api, ApiError } from "./api.js";
import { agentName, reader } from "./choice.js";
import { newID } from "./limits.js";
import { endedBy, follow, readReply, turn } from "./reply.js";
import { saw } from "./sidebar.js";
import { app } from "./state.js";
import { exclusive, summary } from "./store.js";
import { oneLine, toast } from "./ui.js";

/** send sends a message in target, the conversation view shows, or asks again
 *  for its last reply. A refused message goes back to view. */
export async function send(view, target, message) {
  const choice = app.choice;
  if (!choice || app.live.has(target.id)) return;
  const before = target.messages;
  const asked = asking(before, message);
  if (!asked) return;

  // Shown now, saved once the server accepts it.
  const vision = !!reader(choice).vision;
  const turns = asked.map((m) => turn(m, vision));
  const reply = emptyReply(choice);
  target.messages = [...asked, reply];
  // A new chat gets its id now, so its reply lives in app.live like any
  // other. It is saved, and its URL set, only once the server accepts it.
  const fresh = !target.id;
  if (fresh) target.id = newID();
  const state = liveState(target, reply);
  app.live.set(target.id, state);
  view.toEnd();

  // Until the server accepts the message, nothing is saved and the
  // conversation can be rolled back.
  let started = false;
  let changed = false;
  try {
    await exclusive(
      target.id,
      async () => {
        changed = !fresh && (await isStale(target));
        if (changed) {
          throw new ApiError(409, "changed", "This chat changed in another tab, so it was reloaded. Send again.");
        }
        const arrive = await request(target, state, choice, turns);
        started = true;
        await begin(view, target, state, { fresh, message, choice });
        await arrive();
      },
      () => {
        throw new ApiError(409, "busy", "A reply is still being written in this chat, perhaps in another tab.");
      },
    );
  } catch (err) {
    if (started) {
      endedBy(reply, err);
    } else if (err instanceof ApiError || err?.name === "AbortError") {
      // Refused or stopped before the server accepted it.
      target.messages = before;
      if (app.view === view) giveBack(view, message, changed);
      if (err instanceof ApiError && err.code !== "signed_out") toast(err.message, "bad");
    } else {
      reply.error = err?.message || "The reply ended unexpectedly.";
    }
  } finally {
    await settle(target, state, started);
    // A new chat that was never accepted was never saved either.
    if (fresh && !started) target.id = null;
    const v = app.view;
    if (changed && v === view) view.load();
    else if (v && (v === view || v.id === target.id)) v.render();
    if (v === view) view.focus();
  }
}

/** asking returns messages up to the one to answer: the new one, the edited
 *  one, or the last one again. It is null without one to ask again. */
function asking(messages, { content = "", images = [], pdfs = [], files = [], edit = null, regenerate = false }) {
  if (regenerate) {
    const last = messages.findLastIndex((m) => m.role === "user");
    return last < 0 ? null : messages.slice(0, last + 1);
  }
  const ask = { role: "user", content, images, pdfs, files, created_at: new Date().toISOString() };
  return [...(edit === null ? messages : messages.slice(0, edit)), ask];
}

function emptyReply({ agent, model }) {
  return agent
    ? { role: "assistant", agent: agent.id, content: "", steps: [], streaming: true }
    : { role: "assistant", model: model.alias, content: "", reasoning: "", streaming: true };
}

/** isStale reports whether another tab changed or deleted the chat. Sending
 *  from a stale copy would lose that. */
async function isStale(target) {
  const stored = await app.chats.find(target.id);
  return !stored || stored.updated_at !== target.updated_at;
}

/** request sends turns. Once the server accepts them, it returns a function
 *  that fills in the reply as it arrives. */
async function request(target, state, choice, turns) {
  const { reply } = state;
  const paint = () => paintView(target);
  if (choice.agent) {
    // The agent keeps the history, so it gets only the new message, the
    // last turn, in a chat whose id it knows before the chat is saved.
    reply.task = (await api.tellAgent(choice.agent.id, target.id, turns.at(-1))).id;
    return () => follow(state, paint, choice.agent.name);
  }
  const sentAt = performance.now();
  const stream = await api.chat(
    {
      model: choice.model.alias,
      model_name: choice.model.name,
      key_id: choice.key.id,
      instructions: app.settings.instructions,
      messages: turns,
      effort: choice.effort,
    },
    state.abort.signal,
  );
  return () => readReply(stream, reply, paint, sentAt);
}

/** giveBack puts a refused message back in the composer or edit box. A chat
 *  changed in another tab is reloaded, so its edit is dropped. sent is what
 *  was in the tray. */
function giveBack(view, { content = "", sent = [], edit = null, regenerate = false }, changed) {
  if (regenerate) return;
  if (edit === null) view.restoreMessage(content, sent);
  else if (!changed) view.restoreEdit(edit, content);
}

/** begin saves the conversation once the server accepts the message, so
 *  it is not lost if the reply fails. A new chat gets its title and URL
 *  here. */
async function begin(view, target, state, { fresh, message, choice }) {
  // Deleted while the server took the message. An agent's message cannot
  // be stopped on its way, so its task is cancelled once following stops.
  if (state.deleted) return;
  const now = new Date().toISOString();
  if (fresh) {
    target.title = titleFrom(message);
    target.created_at = now;
    if (app.view === view) {
      view.id = target.id;
      history.replaceState(null, "", "/c/" + target.id);
    }
  }
  target.agent = choice.agent?.id;
  if (!choice.agent) {
    target.model = choice.model.alias;
    target.key_id = choice.key.id;
    target.effort = choice.effort;
  }
  target.updated_at = now;
  try {
    await app.chats.save({
      ...target,
      // An agent's reply is kept with its task at once, so it can be
      // picked up again after a reload.
      messages: choice.agent ? target.messages : target.messages.filter((m) => m !== state.reply),
    });
  } catch {
    // The final save retries, and the reply shows any error.
  }
  if (!state.deleted) saw(summary(target));
}

/** resume follows an agent's reply that was still being worked on when
 *  the page closed. Another tab may follow it already. */
export function resume(target, reply) {
  const state = liveState(target, reply);
  exclusive(
    target.id,
    async () => {
      if (app.live.has(target.id)) return;
      // Steps are not saved while the agent works, so read them all again.
      Object.assign(reply, { streaming: true, steps: [] });
      app.live.set(target.id, state);
      // The whole view: the composer now stops the reply rather than sends.
      viewOf(target)?.render();
      try {
        await follow(state, () => paintView(target), agentName(reply.agent));
      } catch (err) {
        // Nothing awaits this, so a rethrown error would be lost.
        endedBy(reply, err);
      } finally {
        await settle(target, state);
        viewOf(target)?.render();
      }
    },
    () => {},
  );
}

/** liveState is a reply being written, as app.live holds it. */
function liveState(target, reply) {
  return { conv: target, reply, abort: new AbortController() };
}

/** viewOf is the view showing the conversation, or null. */
function viewOf(target) {
  return app.view?.id === target.id ? app.view : null;
}

/** paintView paints the reply in the view showing the conversation, if any. */
function paintView(target) {
  viewOf(target)?.paint();
}

/** settle ends a reply: it saves it, unless save is false, and frees the
 *  chat for the next message. */
async function settle(target, state, save = true) {
  state.reply.streaming = false;
  // Only for while the reply is followed.
  delete state.reply.trouble;
  // Do not bring back a chat deleted while its reply arrived.
  const keep = save && !state.deleted;
  if (keep) await saveReply(target, state.reply);
  // Only after saving, so the next message cannot start from before it.
  app.live.delete(target.id);
  if (keep) saw(summary(target));
}

/** saveReply keeps a finished reply. If storage fails, the reply says so. */
async function saveReply(target, reply) {
  target.updated_at = new Date().toISOString();
  reply.created_at ||= target.updated_at;
  try {
    await app.chats.save(target);
  } catch (err) {
    reply.error = `The reply could not be kept. Copy anything you need from it now. ${err.message}`;
    reply.error_detail = undefined;
  }
}

/** titleFrom names a chat after its first message. Asking the model would
 *  spend the person's budget on every new chat. */
function titleFrom({ content = "", images = [], about = "" }) {
  const t = oneLine(content, 60) || oneLine(about, 60);
  if (t) return t;
  if (images.length === 1) return "Image";
  if (images.length > 1) return "Images";
  return "New chat";
}
