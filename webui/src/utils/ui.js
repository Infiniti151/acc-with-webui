// SPDX-FileCopyrightText: 2026 Infiniti151
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Gives the browser a moment to paint before heavy synchronous work.
 *
 * @param {number} [ms=30] Delay in milliseconds.
 * @returns {Promise<void>} Resolves after `ms` milliseconds.
 */
export const yieldToUI = (ms = 30) =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Svelte action for `.header-split` rows (Config / Logs).
 *
 * When the toolbar wraps onto its own line below the title, it should reach
 * the card's right edge, i.e. also under the arrow / pill pinned in
 * `.header-end`. CSS can't tell when the toolbar has wrapped, so this measures
 * it and exposes the distance as `--toolbar-shift`, which the stylesheet
 * applies as a transform (no reflow, so it can't flip the wrap back and forth).
 *
 * @param {HTMLElement} node The header row element the action is attached to.
 * @returns {{ destroy: () => void }} Svelte action handle; `destroy` stops
 *   both observers.
 */
export function headerSplit(node) {
  const observed = new Set();

  const update = () => {
    const main = node.querySelector(".header-main");
    const title = node.querySelector(".title-group");
    const tools = node.querySelector(".config-controls, .logs-controls");

    let shift = 0;
    if (main && title && tools) {
      const wrapped =
        tools.getBoundingClientRect().top >=
        title.getBoundingClientRect().bottom - 1;
      if (wrapped) {
        shift =
          node.getBoundingClientRect().right -
          main.getBoundingClientRect().right;
      }
    }
    node.style.setProperty("--toolbar-shift", `${Math.max(0, shift)}px`);
  };

  const resizeObserver = new ResizeObserver(update);
  const watch = () => {
    for (const el of [
      node,
      ...node.querySelectorAll(
        ".header-main, .title-group, .config-controls, .logs-controls",
      ),
    ]) {
      if (!observed.has(el)) {
        observed.add(el);
        resizeObserver.observe(el);
      }
    }
    update();
  };

  // The toolbar is added/removed with the section, and titles change with
  // the language
  const mutationObserver = new MutationObserver(watch);
  mutationObserver.observe(node, {
    childList: true,
    subtree: true,
    characterData: true,
  });

  watch();

  return {
    destroy() {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    },
  };
}