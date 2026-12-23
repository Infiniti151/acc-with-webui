// SPDX-FileCopyrightText: 2026 Infiniti151
// SPDX-License-Identifier: GPL-3.0-or-later

import { tick } from "svelte";
import { cubicOut } from "svelte/easing";

// ---------------------------------------------------------------------------
// Timing
// ---------------------------------------------------------------------------

/**
 * Gives the browser a moment to paint before heavy synchronous work.
 *
 * @param {number} [ms=30] Delay in milliseconds.
 * @returns {Promise<void>} Resolves after `ms` milliseconds.
 */
export const yieldToUI = (ms = 30) =>
    new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Transitions & actions
// ---------------------------------------------------------------------------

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

/** Box-model properties that `slideNoFade` collapses to zero. */
const SLIDE_PROPS = [
    "height",
    "padding-top",
    "padding-bottom",
    "margin-top",
    "margin-bottom",
    "border-top-width",
    "border-bottom-width",
];

/**
 * Svelte transition that collapses/expands an element like `slide`, but
 * without fading it.
 *
 * @param {HTMLElement} node The element being transitioned.
 * @param {object} [params]
 * @param {number} [params.duration=300] Duration in milliseconds.
 * @param {(t: number) => number} [params.easing=cubicOut] Easing function.
 * @returns {import("svelte/transition").TransitionConfig} Transition config.
 */
export function slideNoFade(node, { duration = 300, easing = cubicOut } = {}) {
    const s = getComputedStyle(node);
    const sizes = SLIDE_PROPS.map((p) => [
        p,
        Number.parseFloat(s.getPropertyValue(p)) || 0,
    ]);

    return {
        duration,
        easing,
        css: (t) =>
            "overflow: hidden;" +
            sizes
                .map(
                    ([p, v]) => `${p}: ${t * Number(v)}px
`,
                )
                .join(";"),
    };
}

/**
 * Svelte action that animates an element's width whenever its content
 * changes. Honors `prefers-reduced-motion`.
 *
 * @param {HTMLElement} node The element to animate.
 * @param {unknown} _dep Reactive value passed as the action parameter. It is
 *   never read; changing it makes Svelte call `update()` after the DOM has
 *   been updated with the new content.
 * @param {object} [options]
 * @param {number} [options.duration=300] Duration in milliseconds.
 * @returns {{ update: () => void, destroy: () => void }} Svelte action handle.
 */
export function smoothWidth(node, _dep, { duration = 300 } = {}) {
    let prev = node.getBoundingClientRect().width;
    let anim = null;

    return {
        // runs after the DOM has already been updated with the new content
        update() {
            const reduce = window.matchMedia(
                "(prefers-reduced-motion: reduce)",
            ).matches;
            // if a previous animation is still running, continue from where it is
            const from = anim ? node.getBoundingClientRect().width : prev;
            anim?.cancel();
            const to = node.getBoundingClientRect().width;
            prev = to;
            if (reduce || Math.abs(from - to) < 0.5) return;

            const a = node.animate(
                [{ width: `${from}px` }, { width: `${to}px` }],
                {
                    duration,
                    easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
                },
            );
            anim = a;
            a.onfinish = a.oncancel = () => {
                if (anim === a) anim = null;
            };
        },
        destroy() {
            anim?.cancel();
        },
    };
}

/**
 * Svelte action that makes an element's height user-resizable and remembers
 * it. The saved height is applied on mount and updated (debounced) whenever
 * the element is resized.
 *
 * @param {HTMLElement} node The resizable element.
 * @param {string} storageKey `localStorage` key that holds the height.
 * @returns {{ destroy: () => void }} Svelte action handle; `destroy` stops
 *   the resize observer.
 */
export function resizable(node, storageKey) {
    const saved = localStorage.getItem(storageKey);
    if (saved) {
        node.style.height = saved;
    }

    let timeout;
    const observer = new ResizeObserver(() => {
        clearTimeout(timeout);
        timeout = setTimeout(() => {
            if (node.style.height) {
                localStorage.setItem(storageKey, node.style.height);
            }
        }, 200);
    });
    observer.observe(node);

    return {
        destroy() {
            observer.disconnect();
        },
    };
}

// ---------------------------------------------------------------------------
// Scrolling
// ---------------------------------------------------------------------------

