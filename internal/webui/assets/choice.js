// What the next message goes to: a model with a key and an effort, or an
// agent.

import { app, els } from "./state.js";
import { icon, icons, agentIcon } from "./icons.js";
import { h, replace, menu, remembered, remember } from "./ui.js";

/** routerHint describes a router that has no description of its own. */
export const routerHint = "Picks the right model for each message";

/** agentHint describes an agent that has no description of its own. */
export const agentHint = "An agent with its own tools and workspace";

/** efforts are the reasoning efforts a model that takes one is offered. The
 *  empty one sends none, so the model decides. */
export const efforts = [
  { value: "", label: "Default", hint: "The model decides" },
  { value: "low", label: "Low", hint: "Quicker, for simple questions" },
  { value: "medium", label: "Medium", hint: "Balanced" },
  { value: "high", label: "High", hint: "Thinks longest, for hard questions" },
];

/** choose sets the model, key and effort for the next message: the ones
 *  asked for if still allowed, else the last picked, else the first. An
 *  effort of undefined means the last picked for that model. Someone with
 *  agents but no model gets the first agent. */
function choose(alias, keyID, effort) {
  const models = app.me.models;
  if (!models.length) {
    app.choice = app.me.agents.length ? { agent: app.me.agents[0] } : null;
    paintPicker();
    return;
  }
  const model =
    models.find((m) => m.alias === alias) || models.find((m) => m.alias === remembered("model")) || models[0];
  const keys = keysFor(model.alias);
  const key =
    keys.find((k) => k.id === keyID) || keys.find((k) => k.id === remembered("key:" + model.alias)) || keys[0];
  effort ??= remembered("effort:" + model.alias);
  if (!model.reasoning || !efforts.some((e) => e.value === effort)) effort = "";
  app.choice = { model, key, effort };
  paintPicker();
}

/** chooseAgent sends the next message to an agent. One no longer offered
 *  falls back to a model. */
function chooseAgent(id) {
  const agent = agentOf(id);
  if (!agent) return choose(null, null);
  app.choice = { agent };
  paintPicker();
}

/** chooseNew picks where a new chat's first message goes: what a link asked
 *  for, else the agent of the chat just left, else the last pick. */
export function chooseNew(asked) {
  if (asked) return asked.agent ? chooseAgent(asked.agent) : choose(asked.model);
  const agent = app.choice?.agent?.id || remembered("agent");
  agent ? chooseAgent(agent) : choose();
}

/** chooseEffort sets how hard the chosen model thinks, and remembers it for
 *  that model. */
export function chooseEffort(effort) {
  const c = app.choice;
  remember("effort:" + c.model.alias, effort);
  choose(c.model.alias, c.key.id, effort);
}

/** chooseFor picks where a started chat's next message goes. An agent keeps
 *  the chat's history itself, so a chat stays with its agent, and a chat
 *  with models stays with models. When that is not offered, such as while
 *  Keera Agents is out of reach, nothing is chosen and the chat says why. */
export function chooseFor(conv) {
  if (!conv.agent && app.me.models.length) return choose(conv.model, conv.key_id, conv.effort);
  const agent = conv.agent && agentOf(conv.agent);
  app.choice = agent ? { agent } : null;
  paintPicker();
}

function keysFor(alias) {
  return app.me.keys.filter((k) => k.models.includes(alias));
}

function paintPicker() {
  const c = app.choice;
  els.picker.hidden = !c;
  if (!c) return;
  replace(
    els.picker,
    c.agent ? icon(agentIcon(c.agent.icon)) : null,
    h("span", { class: "model-picker-name" }, (c.agent || c.model).name),
    icon(icons.chevronDown),
  );
}

/** modelMenu offers the models, and in a new chat the agents too. See
 *  chooseFor. */
export function modelMenu(anchor) {
  const c = app.choice;
  if (!c) return;
  const started = app.view?.started();
  if (started && c.agent) {
    menu(
      anchor,
      [
        { heading: `This chat is with ${c.agent.name}` },
        { label: "New chat", icon: icons.newChat, onClick: () => app.go(null, "/") },
      ],
      { wide: true },
    );
    return;
  }
  const items = app.me.models.map((m) => ({
    label: m.name,
    hint: m.description || (m.router ? routerHint : m.name !== m.alias ? m.alias : ""),
    icon: m.router ? icons.route : icons.sparkle,
    checked: m.alias === c.model?.alias,
    onClick: () => {
      remember("model", m.alias);
      remember("agent", "");
      choose(m.alias);
      app.view?.render();
    },
  }));
  if (!started && app.me.agents.length) {
    if (items.length) items.push({ separator: true });
    items.push({ heading: "Agents" });
    for (const a of app.me.agents) {
      items.push({
        label: a.name,
        hint: a.description || agentHint,
        icon: agentIcon(a.icon),
        checked: a.id === c.agent?.id,
        onClick: () => {
          remember("agent", a.id);
          chooseAgent(a.id);
          app.view?.render();
        },
      });
    }
  }
  // With several keys, the person picks which one pays. Each has its own
  // budget and rules.
  const keys = c.model ? keysFor(c.model.alias) : [];
  if (keys.length > 1) {
    items.push({ separator: true }, { heading: "Send with key" });
    for (const k of keys) {
      items.push({
        label: k.name,
        hint: k.project || "",
        icon: icons.keys,
        checked: k.id === c.key.id,
        onClick: () => {
          remember("key:" + c.model.alias, k.id);
          choose(c.model.alias, k.id, c.effort);
        },
      });
    }
  }
  menu(anchor, items, { wide: true });
}

export function agentOf(id) {
  return app.me.agents.find((a) => a.id === id);
}

/** agentName names an agent, also one no longer offered. */
export function agentName(id) {
  return agentOf(id)?.name || "Agent";
}

/** reader is what reads a message: the chosen model, or the agent's model,
 *  which Keera Agents says reads images or not. */
export function reader(choice) {
  return choice.agent ? { name: choice.agent.name, vision: !!choice.agent.vision } : choice.model;
}
