/**
SPDX-FileCopyrightText: 2026 Infiniti151
SPDX-License-Identifier: GPL-3.0-or-later
**/

/** Reactive backing state for the toast notification and confirmation prompt. */
export const toastState = $state({
    message: "",
    type: "info", // 'info' | 'success' | 'warning' | 'error' | 'confirm'
    icon: null,
    visible: false,
    bannerOffset: 0,
    onConfirm: null,
    onCancel: null,
});

let toastTimeout = null;

/** Controller for displaying transient toast messages and confirmation prompts. */
export const toast = {
    /** Current toast message text. */
    get message() {
        return toastState.message;
    },
    /** Current toast variant (`'info'`, `'success'`, `'warning'`, `'error'`, or `'confirm'`). */
    get type() {
        return toastState.type;
    },
    /** Optional icon identifier for the toast. */
    get icon() {
        return toastState.icon;
    },
    /** Whether the toast is currently visible. */
    get visible() {
        return toastState.visible;
    },
    /** Confirm handler for active `'confirm'` toasts, or `null`. */
    get onConfirm() {
        return toastState.onConfirm;
    },
    /** Cancel handler for active `'confirm'` toasts, or `null`. */
    get onCancel() {
        return toastState.onCancel;
    },

    /**
     * Display a toast message and optionally auto-dismiss it after `duration` ms.
     * @param {string} message - Text to display.
     * @param {'info'|'success'|'warning'|'error'|'confirm'} [type='info'] - Visual variant.
     * @param {number} [duration=4000] - Auto-dismiss delay in milliseconds; `0` stays open until dismissed.
     */
    show(message, type = "info", duration = 4000) {
        if (toastTimeout) clearTimeout(toastTimeout);

        toastState.message = message;
        toastState.type = type;
        toastState.visible = true;

        if (duration > 0) {
            toastTimeout = setTimeout(() => {
                this.hide();
            }, duration);
        }
    },

    /**
     * Display an informational toast.
     * @param {string} message - Text to display.
     * @param {number} [duration=4000] - Auto-dismiss delay in milliseconds.
     */
    info(message, duration = 4000) {
        this.show(message, "info", duration);
    },

    /**
     * Display a success toast.
     * @param {string} message - Text to display.
     * @param {number} [duration=4000] - Auto-dismiss delay in milliseconds.
     */
    success(message, duration = 4000) {
        this.show(message, "success", duration);
    },

    /**
     * Display a warning toast.
     * @param {string} message - Text to display.
     * @param {number} [duration=4000] - Auto-dismiss delay in milliseconds.
     */
    warning(message, duration = 4000) {
        this.show(message, "warning", duration);
    },

    /**
     * Display an error toast.
     * @param {string} message - Text to display.
     * @param {number} [duration=4000] - Auto-dismiss delay in milliseconds.
     */
    error(message, duration = 4000) {
        this.show(message, "error", duration);
    },

    /**
     * Update the vertical offset used to position the toast above active banners.
     * @param {number} px - Offset in pixels.
     */
    setBannerOffset(px) {
        toastState.bannerOffset = px;
    },

    /**
     * Show a confirmation toast and resolve with the user's choice.
     * @param {string} message - Confirmation prompt text.
     * @param {Function|{ icon?: string|null, action?: Function|null }} [options={}] - Callback function or options object.
     * @returns {Promise<boolean>} Resolves to `true` when confirmed or `false` when cancelled.
     */
    confirm(message, options = {}) {
        const opts =
            typeof options === "function" ? { action: options } : options;
        const { icon = null, action = null } = opts;

        return new Promise((resolve) => {
            toastState.icon = icon;

            toastState.onConfirm = async () => {
                this.hide(); // Dismiss immediately on Yes
                resolve(true);
                if (action) {
                    try {
                        await action();
                    } catch (e) {
                        console.error(e);
                    }
                }
            };

            toastState.onCancel = () => {
                this.hide(); // Dismiss immediately on No
                resolve(false);
            };

            this.show(message, "confirm", 0);
        });
    },

    /** Hide the active toast and clear any pending auto-dismiss timer. */
    hide() {
        if (toastTimeout) clearTimeout(toastTimeout);
        toastState.visible = false;
    },
};