/**
 * Scrolls a view so that the Nth search highlight is vertically centered.
 * Does nothing if there is no such highlight.
 *
 * @param {HTMLElement | null | undefined} view The scrollable container.
 * @param {number} index Index among the `mark.search-highlight` elements.
 * @returns {void}
 */
export function scrollToMatch(view, index) {
    const mark = view?.querySelectorAll("mark.search-highlight")[index];
    if (!mark) return;

    const viewRect = view.getBoundingClientRect();
    const markRect = mark.getBoundingClientRect();

    // Center the active mark in the view
    view.scrollTop +=
        markRect.top - viewRect.top - viewRect.height / 2 + markRect.height / 2;
}

/**
 * Moves to the next or previous search match, wrapping around at either end,
 * then scrolls that match into view once the DOM has updated.
 *
 * The caller owns the match index (it is reactive component state), so the
 * new index is handed back through `setIndex` instead of being returned.
 * Does nothing if there are no matches or no view.
 *
 * @param {number} direction `1` for the next match, `-1` for the previous.
 * @param {object} options
 * @param {Array<unknown>} options.matches Current search matches.
 * @param {number} options.index Index of the currently active match.
 * @param {HTMLElement | null | undefined} options.view Scrollable container
 *   that holds the `mark.search-highlight` elements.
 * @param {(index: number) => void} options.setIndex Stores the new index.
 * @param {(match: any, index: number) => void} [options.onStep] Runs after
 *   the index is stored and before scrolling, e.g. to move a text cursor.
 * @returns {void}
 */
export function stepSearchMatch(
    direction,
    { matches, index, view, setIndex, onStep },
) {
    if (matches.length === 0 || !view) return;

    const next = (index + direction + matches.length) % matches.length;
    setIndex(next);
    onStep?.(matches[next], next);

    void tick().then(() => scrollToMatch(view, next));
}

/**
 * Smoothly scrolls the `.m3-card` containing `el` to the center of the
 * viewport. Does nothing if `el` is not inside a card.
 *
 * @param {HTMLElement | null | undefined} el Any element inside the card.
 * @returns {void}
 */
export function scrollCardIntoView(el) {
    const card = el?.closest(".m3-card");
    if (!card) return;

    card.scrollIntoView({
        behavior: "smooth",
        block: "center",
    });
}

/**
 * Smoothly scrolls a container to its top or bottom edge.
 *
 * @param {HTMLElement | null | undefined} el The scrollable container.
 * @param {boolean} toBottom `true` for the bottom edge, `false` for the top.
 * @returns {void}
 */
export function scrollToEdge(el, toBottom) {
    el?.scrollTo({
        top: toBottom ? el.scrollHeight : 0,
        behavior: "smooth",
    });
}

/**
 * Creates a debounced `scroll` event handler that saves the container's
 * scroll position, as a 0-1 ratio, to `localStorage`. Containers that
 * can't scroll are ignored.
 *
 * @param {string} storageKey `localStorage` key that receives the ratio.
 * @returns {(e: Event) => void} Handler to attach as `onscroll`.
 */
export function createDebouncedScrollHandler(storageKey) {
    let timeout;
    return (e) => {
        clearTimeout(timeout);
        timeout = setTimeout(() => {
            const el = /** @type {HTMLElement} */ (e.target);
            const maxScroll = el.scrollHeight - el.clientHeight;
            if (maxScroll <= 0) return;

            const ratio = el.scrollTop / maxScroll;
            localStorage.setItem(storageKey, ratio.toString());
        }, 150);
    };
}

/**
 * Restores a scroll position saved by `createDebouncedScrollHandler`.
 * Smooth scrolling is disabled for the jump, then restored.
 *
 * @param {HTMLElement | null | undefined} el The scrollable container.
 * @param {string} key `localStorage` key that holds the saved ratio.
 * @returns {void}
 */
export function restoreContainerScroll(el, key) {
    if (!el) return;
    const saved = localStorage.getItem(key);
    if (saved === null) return;

    const ratio = Number.parseFloat(saved);
    el.style.scrollBehavior = "auto";

    requestAnimationFrame(() => {
        const maxScroll = el.scrollHeight - el.clientHeight;
        if (maxScroll > 0) {
            el.scrollTop = Math.round(ratio * maxScroll);
        }
        el.style.scrollBehavior = "";
    });
}

/**
 * Sets body scrolling according to the given lock state.
 * Returns a cleanup function that restores the previous overflow.
 *
 * @param {boolean} isLocked Whether body scrolling should be locked.
 * @returns {() => void} Cleanup function.
 */
