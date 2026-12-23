<!--
SPDX-FileCopyrightText: 2026 Infiniti151
SPDX-License-Identifier: GPL-3.0-or-later
-->

<script>
    import { cubicOut } from "svelte/easing";
    import { fade, fly } from "svelte/transition";
    import { t } from "../i18n.js";
    import { setBodyScrollLock } from "../utils/ui.js";

    let { browser } = $props();

    $effect(() => setBodyScrollLock(browser.isOpen));
</script>

{#if browser.isOpen}
    <div
        class="modal-backdrop"
        transition:fade={{ duration: 250, easing: cubicOut }}
        role="presentation"
    >
        <div
            class="m3-modal dropdown-modal browser-modal"
            transition:fly={{ y: 40, duration: 280, easing: cubicOut }}
            onclick={(e) => e.stopPropagation()}
            onkeydown={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            tabindex="-1"
        >
            <!-- Header -->
            <div class="modal-header">
                <div class="modal-title-group">
                    {#if browser.mode === "file"}
                        <IMaterialSymbolsDescription class="mi-icon" />
                    {:else}
                        <IMaterialSymbolsFolder class="mi-icon" />
                    {/if}
                    <h3 class="modal-title">{browser.title}</h3>
                </div>
                <button
                    type="button"
                    class="modal-close-btn"
                    onclick={() => browser.close()}
                    aria-label={t("close")}
                >
                    <IMaterialSymbolsClose class="mi-icon" />
                </button>
            </div>

            <div class="browser-path"><code>{browser.currentPath}</code></div>

            <!-- Folder / file list -->
            <div class="dropdown-list-wrapper">
                <div class="dropdown-list">
                    {#if browser.canGoUp}
                        <button
                            type="button"
                            class="dropdown-item"
                            onclick={() => browser.navigateParent()}
                        >
                            <span class="browser-item-main">
                                <IMaterialSymbolsArrowUpward class="mi-icon" />
                                <span>{t("parentFolder")}</span>
                            </span>
                        </button>
                    {/if}

                    {#each browser.dirs as dir (dir)}
                        <button
                            type="button"
                            class="dropdown-item"
                            onclick={() => browser.openDirectory(dir)}
                        >
                            <span class="browser-item-main">
                                <IMaterialSymbolsFolder class="mi-icon" />
                                <span>{dir}</span>
                            </span>
                        </button>
                    {/each}

                    {#each browser.files as file (file)}
                        <button
                            type="button"
                            class={[
                                "dropdown-item",
                                { selected: browser.selectedFile === file },
                            ]}
                            onclick={() => browser.selectFile(file)}
                        >
                            <span class="browser-item-main">
                                <IMaterialSymbolsDescription class="mi-icon" />
                                <span>{file}</span>
                            </span>
                            {#if browser.selectedFile === file}
                                <div class="dropdown-check">
                                    <IMaterialSymbolsCheck class="mi-icon" />
                                </div>
                            {/if}
                        </button>
                    {/each}

                    {#if !browser.isLoading &&
                        browser.dirs.length === 0 &&
                        browser.files.length === 0}
                        <div class="empty-state">
                            <IMaterialSymbolsInbox class="mi-icon" />
                            <p>{t("noContentsFound")}</p>
                        </div>
                    {/if}
                </div>
            </div>

            <!-- Footer -->
            <div class="modal-footer">
                <button
                    type="button"
                    class="m3-btn btn-secondary modal-action-btn"
                    onclick={() => browser.close()}
                >
                    {t("cancel")}
                </button>
                <button
                    type="button"
                    class="m3-btn btn-primary modal-action-btn"
                    disabled={browser.mode === "file" && !browser.selectedFile}
                    onclick={() => browser.selectCurrent()}
                >
                    {browser.confirmLabel}
                </button>
            </div>
        </div>
    </div>
{/if}
