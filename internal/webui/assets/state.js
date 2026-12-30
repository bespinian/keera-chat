/** app is the state shared across the page. */
export const app = {
  me: null,
  chats: null,
  conversations: [],
  settings: { instructions: "" },
  // The next message's model, key and effort, { model, key, effort }, or its
  // agent, { agent }.
  choice: null,
  view: null,
  // Streaming replies by conversation id. See chat.js.
  live: new Map(),
  // Unsent messages, { text, attached }, by conversation id, "" for a new
  // chat. Only while the page is open: attachments can be large.
  drafts: new Map(),
  // Opens a path of the page. Set by app.js.
  go: null,
};

/** els are the shell's elements that are painted again. */
export const els = {};