export function setBodyScrollLock(isLocked) {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = isLocked ? "hidden" : "";

    return () => {
        document.body.style.overflow = previousOverflow;
    };
}

// ---------------------------------------------------------------------------
// Theme colors
// ---------------------------------------------------------------------------

/**
 * Returns the complement of a color by rotating its HSL hue by 180 degrees.
 *
 * @param {string} hex Color as `#RGB` or `#RRGGBB` (the `#` is optional).
 * @returns {string} Uppercase `#RRGGBB` string.
 */
export function getComplementaryHex(hex) {
    let cleanHex = hex.trim().replace("#", "");
    if (cleanHex.length === 3) {
        cleanHex = cleanHex
            .split("")
            .map((c) => c + c)
            .join("");
    }

    const r = Number.parseInt(cleanHex.substring(0, 2), 16) / 255;
    const g = Number.parseInt(cleanHex.substring(2, 4), 16) / 255;
    const b = Number.parseInt(cleanHex.substring(4, 6), 16) / 255;

    const max = Math.max(r, g, b),
        min = Math.min(r, g, b);
    let h,
        s,
        l = (max + min) / 2;

    if (max === min) {
        h = s = 0;
    } else {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
            case r:
                h = (g - b) / d + (g < b ? 6 : 0);
                break;
            case g:
                h = (b - r) / d + 2;
                break;
            case b:
                h = (r - g) / d + 4;
                break;
        }
        h /= 6;
    }

    // Shift Hue by 180 degrees
    h = (h + 0.5) % 1.0;

    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;

    const hue2rgb = (p, q, t) => {
        if (t < 0) t += 1;
        if (t > 1) t -= 1;
        if (t < 1 / 6) return p + (q - p) * 6 * t;
        if (t < 1 / 2) return q;
        if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
        return p;
    };

    const rFinal = Math.round(hue2rgb(p, q, h + 1 / 3) * 255);
    const gFinal = Math.round(hue2rgb(p, q, h) * 255);
    const bFinal = Math.round(hue2rgb(p, q, h - 1 / 3) * 255);

    return `#${rFinal.toString(16).padStart(2, "0")}${gFinal.toString(16).padStart(2, "0")}${bFinal.toString(16).padStart(2, "0")}`.toUpperCase();
}

/**
 * For each Material primary/secondary/tertiary color token on `:root`,
 * computes its complement and writes it back as `<token>-complement`.
 * Tokens that are missing, or not a plain `#hex` value, fall back to a
 * built-in default color.
 *
 * @returns {void}
 */
export function setupComplementaryColors() {
    const root = document.documentElement;
    const computedStyles = window.getComputedStyle(root);

    const targetColors = [
        {
            name: "primary",
            variable: "--md-sys-color-primary",
            defaultHex: "#FBC02D",
        },
        {
            name: "secondary",
            variable: "--md-sys-color-secondary",
            defaultHex: "#AEB0B2",
        },
        {
            name: "tertiary",
            variable: "--md-sys-color-tertiary",
            defaultHex: "#7D5260",
        },
        {
            name: "on-primary",
            variable: "--md-sys-color-on-primary",
            defaultHex: "#000000",
        },
        {
            name: "on-secondary",
            variable: "--md-sys-color-on-secondary",
            defaultHex: "#3A3005",
        },
        {
            name: "on-tertiary",
            variable: "--md-sys-color-on-tertiary",
            defaultHex: "#441A0E",
        },
    ];

    targetColors.forEach((color) => {
        let activeColor = computedStyles
            .getPropertyValue(color.variable)
            .trim();

        if (
            !activeColor ||
            activeColor.startsWith("var") ||
            !activeColor.startsWith("#")
        ) {
            activeColor = color.defaultHex;
        }

        const complementHex = getComplementaryHex(activeColor);

        root.style.setProperty(`${color.variable}-complement`, complementHex);
    });
}

// ---------------------------------------------------------------------------
// Search highlighting (returns HTML for `{@html ...}`)
// ---------------------------------------------------------------------------

/**
 * Escapes the characters that are significant in HTML text content.
 *
 * @param {string} str Raw text.
 * @returns {string} Text that is safe to embed in HTML.
 */
const escapeHtml = (str) =>
    str
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");

