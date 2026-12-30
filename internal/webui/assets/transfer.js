// The file chats are exported to and imported from.

import { idPattern, imageTypes, maxFileBytes, maxFiles, maxImages } from "./limits.js";

const exportFormat = "keera-chat";

/** exportFile leaves the owner out, so another organisation can import it. */
export function exportFile(conversations, instructions) {
  return {
    format: exportFormat,
    version: 1,
    exported_at: new Date().toISOString(),
    instructions: instructions || "",
    conversations: conversations.map(({ owner, ...c }) => c),
  };
}

/** parseExport validates an exported file's text and keeps only known
 *  fields. The file is untrusted. */
export function parseExport(raw) {
  let file;
  try {
    file = JSON.parse(raw);
  } catch {
    // Not JSON. Refused below.
  }
  if (!file || file.format !== exportFormat || !Array.isArray(file.conversations)) {
    throw new Error("This is not a file exported from Keera Chat.");
  }
  if (file.version !== 1) {
    throw new Error("This file comes from a newer Keera Chat, which this one cannot read yet.");
  }
  const conversations = file.conversations.map((c, i) => {
    try {
      return conversation(c);
    } catch (err) {
      throw new Error(`Chat ${i + 1} in this file cannot be read: ${err.message}`);
    }
  });
  return { conversations, instructions: text(file.instructions).slice(0, 8000) };
}

const imagePattern = new RegExp(`^data:(${imageTypes.join("|")});base64,[A-Za-z0-9+/]+=*$`);

function conversation(c) {
  if (!c || typeof c !== "object") throw new Error("it is not a chat.");
  if (!idPattern.test(c.id)) throw new Error("its id is not one Keera Chat makes.");
  if (!Array.isArray(c.messages)) throw new Error("it has no messages.");
  const updated = time(c.updated_at) || new Date().toISOString();
  return {
    id: c.id,
    title: text(c.title) || "Imported chat",
    model: text(c.model),
    key_id: text(c.key_id),
    effort: text(c.effort),
    agent: text(c.agent),
    created_at: time(c.created_at) || updated,
    updated_at: updated,
    messages: c.messages.map(message),
    pinned: c.pinned === true,
  };
}

function message(m) {
  if (!m || (m.role !== "user" && m.role !== "assistant")) {
    throw new Error("a message is neither from a person nor a model.");
  }
  const kept = { role: m.role, content: text(m.content) };
  if (m.images != null) {
    if (!Array.isArray(m.images) || !m.images.every((u) => typeof u === "string" && imagePattern.test(u))) {
      throw new Error("a message has an image that is not a PNG, JPEG, GIF or WebP.");
    }
    if (m.images.length > maxImages) {
      throw new Error(`a message has more than ${maxImages} images.`);
    }
    kept.images = m.images;
  }
  if (m.pdfs != null) {
    // Each PDF is a run of the message's images. Runs do not overlap.
    let end = 0;
    const ok = (p) => {
      const fits = p && typeof p.name === "string" && Number.isSafeInteger(p.at) && Number.isSafeInteger(p.pages);
      if (!fits || p.at < end || p.pages < 1 || p.at + p.pages > (kept.images?.length || 0)) return false;
      end = p.at + p.pages;
      return true;
    };
    if (!Array.isArray(m.pdfs) || !m.pdfs.every(ok)) {
      throw new Error("a message has a PDF whose pages are not among its images.");
    }
    kept.pdfs = m.pdfs.map(({ name, at, pages }) => ({ name, at, pages }));
  }
  if (m.files != null) {
    const ok = (f) => f && typeof f.name === "string" && typeof f.text === "string";
    if (!Array.isArray(m.files) || !m.files.every(ok)) {
      throw new Error("a message has a file that cannot be read.");
    }
    if (m.files.length > maxFiles) {
      throw new Error(`a message has more than ${maxFiles} files.`);
    }
    if (m.files.some((f) => new TextEncoder().encode(f.text).length > maxFileBytes)) {
      throw new Error(`a message has a file larger than ${maxFileBytes >> 10} KB.`);
    }
    kept.files = m.files.map(({ name, text }) => ({ name, text }));
  }
  for (const k of ["model", "agent", "task", "request", "reasoning", "error", "error_detail", "finish"]) {
    if (m[k]) kept[k] = text(m[k]);
  }
  if (Array.isArray(m.steps)) kept.steps = m.steps.filter((s) => typeof s === "string");
  if (m.stopped === true) kept.stopped = true;
  for (const k of ["tokens", "input_tokens", "output_tokens", "first_token_ms", "duration_ms"]) {
    if (Number.isSafeInteger(m[k]) && m[k] > 0) kept[k] = m[k];
  }
  if (time(m.created_at)) kept.created_at = time(m.created_at);
  return kept;
}

function text(v) {
  return typeof v === "string" ? v : "";
}

/** time normalizes v to ISO, so times compare as strings. "" if invalid. */
function time(v) {
  const d = typeof v === "string" ? new Date(v) : null;
  return d && !isNaN(d) ? d.toISOString() : "";
}
