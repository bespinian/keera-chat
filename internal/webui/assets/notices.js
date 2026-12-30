// Why a chat cannot be started or go on, and who can fix it.

import { app } from "./state.js";
import { externalLink, h } from "./ui.js";

/** accessNotice explains why no model is available, and who can fix it. */
export function accessNotice() {
  const { me } = app;
  const panel = (path, label) => externalLink(me.gateway_url + path, {}, label);
  const org = me.user.org_name || "your organisation";
  let title, body;
  if (me.keys.length) {
    title = "Your key does not allow a chat model";
    body = ["Its rules allow no model that can chat. Ask an administrator of ", org, " to allow one."];
  } else if (me.pending_keys) {
    title = "Your key is waiting to be activated";
    body = [
      "An administrator issued you a key. Activate it under ",
      panel("/access", "My access"),
      " in Keera Gateway, then come back here.",
    ];
  } else if (me.user.role === "admin" || me.user.role === "operator") {
    title = "You have no key yet";
    body = [
      "Chat sends with one of your own API keys. As an administrator you can issue one in your name under ",
      panel("/keys", "API keys"),
      " in Keera Gateway.",
    ];
  } else {
    title = me.inactive_keys ? "Your key is no longer active" : "You have no access yet";
    body = [
      me.inactive_keys ? "It expired or was revoked. " : "",
      "Ask an administrator of ",
      org,
      " for an API key in your name. Once you have one, it works here at once.",
    ];
  }
  return notice(title, body);
}

/** stuckNotice explains why a started chat cannot go on. */
export function stuckNotice(conv) {
  if (conv.agent) {
    return notice(
      "This chat's agent is not available",
      "Keera Agents may be out of reach, or the agent is no longer shared with you. Reload the page to try again.",
    );
  }
  if (app.me.agents.length) {
    return notice(
      "No chat model is available",
      "This chat is with a model, and none is open to you now. Start a new chat to work with an agent.",
    );
  }
  return accessNotice();
}

/** notice is a boxed message: a title, and body below it. */
function notice(title, body) {
  return h("div", { class: "notice" }, h("strong", {}, title), h("p", {}, body));
}
