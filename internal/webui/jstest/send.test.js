import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";

// Just enough of a page for the sidebar and toasts to paint into.
class FakeNode {
  children = [];
  append(...nodes) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes) {
    this.children = nodes;
  }
  setAttribute() {}
  addEventListener() {}
  remove() {}
  get text() {
    return this.children.map((c) => c.text ?? c).join("");
  }
}
globalThis.Node = FakeNode;
globalThis.document = {
  body: new FakeNode(),
  createElement: () => new FakeNode(),
  createElementNS: () => new FakeNode(),
  createTextNode: (text) => Object.assign(new FakeNode(), { children: [text] }),
};
// Older Node.js has no Web Locks.
const held = new Set();
Object.defineProperty(globalThis, "navigator", {
  value: {
    locks: {
      async request(name, options, fn) {
        if (held.has(name)) return fn(null);
        held.add(name);
        try {
          return await fn({ name });
        } finally {
          held.delete(name);
        }
      },
    },
  },
});
globalThis.history = { replaceState: mock.fn() };
// Toasts would keep the tests waiting for their timers.
mock.timers.enable({ apis: ["setTimeout"] });

const { api, ApiError } = await import("../assets/api.js");
const { send } = await import("../assets/send.js");
const { app, els } = await import("../assets/state.js");

const refusal = new ApiError(403, "budget", "The budget is spent.");
const model = { alias: "m", name: "Model", vision: true };
const agent = { id: "a", name: "Helper" };

let stored, view, calls;

beforeEach(() => {
  stored = new Map();
  calls = [];
  els.search = { value: "" };
  els.list = new FakeNode();
  app.live.clear();
  app.conversations = [];
  app.choice = { model, key: { id: "k" }, effort: "" };
  app.chats = {
    find: async (id) => stored.get(id) ?? null,
    save: mock.fn(async (c) => void stored.set(c.id, structuredClone(c))),
  };
  view = { id: null };
  for (const name of ["toEnd", "paint", "render", "focus", "load", "restoreMessage", "restoreEdit"]) {
    view[name] = mock.fn();
  }
  app.view = view;
  history.replaceState.mock.resetCalls();
  document.body.children.forEach((host) => host.replaceChildren());
  answer(async function* () {
    yield { event: "delta", data: { content: "Hello" } };
    yield { event: "done", data: {} };
  });
});

/** answer sets what the server does with a message. */
function answer(events) {
  api.chat = async (payload, signal) => {
    calls.push(structuredClone(payload));
    return events(signal);
  };
}

function refuse(err = refusal) {
  api.chat = async () => {
    throw err;
  };
}

const newChat = () => ({ id: null, title: "", messages: [] });

/** startedChat is a stored chat of two questions and answers, on screen. */
function startedChat() {
  const c = {
    id: "c1",
    title: "Old",
    updated_at: "2026-01-01T00:00:00.000Z",
    messages: [
      { role: "user", content: "One" },
      { role: "assistant", content: "First" },
      { role: "user", content: "Two" },
      { role: "assistant", content: "Second" },
    ],
  };
  stored.set(c.id, structuredClone(c));
  view.id = c.id;
  return c;
}

const contents = (c) => c.messages.map((m) => m.content);
const args = (fn) => fn.mock.calls.map((c) => c.arguments);
const toasts = () => document.body.children.map((host) => host.text).join("");

test("a new chat gets its id, title and URL, and is kept", async () => {
  const c = newChat();
  await send(view, c, { content: "Hi there" });
  assert.deepEqual(contents(c), ["Hi there", "Hello"]);
  assert.equal(c.title, "Hi there");
  assert.equal(c.model, "m");
  assert.equal(view.id, c.id);
  assert.equal(args(history.replaceState)[0][2], "/c/" + c.id);
  assert.deepEqual(contents(stored.get(c.id)), ["Hi there", "Hello"]);
  assert.equal(c.messages[1].streaming, false);
  assert.equal(app.live.size, 0);
  assert.equal(app.conversations[0].id, c.id);
});

test("a chat started with only a document is named after it", async () => {
  const c = newChat();
  await send(view, c, { files: [{ name: "a.txt", text: "x" }], about: "a.txt" });
  assert.equal(c.title, "a.txt");
});

test("the question is saved before the reply arrives", async () => {
  const c = newChat();
  answer(async function* () {
    assert.deepEqual(contents(stored.get(c.id)), ["Hi"]);
    yield { event: "delta", data: { content: "Hello" } };
    yield { event: "done", data: {} };
  });
  await send(view, c, { content: "Hi" });
  assert.equal(c.messages[1].error, undefined);
});

test("a refused new chat is rolled back, and the message returns to the composer", async () => {
  const c = newChat();
  const sent = [{ name: "a.txt", text: "x" }];
  refuse();
  await send(view, c, { content: "Hi", sent });
  assert.equal(c.id, null);
  assert.deepEqual(c.messages, []);
  assert.equal(stored.size, 0);
  assert.equal(app.live.size, 0);
  assert.deepEqual(args(view.restoreMessage), [["Hi", sent]]);
  assert.match(toasts(), /The budget is spent/);
});

test("a refused message is not put back in another view", async () => {
  const c = newChat();
  api.chat = async () => {
    app.view = { id: "other", render() {}, focus() {} };
    throw refusal;
  };
  await send(view, c, { content: "Hi" });
  assert.equal(view.restoreMessage.mock.callCount(), 0);
});

