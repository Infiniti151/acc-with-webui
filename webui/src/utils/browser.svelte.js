/**
SPDX-FileCopyrightText: 2026 Infiniti151
SPDX-License-Identifier: GPL-3.0-or-later
**/

import { BROWSER_ROOT } from "../config/paths.js";

/**
 * Single-quotes a value for safe use in a shell command, whatever characters
 * it contains (spaces, quotes, $, ...).
 *
 * @param {*} value Value to quote. Converted with `String()` first.
 * @returns {string} The quoted string, ready to interpolate into a command.
 */
export const shellQuote = (value) =>
    `'${String(value).replaceAll("'", String.raw`'\''`)}'`;

/**
 * Minimal folder/file navigator: browse, pick a folder or pick a file.
 *
 *   const browser = new DirectoryBrowser(exec);
 *   browser.open(BROWSER_ROOT, {
 *     mode: "dir" | "file",
 *     filterExtensions: [".txt"],   // file mode only
 *     rootPath: BROWSER_ROOT,       // can't navigate above this
 *     title, confirmLabel,
 *     onSelect: (path) => {},
 *   });
 */
export class DirectoryBrowser {
    isOpen = $state(false);
    currentPath = $state(BROWSER_ROOT);
    rootPath = $state(BROWSER_ROOT);
    dirs = $state([]);
    files = $state([]);
    selectedFile = $state("");
    isLoading = $state(false);

    mode = $state("dir");
    title = $state("");
    confirmLabel = $state("");

    filterExtensions = [];
    onSelectCallback = null;
    loadId = 0;

    constructor(execFn) {
        this.exec = execFn;
    }

    async open(startPath, options = {}) {
        this.rootPath = options.rootPath || startPath || BROWSER_ROOT;
        this.mode = options.mode || "dir";
        this.title = options.title || "";
        this.confirmLabel = options.confirmLabel || "";
        this.filterExtensions = options.filterExtensions || [];
        this.onSelectCallback = options.onSelect || null;
        this.selectedFile = "";
        this.isOpen = true;

        await this.loadContents(startPath || this.rootPath);
    }

    close() {
        this.isOpen = false;
        this.selectedFile = "";
        this.onSelectCallback = null;
    }

    async loadContents(path) {
        const id = ++this.loadId;
        this.currentPath = path;
        this.selectedFile = "";
        this.isLoading = true;

        let dirs = [];
        let files = [];

        try {
            const res = await this.exec(`cd ${shellQuote(path)} && ls -1p`);
            if (res.errno === 0 && res.stdout) {
                const entries = res.stdout
                    .split("\n")
                    .map((e) => e.trim())
                    .filter(Boolean);

                dirs = entries
                    .filter((e) => e.endsWith("/"))
                    .map((e) => e.slice(0, -1));

                if (this.mode === "file") {
                    const exts = this.filterExtensions.map((e) =>
                        e.toLowerCase(),
                    );
                    files = entries
                        .filter((e) => !e.endsWith("/"))
                        .filter(
                            (f) =>
                                exts.length === 0 ||
                                exts.some((ext) =>
                                    f.toLowerCase().endsWith(ext),
                                ),
                        );
                }
            }
        } catch (e) {
            console.error("Directory listing failed:", e);
        }

        // a newer navigation started while this one was running: drop this result
        if (id !== this.loadId) return;

        this.dirs = dirs;
        this.files = files;
        this.isLoading = false;
    }

    get canGoUp() {
        return this.currentPath !== this.rootPath && this.currentPath !== "/";
    }

    async navigateParent() {
        if (!this.canGoUp) return;
        const parent =
            this.currentPath.substring(0, this.currentPath.lastIndexOf("/")) ||
            this.rootPath;
        await this.loadContents(parent);
    }

    async openDirectory(name) {
        const base = this.currentPath === "/" ? "" : this.currentPath;
        await this.loadContents(`${base}/${name}`);
    }

    selectFile(name) {
        this.selectedFile = name;
    }

    selectCurrent() {
        const base = this.currentPath === "/" ? "" : this.currentPath;
        const finalPath =
            this.mode === "file"
                ? `${base}/${this.selectedFile}`
                : this.currentPath;

        if (this.mode === "file" && !this.selectedFile) return;

        const callback = this.onSelectCallback;
        this.close();
        if (callback) callback(finalPath);
    }
}
