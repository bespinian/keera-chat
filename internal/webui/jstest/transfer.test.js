import assert from "node:assert/strict";
import { test } from "node:test";

import { idPattern, maxFileBytes, maxFiles, maxImages, newID } from "../assets/limits.js";
import { parseExport } from "../assets/transfer.js";

const id = "c" + "0".repeat(24);
const png = "data:image/png;base64,AAAA";

/** file is an exported file's text holding chats. */
const file = (conversations, more) => JSON.stringify({ format: "keera-chat", version: 1, conversations, ...more });

/** read returns one message after an import. */
const read = (m) =>
  parseExport(file([{ id, messages: [{ role: "user", content: "Hi", ...m }] }])).conversations[0].messages[0];

test("newID makes ids an import accepts", () => {
  assert.match(newID(), idPattern);
  assert.notEqual(newID(), newID());
});

test("parseExport refuses other files", () => {
  for (const raw of ["", "not json", "null", "[]", "{}", '{"format":"keera-chat"}']) {
    assert.throws(() => parseExport(raw), /not a file exported from Keera Chat/, raw);
  }
  assert.throws(() => parseExport(file([], { version: 2 })), /newer Keera Chat/);
});

test("parseExport names the chat it cannot read", () => {
  const good = { id, messages: [] };
  assert.throws(() => parseExport(file([good, null])), /Chat 2 .* not a chat/);
  assert.throws(() => parseExport(file([{ ...good, id: "../x" }])), /Chat 1 .* its id/);
  assert.throws(() => parseExport(file([{ id }])), /no messages/);
  assert.throws(() => parseExport(file([{ id, messages: [{ role: "system" }] }])), /neither from a person nor a model/);
});

test("parseExport keeps known fields only", () => {
  const { conversations } = parseExport(
    file([
      {
        id,
        owner: "someone",
        title: 5,
        model: "m",
        pinned: "yes",
        created_at: "2026-01-02T03:04:05+01:00",
        updated_at: "2026-01-02T03:04:05Z",
        extra: 1,
        messages: [{ role: "assistant", content: "Hi", tokens: -1, output_tokens: 3, stopped: "yes", extra: 1 }],
      },
    ]),
  );
  const [c] = conversations;
  assert.equal(c.title, "Imported chat");
  assert.equal(c.model, "m");
  assert.equal(c.pinned, false);
  assert.equal(c.created_at, "2026-01-02T02:04:05.000Z");
  assert.equal(c.updated_at, "2026-01-02T03:04:05.000Z");
  assert.ok(!("owner" in c) && !("extra" in c));
  assert.deepEqual(c.messages, [{ role: "assistant", content: "Hi", output_tokens: 3 }]);
});

test("parseExport cuts long instructions and ignores other types", () => {
  assert.equal(parseExport(file([], { instructions: "x".repeat(9000) })).instructions.length, 8000);
  assert.equal(parseExport(file([], { instructions: {} })).instructions, "");
});

test("images must be inline and of a known type", () => {
  assert.deepEqual(read({ images: [png] }).images, [png]);
  for (const bad of ["https://example.com/a.png", "data:image/svg+xml;base64,AAAA", png + '" onload="x', 5]) {
    assert.throws(() => read({ images: [bad] }), /PNG, JPEG, GIF or WebP/, String(bad));
  }
  assert.equal(read({ images: Array(maxImages).fill(png) }).images.length, maxImages);
  assert.throws(() => read({ images: Array(maxImages + 1).fill(png) }), /more than 10 images/);
});

test("a PDF's pages must be among the images, without overlap", () => {
  const images = [png, png, png];
  const pdf = (at, pages) => ({ name: "a.pdf", at, pages });
  assert.deepEqual(read({ images, pdfs: [pdf(0, 2), pdf(2, 1)] }).pdfs, [pdf(0, 2), pdf(2, 1)]);
  for (const pdfs of [[pdf(0, 4)], [pdf(-1, 1)], [pdf(0, 0)], [pdf(0, 2), pdf(1, 1)], [pdf(0.5, 1)], "x"]) {
    assert.throws(() => read({ images, pdfs }), /PDF whose pages/, JSON.stringify(pdfs));
  }
  assert.throws(() => read({ pdfs: [pdf(0, 1)] }), /PDF whose pages/);
});

test("files are limited in number and in bytes", () => {
  const f = (text) => ({ name: "a.txt", text });
  assert.deepEqual(read({ files: [{ ...f("x"), extra: 1 }] }).files, [f("x")]);
  assert.throws(() => read({ files: [{ name: "a.txt" }] }), /file that cannot be read/);
  assert.throws(() => read({ files: Array(maxFiles + 1).fill(f("x")) }), /more than 10 files/);
  assert.ok(read({ files: [f("x".repeat(maxFileBytes))] }));
  // Two bytes each in UTF-8.
  assert.throws(() => read({ files: [f("é".repeat(maxFileBytes / 2 + 1))] }), /larger than 512 KB/);
});