/**
 * Compiles a user-typed search query into a case-insensitive, global regex
 * that matches the query literally (regex metacharacters are escaped).
 * The query is used exactly as typed, with no trimming.
 *
 * @param {string} query The search query.
 * @returns {RegExp | null} The regex, or `null` for an empty query.
 */
const searchRegex = (query) =>
    query
        ? new RegExp(
              query.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`),
              "gi",
          )
        : null;

/**
 * Finds every match of `regex` in `text`.
 *
 * @param {string} text Text to search.
 * @param {RegExp} regex A global regex, as built by `searchRegex`.
 * @returns {Array<{ start: number, end: number }>} Match ranges, in order.
 */
const rangesIn = (text, regex) =>
    [...text.matchAll(regex)].map((m) => ({
        start: m.index,
        end: m.index + m[0].length,
    }));

/**
 * Finds every case-insensitive, literal occurrence of `query` in `text`.
 * This is the single source of truth for search results: the match counter,
 * the keyboard navigation and the highlighting all use it, so they always
 * agree.
 *
 * @param {string} text Text to search.
 * @param {string} query Search query, used exactly as typed.
 * @returns {Array<{ start: number, end: number }>} Match ranges in `text`,
 *   in ascending order; empty if either argument is empty.
 */
export function findMatches(text, query) {
    const regex = searchRegex(query);
    return regex && text ? rangesIn(text, regex) : [];
}

/**
 * Wraps highlighted text in the `<mark>` element used by search results.
 *
 * @param {string} html Already-escaped HTML for the matched text.
 * @param {boolean} isCurrent Whether this is the active match.
 * @returns {string} HTML string.
 */
const markHtml = (html, isCurrent) =>
    `<mark class="${isCurrent ? "search-highlight current" : "search-highlight"}">${html}</mark>`;

/**
 * Escapes `text` and wraps each of the given ranges in a `<mark>`. Escaping
 * is applied per segment, so ranges always refer to offsets in the raw text.
 *
 * @param {string} text Raw text.
 * @param {Array<{ start: number, end: number }>} ranges Match ranges in
 *   `text`, in ascending order and non-overlapping.
 * @param {number} currentIndex Overall index of the active match.
 * @param {number} [firstIndex=0] Overall index of `ranges[0]`, for callers
 *   that highlight one piece of a larger text at a time.
 * @returns {string} HTML string.
 */
function highlightRanges(text, ranges, currentIndex, firstIndex = 0) {
    let result = "";
    let lastIdx = 0;

    ranges.forEach((r, i) => {
        result += escapeHtml(text.substring(lastIdx, r.start));
        result += markHtml(
            escapeHtml(text.substring(r.start, r.end)),
            firstIndex + i === currentIndex,
        );
        lastIdx = r.end;
    });

    return result + escapeHtml(text.substring(lastIdx));
}

/**
 * Builds HTML for the config editor's highlight layer: the text, escaped,
 * with every search match wrapped in a `<mark>`.
 *
 * @param {string} text The full config text.
 * @param {Array<{ start: number, end: number }>} matches Match ranges in
 *   `text`, as returned by `findMatches`. Empty means no highlighting.
 * @param {number} currentIndex Index of the active match.
 * @returns {string} HTML string.
 */
export function getHighlightedConfig(text, matches, currentIndex) {
    if (!text) return "";
    return highlightRanges(text, matches, currentIndex);
}

/**
 * Builds HTML for the logs viewer: the text, escaped, with `==> file <==`
 * header lines wrapped in a `.log-file-header` span and every
 * case-insensitive match of `query` wrapped in a `<mark>`.
 *
 * @param {string} text The log text.
 * @param {string} query Current search query; blank means no highlighting.
 * @param {number} [currentIndex=-1] Index of the active match, or -1 for none.
 * @returns {string} HTML string.
 */
export function getHighlightedLogs(text, query, currentIndex = -1) {
    if (!text) return "";

    const regex = searchRegex(query);
    const current = Number(currentIndex);
    let matchCounter = 0;

    return text
        .split("\n")
        .map((line) => {
            let html;
            if (regex) {
                const ranges = rangesIn(line, regex);
                html = highlightRanges(line, ranges, current, matchCounter);
                matchCounter += ranges.length;
            } else {
                html = escapeHtml(line);
            }

            return /^==> .+ <==$/.test(line)
                ? `<span class="log-file-header">${html}</span>`
                : html;
        })
        .join("\n");
}
