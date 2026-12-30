// What a chat may hold: its id and its attachments.

export const idPattern = /^c[0-9a-f]{24}$/;

/** newID is random, so ids reveal nothing about who or when. */
export function newID() {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return "c" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// Must match internal/chat/reply.go, so imported chats can be sent.
export const imageTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export const maxImages = 10;
export const maxFiles = 10;
export const maxFileBytes = 512 << 10;
