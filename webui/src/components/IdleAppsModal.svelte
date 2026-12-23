<!--
SPDX-FileCopyrightText: 2026 Infiniti151
SPDX-License-Identifier: GPL-3.0-or-later
-->

<script>
    import { getPackagesInfo, listPackages, pm } from "kernelsu";
    import { tick } from "svelte";
    import { fromAction } from "svelte/attachments";
    import { cubicOut } from "svelte/easing";
    import { fade, fly } from "svelte/transition";
    import { t } from "../i18n.js";
    import { setBodyScrollLock, yieldToUI } from "../utils/ui.js";

    let {
        isOpen = $bindable(false),
        showSystemApps = $bindable(false),
        searchQuery = $bindable(""),
        selectedApps = $bindable([]),
        userAppsList = $bindable([]),
        systemAppsList = $bindable([]),
        idleApps = [],
        onConfirm = () => {},
    } = $props();

    let searchExpanded = $state(false);
    let iconsLoading = $state(false);
    let loadedIconCount = $state(0);
    let iconLoadTotal = $state(0);

    // Called by the parent right after it opens the modal
    export async function prepare() {
        searchExpanded = false;

        if (userAppsList.length === 0) {
            iconsLoading = true;
            await tick();
            await yieldToUI();
            await loadInstalledApps();
        }
    }

    // Combine, filter by search query, and sort reactively based on the System Apps toggle
    const displayedApps = $derived(
        (showSystemApps
            ? [...userAppsList, ...systemAppsList]
            : [
                  ...userAppsList,
                  ...systemAppsList.filter(
                      (app) =>
                          idleApps.includes(app.pkg) ||
                          selectedApps.includes(app.pkg),
                  ),
              ]
        )
            .filter((app) => {
                const query = searchQuery.trim().toLowerCase();
                if (!query) return true;
                return (
                    app.name.toLowerCase().includes(query) ||
                    app.pkg.toLowerCase().includes(query)
                );
            })
            .sort((a, b) => {
                // Compare against the saved state (idleApps)
                const aSelected = idleApps.includes(a.pkg);
                const bSelected = idleApps.includes(b.pkg);

                // Push already-saved apps above unselected apps
                if (aSelected && !bSelected) return -1;
                if (!aSelected && bSelected) return 1;

                // Fallback to alphabetical sorting by name
                return a.name.localeCompare(b.name);
            }),
    );

    function handleAppIconLoad() {
        loadedIconCount += 1;

        if (loadedIconCount >= iconLoadTotal) {
            iconsLoading = false;
        }
    }

    function handleAppIconError() {
        loadedIconCount += 1;

        if (loadedIconCount >= iconLoadTotal) {
            iconsLoading = false;
        }
    }

    // WXP provides the new multi-user pm API (pm.support is true there); KSUN
    // doesn't yet, so fall back to the legacy functions.
    function pickPackageApi() {
        if (
            pm?.support &&
            typeof pm.listPackages === "function" &&
            typeof pm.getPackagesInfo === "function"
        ) {
            return {
                list: (type) => pm.listPackages(type),
                info: (pkgs) => pm.getPackagesInfo(pkgs),
            };
        }
        if (
            typeof listPackages === "function" &&
            typeof getPackagesInfo === "function"
        ) {
            return {
                // eslint-disable-next-line @typescript-eslint/no-deprecated
                list: (type) => listPackages(type),
                // eslint-disable-next-line @typescript-eslint/no-deprecated
                info: (pkgs) => getPackagesInfo(pkgs),
            };
        }
        return null;
    }

    // pm.getPackagesInfo returns one entry per uid (multi-user), so the same
    // package can appear more than once. Keep one entry per package, otherwise
    // the keyed {#each} below would see duplicate keys.
    function toAppList(infos) {
        const seen = new Set();
        const apps = [];
        for (const info of infos) {
            if (seen.has(info.packageName)) continue;
            seen.add(info.packageName);
            const label = info.appLabel || info.packageName;
            apps.push({
                pkg: info.packageName,
                name: label,
                iconUrl: `ksu://icon/${info.packageName}`,
                initial: label.charAt(0).toUpperCase(),
            });
        }
        return apps;
    }

    async function loadInstalledApps() {
        try {
            const api = pickPackageApi();
            if (!api) {
                console.error(
                    "KernelSU package APIs are unavailable. App lists cannot be loaded.",
                );
                iconsLoading = false;
                return;
            }

            const userPkgs = api.list("user") || [];
            if (userPkgs.length > 0) {
                userAppsList = toAppList(api.info(userPkgs) || []);
            }

            const sysPkgs = api.list("system") || [];
            if (sysPkgs.length > 0) {
                systemAppsList = toAppList(api.info(sysPkgs) || []);
            }

            await tick();

            loadedIconCount = 0;
            iconLoadTotal = displayedApps.length;

            if (iconLoadTotal === 0) {
                iconsLoading = false;
            } else {
                setTimeout(() => {
                    iconsLoading = false;
                }, 6000);
            }
        } catch (e) {
            console.error("Failed to load installed apps:", e);
            iconsLoading = false;
        }
    }

    function toggleApp(pkg) {
        if (selectedApps.includes(pkg)) {
            selectedApps = selectedApps.filter((p) => p !== pkg);
        } else {
            selectedApps = [...selectedApps, pkg];
        }
    }

    function clearAllApps() {
        selectedApps = [];
    }

    function checkOverflow(node) {
        const determineOverflow = () => {
            if (node.scrollWidth > node.clientWidth) {
                node.classList.add("is-overflowing");
            } else {
                node.classList.remove("is-overflowing");
            }
        };

        const observer = new ResizeObserver(determineOverflow);
        observer.observe(node);

        return {
            destroy() {
                observer.disconnect();
            },
        };
    }

    $effect(() => setBodyScrollLock(isOpen));
