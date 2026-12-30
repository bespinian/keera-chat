import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { ApiError } from "../assets/api.js";
import { endedBy, follow, readReply, splitThink, turn, waiting } from "../assets/reply.js";

const noPaint = () => {};

test("splitThink takes the thinking out of a reply", () => {
  for (const [text, content, reasoning] of [
    ["plain answer", "plain answer", ""],
    ["<think>hmm</think>\n\nThe answer", "The answer", "hmm"],
    ["  <think>still thinking", "", "still thinking"],
    ["hmm</think>The answer", "The answer", "hmm"],
    ["x </think> <think>", "<think>", "x"],
  ]) {
    assert.deepEqual(splitThink(text), { content, reasoning }, text);
  }
});

test("turn sends images only to a model that reads them", () => {
  const m = { role: "user", content: "Look", images: ["a", "b"], files: [{ name: "f", text: "t" }] };
  assert.deepEqual(turn(m, true), { role: "user", content: "Look", images: ["a", "b"], files: m.files });
  assert.deepEqual(turn(m, false), {
    role: "user",
    content: "[2 images left out here: this model reads text only]\n\nLook",
    files: m.files,
  });
  assert.equal(
    turn({ role: "user", content: "", images: ["a"] }, false).content,
    "[1 image left out here: this model reads text only]",
  );
});

test("turn marks a failed reply", () => {
  assert.deepEqual(turn({ role: "assistant", content: "half", error: "Cut off." }, true), {
    role: "assistant",
    content: "half",
    failed: true,
  });
});

test("waiting is only for an agent's unfinished reply", () => {
  assert.equal(waiting({ task: "t" }), true);
  assert.equal(waiting({}), false);
  for (const end of [{ content: "x" }, { error: "x" }, { stopped: true }]) {
    assert.equal(waiting({ task: "t", ...end }), false);
  }
});

async function* streamOf(...events) {
  yield* events;
}

test("readReply gathers the pieces, then adds how it ended", async () => {
  const reply = { content: "", reasoning: "" };
  const seen = [];
  await readReply(
    streamOf(
      { event: "delta", data: { content: "<think>hm" } },
      { event: "delta", data: { content: "m</think>Hel" } },
      { event: "delta", data: { content: "lo" } },
      { event: "done", data: { tokens: 7 } },
    ),
    reply,
    () => seen.push([reply.content, reply.reasoning]),
    performance.now(),
  );
  assert.deepEqual(seen, [
    ["", "hm"],
    ["Hel", "hmm"],
    ["Hello", "hmm"],
  ]);
  assert.equal(reply.content, "Hello");
  assert.equal(reply.tokens, 7);
  assert.equal(reply.error, undefined);
  assert.ok(reply.duration_ms >= reply.first_token_ms);
});

test("readReply keeps both kinds of thinking apart", async () => {
  const reply = {};
  await readReply(
    streamOf(
      { event: "delta", data: { reasoning: "hmm" } },
      { event: "delta", data: { content: "<think>and so</think>The answer" } },
      { event: "done", data: {} },
    ),
    reply,
    noPaint,
    performance.now(),
  );
  assert.equal(reply.content, "The answer");
  assert.equal(reply.reasoning, "hmm\n\nand so");
});

test("readReply reports a stream that ends early, and keeps what came", async () => {
  const reply = {};
  await readReply(streamOf({ event: "delta", data: { content: "Hel" } }), reply, noPaint, performance.now());
  assert.equal(reply.content, "Hel");
  assert.match(reply.error, /cut off/);
});

test("endedBy tells a stop from a failure", () => {
  const stopped = {};
  endedBy(stopped, new DOMException("Stopped", "AbortError"));
  assert.deepEqual(stopped, { stopped: true });

  const failed = {};
  endedBy(failed, new Error("network error"));
  assert.match(failed.error, /cut off/);
  assert.equal(failed.error_detail, "network error");
});

/** following runs follow against answers, one per read: a task, or
 *  { status, code } for a refusal. It skips the waits between reads. */
async function following(t, answers, { onPaint = noPaint } = {}) {
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  const paths = [];
  t.mock.method(globalThis, "fetch", async (path) => {
    paths.push(path);
    const a = answers.shift();
    assert.ok(a, "read once too often");
    if (!a.status) return Response.json({ steps: [], after: 0, done: false, ...a });
    return Response.json({ error: { code: a.code, message: "refused" } }, { status: a.status });
  });
  const state = { reply: { task: "t1", content: "", steps: [] }, abort: new AbortController() };
  let ended = false;
  const run = follow(state, () => onPaint(state), "Ada").finally(() => (ended = true));
  // Handled at once, so a rejection is not reported before it is awaited.
  run.catch(() => {});
  for (let i = 0; !ended && i < 1000; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    mock.timers.tick(60_000);
  }
  assert.ok(ended, "follow did not end");
  await run;
  return { reply: state.reply, paths };
}

test("follow gathers steps until the task is done", async (t) => {
  const { reply, paths } = await following(t, [
    { steps: ["shell: ls"], after: 3 },
    { steps: ["shell: cat"], after: 5, done: true, state: "succeeded", result: "Here." },
  ]);
  assert.deepEqual(reply.steps, ["shell: ls", "shell: cat"]);
  assert.equal(reply.content, "Here.");
  assert.deepEqual(paths, ["/api/agents/tasks/t1?after=0", "/api/agents/tasks/t1?after=3"]);
});

test("follow words how a task ended", async (t) => {
  await t.test("without a result", async (t) => {
    const { reply } = await following(t, [{ done: true, state: "succeeded" }]);
    assert.equal(reply.content, "Done.");
  });
  await t.test("cancelled", async (t) => {
    const { reply } = await following(t, [{ done: true, state: "cancelled" }]);
    assert.equal(reply.stopped, true);
  });
  await t.test("failed", async (t) => {
    const { reply } = await following(t, [{ done: true, state: "failed", error: "boom" }]);
    assert.equal(reply.error, "Ada could not finish this.");
    assert.equal(reply.error_detail, "boom");
  });
});

test("follow keeps trying through failures and says so meanwhile", async (t) => {
  const troubles = [];
  const { reply } = await following(
    t,
    [
      { status: 502, code: "agents" },
      { status: 401, code: "agents_rejected" },
      { done: true, state: "succeeded" },
    ],
    { onPaint: (s) => troubles.push(s.reply.trouble) },
  );
  assert.deepEqual(troubles, ["Refused.", "Refused.", undefined]);
  assert.equal(reply.content, "Done.");
  assert.equal(reply.error, undefined);
});

test("follow gives up on a task that is gone", async (t) => {
  const { reply } = await following(t, [{ status: 404, code: "not_found" }]);
  assert.match(reply.error, /no longer in Keera Agents/);
});

test("follow leaves the reply waiting when signed out", async (t) => {
  const { reply } = await following(t, [{ status: 401, code: "signed_out" }]);
  assert.equal(waiting(reply), true);
});

test("follow throws when stopped", async (t) => {
  await assert.rejects(
    following(t, [{ steps: ["shell: ls"] }], { onPaint: (s) => s.abort.abort() }),
    (err) => err.name === "AbortError" && !(err instanceof ApiError),
  );
});
