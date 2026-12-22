/**
SPDX-FileCopyrightText: 2026 Infiniti151
SPDX-License-Identifier: GPL-3.0-or-later
**/

import { t } from "../i18n.js";
import { exec } from "../utils/exec.js";

const RESTART_FLAG = "/data/local/tmp/acc_restart_required";

/** Reactive backing state for active banner notifications. */
export const bannerState = $state({ items: [] });

// Set once by whoever owns the daemon (see registerRestart)
let restartHandler = null;
let restartBlocked = null;

/** Controller for managing active banners and daemon-restart prompts. */
export const banner = {
    /** Active banner items in `bannerState`. */
    get items() {
        return bannerState.items;
    },

    /**
     * Add a banner, or update it in place if `id` already exists.
     * @param {string} id - Unique banner identifier.
     * @param {Object} options
     * @param {number} [options.order=0] - Sort priority; lower values appear higher on screen.
     * @param {string|null} [options.icon=null] - Icon key (`"warning"` or `"restart"`).
     * @param {string} options.text - Banner message text.
     * @param {string|null} [options.actionLabel=null] - Action button label, if shown.
     * @param {Function|null} [options.onAction=null] - Callback invoked when the action button is clicked.
     * @param {Function|null} [options.actionDisabled=null] - Predicate returning whether the action button is disabled.
     * @param {boolean} [options.pulse=false] - Whether to apply pulse styling to the banner.
     */
    show(
        id,
        {
            order = 0,
            icon = null,
            text,
            actionLabel = null,
            onAction = null,
            actionDisabled = null,
            pulse = false,
        },
    ) {
        const item = {
            id,
            order,
            icon,
            text,
            actionLabel,
            onAction,
            actionDisabled,
            pulse,
        };
        const i = bannerState.items.findIndex((b) => b.id === id);
        if (i === -1) bannerState.items.push(item);
        else bannerState.items[i] = item;
    },

    /**
     * Remove a banner by its `id`.
     * @param {string} id - Identifier of the banner to hide.
     */
    hide(id) {
        bannerState.items = bannerState.items.filter((b) => b.id !== id);
    },

    // ---- Daemon restart banner (persisted with a flag file) ----

    /**
     * Register daemon restart callbacks used by the restart banner action.
     * @param {Object} handlers
     * @param {() => void} handlers.onRestart - Triggers a daemon restart.
     * @param {() => boolean} handlers.isBlocked - Returns whether restarting is currently blocked.
     */
    registerRestart({ onRestart, isBlocked }) {
        restartHandler = onRestart;
        restartBlocked = isBlocked;
    },

    _showRestart() {
        this.show("restart", {
            order: 1,
            icon: "restart",
            text: t("bannerRestartRequired"),
            actionLabel: t("restart"),
            onAction: () => restartHandler?.(),
            actionDisabled: () => (restartBlocked ? restartBlocked() : false),
        });
    },

    /** Restore the banner after a reload if a restart was still pending. */
    async checkRestart() {
        const res = await exec(`test -f ${RESTART_FLAG}`);
        if (res.errno === 0) this._showRestart();
        else this.hide("restart");
    },

    /** Show the restart banner and persist the pending-restart flag file. */
    async requireRestart() {
        this._showRestart();
        await exec(`touch ${RESTART_FLAG}`);
    },

    /** Hide the restart banner and remove the pending-restart flag file. */
    async clearRestart() {
        this.hide("restart");
        await exec(`rm -f ${RESTART_FLAG}`);
    },
};