test("signed out rolls back without a toast", async () => {
  const c = startedChat();
  refuse(new ApiError(401, "signed_out", "You are signed out."));
  await send(view, c, { content: "Three" });
  assert.equal(c.messages.length, 4);
  assert.equal(toasts(), "");
});

test("stopping before the server accepts rolls back", async () => {
  const c = startedChat();
  api.chat = (payload, signal) =>
    new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
      app.live.get(c.id).abort.abort();
    });
  await send(view, c, { content: "Three" });
  assert.equal(c.messages.length, 4);
  assert.deepEqual(args(view.restoreMessage), [["Three", []]]);
  assert.equal(toasts(), "");
});

test("stopping a reply keeps what arrived", async () => {
  const c = startedChat();
  answer(async function* (signal) {
    yield { event: "delta", data: { content: "Half" } };
    app.live.get(c.id).abort.abort();
    signal.throwIfAborted();
  });
  await send(view, c, { content: "Three" });
  const reply = stored.get(c.id).messages.at(-1);
  assert.equal(reply.content, "Half");
  assert.equal(reply.stopped, true);
  assert.equal(view.restoreMessage.mock.callCount(), 0);
});

test("an unexpected failure before sending shows in the reply", async () => {
  const c = startedChat();
  refuse(new Error("Odd."));
  await send(view, c, { content: "Three" });
  assert.equal(c.messages.at(-1).error, "Odd.");
  assert.equal(app.chats.save.mock.callCount(), 0);
});

test("an edit drops the messages after it", async () => {
  const c = startedChat();
  await send(view, c, { content: "One again", images: undefined, edit: 0 });
  assert.deepEqual(contents(c), ["One again", "Hello"]);
  assert.deepEqual(calls[0].messages, [{ role: "user", content: "One again" }]);
  assert.deepEqual(contents(stored.get(c.id)), ["One again", "Hello"]);
});

test("a refused edit restores the messages and its box", async () => {
  const c = startedChat();
  refuse();
  await send(view, c, { content: "One again", edit: 0 });
  assert.deepEqual(contents(c), ["One", "First", "Two", "Second"]);
  assert.deepEqual(args(view.restoreEdit), [[0, "One again"]]);
  assert.equal(view.restoreMessage.mock.callCount(), 0);
});

test("regenerating replaces the last reply", async () => {
  const c = startedChat();
  await send(view, c, { regenerate: true });
  assert.deepEqual(contents(c), ["One", "First", "Two", "Hello"]);
});

test("a refused regenerate brings the old reply back", async () => {
  const c = startedChat();
  refuse();
  await send(view, c, { regenerate: true });
  assert.deepEqual(contents(c), ["One", "First", "Two", "Second"]);
  assert.equal(view.restoreMessage.mock.callCount(), 0);
  assert.equal(view.restoreEdit.mock.callCount(), 0);
});

test("regenerating without a question does nothing", async () => {
  await send(view, newChat(), { regenerate: true });
  assert.equal(calls.length, 0);
  assert.equal(view.toEnd.mock.callCount(), 0);
});

for (const [name, change] of [
  ["changed", (c) => stored.set(c.id, { ...c, updated_at: "2026-02-02T00:00:00.000Z" })],
  ["deleted", (c) => stored.delete(c.id)],
]) {
  test(`a chat ${name} in another tab is reloaded, not overwritten`, async () => {
    const c = startedChat();
    change(c);
    await send(view, c, { content: "Three" });
    assert.equal(calls.length, 0);
    assert.equal(app.chats.save.mock.callCount(), 0);
    assert.equal(view.load.mock.callCount(), 1);
    assert.deepEqual(args(view.restoreMessage), [["Three", []]]);
    assert.match(toasts(), /changed in another tab/);
  });
}

test("an edit of a chat changed in another tab is dropped", async () => {
  const c = startedChat();
  stored.delete(c.id);
  await send(view, c, { content: "One again", edit: 0 });
  assert.equal(view.restoreEdit.mock.callCount(), 0);
  assert.equal(view.load.mock.callCount(), 1);
});

test("a chat another tab replies in refuses a message", async () => {
  const c = startedChat();
  await navigator.locks.request("keera.chat.reply." + c.id, {}, () => send(view, c, { content: "Three" }));
  assert.equal(calls.length, 0);
  assert.equal(c.messages.length, 4);
  assert.match(toasts(), /still being written/);
});

test("a chat deleted while its reply arrives is not saved again", async () => {
  const c = startedChat();
  answer(async function* () {
    stored.delete(c.id);
    app.live.get(c.id).deleted = true;
    yield { event: "delta", data: { content: "Hello" } };
    yield { event: "done", data: {} };
  });
  await send(view, c, { content: "Three" });
  assert.equal(stored.size, 0);
});

test("an agent gets only the new message, and its task is saved at once", async () => {
  const c = startedChat();
  app.choice = { agent };
  const told = [];
  api.tellAgent = async (...a) => {
    told.push(a);
    return { id: "t1" };
  };
  api.agentTask = async () => {
    assert.equal(stored.get(c.id).messages.at(-1).task, "t1");
    return { after: 1, steps: ["shell: ls"], done: true, state: "succeeded", result: "Did it" };
  };
  await send(view, c, { content: "Three" });
  assert.deepEqual(told, [["a", "c1", { role: "user", content: "Three" }]]);
  const reply = stored.get(c.id).messages.at(-1);
  assert.equal(reply.content, "Did it");
  assert.deepEqual(reply.steps, ["shell: ls"]);
  assert.equal(stored.get(c.id).agent, "a");
});