</script>

{#if isOpen}
    <div
        class="modal-backdrop"
        transition:fade={{ duration: 250, easing: cubicOut }}
    >
        <div
            class="m3-modal"
            transition:fly={{ y: 40, duration: 280, easing: cubicOut }}
        >
            <!-- Header -->
            <div class="modal-header">
                <div class="modal-title-group">
                    <IMaterialSymbolsApps class="mi-icon" />
                    <h3 class="modal-title">{t("selectIdleApps")}</h3>
                </div>
                <button
                    type="button"
                    class="modal-close-btn"
                    onclick={() => (isOpen = false)}
                    aria-label={t("close")}
                >
                    <IMaterialSymbolsClose class="mi-icon" />
                </button>
            </div>

            <!-- Top Controls -->
            <div class="modal-top-bar">
                <!-- Clear All -->
                <button
                    class="btn-clear-all"
                    type="button"
                    onclick={clearAllApps}
                    disabled={selectedApps.length === 0 || iconsLoading}
                >
                    <IMaterialSymbolsClearAll class="mi-icon" />
                    <span class="btn-text">{t("clearAll")}</span>
                </button>

                <!-- Search -->
                <div
                    class={[
                        "search-input-wrapper",
                        {
                            expanded: searchExpanded,
                            "disabled-section": iconsLoading,
                        },
                    ]}
                >
                    <IMaterialSymbolsSearch class="mi-icon search-icon" />

                    <input
                        type="text"
                        class="search-input"
                        placeholder={t("searchAppsPlaceholder")}
                        bind:value={searchQuery}
                        onclick={() => {
                            if (!iconsLoading) {
                                searchExpanded = true;
                            }
                        }}
                        disabled={iconsLoading}
                    >

                    {#if searchExpanded}
                        <button
                            type="button"
                            class="clear-search-btn"
                            onclick={() => {
                                searchQuery = "";
                                searchExpanded = false;
                            }}
                            aria-label={t("closeSearchLabel")}
                        >
                            <IMaterialSymbolsClose class="mi-icon" />
                        </button>
                    {/if}
                </div>

                <!-- System Apps -->
                <label
                    class={[
                        "sys-toggle-pill",
                        { "disabled-section": iconsLoading },
                    ]}
                >
                    <IMaterialSymbolsAndroid class="mi-icon" />

                    <span class="btn-text">{t("systemApps")}</span>

                    <span class="m3-switch">
                        <input
                            type="checkbox"
                            bind:checked={showSystemApps}
                            disabled={iconsLoading}
                        >
                        <span class="slider"></span>
                    </span>
                </label>
            </div>

            <!-- Scrollable App List -->
            <div class="app-list-wrapper">
                <div class={["app-list", { "app-list-hidden": iconsLoading }]}>
                    {#each displayedApps as app (app.pkg)}
                        <label
                            class={[
                                "app-item",
                                { selected: selectedApps.includes(app.pkg) },
                            ]}
                        >
                            <div class="app-avatar">
                                <img
                                    class="app-icon-img"
                                    src={app.iconUrl}
                                    alt=""
                                    aria-hidden="true"
                                    onload={handleAppIconLoad}
                                    onerror={handleAppIconError}
                                >
                                <span class="app-initial">{app.initial}</span>
                            </div>

                            <div class="app-info">
                                <span class="app-name">{app.name}</span>

                                <div
                                    class="app-pkg-ticker"
                                    {@attach fromAction(checkOverflow)}
                                >
                                    <span class="app-pkg">{app.pkg}</span>
                                </div>
                            </div>

                            <div class="app-checkbox">
                                <input
                                    type="checkbox"
                                    checked={selectedApps.includes(app.pkg)}
                                    onchange={() => toggleApp(app.pkg)}
                                >
                                <span class="checkmark">
                                    <IMaterialSymbolsCheck class="mi-icon" />
                                </span>
                            </div>
                        </label>
                    {/each}

                    {#if displayedApps.length === 0}
                        <div class="empty-state">
                            <IMaterialSymbolsInbox class="mi-icon" />
                            <p>{t("noAppsFound")}</p>
                        </div>
                    {/if}
                </div>

                {#if iconsLoading}
                    <div class="app-list-loading">
                        <span
                            class="m3-spinner"
                            role="status"
                            aria-label={t("loadingApps")}
                        ></span>
                    </div>
                {/if}
            </div>

            <!-- Footer -->
            <div class="modal-footer">
                <button
                    type="button"
                    class="m3-btn btn-secondary modal-action-btn"
                    onclick={() => (isOpen = false)}
                >
                    {t("cancel")}
                </button>
                <button
                    type="button"
                    class="m3-btn btn-primary modal-action-btn"
                    onclick={() => onConfirm()}
                >
                    {t("confirm")}
                    {#if selectedApps.length > 0 && !iconsLoading}
                        <span class="selection-count">
                            {selectedApps.length}
                        </span>
                    {/if}
                </button>
            </div>
        </div>
    </div>
{/if}
