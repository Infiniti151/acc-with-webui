/**
 * SPDX-FileCopyrightText: 2026 Infiniti151
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";

/** @type {import('@sveltejs/vite-plugin-svelte').SvelteConfig} */
export default {
    preprocess: vitePreprocess(),
    compilerOptions: {
        runes: true,
    },
    vitePlugin: {
        // Keep runes mode for source components only. Libraries in
        // node_modules go back to automatic detection.
        dynamicCompileOptions({ filename }) {
            if (filename.includes("node_modules")) {
                return { runes: undefined };
            }
        },
    },
};
