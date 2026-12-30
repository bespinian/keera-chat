// The context meter in the composer: a ring, with details on hover.

import { h, replace, svg } from "./ui.js";

/** contextMeter returns the meter's element, and paint to update it for the
 *  chosen model and the chat's messages. */
export function contextMeter() {
  // pathLength is 100, so the dash offset is the free share.
  const ring = (cls) =>
    svg("circle", {
      class: cls,
      cx: "10",
      cy: "10",
      r: "7.5",
      pathLength: "100",
    });
  const fill = ring("composer-meter-fill");
  // Shown on hover and focus. The ring's label reads it out too.
  const pop = h("div", { class: "meter-pop", id: "meter-pop", role: "tooltip" });
  const el = h(
    "span",
    { class: "composer-meter", role: "img", tabindex: "0", hidden: true, "aria-describedby": "meter-pop" },
    svg("svg", { viewBox: "0 0 20 20", "aria-hidden": "true" }, ring("composer-meter-track"), fill),
    pop,
  );

  /** paint shows how much of the model's context is used. It hides for
   *  a router (no context of its own), for a count by another model (models
   *  count differently), and after a failed reply (maybe refused as too long). */
  function paint(model, messages) {
    const max = model?.context;
    const last = messages?.findLast((m) => m.role === "assistant");
    const counted = messages?.findLast((m) => m.tokens);
    el.hidden = !max || !counted || !!last.error || counted.model !== model.alias;
    if (el.hidden) return;
    const used = counted.tokens;
    const share = Math.min(used / max, 1);
    const name = model.name;
    const full = share >= 0.95;
    const pct = share < 0.01 ? "<1%" : `${Math.round(share * 100)}%`;
    const label = full
      ? `${name}'s context is full.`
      : `${share < 0.01 ? "Less than 1%" : `About ${pct}`} of ${name}'s context used.`;
    el.setAttribute("aria-label", label);
    el.classList.toggle("is-high", share >= 0.8);
    fill.setAttribute("stroke-dashoffset", String(100 - share * 100));
    replace(pop, meterStats(counted, { used, max, share, pct, full, name }));
  }

  return { el, paint };
}

/** meterStats is the context meter's popover: how full the context is,
 *  then what the reply m read, wrote and took, as far as it is known. */
function meterStats(m, { used, max, share, pct, full, name }) {
  const row = (term, value) =>
    value ? h("div", { class: "meter-pop-row" }, h("dt", {}, term), h("dd", {}, value)) : null;
  const tokens = (n) => (n ? `${n.toLocaleString()} ${n === 1 ? "token" : "tokens"}` : "");
  const secs = (ms) => (!ms ? "" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
  // Writing starts with the first token, so the wait before it is left out.
  const writing = m.duration_ms - m.first_token_ms;
  const speed = m.output_tokens && writing > 0 ? `${Math.round(m.output_tokens / (writing / 1000))} tokens/s` : "";
  const stats = [
    row("Read", tokens(m.input_tokens)),
    row("Wrote", tokens(m.output_tokens)),
    row("First token", secs(m.first_token_ms)),
    row("Speed", speed),
    row("Total time", secs(m.duration_ms)),
  ].filter(Boolean);
  return [
    h("div", { class: "meter-pop-head" }, h("span", {}, "Context"), h("span", { class: "meter-pop-pct" }, pct)),
    h("div", { class: "meter" }, h("div", { class: "meter-fill", style: { width: `${share * 100}%` } })),
    h("div", { class: "meter-pop-note" }, `${used.toLocaleString()} of ${max.toLocaleString()} tokens`),
    full
      ? h(
          "div",
          { class: "meter-pop-warn" },
          `${name}'s context is full. Start a new chat, or choose a model that can read more.`,
        )
      : null,
    stats.length ? h("div", { class: "meter-pop-title" }, "Last reply") : null,
    stats.length ? h("dl", { class: "meter-pop-stats" }, ...stats) : null,
  ];
}
