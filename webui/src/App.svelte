<!--
SPDX-FileCopyrightText: 2026 Infiniti151
SPDX-License-Identifier: GPL-3.0-or-later
-->

<script>
    import { onMount, tick, untrack } from "svelte";
    import { fromAction } from "svelte/attachments";
    import { cubicOut } from "svelte/easing";
    import { fade, fly, scale, slide } from "svelte/transition";
    import BannerStack from "./components/BannerStack.svelte";
    import DirectoryBrowserModal from "./components/DirectoryBrowserModal.svelte";
    import DropdownModal from "./components/DropdownModal.svelte";
    import IdleAppsModal from "./components/IdleAppsModal.svelte";
    import ProcessInfoModal from "./components/ProcessInfoModal.svelte";
    import Toast from "./components/Toast.svelte";
    import {
        ACC_RUNTIME_DIR,
        BROWSER_ROOT,
        CONFIG_BACKUP_PATH,
        CONFIG_IMPORT_TMP,
        CONFIG_PATH,
        DEFAULT_CONFIG_PATH,
        EXPORT_DIR,
        EXPORT_FLAG,
        LOGS_PERSISTENT_GLOB,
        LOGS_VOLATILE_GLOB,
        PROP_PATH,
        TEST_HB,
        TEST_KILLED,
        TEST_LOG,
    } from "./config/paths.js";
    import { getAvailableLocales, getLocale, setLocale, t } from "./i18n.js";
    import { banner } from "./stores/banner.svelte.js";
    import { toast } from "./stores/toast.svelte.js";
    import { DirectoryBrowser, shellQuote } from "./utils/browser.svelte.js";
    import { exec } from "./utils/exec.js";
    import {
        createDebouncedScrollHandler,
        findMatches,
        getHighlightedConfig,
        getHighlightedLogs,
        headerSplit,
        resizable,
        restoreContainerScroll,
        scrollCardIntoView,
        scrollToEdge,
        scrollToMatch,
        setupComplementaryColors,
        slideNoFade,
        smoothWidth,
        stepSearchMatch,
        yieldToUI,
    } from "./utils/ui.js";

    // =========================
    // Global
    // =========================
    const version = __APP_VERSION__;
    const accVersion = __ACC_VERSION__ || "--";
    const SCROLL_KEYS = [
        "acc_scroll_pos",
        "acc_log_scroll",
        "acc_editor_scroll",
        "acc_editor_height",
        "acc_testall_height",
        "acc_logs_height",
    ];
    const TIMESTAMP_KEY = "acc_last_unload";
    const MAX_AGE_MS = 6_000; // 6 seconds
    const isRotationRecovery = checkIsRotation();

    const TEST_HB_TIMEOUT = 20; // seconds without a heartbeat before the test is stopped
    const TEST_UNPLUG_POLLS = 2; // consecutive polls (~2 s) without a charger before stopping

    // move accd process out of the app's cgroups
    const MOVE_ACCD_SH = `
    move_accd() {
      local PID
      PID=$(pgrep -xo accd.sh)
      [ -n "$PID" ] || return 1

      # 1. Root unified cgroup & freezer fallbacks
      echo "$PID" > /sys/fs/cgroup/cgroup.procs 2>/dev/null ||
          echo "$PID" > /dev/freezer/tasks 2>/dev/null ||
          echo "$PID" > /dev/sys/fs/cgroup/freezer/tasks 2>/dev/null || true

      # 2. Cpuset fallbacks
      echo "$PID" > /dev/cpuset/tasks 2>/dev/null ||
          echo "$PID" > /dev/sys/fs/cgroup/cpuset/tasks 2>/dev/null || true

      # 3. Schedtune / stune fallbacks
      echo "$PID" > /dev/stune/tasks 2>/dev/null ||
          echo "$PID" > /dev/sys/fs/cgroup/schedtune/tasks 2>/dev/null || true

      # 4. Maximize scheduling priority (OOM adjustment)
      echo -1000 > "/proc/$PID/oom_score_adj" 2>/dev/null || true
    }
  `;

    const TEST_CHECK_CHARGER = true;

    const PLUG_SH = `
    plugged() {
      seen=0
      for d in /sys/class/power_supply/*; do
        t=$(cat $d/type 2>/dev/null)
        case "$t" in Battery|BMS|OTG) continue;; esac
        case "$d" in *[Oo][Tt][Gg]*|*source*) continue;; esac
        for k in $1; do
          [ -f $d/$k ] || continue
          seen=1
          [ "$(cat $d/$k 2>/dev/null)" = 1 ] && return 0
        done
      done
      # nothing exposes online/present, so we can't tell: don't block anything
      [ $seen = 0 ] && return 0
      # Android's own view, independent of node names
      dumpsys battery 2>/dev/null | grep -Eq '(AC|USB|Wireless|Dock) powered: true' && return 0
      return 1
    }
  `;

    // Prints the PID of the live accd.sh, or 0 when it isn't running.
    // If several are alive, report the lowest PID.
    const DAEMON_STATUS_CMD = `
    _dr=
    for _dp in $(pgrep -x accd.sh 2>/dev/null); do
      [ -r /proc/$_dp/status ] || continue
      grep -q '^State:[[:space:]]*[ZX]' /proc/$_dp/status 2>/dev/null && continue
      _dr=$_dp
      break
    done
    if [ -n "$_dr" ]; then echo "$_dr"; else echo 0; fi
  `;

    // Live (non-zombie) accd.sh PIDs, one per line. Used to tell a restarted
    // daemon (new PID) apart from the old one that is still shutting down.
    const DAEMON_PIDS_CMD = `
    for _dp in $(pgrep -x accd.sh 2>/dev/null); do
      [ -r /proc/$_dp/status ] || continue
      grep -q '^State:[[:space:]]*[ZX]' /proc/$_dp/status 2>/dev/null && continue
      echo $_dp
    done
  `;

    const STATUS_CMD = `
    cat /sys/class/power_supply/battery/health 2>/dev/null || echo 0
    printf '\\x1E'
    cat /sys/class/power_supply/battery/temp 2>/dev/null || echo 0
    printf '\\x1E'
    cat /sys/class/power_supply/battery/voltage_now 2>/dev/null || echo 0
    printf '\\x1E'
    cat /sys/class/power_supply/battery/current_now 2>/dev/null || echo 0
    printf '\\x1E'
    ${DAEMON_STATUS_CMD}
    printf '\\x1E'
    p=0
    for d in /sys/class/power_supply/*; do
      t=$(cat $d/type 2>/dev/null)
      case "$t" in Battery|BMS|OTG) continue;; esac
      case "$d" in *[Oo][Tt][Gg]*|*source*) continue;; esac
      for k in online present; do
        [ -f $d/$k ] || continue
        [ "$(cat $d/$k 2>/dev/null)" = 1 ] && { p=1; break 2; }
      done
    done
    if [ $p = 0 ]; then
      dumpsys battery 2>/dev/null | grep -Eq '(AC|USB|Wireless|Dock) powered: true' && p=1
    fi
    echo $p
    printf '\\x1E'
    f=${ACC_RUNTIME_DIR}/.testingsw
    if [ -f $f ] && [ $(( $(date +%s) - $(stat -c %Y $f 2>/dev/null || echo 0) )) -lt 600 ]; then echo 1; else echo 0; fi
    printf '\\x1E'
    cat ${CONFIG_PATH} 2>/dev/null
  `;

    const SWITCH_BANNERS = {
        detecting: () => ({
            icon: "spinner",
            pulse: true,
            text: t("bannerDetectingSwitch"),
        }),
        stopped: () => ({
            icon: "warning",
            text: t("bannerDaemonStoppedNoSwitch"),
            actionLabel: t("testAll"),
            onAction: startTestAllFromBanner,
        }),
        select: () => ({
            icon: "warning",
            text: t("bannerSelectSwitch"),
            actionLabel: t("select"),
            onAction: () => (showSwitchModal = true),
        }),
        waiting: () => ({
            icon: "warning",
            text: t("bannerChargerConnected"),
        }),
        none: () => ({
            icon: "warning",
            text: t("bannerNoSwitchFound"),
        }),
    };

    // Fresh start: drop old scroll positions
    if (!isRotationRecovery) {
        SCROLL_KEYS.forEach((key) => {
            localStorage.removeItem(key);
        });
    }

    // Background Polling Timer
    let statusPollInterval = null;

    // Button Description State
    let activeDescriptions = $state(load("activeDescriptions", {}));

    function toggleDescription(key) {
        activeDescriptions[key] = !activeDescriptions[key];
    }

    function startTestAllFromBanner() {
        if (testAllState === "done") testAllState = "idle"; // a finished run has to be reset first
        handleTestAll();
    }

    async function updateStatus() {
        const epoch = statusEpoch;
        const res = await exec(STATUS_CMD);
        // exec is async: a control action may have started or finished meanwhile
        const staleDaemon = epoch !== statusEpoch || isTransitioning;
        if (res.errno !== 0) {
            console.error(
                `exec failed with errno ${res.errno}:`,
                res.stderr || "Unknown error",
            );
        }
        const [
            healthRes,
            tempRes,
            voltRes,
            currRes,
            statRes,
            plugRes,
            tswRes,
            cfgRes,
        ] = (res.stdout || "").split("\x1E").map((s) => s.trim());

        const isValid =
            healthRes && healthRes !== "ksu not found" && healthRes !== "0";

        health = isValid ? healthRes : "N/A";

        if (!isValid) {
            temperature = voltage = current = "—";
        } else {
            const temp = parseInt(tempRes, 10);
            const volt = parseInt(voltRes, 10);
            const curr = parseInt(currRes, 10);

            currentRaw = Number.isFinite(curr) ? curr : null;

            temperature = Number.isNaN(temp)
                ? "—"
                : `${temp > 100 ? (temp / 10).toFixed(1) : temp} °C`;
            voltage = Number.isNaN(volt)
                ? "—"
                : `${(volt > 100000 ? volt / 1e6 : volt / 1e3).toFixed(2)} V`;
            current = Number.isNaN(curr)
                ? "—"
                : `${Math.floor(curr / 1000)} mA`;
        }

        const rawConfigText = cfgRes || "";
        const capacityMatch = rawConfigText.match(/^capacity=\(([^)]+)\)/m);
        const temperatureMatch = rawConfigText.match(
            /^temperature=\(([^)]+)\)/m,
        );
        const resetBattStatsMatch = rawConfigText.match(
            /^resetBattStats=\(([^)]+)\)/m,
        );
        const aiapcMatch = rawConfigText.match(
            /^allowIdleAbovePcap=(true|false)/m,
        );
        const pbimMatch = rawConfigText.match(
            /^prioritizeBattIdleMode=(true|false|no)/m,
        );
        const omMatch = rawConfigText.match(/^offMid=(true|false)/m);
        const iaMatch = rawConfigText.match(/^idleApps\s*=\s*(.*)/m);
        const switchMatch = rawConfigText.match(/^chargingSwitch=\(([^)]*)\)/m);
        const foMatch = rawConfigText.match(/^forceOff=(true|false)/m);

        let resumeVal = null;
        let pauseVal = null;
        let shutdownVal = null;
        if (capacityMatch?.[1]) {
            const parts = capacityMatch[1].trim().split(/\s+/);
            resumeVal = parseInt(parts[2], 10);
            pauseVal = parseInt(parts[3], 10);
            shutdownVal = parseInt(parts[0], 10);
        }

        // temperature=(cooldown_temp max_temp resume_temp shutdown_temp)
        let maxTempVal = null;
        let resumeTempVal = null;
        let shutdownTempVal = null;
        if (temperatureMatch?.[1]) {
            const parts = temperatureMatch[1].trim().split(/\s+/);
            maxTempVal = parseInt(parts[1], 10);
            resumeTempVal = parseInt(parts[2], 10);
            shutdownTempVal = parseInt(parts[3], 10);
        }

        if (!staleDaemon) {
            const pid = parseInt(statRes, 10);
            isRunning = Number.isFinite(pid) && pid > 0;
            daemonPid = isRunning ? pid : null;
        }
        statusReady = true;

        if (plugRes === "1") {
            isPlugged = true;
            unpluggedPolls = 0;
        } else if (++unpluggedPolls >= 2) {
            isPlugged = false;
        }

        if (tswRes === "1") {
            isAutoSelecting = true;
            lastTestingSw = Date.now();
        } else if (Date.now() - lastTestingSw > 10000) {
            isAutoSelecting = false; // 10s hold avoids flicker between switch cycles
        }

        if (!staleDaemon) {
            daemonStatus = isRunning ? t("running") : t("stopped");
        }

        if (initialLoad && rawConfigText) {
            if (keepRestoredEdits) {
                keepRestoredEdits = false; // one-shot: only the first load after rotation
            } else {
                configText = rawConfigText;
            }

            if (
                resumeVal !== null &&
                pauseVal !== null &&
                shutdownVal !== null &&
                !Number.isNaN(resumeVal) &&
                !Number.isNaN(pauseVal) &&
                !Number.isNaN(shutdownVal)
            ) {
                resumeThresh = resumeVal;
                pauseThresh = pauseVal;
                shutdownThresh = shutdownVal;
            }

            if (
                [maxTempVal, resumeTempVal, shutdownTempVal].every(
                    Number.isFinite,
                )
            ) {
                maxTemp = maxTempVal;
                resumeTemp = resumeTempVal;
                shutdownTemp = shutdownTempVal;
            }

            if (resetBattStatsMatch?.[1]) {
                const params = resetBattStatsMatch[1].trim().split(/\s+/);
                rbsp = params[0] === "true"; // Index 0: Pause
                rbsu = params[1] === "true"; // Index 1: Unplug
                rbspl = params[2] === "true"; // Index 2: Plug
            }
            if (aiapcMatch?.[1]) {
                aiapc = aiapcMatch[1] === "true";
            }
            if (pbimMatch?.[1]) {
                pbim = pbimMatch[1] === "true";
            }
            if (omMatch?.[1]) {
                om = omMatch[1] === "true";
            }
            if (foMatch?.[1]) {
                fo = foMatch[1] === "true";
            }
            if (iaMatch) {
                let rawVal = iaMatch[1].trim();

                rawVal = rawVal.split("#")[0].trim();

                if (!rawVal || /^(null|""|''|\(\))$/i.test(rawVal)) {
                    idleApps = [];
                } else {
                    rawVal = rawVal.replace(/^["'(]+|[)"']+$/g, "").trim();

                    idleApps = rawVal
                        ? rawVal
                              .split(/[\s,]+/)
                              .map((s) => s.trim())
                              .filter(Boolean)
                        : [];
                }
            } else {
                idleApps = [];
            }
            initialLoad = false;
        }

        if (!isSavingSwitch) {
            const rawSwitch = switchMatch?.[1]?.trim() ?? "";
            // Strip any accidental remaining parentheses, quotes, or whitespace
            const cfgSwitch = rawSwitch.replace(/^[('"]+|[)'"]+$/g, "").trim();

            const wasEmpty = currentSwitch === "";
            currentSwitch = cfgSwitch;

            // Show a manually applied switch (ends with "--") in Manual Override too
            if (wasEmpty && !manualSwitchInput && cfgSwitch.endsWith("--")) {
                manualSwitchInput = cfgSwitch;
            }

            // ACC picked a switch on its own: refresh the working-switches list
            if (wasEmpty && cfgSwitch && switchesLoaded) loadChargingSwitches();
        }

        // Keep the module description in step with the real daemon state.
        // Thresholds are loaded by now, and we skip while start/stop is in progress.
        if (!staleDaemon && !initialLoad) syncModuleDescription();
    }

    async function toggleSetting(key, checked) {
        const val = checked ? "true" : "false";

        const res = await exec(`/dev/acca -s ${key}=${val}`);

        if (res.errno !== 0) {
            console.error(`Failed to set ${key}: `, res.stderr);
            await updateStatus();
        } else {
            await syncConfigEditor();
            await banner.requireRestart();
        }
    }

    $effect(() => {
        const mode = switchBannerMode;
        if (!mode) {
            untrack(() => banner.hide("switch"));
            return;
        }
        untrack(() =>
            banner.show("switch", { order: 0, ...SWITCH_BANNERS[mode]() }),
        );
    });

    // ======================================
    // Scroll & State Orientation Persistence
    // ======================================
    const handleLogScroll = createDebouncedScrollHandler("acc_log_scroll");
    const handleEditorScroll =
        createDebouncedScrollHandler("acc_editor_scroll");
    const lastSaved = new Map();
    let hasRestoredScroll = false;
    let hasRestoredLogScroll = false;
    let hasRestoredEditorScroll = false;

    // Calculate if this is a quick rotation recovery
    function checkIsRotation() {
        try {
            const raw = localStorage.getItem(TIMESTAMP_KEY);
            if (!raw) return false;
            const age = Date.now() - parseInt(raw, 10);
            return age < MAX_AGE_MS;
        } catch (_) {
            return false;
        }
    }

    // Read a persisted value. On a fresh start, always use the fallback.
    // The fallback's type decides how it's parsed (string stays raw, the rest is JSON).
    function load(key, fallback) {
        if (!isRotationRecovery) return fallback;
        try {
            const raw = localStorage.getItem(key);
            if (raw === null) return fallback;
            return typeof fallback === "string"
                ? raw || fallback
                : JSON.parse(raw);
        } catch (_) {
            return fallback;
        }
    }

    function saveUnloadTime() {
        localStorage.setItem(TIMESTAMP_KEY, Date.now().toString());
    }

    // --- State persistence ---
    $effect(() => {
        const persisted = {
            testAllState,
            testAllLogs,
            testAllPid,
            testWasRunning,
            showAppModal,
            showProcessInfo,
            browserOpen: browser.isOpen,
            browserMode: browser.mode,
            browserPath: browser.currentPath,
            showLangModal,
            showSwitchModal,
            showSystemApps,
            searchQuery,
            userAppsList,
            systemAppsList,
            selectedApps,
            isEditorOpen,
            configText,
            originalConfigText,
            isConfigSearchOpen,
            configSearchQuery,
            configMatchIndex,
            configHistory,
            configHistoryIndex,
            isLogsOpen,
            activeLogType,
            logsContent,
            logSnapshots,
            isLogsPolling,
            isLogsSearchOpen,
            logsSearchQuery,
            logsMatchIndex,
            activeDescriptions,
        };

        for (const [key, value] of Object.entries(persisted)) {
            try {
                const v = $state.snapshot(value);
                const str = typeof v === "string" ? v : JSON.stringify(v);
                if (lastSaved.get(key) === str) continue;
                localStorage.setItem(key, str);
                lastSaved.set(key, str);
            } catch (e) {
                console.error(`Failed to persist ${key}:`, e);
            }
        }
    });

    // --- WebUI scroll persistence ---
    $effect(() => {
        if (isRotationRecovery && !hasRestoredScroll) {
            const savedScroll = localStorage.getItem("acc_scroll_pos");

            if (savedScroll !== null) {
                tick().then(() => {
                    window.scrollTo({
                        top: parseInt(savedScroll, 10),
                        behavior: "instant",
                    });
                });
            }
            hasRestoredScroll = true;
        }
    });

    // --- Config scroll persistence (with delay for rotation stability) ---
    $effect(() => {
        if (
            !isRotationRecovery ||
            hasRestoredEditorScroll ||
            !isEditorOpen ||
            !editorScroller ||
            !configText
        )
            return;

        hasRestoredEditorScroll = true;
        setTimeout(() => {
            restoreContainerScroll(editorScroller, "acc_editor_scroll");
        }, 50);
    });

    // --- Logs scroll persistence ---
    $effect(() => {
        if (
            !isRotationRecovery ||
            hasRestoredLogScroll ||
            !isLogsOpen ||
            !logContainer ||
            !logsContent ||
            logsContent === "Loading logs..."
        )
            return;

        hasRestoredLogScroll = true;
        restoreContainerScroll(logContainer, "acc_log_scroll");
    });

    // =========================
    // WebUI Banner
    // =========================
    let showLangModal = $state(load("showLangModal", false));
    let currentLocale = $state(getLocale());
    let availableLocales = getAvailableLocales();
    let androidVersion = $state("--");
    let kernelVersion = $state("--");
    let currentRaw = $state(null);

    let initialLoad = $state(true);
    let currentEnv = $state(t("detectingEnvironment"));

    let systemInfoLine = $derived(
        `${currentEnv} • Android ${androidVersion} • Kernel ${kernelVersion}`,
    );

    async function detectEnvironment() {
        currentEnv = t("checking");

        // Execute root detector, getprop for Android version, and uname for Kernel release in a single call
        const cmd = `
      if [ -d /data/adb/magisk ] || [ -d /sbin/.magisk ]; then
        echo "Magisk"
      elif [ -d /data/adb/ksu ] || [ -d /data/adb/ksu-v ]; then
        echo "KernelSU"
      elif [ -d /data/adb/ap ]; then
        echo "APatch"
      else
        echo "Unknown"
      fi
      printf '\\x1E'
      getprop ro.build.version.release 2>/dev/null || echo "Unknown"
      printf '\\x1E'
      uname -r 2>/dev/null || echo "Unknown"
    `;

        const res = await exec(cmd);
        if (res.errno === 0 && res.stdout) {
            const [envRes, androidRes, kernelRes] = res.stdout
                .split("\x1E")
                .map((s) => s.trim());
            currentEnv = envRes || t("error");
            androidVersion = androidRes || "--";
            kernelVersion = kernelRes || "--";
        } else {
            currentEnv = t("error");
            androidVersion = "--";
            kernelVersion = "--";
        }
    }

    function handleLanguageSelect(val) {
        setLocale(val);
        currentLocale = val;
        window.location.reload();
    }

    // =========================
    // Battery Stats
    // =========================
    let health = $state("--");
    let temperature = $state("--");
    let voltage = $state("--");
    let current = $state("--");

    // =========================
    // Daemon Status
    // =========================
    let lastDescStatus = null;
    // Bumped when a start/stop/restart begins and again when it finishes.
    let statusEpoch = 0;
    let isRunning = $state(false);
    let daemonPid = $state(null);
    let isTransitioning = $state(false);
    let statusReady = $state(false);
    let daemonStatus = $state(t("checking"));

    let isDaemonBusy = $derived(
        isTransitioning || !statusReady || daemonStatus.includes("..."),
    );

    let currentState = $derived(
        isDaemonBusy ? "transitioning" : isRunning ? "running" : "stopped",
    );

    let daemonTagLabel = $derived(
        currentState === "running" && daemonPid
            ? `accd | PID: ${daemonPid}`
            : "accd",
    );

    // Process info is only available while a PID is actually shown
    let showProcessInfo = $state(load("showProcessInfo", false));
    let canOpenProcessInfo = $derived(
        currentState === "running" && !!daemonPid,
    );

    function openProcessInfo() {
        if (canOpenProcessInfo) showProcessInfo = true;
    }

    // Daemon stopped or is restarting (PID gone/changing): close the modal.
    $effect(() => {
        if (statusReady && !canOpenProcessInfo) showProcessInfo = false;
    });

    // Resolves to the daemon's PID when waiting for it to run, true when waiting
    // for it to stop, false on timeout.
    async function waitForDaemonState(
        expected,
        timeout = 10000,
        replacedPids = null,
    ) {
        const interval = 250;
        const attempts = Math.ceil(timeout / interval);

        for (let i = 0; i < attempts; i++) {
            try {
                const res = await exec(
                    replacedPids ? DAEMON_PIDS_CMD : DAEMON_STATUS_CMD,
                );

                if (res.errno === 0) {
                    if (replacedPids) {
                        const pids = (res.stdout || "")
                            .split(/\s+/)
                            .filter(Boolean);
                        const oldStillAlive = pids.some((p) =>
                            replacedPids.includes(p),
                        );
                        const fresh = pids.filter(
                            (p) => !replacedPids.includes(p),
                        );
                        // lowest fresh PID = the daemon (higher ones would be its subshells)
                        if (fresh.length && !oldStillAlive)
                            return parseInt(fresh[0], 10);
                    } else {
                        const out = res.stdout?.trim();
                        if (Boolean(out && out !== "0") === expected) {
                            return expected ? parseInt(out, 10) : true;
                        }
                    }
                }

                if (res.errno !== 0) {
                    console.error("Daemon status check failed:", res.stderr);
                }
            } catch (e) {
                console.error("Daemon status check error:", e);
            }

            if (i < attempts - 1) {
                await new Promise((resolve) => setTimeout(resolve, interval));
            }
        }

        return false;
    }

    function controlDaemon(action) {
        if (isSectionDisabled) return;
        statusEpoch++;
        isTransitioning = true;
        daemonPid = null; // never let the old PID outlive the transition
        daemonStatus =
            action === "stop"
                ? t("stopping")
                : action === "restart"
                  ? t("restarting")
                  : t("starting");

        banner.clearRestart();

        setTimeout(() => {
            const runExec = async () => {
                try {
                    let res;

                    let oldPids = null;
                    if (action === "restart") {
                        const before = await exec(DAEMON_PIDS_CMD);
                        oldPids = (before.stdout || "")
                            .split(/\s+/)
                            .filter(Boolean);
                    }

                    if (action === "stop") {
                        res = await exec(
                            "setsid nohup /dev/acca -D stop >/dev/null 2>&1 < /dev/null &",
                        );
                    } else {
                        res = await exec(`
              ${MOVE_ACCD_SH}
              setsid nohup /dev/acca -D ${action} >/dev/null 2>&1 < /dev/null &
              sleep 0.5
              move_accd
              # keep retrying for ~30s in the background to catch late starts
              ( n=0; while [ $n -lt 30 ]; do sleep 1; move_accd; n=$((n + 1)); done ) >/dev/null 2>&1 &
            `);
                    }

                    if (res.errno !== 0) {
                        console.error(
                            `Daemon control (${action}) failed [errno ${res.errno}]:`,
                            res.stderr,
                        );
                    }

                    const expected = action !== "stop";
                    // accd can take a full loop delay (10-15 s) to react to a stop
                    const timeout = 30000;

                    const reached = await waitForDaemonState(
                        expected,
                        timeout,
                        oldPids,
                    );

                    if (reached) {
                        isRunning = expected;
                        daemonPid =
                            expected && Number.isFinite(reached)
                                ? reached
                                : null;
                    }

                    if (!reached) {
                        console.error(
                            `Daemon did not reach the expected state after ${timeout / 1000}s (action: ${action}).`,
                        );
                    }
                } catch (e) {
                    console.error("Daemon control error: ", e);
                }

                statusEpoch++; // invalidate polls that started during the transition
                isTransitioning = false;
                await updateStatus();
                await syncModuleDescription(true);
            };
            runExec();
        }, 150);
    }

    async function updateModuleDescription(status) {
        try {
            const res = await exec(`
        sed -i 's@^description=.*|@description=[accd ${status}] | 🟢 ${resumeThresh}% • ${resumeTemp}°C | 🟡 ${pauseThresh}% • ${maxTemp}°C | 🔴 ${shutdownThresh}% • ${shutdownTemp}°C |@' "${PROP_PATH}"
      `);

            if (res.errno !== 0) {
                console.error(
                    "Failed to update module description:",
                    res.stderr,
                );
            }
        } catch (e) {
            console.error("Failed to update module description: ", e);
        }
    }

    async function syncModuleDescription(force = false) {
        const status = isRunning ? "✅" : "❌";
        if (!force && status === lastDescStatus) return; // nothing changed, skip the write
        lastDescStatus = status;
        await updateModuleDescription(status);
    }

    // =========================
    // Charging Thresholds
    // =========================
    let resumeThresh = $state(85);
    let pauseThresh = $state(90);
    let shutdownThresh = $state(5);
    let debounceTimeout;

    // Banner Battery
    let fillPercentage = $derived(Math.min(Math.max(pauseThresh || 0, 0), 100));
    let fluidHeight = $derived((160 * fillPercentage) / 100);
    let fluidY = $derived(170 - fluidHeight);

    let wavePath1 = $derived(
        `M 10 ${fluidY} Q 30 ${fluidY - 4}, 50 ${fluidY} T 90 ${fluidY} L 90 170 L 10 170 Z`,
    );
    let wavePath2 = $derived(
        `M 10 ${fluidY} Q 30 ${fluidY + 4}, 50 ${fluidY} T 90 ${fluidY} L 90 170 L 10 170 Z`,
    );

    function handleSliderChange(type) {
        cancelSliderSlide();
        if (type === "shutdown") {
            if (shutdownThresh > 20) shutdownThresh = 20;
            if (shutdownThresh < 0) shutdownThresh = 0;

            if (resumeThresh <= shutdownThresh) {
                resumeThresh = shutdownThresh + 1;
            }

            if (pauseThresh <= resumeThresh) {
                pauseThresh = resumeThresh + 1;
                if (pauseThresh > 100) pauseThresh = 100;
            }
        }

        if (type === "resume") {
            if (resumeThresh < 1) resumeThresh = 1;
            if (resumeThresh > 99) resumeThresh = 99;

            if (pauseThresh <= resumeThresh) {
                pauseThresh = resumeThresh + 1;
                if (pauseThresh > 100) {
                    pauseThresh = 100;
                    resumeThresh = 99;
                }
            }

            if (shutdownThresh >= resumeThresh) {
                shutdownThresh = resumeThresh - 1;
                if (shutdownThresh < 0) shutdownThresh = 0;
            }
        }

        if (type === "pause") {
            if (pauseThresh < 2) pauseThresh = 2;
            if (pauseThresh > 100) pauseThresh = 100;

            if (resumeThresh >= pauseThresh) {
                resumeThresh = pauseThresh - 1;

                if (shutdownThresh >= resumeThresh) {
                    shutdownThresh = resumeThresh - 1;
                    if (shutdownThresh < 0) shutdownThresh = 0;
                }
            }
        }

        clearTimeout(debounceTimeout);
        debounceTimeout = setTimeout(async () => {
            const res = await exec(
                `/dev/acca -s sc=${shutdownThresh} rc=${resumeThresh} pc=${pauseThresh}`,
            );
            if (res.errno === 0) {
                await syncConfigEditor();
                await banner.requireRestart();
            } else {
                console.error("Failed to update thresholds:", res.stderr);
                await updateStatus();
            }
        }, 450);
    }

    // =========================
    // Temperature Thresholds
    // =========================
    const TEMP_MIN = 20;
    const TEMP_MAX = 70;
    let resumeTemp = $state(40);
    let maxTemp = $state(50);
    let shutdownTemp = $state(55);
    let tempDebounceTimeout;

    const clampTemp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const tempPercent = (v) =>
        clampTemp(((v - TEMP_MIN) / (TEMP_MAX - TEMP_MIN)) * 100, 0, 100);

    function handleTempSliderChange(type) {
        cancelSliderSlide();
        if (type === "resume") {
            resumeTemp = clampTemp(resumeTemp, TEMP_MIN, TEMP_MAX - 2);
            if (maxTemp <= resumeTemp) maxTemp = resumeTemp + 1;
            if (shutdownTemp <= maxTemp) shutdownTemp = maxTemp + 1;
        }

        if (type === "max") {
            maxTemp = clampTemp(maxTemp, TEMP_MIN + 1, TEMP_MAX - 1);
            if (resumeTemp >= maxTemp) resumeTemp = maxTemp - 1;
            if (shutdownTemp <= maxTemp) shutdownTemp = maxTemp + 1;
        }

        if (type === "shutdown") {
            shutdownTemp = clampTemp(shutdownTemp, TEMP_MIN + 2, TEMP_MAX);
            if (maxTemp >= shutdownTemp) maxTemp = shutdownTemp - 1;
            if (resumeTemp >= maxTemp) resumeTemp = maxTemp - 1;
        }

        clearTimeout(tempDebounceTimeout);
        tempDebounceTimeout = setTimeout(async () => {
            const res = await exec(
                `/dev/acca -s mt=${maxTemp} rt=${resumeTemp} st=${shutdownTemp}`,
            );
            if (res.errno === 0) {
                await syncConfigEditor();
                await banner.requireRestart();
            } else {
                console.error(
                    "Failed to update temperature thresholds:",
                    res.stderr,
                );
                await updateStatus();
            }
        }, 450);
    }

    // =========================
    // Charging Switch
    // =========================
    let currentSwitch = $state("");
    let availableSwitches = $state([]);
    let switchesLoaded = $state(false);
    let isSavingSwitch = $state(false);
    let manualSwitchInput = $state("");
    let fo = $state(false);
    let testAllState = $state(load("testAllState", "idle")); // 'idle' | 'running' | 'done'
    let testAllLogs = $state(load("testAllLogs", t("initializingTest")));
    let testAllPid = $state(load("testAllPid", ""));
    let testWasRunning = $state(load("testWasRunning", false));
    let testAllInterval = null;
    let testAllPolling = false;
    let testAllContainer = $state();
    let showSwitchModal = $state(load("showSwitchModal", false));

    // A restored switch modal has nothing to show until the list is loaded; if the
    // list turns out empty, clear the flag so it can't pop open later.
    $effect(() => {
        if (switchesLoaded && availableSwitches.length === 0)
            showSwitchModal = false;
    });
    let isPlugged = $state(false);
    let isAutoSelecting = $state(false);
    let lastTestingSw = 0;
    let unpluggedPolls = 0;
    let unplugStreak = 0;

    let isCharging = $derived(
        isPlugged && currentRaw !== null && currentRaw > 0,
    );

    let matchingSwitches = $derived(
        availableSwitches.some((sw) => sw.value === currentSwitch),
    );
    let isSectionDisabled = $derived(testAllState === "running");

    let switchBannerMode = $derived.by(() => {
        if (
            !statusReady ||
            initialLoad ||
            !switchesLoaded ||
            isSectionDisabled ||
            isSaving ||
            isResetting ||
            isSavingSwitch
        )
            return null;

        // Suppress switch banners while a daemon restart is pending
        if (banner.items.some((b) => b.id === "restart")) return null;

        if (currentSwitch !== "") return null;

        const hasWorking = availableSwitches.length > 0;

        if (isRunning || isTransitioning) {
            // Must be plugged in to be detecting; ignores stale test files on disk when unplugged
            if (isPlugged && isAutoSelecting && unpluggedPolls < 3)
                return "detecting";
            if (isPlugged) return "waiting";
        } else if (isPlugged && !hasWorking) {
            return "stopped"; // nothing known yet: Test All is the way forward
        }

        return hasWorking ? "select" : "none";
    });

    let noSwitch = $derived(
        statusReady &&
            !initialLoad &&
            (currentSwitch === "" || currentSwitch === "Automatic"),
    );

    const manualSwitchValue = (input) => {
        const base = input.trim().replace(/\s*--$/, "");
        return base ? `${base} --` : "";
    };

    const withoutExtraSpaces = (v) => v.trim().replace(/\s+/g, " ");

    // True when Manual Override already matches the switch in effect
    let manualUnchanged = $derived(
        !!manualSwitchValue(manualSwitchInput) &&
            withoutExtraSpaces(manualSwitchValue(manualSwitchInput)) ===
                withoutExtraSpaces(currentSwitch),
    );

    async function handleSelectSwitch(value) {
        if (value === currentSwitch) {
            toast.info(t("switchAlreadySelected"));
            return;
        }
        currentSwitch = value;
        await saveChargingSwitch();
    }

    async function loadChargingSwitches() {
        const res = await exec("/dev/acca -ss::");
        const output = (res.stdout || "") + (res.stderr || "");
        switchesLoaded = true;

        if (res.errno !== 0 && !output.includes("No such file or directory")) {
            console.error(
                `acca -ss:: failed [errno: ${res.errno}]:`,
                res.stderr || output,
            );
        }

        // Check if working-switches.log is missing or if output is empty
        if (output.includes("No such file or directory") || !res.stdout) {
            availableSwitches = [];
            return;
        }

        const lines = res.stdout.split("\n");
        availableSwitches = lines
            .map((line) => {
                const raw = line.trim();
                if (!raw) return null;

                // Matches standard format: "1) [i] battery/..."
                let match = raw.match(/^\s*\d+\)\s*\[([id])\]\s+(.*)$/);
                if (match) {
                    return {
                        type: match[1],
                        value: match[2].trim(),
                        label: `${match[2].trim()} [${match[1].toUpperCase()}] — ${match[1] === "i" ? t("idleModeSupported") : t("disableOnly")}`,
                    };
                }

                // Matches bracket format: "[i] battery/..."
                match = raw.match(/^\[([id])\]\s+(.*)$/);
                if (match) {
                    return {
                        type: match[1],
                        value: match[2].trim(),
                        label: `${match[2].trim()} [${match[1].toUpperCase()}] — ${match[1] === "i" ? t("idleModeSupported") : t("disableOnly")}`,
                    };
                }

                return { type: "?", value: raw, label: raw };
            })
            .filter((sw) => sw && sw.value.trim().length > 0);
    }

    async function saveChargingSwitch() {
        isSavingSwitch = true;

        try {
            const valToSet =
                currentSwitch === "Automatic" ? '""' : `"${currentSwitch}"`;

            const res = await exec(`/dev/acca -s s=${valToSet}`);

            if (res.errno === 0) {
                await banner.requireRestart();
                await updateStatus();
                await syncConfigEditor();
                toast.success(t("chargingSwitchUpdated"));
                await yieldToUI();
            } else {
                console.error("Failed to update charging switch:", res.stderr);
                toast.error(t("failedUpdateChargingSwitch"));
            }
        } catch (e) {
            console.error("Error saving charging switch:", e);
            toast.error(t("errorUpdatingChargingSwitch"));
        } finally {
            isSavingSwitch = false;
        }
    }

    async function applyManualSwitch() {
        // Appends " --" if the user didn't, which disables the automated fallback process
        const value = manualSwitchValue(manualSwitchInput);
        if (!value || isSavingSwitch || manualUnchanged) return;

        isSavingSwitch = true; // keeps the status poll from overwriting currentSwitch mid-save
        try {
            const res = await exec(`/dev/acca -s s="${value}"`);
            if (res.errno === 0) {
                currentSwitch = value;
                toast.success(t("manualSwitchApplied"));
                await updateStatus();
                await syncConfigEditor();
                await banner.requireRestart();
                await yieldToUI();
            } else {
                console.error(
                    "Error applying manual charging switch: ",
                    res.stderr || "Unknown error",
                );
                toast.error(t("failedApplyManualSwitch"));
            }
        } catch (e) {
            console.error("Error applying manual charging switch:", e);
            toast.error(t("failedApplyManualSwitch"));
        } finally {
            isSavingSwitch = false;
        }
    }

    function stopTestAllPolling() {
        clearInterval(testAllInterval);
        testAllInterval = null;
    }

    function startTestAllPolling() {
        stopTestAllPolling();
        testAllInterval = setInterval(pollTestAll, 2000);
        pollTestAll();
    }

    async function killTestAll(pid) {
        await exec(`
    [ -n "${pid}" ] && kill -TERM -- -${pid} 2>/dev/null
    i=0
    while kill -0 -- -${pid} 2>/dev/null && [ $i -lt 10 ]; do
      sleep 0.2
      i=$((i + 1))
    done
    [ -n "${pid}" ] && kill -KILL -- -${pid} 2>/dev/null

    # Fallbacks matching the real command lines (from your ps output)
    pkill -9 -f '/[a]cc/acc .* (-t|--test)( |$)' 2>/dev/null
    pkill -9 -f '[t]ee -a ${EXPORT_DIR}/acc-t_output' 2>/dev/null

    # What ACC's exit trap would normally do
    rm -f ${ACC_RUNTIME_DIR}/.testingsw
    rm -f ${TEST_LOG} ${TEST_HB}
  `);
    }

    async function restoreDaemonAfterTest() {
        const wasRunning = testWasRunning;
        testWasRunning = false;
        if (wasRunning)
            controlDaemon("start"); // also moves accd to the root cgroup
        else await updateStatus();
    }

    async function pollTestAll() {
        if (testAllPolling) return;
        testAllPolling = true;
        try {
            // touch = heartbeat for the watchdog
            const logRes = await exec(
                `touch ${TEST_HB}; cat ${TEST_LOG} 2>/dev/null`,
            );
            if (logRes.errno < 0) {
                console.error(
                    `Log read bridge error [errno: ${logRes.errno}]:`,
                    logRes.stderr,
                );
            }

            if (logRes.stdout && logRes.stdout !== testAllLogs) {
                const isNearBottom = testAllContainer
                    ? testAllContainer.scrollHeight -
                          testAllContainer.scrollTop -
                          testAllContainer.clientHeight <
                      50
                    : true;

                testAllLogs = logRes.stdout;
                await tick();
                if (testAllContainer && isNearBottom) {
                    testAllContainer.scrollTop = testAllContainer.scrollHeight;
                }
            }

            const pidCheck = await exec(`
  ${PLUG_SH}
  kill -0 ${testAllPid} 2>/dev/null && echo alive
  plugged "online present" && echo plugged
    `);
            if (pidCheck.errno < 0) {
                console.error(
                    `PID check bridge error [errno: ${pidCheck.errno}]:`,
                    pidCheck.stderr,
                );
            }

            if (!pidCheck.stdout.includes("alive")) {
                stopTestAllPolling();
                const last = await exec(
                    `cat ${TEST_LOG} 2>/dev/null; rm -f ${TEST_LOG} ${TEST_HB}`,
                );
                if (last.stdout) testAllLogs = last.stdout;
                testAllState = "done";
                await loadChargingSwitches();
                toast.success(t("testAllFinished"));
                await restoreDaemonAfterTest();
                return;
            }

            // Charger monitor
            if (TEST_CHECK_CHARGER) {
                unplugStreak = pidCheck.stdout.includes("plugged")
                    ? 0
                    : unplugStreak + 1;
                if (unplugStreak >= TEST_UNPLUG_POLLS) {
                    unplugStreak = 0;
                    stopTestAllPolling();
                    await killTestAll(testAllPid);
                    testAllState = "idle";
                    toast.error(t("chargerDisconnectedTestStopped"));
                    await restoreDaemonAfterTest();
                }
            }
        } finally {
            testAllPolling = false;
        }
    }

    async function handleTestAll() {
        if (testAllState === "idle") {
            // Is any power source connected? (dc / pc_port / usb / wireless)
            if (TEST_CHECK_CHARGER) {
                const plug = await exec(
                    `${PLUG_SH} plugged online && echo yes`,
                );
                if (!plug.stdout.includes("yes")) {
                    toast.error(t("noChargerForTestAll"));
                    return;
                }
            }

            unplugStreak = 0;
            testWasRunning = isRunning;
            testAllState = "running";
            testAllLogs = `${t("testRunningCommand")}\n${t("testDurationNotice")}\n\n`;

            const res = await exec(`
      : > ${TEST_LOG}
      rm -f ${TEST_KILLED}
      touch ${TEST_HB}

      # The test gets its own session/process group so the whole tree can be stopped
      setsid nohup sh -c 'yes "" | /dev/acca -t' > ${TEST_LOG} 2>&1 &
      TPID=$!

      # Watchdog: no heartbeat from the WebUI (closed/killed) -> stop the test
      setsid nohup sh -c '
        while kill -0 '"$TPID"' 2>/dev/null; do
          now=$(date +%s)
          last=$(stat -c %Y ${TEST_HB} 2>/dev/null || echo 0)
          if [ $((now - last)) -gt ${TEST_HB_TIMEOUT} ]; then
            kill -TERM -- -'"$TPID"' 2>/dev/null
            sleep 3
            kill -KILL -- -'"$TPID"' 2>/dev/null
            rm -f ${TEST_LOG} ${TEST_HB}
            echo ${testWasRunning ? 1 : 0} > ${TEST_KILLED}
            break
          fi
          sleep 3
        done
      ' >/dev/null 2>&1 &

      echo $TPID
    `);

            if (res.errno !== 0 || !res.stdout) {
                console.error(
                    `Failed to start background test process [errno: ${res.errno}]:`,
                    res.stderr || "No PID returned",
                );
                testAllPid = "";
                testAllState = "idle";
                return;
            }

            testAllPid = res.stdout.trim();

            await tick();
            setTimeout(() => {
                if (testAllContainer) {
                    scrollCardIntoView(testAllContainer);
                }
            }, 320);

            startTestAllPolling();
        } else if (testAllState === "running") {
            stopTestAllPolling();
            await killTestAll(testAllPid);
            testAllState = "idle";
            toast.warning(t("testAllCancelled"));
            await restoreDaemonAfterTest();
        } else if (testAllState === "done") {
            testAllState = "idle";
        }
    }

    $effect(() => {
        if (matchingSwitches) {
            manualSwitchInput = "";
        }
    });

    // =========================
    // Reset Battery Stats
    // =========================
    let rbsp = $state(false);
    let rbspl = $state(false);
    let rbsu = $state(false);

    // =========================
    // Idle Mode
    // =========================
    let aiapc = $state(true);
    let pbim = $state(true);
    let om = $state(true);
    let showAppModal = $state(load("showAppModal", false));
    let showSystemApps = $state(load("showSystemApps", false));
    let searchQuery = $state(load("searchQuery", ""));
    let userAppsList = $state(load("userAppsList", []));
    let systemAppsList = $state(load("systemAppsList", []));
    let selectedApps = $state(load("selectedApps", []));
    let idleApps = $state([]);
    let idleAppsModal;

    async function saveIdleApps() {
        const isUnchanged =
            idleApps.length === selectedApps.length &&
            idleApps.every((app) => selectedApps.includes(app));

        if (isUnchanged) {
            showAppModal = false;
            toast.info(t("noChangesToApply"));
            return;
        }

        idleApps = [...selectedApps];
        showAppModal = false;

        const appString = idleApps.length > 0 ? idleApps.join(",") : '""';
        const res = await exec(`/dev/acca -s ia=${appString}`);
        if (res.errno === 0) {
            await syncConfigEditor();
            await banner.requireRestart();
        } else {
            console.error("Failed to update idle apps: ", res.stderr);
            toast.error(t("failedUpdateIdleApps"));
        }
    }

    async function openIdleAppsModal() {
        selectedApps = [...idleApps];
        searchQuery = "";
        showAppModal = true;
        showSystemApps = false;

        await idleAppsModal?.prepare();
    }

    // =========================
    // Config Editor
    // =========================
    const HISTORY_LIMIT = 50;
    const wasEditorOpen = load("isEditorOpen", false);
    let configText = $state(load("configText", ""));
    let originalConfigText = $state(load("originalConfigText", ""));
    // svelte-ignore state_referenced_locally
    let keepRestoredEdits = configText !== originalConfigText;
    let isConfigSearchOpen = $state(load("isConfigSearchOpen", false));
    let configSearchQuery = $state(load("configSearchQuery", ""));
    let configMatchIndex = $state(load("configMatchIndex", 0));
    let isEditorOpen = $state(false);
    let isSaving = $state(false);
    let saveButtonText = $state(t("save"));
    let isResetting = $state(false);
    let resetButtonText = $state(t("reset"));
    let editorContainer = $state();
    let editorScroller = $state();
    let prevConfigQuery;
    let prevOriginalConfig;
    // svelte-ignore state_referenced_locally
    let configHistory = $state.raw(load("configHistory", [configText]));
    let configHistoryIndex = $state(load("configHistoryIndex", 0));
    let historyTimer;

    let isConfigDirty = $derived(configText !== originalConfigText);
    let configCountLabel = $derived.by(() => {
        if (!configSearchQuery) return "";
        const n = configMatches().length;
        return n > 0 ? `${configMatchIndex + 1}/${n}` : t("noMatches");
    });
    let configMatches = $derived(() =>
        findMatches(configText, configSearchQuery),
    );
    let highlightedConfigContent = $derived(
        getHighlightedConfig(configText, configMatches(), configMatchIndex),
    );
    let canUndo = $derived(
        configHistoryIndex > 0 ||
            configText !== configHistory[configHistoryIndex],
    );
    let canRedo = $derived(
        configHistoryIndex < configHistory.length - 1 &&
            configText === configHistory[configHistoryIndex],
    );

    function commitHistory() {
        clearTimeout(historyTimer);
        if (configText === configHistory[configHistoryIndex]) return;
        const next = [
            ...configHistory.slice(0, configHistoryIndex + 1),
            configText,
        ].slice(-HISTORY_LIMIT);
        configHistory = next;
        configHistoryIndex = next.length - 1;
    }

    function recordEdit() {
        clearTimeout(historyTimer);
        historyTimer = setTimeout(commitHistory, 400);
    }

    function undoConfig() {
        commitHistory();
        if (configHistoryIndex > 0) {
            configHistoryIndex -= 1;
            configText = configHistory[configHistoryIndex];
        }
    }

    function redoConfig() {
        if (configHistoryIndex < configHistory.length - 1) {
            configHistoryIndex += 1;
            configText = configHistory[configHistoryIndex];
        }
    }

    function resetHistory() {
        clearTimeout(historyTimer);
        configHistory = [configText];
        configHistoryIndex = 0;
    }

    async function toggleEditor() {
        isEditorOpen = !isEditorOpen;

        if (isEditorOpen) {
            const res = await exec(`cat ${CONFIG_PATH} 2>/dev/null`);
            configText = res.stdout || "";
            originalConfigText = configText;
            resetHistory();

            await tick();
            setTimeout(() => scrollCardIntoView(editorContainer), 320);
        } else {
            isConfigSearchOpen = false;
            configSearchQuery = "";
            resetHistory();
        }
    }

    async function saveRawConfig() {
        if (isSaving) return;

        if (!isConfigDirty) {
            toast.info(t("noChangesToSave"));
            return;
        }

        isSaving = true;
        saveButtonText = t("saving");
        await tick();
        await yieldToUI();

        try {
            const sanitizedText = configText.replace(/'/g, "'\\''");
            const res = await exec(`echo '${sanitizedText}' > ${CONFIG_PATH}`);
            if (res.errno === 0) {
                await banner.requireRestart();
                initialLoad = true;
                await updateStatus();

                originalConfigText = configText;
                saveButtonText = t("saved");
            } else {
                console.error("Failed to save config:", res.stderr);
                toast.error(t("failedSaveConfig"));
                saveButtonText = t("errorSaving");
            }
        } catch (e) {
            console.error("Failed to save config: ", e);
            toast.error(t("errorSavingConfig"));
            saveButtonText = t("errorSaving");
        } finally {
            setTimeout(() => {
                saveButtonText = t("save");
                isSaving = false;
            }, 2000);
        }
    }

    async function isConfigDefault() {
        try {
            const defaultCfgRes = await exec(
                `cat ${DEFAULT_CONFIG_PATH} 2>/dev/null`,
            );
            const currentCfgRes = await exec(`cat ${CONFIG_PATH} 2>/dev/null`);

            const normalize = (str) =>
                (str || "").replace(/\(\s+\)/g, "()").trim();

            const defaultText = normalize(defaultCfgRes.stdout);
            const currentText = normalize(currentCfgRes.stdout);

            return Boolean(
                defaultText && currentText && defaultText === currentText,
            );
        } catch (e) {
            console.error("Error comparing config files:", e);
            return false;
        }
    }

    async function resetConfig() {
        if (await isConfigDefault()) {
            toast.info(t("configAlreadyDefault"));
            return;
        }

        await toast.confirm(t("confirmResetConfig"), {
            action: async () => {
                isResetting = true;
                resetButtonText = t("resetting");

                await tick();
                await yieldToUI();

                try {
                    const res = await exec("/dev/acca -sr");
                    if (res.errno !== 0) {
                        console.error("acca -sr failed:", res.stderr);
                    }

                    if (await isConfigDefault()) {
                        await banner.clearRestart();
                        await loadChargingSwitches();

                        const cfgRes = await exec(
                            `cat ${CONFIG_PATH} 2>/dev/null`,
                        );
                        configText = cfgRes.stdout || "";
                        originalConfigText = configText;

                        initialLoad = true;
                        await updateStatus();
                        controlDaemon("restart");

                        resetButtonText = t("resetDone");
                    } else {
                        toast.error(t("failedResetConfig"));
                        resetButtonText = t("errorResetting");
                    }
                } catch (e) {
                    console.error("Error resetting config:", e);
                    toast.error(t("errorResetConfig"));
                    resetButtonText = t("errorResetting");
                } finally {
                    setTimeout(() => {
                        resetButtonText = t("reset");
                        isResetting = false;
                    }, 2000);
                }
            },
        });
    }

    // =========================
    // Per-section reset
    // =========================
    const cfgValue = (cfg, key) => {
        const m = (cfg || "").match(new RegExp(`^${key}\\s*=\\s*(.*)$`, "m"));
        return m ? m[1].split("#")[0].trim() : "";
    };
    const cfgArray = (cfg, key) => {
        const m = cfgValue(cfg, key).match(/^\(([^)]*)\)/);
        return m ? m[1].trim().split(/\s+/).filter(Boolean) : [];
    };
    const cfgList = (cfg, key) =>
        cfgValue(cfg, key)
            .replace(/^[("']+|[)"']+$/g, "")
            .split(/[\s,]+/)
            .filter(Boolean)
            .join(",");

    // chargingSwitch=(battery/x 1 0 --)  ->  battery/x 1 0 --   ("" when unset)
    const cfgSwitch = (cfg) =>
        cfgValue(cfg, "chargingSwitch")
            .replace(/^[("']+|[)"']+$/g, "")
            .trim();

    // read(cfg): this section's values, keyed by the `acca -s` alias that sets them.
    // fallback: used only if ACC's default-config.txt can't be read/parsed.
    const SECTION_RESETS = {
        // Current switch + manual override (same config value) and force off.
        // Working switches come from a log file, so they aren't part of this.
        switch: {
            resetsSwitch: true,
            read: (c) => ({ s: cfgSwitch(c), fo: cfgValue(c, "forceOff") }),
            fallback: { s: "", fo: "false" },
        },
        thresholds: {
            read: (c) => {
                const a = cfgArray(c, "capacity");
                return { sc: a[0], rc: a[2], pc: a[3] };
            },
            fallback: { sc: "5", rc: "70", pc: "75" },
        },
        temperature: {
            read: (c) => {
                const a = cfgArray(c, "temperature");
                return { mt: a[1], rt: a[2], st: a[3] };
            },
            fallback: { mt: "50", rt: "40", st: "55" },
        },
        idle: {
            read: (c) => ({
                aiapc: cfgValue(c, "allowIdleAbovePcap"),
                pbim: cfgValue(c, "prioritizeBattIdleMode"),
                om: cfgValue(c, "offMid"),
                ia: cfgList(c, "idleApps"),
            }),
            fallback: { aiapc: "true", pbim: "true", om: "true", ia: "" },
        },
        stats: {
            read: (c) => {
                const a = cfgArray(c, "resetBattStats");
                return { rbsp: a[0], rbsu: a[1], rbspl: a[2] };
            },
            fallback: { rbsp: "false", rbsu: "false", rbspl: "false" },
        },
    };

    // The values to restore: ACC's defaults, field by field. Explicit values are
    // written (not `var=`), so this doesn't depend on how ACC treats empty values.
    function sectionTarget(spec, defaultText) {
        const d = spec.read(defaultText);
        return Object.fromEntries(
            Object.entries(spec.fallback).map(([k, fb]) => [
                k,
                d[k] !== undefined && (d[k] !== "" || k === "ia") ? d[k] : fb,
            ]),
        );
    }

    const sectionMatches = (current, target) =>
        Object.keys(target).every(
            (k) => String(current[k] ?? "") === target[k],
        );

    let sectionResetBusy = false;

    const SLIDER_STATE = {
        sc: [() => shutdownThresh, (v) => (shutdownThresh = v)],
        rc: [() => resumeThresh, (v) => (resumeThresh = v)],
        pc: [() => pauseThresh, (v) => (pauseThresh = v)],
        mt: [() => maxTemp, (v) => (maxTemp = v)],
        rt: [() => resumeTemp, (v) => (resumeTemp = v)],
        st: [() => shutdownTemp, (v) => (shutdownTemp = v)],
    };
    let sliderSlideFrame = 0;

    function cancelSliderSlide() {
        cancelAnimationFrame(sliderSlideFrame);
        sliderSlideFrame = 0;
    }

    function slideSliders(targets, duration = 350) {
        cancelSliderSlide();

        const moves = Object.entries(targets)
            .filter(
                ([k, v]) => SLIDER_STATE[k] && Number.isFinite(parseInt(v, 10)),
            )
            .map(([k, v]) => ({
                set: SLIDER_STATE[k][1],
                from: SLIDER_STATE[k][0](),
                to: parseInt(v, 10),
            }));

        if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            moves.forEach((m) => {
                m.set(m.to);
            });
            return;
        }

        const t0 = performance.now();
        const step = (now) => {
            const p = Math.min((now - t0) / duration, 1);
            const ease = 1 - (1 - p) ** 3; // cubic-out
            for (const m of moves) {
                m.set(
                    p < 1 ? Math.round(m.from + (m.to - m.from) * ease) : m.to,
                );
            }
            sliderSlideFrame = p < 1 ? requestAnimationFrame(step) : 0;
        };
        sliderSlideFrame = requestAnimationFrame(step);
    }

    async function resetSection(id) {
        const spec = SECTION_RESETS[id];
        if (!spec || sectionResetBusy || isSectionDisabled) return;

        const read = async (path) =>
            (await exec(`cat ${path} 2>/dev/null`)).stdout || "";

        const defaultText = await read(DEFAULT_CONFIG_PATH);
        const target = sectionTarget(spec, defaultText);

        if (sectionMatches(spec.read(await read(CONFIG_PATH)), target)) {
            if (spec.resetsSwitch) manualSwitchInput = ""; // unapplied text counts too
            toast.info(t("sectionAlreadyDefault"));
            return;
        }

        await toast.confirm(t("confirmResetSection"), {
            action: async () => {
                sectionResetBusy = true;
                // Charging Switch section only: keep the status poll from overwriting
                // currentSwitch mid-reset (the other sections let the UI show the
                // real config afterwards)
                if (spec.resetsSwitch) isSavingSwitch = true;
                // a pending slider write would otherwise land after the reset
                clearTimeout(debounceTimeout);
                clearTimeout(tempDebounceTimeout);

                let res = null;
                try {
                    const cfgBefore = await read(CONFIG_PATH);
                    const current = spec.read(cfgBefore);

                    // Only write what actually differs, so settings that are already at
                    // their default are left untouched.
                    const changed = Object.entries(target).filter(
                        ([k, v]) => String(current[k] ?? "") !== v,
                    );
                    res = await exec(
                        `/dev/acca -s ${changed.map(([k, v]) => `${k}="${v}"`).join(" ")}`,
                    );
                    if (res.errno !== 0) {
                        console.error("Section reset failed:", res.stderr);
                    }

                    const after = spec.read(await read(CONFIG_PATH));
                    if (!sectionMatches(after, target)) {
                        console.error("Section reset did not apply:", {
                            section: id,
                            errno: res.errno,
                            want: target,
                            got: after,
                        });
                        toast.error(t("failedResetSection"));
                        await updateStatus();
                        return;
                    }

                    // Reload the UI values from the config, but keep any unsaved text in
                    // the config editor.
                    if (spec.resetsSwitch) {
                        currentSwitch = target.s;
                        manualSwitchInput = "";
                    }
                    if (id === "thresholds" || id === "temperature") {
                        slideSliders(target);
                    } else {
                        keepRestoredEdits = true;
                        initialLoad = true;
                        await updateStatus();
                    }
                    await syncConfigEditor();
                    toast.success(t("sectionResetDone"));

                    if (isRunning) {
                        await banner.clearRestart();
                        controlDaemon("restart");
                    } else {
                        await banner.requireRestart();
                    }
                } catch (e) {
                    console.error("Error resetting section:", e);
                    toast.error(t("failedResetSection"));
                } finally {
                    sectionResetBusy = false;
                    if (spec.resetsSwitch) isSavingSwitch = false;
                }
            },
        });
    }

    function navigateConfigSearch(direction) {
        if (!editorContainer) return;

        stepSearchMatch(direction, {
            matches: configMatches(),
            index: configMatchIndex,
            view: editorScroller,
            setIndex: (i) => (configMatchIndex = i),
            onStep: (m) => {
                editorContainer.readOnly = true;
                editorContainer.focus({ preventScroll: true });
                // Collapse cursor to match start (avoids triggering native selection box)
                editorContainer.setSelectionRange(m.start, m.start);
            },
        });
    }

    async function syncConfigEditor() {
        if (isEditorOpen) {
            const cfgRes = await exec(`cat ${CONFIG_PATH} 2>/dev/null`);
            configText = cfgRes.stdout || "";
            originalConfigText = configText;
        }
    }

    // Jump to the first match when the config search query changes
    $effect(() => {
        const q = configSearchQuery;
        const prev = prevConfigQuery;
        prevConfigQuery = q;
        if (prev === undefined || prev === q) return;
        untrack(() => {
            configMatchIndex = 0;
            scrollToMatch(editorScroller, 0);
        });
    });

    // Reset undo history when the file is loaded or saved
    $effect(() => {
        const o = originalConfigText;
        const prev = prevOriginalConfig;
        prevOriginalConfig = o;
        if (prev === undefined || prev === o) return;
        untrack(resetHistory);
    });

    // =========================
    // Logs
    // =========================
    let isLogsOpen = $state(load("isLogsOpen", false));
    let activeLogType = $state(load("activeLogType", ""));
    let logsContent = $state(load("logsContent", t("loadingLogs")));
    let logSnapshots = $state(load("logSnapshots", {}));
    let isLogsPolling = $state(load("isLogsPolling", false));
    let isLogsSearchOpen = $state(load("isLogsSearchOpen", false));
    let logsSearchQuery = $state(load("logsSearchQuery", ""));
    let logsMatchIndex = $state(load("logsMatchIndex", 0));
    let isExportingLogs = $state(false);
    let logPollInterval = null;
    let logContainer = $state();
    let prevLogsQuery;

    let highlightedLogsContent = $derived(
        getHighlightedLogs(logsContent, logsSearchQuery, logsMatchIndex),
    );
    let logsMatches = $derived(() => findMatches(logsContent, logsSearchQuery));
    let logsCountLabel = $derived.by(() => {
        if (!logsSearchQuery || logsContent === t("loadingLogs")) return "";
        const n = logsMatches().length;
        return n > 0 ? `${logsMatchIndex + 1}/${n}` : t("noMatches");
    });

    const logPath = (type) =>
        type === "volatile" ? LOGS_VOLATILE_GLOB : LOGS_PERSISTENT_GLOB;

    async function readLogs(type) {
        const res = await exec(`tail -n 50 ${logPath(type)} 2>/dev/null`);
        return res.stdout || t("empty");
    }

    async function switchLogs(type) {
        if (isLogsOpen && activeLogType === type) {
            isLogsOpen = false;
            logSnapshots = {};
            isLogsSearchOpen = false;
            logsSearchQuery = "";
            stopPollingLogs();
            return;
        }

        const wasLogsOpen = isLogsOpen;

        if (type !== activeLogType) logsMatchIndex = 0;
        activeLogType = type;
        isLogsOpen = true;

        if (wasLogsOpen && !isLogsPolling) {
            // Paused: show the frozen snapshot, never the live file
            if (logSnapshots[type] === undefined) {
                logSnapshots[type] = await readLogs(type); // e.g. after a page reload
            }
            logsContent = logSnapshots[type];
        } else {
            logsContent = t("loadingLogs");
            logsContent = await readLogs(type);
        }

        if (!wasLogsOpen) {
            startPollingLogs();
            await tick();
            setTimeout(() => scrollCardIntoView(logContainer), 320);
        }

        await tick();

        if (logContainer) {
            logContainer.scrollTop = logContainer.scrollHeight;
            setTimeout(() => {
                if (logContainer)
                    logContainer.scrollTop = logContainer.scrollHeight;
            }, 310);
        }
    }

    function startPollingLogs() {
        stopPollingLogs();
        isLogsPolling = true;
        logSnapshots = {};

        async function poll() {
            if (!isLogsOpen || !isLogsPolling) return;

            const type = activeLogType;
            const newContent = await readLogs(type);

            // Pause or tab switch happened while the read was in flight: drop it
            if (!isLogsPolling || type !== activeLogType) {
                if (isLogsOpen && isLogsPolling) {
                    logPollInterval = setTimeout(poll, 2000);
                }
                return;
            }

            if (newContent !== logsContent) {
                const isNearBottom = logContainer
                    ? logContainer.scrollHeight -
                          logContainer.scrollTop -
                          logContainer.clientHeight <
                      50
                    : true;

                logsContent = newContent;
                await tick();

                if (logContainer && isNearBottom) {
                    logContainer.scrollTop = logContainer.scrollHeight;
                }
            }

            if (isLogsOpen && isLogsPolling) {
                logPollInterval = setTimeout(poll, 2000);
            }
        }

        poll();
    }

    function stopPollingLogs() {
        isLogsPolling = false;

        if (logPollInterval) {
            clearTimeout(logPollInterval);
            logPollInterval = null;
        }
    }

    async function pauseLogs() {
        stopPollingLogs();
        const other = activeLogType === "volatile" ? "persistent" : "volatile";
        logSnapshots = { [activeLogType]: logsContent };
        logSnapshots[other] = await readLogs(other);
    }

    async function clearLogs() {
        const res = await exec(`
    for f in ${LOGS_VOLATILE_GLOB}; do
      [ -f "$f" ] && : > "$f"
    done
  `);

        if (res.errno !== 0) {
            console.error("Failed to clear logs:", res.stderr);
        }

        const out = await exec(`tail -n 50 ${LOGS_VOLATILE_GLOB} 2>/dev/null`);
        logsContent = out.stdout || t("logsCleared");
        if (!isLogsPolling) logSnapshots.volatile = logsContent;
    }

    async function exportLogs() {
        if (isExportingLogs) return;

        isExportingLogs = true;

        try {
            await exec(`rm -f ${EXPORT_FLAG}`);

            await exec(
                `sh -c '(/dev/acca -le; touch ${EXPORT_FLAG}) >/dev/null 2>&1 &'`,
            );

            let attempts = 0;
            let finished = false;
            const maxAttempts = 90;

            while (attempts < maxAttempts) {
                await new Promise((resolve) => setTimeout(resolve, 500));
                attempts++;

                const checkFlag = await exec(
                    `[ -f ${EXPORT_FLAG} ] && echo "done" || true`,
                );

                if (checkFlag.stdout === "done") {
                    finished = true;
                    break;
                }
            }

            await exec(`rm -f ${EXPORT_FLAG}`);

            const checkFile = await exec(
                `find ${EXPORT_DIR} -name 'acc-logs*' -mmin -2 2>/dev/null | head -n 1`,
            );

            const archive_path = checkFile.stdout || "";

            if (archive_path) {
                toast.success(t("exportedTo", { path: archive_path }));
            } else {
                console.error(
                    `Log export failed: no acc-logs archive found in ${EXPORT_DIR} (${finished ? "export finished" : "timed out"} after ${attempts * 0.5}s)`,
                );
                toast.error(
                    t(finished ? "exportFailed" : "exportTimedOut", {
                        path: EXPORT_DIR,
                    }),
                );
            }
        } catch (e) {
            console.error("Error exporting logs:", e);
            toast.error(t("errorExportingLogs"));
        } finally {
            isExportingLogs = false;
        }
    }

    function navigateLogsSearch(direction) {
        stepSearchMatch(direction, {
            matches: logsMatches(),
            index: logsMatchIndex,
            view: logContainer,
            setIndex: (i) => (logsMatchIndex = i),
        });
    }

    // Jump to the first match when the logs search query changes
    $effect(() => {
        const q = logsSearchQuery;
        const prev = prevLogsQuery;
        prevLogsQuery = q;
        if (prev === undefined || prev === q) return;
        untrack(() => {
            logsMatchIndex = 0;
            scrollToMatch(logContainer, 0);
        });
    });

    // =========================
    // Backup & Restore
    // =========================
    const MAX_CONFIG_BYTES = 256 * 1024;

    const normalizeConfig = (value) => String(value).replaceAll("\r", "");
    const browser = new DirectoryBrowser(exec);
    let isTransferringConfig = $state(false);

    function openExportBrowser(startPath = BROWSER_ROOT) {
        return browser.open(startPath, {
            mode: "dir",
            rootPath: BROWSER_ROOT,
            title: t("exportConfig"),
            confirmLabel: t("export"),
            onSelect: exportConfig,
        });
    }

    function openImportBrowser(startPath = BROWSER_ROOT) {
        return browser.open(startPath, {
            mode: "file",
            rootPath: BROWSER_ROOT,
            filterExtensions: [".txt", ".conf"],
            title: t("importConfig"),
            confirmLabel: t("import"),
            onSelect: importConfig,
        });
    }

    // Bring the browser back after a rotation, in the same mode and folder
    if (load("browserOpen", false)) {
        const restoredPath = load("browserPath", BROWSER_ROOT);
        if (load("browserMode", "dir") === "file")
            openImportBrowser(restoredPath);
        else openExportBrowser(restoredPath);
    }

    async function exportConfig(dir) {
        if (isTransferringConfig) return;
        isTransferringConfig = true;

        try {
            const stamp =
                (await exec("date +%Y%m%d-%H%M%S")).stdout?.trim() ||
                `${Date.now()}`;
            const dest = `${dir.replace(/\/+$/, "")}/acc-config_${stamp}.txt`;
            const q = shellQuote(dest);

            const res = await exec(
                `cp ${CONFIG_PATH} ${q} && chmod 0666 ${q} 2>/dev/null; [ -s ${q} ]`,
            );

            if (res.errno === 0) {
                toast.success(t("exportedTo", { path: dest }));
            } else {
                toast.error(t("failedExportConfig"));
            }
        } catch (e) {
            console.error("Error exporting config:", e);
            toast.error(t("failedExportConfig"));
        } finally {
            isTransferringConfig = false;
        }
    }

    // Values of an array setting, even when it spans several lines; comments
    // are dropped. ([] when unset or empty)
    function cfgArrayAll(cfg, key) {
        const m = (cfg || "").match(
            new RegExp(`^${key}\\s*=\\s*\\(([^)]*)\\)`, "m"),
        );
        if (!m) return [];
        return m[1]
            .split("\n")
            .map((line) => line.split("#")[0])
            .join(" ")
            .trim()
            .split(/\s+/)
            .filter(Boolean);
    }

    // A config can run code as root: ":" lines are one-line shell scripts, and a
    // few settings hold commands or write to system files. List what a file has.
    function configRisks(text) {
        const unquote = (v) => v.replace(/^['"]+|['"]+$/g, "").trim();
        const risks = [];

        if (/^:/m.test(text)) risks.push("one-line scripts (:)");
        if (unquote(cfgValue(text, "runCmdOnPause")))
            risks.push("runCmdOnPause");

        const override = unquote(cfgValue(text, "battStatusOverride"));
        if (override && !/^(Idle|Discharging)$/.test(override)) {
            risks.push("battStatusOverride");
        }

        // Only entries that actually write something count; "--exit" is a flag
        for (const key of ["applyOnBoot", "applyOnPlug"]) {
            const hasValue = cfgArrayAll(text, key)
                .map(unquote)
                .some((v) => v && v !== "--exit");
            if (hasValue) risks.push(key);
        }

        // A plain number is just a limit; file entries (paths) write to files
        for (const key of ["maxChargingCurrent", "maxChargingVoltage"]) {
            if (cfgArrayAll(text, key).some((v) => /\/|::/.test(unquote(v)))) {
                risks.push(key);
            }
        }
        return risks;
    }

    async function importConfig(path) {
        if (isTransferringConfig) return;
        const src = shellQuote(path);

        const size = parseInt(
            (await exec(`stat -c %s ${src} 2>/dev/null`)).stdout,
            10,
        );
        if (!(size > 0 && size <= MAX_CONFIG_BYTES)) {
            toast.error(t("invalidConfigFile"));
            return;
        }

        const text = (await exec(`cat ${src} 2>/dev/null`)).stdout || "";
        const importedConfig = normalizeConfig(text);

        if (!/^configVerCode=202505180$/m.test(importedConfig)) {
            toast.error(t("invalidConfigFile"));
            return;
        }

        const currentConfig = normalizeConfig(
            (await exec(`cat ${shellQuote(CONFIG_PATH)} 2>/dev/null`)).stdout ||
                "",
        );

        if (importedConfig === currentConfig) {
            toast.info(t("configAlreadyInEffect"));
            return;
        }

        const risks = configRisks(importedConfig);
        const message = risks.length
            ? t("confirmImportConfigRisky", { items: risks.join(", ") })
            : t("confirmImportConfig");

        await toast.confirm(message, {
            action: async () => {
                isTransferringConfig = true;

                try {
                    // Back up, then replace the config in place (keeps its owner and
                    // SELinux context), stripping any Windows line endings.
                    const res = await exec(`
          trap 'rm -f "${CONFIG_IMPORT_TMP}"' EXIT

          if ! cp "${CONFIG_PATH}" "${CONFIG_BACKUP_PATH}"; then
            exit 1
          fi

          if ! tr -d '\\r' < ${src} > "${CONFIG_IMPORT_TMP}"; then
            exit 1
          fi

          if [ ! -s "${CONFIG_IMPORT_TMP}" ]; then
            exit 1
          fi

          if ! cat "${CONFIG_IMPORT_TMP}" > "${CONFIG_PATH}"; then
            exit 1
          fi
        `);

                    const after =
                        (await exec(`cat ${CONFIG_PATH} 2>/dev/null`)).stdout ||
                        "";

                    if (res.errno !== 0 || after !== importedConfig) {
                        // Restore the previous config without replacing the original file.
                        await exec(
                            `cat "${CONFIG_BACKUP_PATH}" > "${CONFIG_PATH}"`,
                        );
                        toast.error(t("failedImportConfig"));
                        return;
                    }

                    await loadChargingSwitches();
                    configText = after;
                    originalConfigText = after;
                    initialLoad = true;
                    await updateStatus();
                    toast.success(t("configImported"));

                    if (isRunning) {
                        await banner.clearRestart();
                        controlDaemon("restart");
                    } else {
                        await banner.requireRestart();
                    }
                } catch (e) {
                    console.error("Error importing config:", e);
                    toast.error(t("failedImportConfig"));
                } finally {
                    isTransferringConfig = false;
                }
            },
        });
    }

    // =========================
    // Lifecycle
    // =========================

    onMount(() => {
        banner.registerRestart({
            onRestart: () => controlDaemon("restart"),
            isBlocked: () => isTransitioning || isSectionDisabled,
        });

        const onVis = () => {
            if (document.visibilityState === "hidden") saveUnloadTime();
        };
        let scrollTimeout;
        const onScroll = () => {
            if (isRotationRecovery && !hasRestoredScroll) return;
            clearTimeout(scrollTimeout);
            scrollTimeout = setTimeout(() => {
                localStorage.setItem(
                    "acc_scroll_pos",
                    window.scrollY.toString(),
                );
            }, 150);
        };

        window.addEventListener("pagehide", saveUnloadTime);
        document.addEventListener("visibilitychange", onVis);
        window.addEventListener("scroll", onScroll, { passive: true });
        const heartbeat = setInterval(saveUnloadTime, 1000);
        setupComplementaryColors();
        detectEnvironment();
        banner.checkRestart();
        updateStatus();
        loadChargingSwitches();
        statusPollInterval = setInterval(updateStatus, 3500);

        (async () => {
            await tick();

            // Open the editor only after the banner/status/switch startup has run
            if (wasEditorOpen) {
                requestAnimationFrame(() => {
                    isEditorOpen = true;
                });
            }

            if (isLogsOpen && activeLogType && isLogsPolling) {
                startPollingLogs();
            }

            // Rotation during a test: pick the polling back up (the test keeps running)
            if (testAllState === "running") startTestAllPolling();

            if (testAllState !== "running") {
                exec(
                    `pgrep -f '/[a]cc/acc .* (-t|--test)( |$)' >/dev/null || rm -f ${TEST_LOG} ${TEST_HB}`,
                );
            }

            // WebUI was closed mid-test: the watchdog stopped it, so bring accd back
            exec(`cat ${TEST_KILLED} 2>/dev/null; rm -f ${TEST_KILLED}`).then(
                (r) => {
                    if (r.stdout?.trim() === "1") controlDaemon("start");
                },
            );
        })();

        return () => {
            window.removeEventListener("pagehide", saveUnloadTime);
            document.removeEventListener("visibilitychange", onVis);
            window.removeEventListener("scroll", onScroll);
            clearInterval(heartbeat);
            clearInterval(statusPollInterval);
            clearTimeout(scrollTimeout);
            stopPollingLogs();
            if (testAllInterval) clearInterval(testAllInterval);
        };
    });
</script>

<div class="ambient-bg">
    <div class="blob blob-1"></div>
    <div class="blob blob-2"></div>
    <div class="blob blob-3"></div>
</div>
<div class="main-layout-wrapper">
    <div class={["module-banner-wrap", { "charging-active": isCharging }]}>
        <button
            type="button"
            class="banner-lang-btn"
            onclick={() => (showLangModal = true)}
            aria-label={t("selectLanguage")}
            title={t("selectLanguage")}
        >
            <IMaterialSymbolsTranslate class="mi-icon" />
            <span class="lang-code">{currentLocale.toUpperCase()}</span>
        </button>
        <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 800 400"
            aria-hidden="true"
        >
            <defs>
                <linearGradient
                    id="liquid-gradient"
                    x1="0%"
                    y1="0%"
                    x2="0%"
                    y2="100%"
                >
                    <stop
                        offset="0%"
                        stop-color="var(--md-sys-color-primary-complement)"
                    />
                    <stop
                        offset="30%"
                        stop-color="var(--md-sys-color-secondary-complement)"
                    />
                    <stop
                        offset="100%"
                        stop-color="var(--md-sys-color-tertiary-complement)"
                    />
                </linearGradient>

                <pattern
                    id="grid"
                    width="40"
                    height="40"
                    patternUnits="userSpaceOnUse"
                >
                    <path d="M 40 0 L 0 0 0 40" fill="none" />
                </pattern>

                <mask id="jug-interior-clip">
                    <rect
                        x="10"
                        y="10"
                        width="80"
                        height="160"
                        rx="14"
                        fill="#ffffff"
                    />
                </mask>
            </defs>

            <rect width="800" height="400" fill="transparent" />

            <g
                opacity="0.04"
                stroke="var(--md-sys-color-primary-complement)"
                stroke-width="1"
            >
                <rect width="800" height="400" fill="url(#grid)" />
            </g>

            <circle
                cx="580"
                cy="200"
                r="140"
                fill="var(--md-sys-color-primary-complement)"
                opacity="0.06"
                filter="blur(40px)"
            />

            <!-- Master Centered Group for Title, Subtitle, and Battery Widget -->
            <g transform="translate(80, 110)">
                <!-- Title & Subtitle Group -->
                <g transform="translate(0, 15)">
                    <text
                        x="0"
                        y="70"
                        fill="var(--md-sys-color-primary-complement)"
                        font-family="system-ui, sans-serif"
                        font-size="72"
                        font-weight="800"
                        letter-spacing="-1.5"
                    >
                        {t("webUiName")}
                    </text>
                    <text
                        x="0"
                        y="125"
                        fill="var(--md-sys-color-secondary-complement)"
                        font-family="system-ui, sans-serif"
                        font-size="32"
                        font-weight="600"
                        opacity="0.95"
                    >
                        {t("advancedChargingController")}
                    </text>
                </g>

                <!-- Battery Widget Group -->
                <g transform="translate(520, 0)">
                    <rect
                        x="10"
                        y="10"
                        width="80"
                        height="160"
                        rx="14"
                        fill="transparent"
                    />

                    <g mask="url(#jug-interior-clip)">
                        {#if fillPercentage > 0}
                            <path fill="url(#liquid-gradient)" opacity="0.85">
                                <animate
                                    attributeName="d"
                                    values="{wavePath1}; {wavePath2}; {wavePath1}"
                                    dur="2.5s"
                                    repeatCount="indefinite"
                                />
                                <animateTransform
                                    attributeName="transform"
                                    type="translate"
                                    from="0 {fluidHeight}"
                                    to="0 0"
                                    dur="5s"
                                    repeatCount="indefinite"
                                />
                            </path>
                        {/if}
                    </g>

                    <rect
                        x="0"
                        y="0"
                        width="100"
                        height="180"
                        rx="20"
                        fill="none"
                        stroke="#ffffff"
                        stroke-width="5"
                        opacity="0.95"
                    />
                    <path
                        d="M 35 0 L 65 0 L 60 -6 L 40 -6 Z"
                        fill="#ffffff"
                        opacity="0.95"
                    />

                    <line
                        x1="-50"
                        y1={fluidY}
                        x2="150"
                        y2={fluidY}
                        stroke="var(--md-sys-color-primary-complement)"
                        stroke-width="2"
                        stroke-dasharray="4 4"
                        opacity="0.8"
                    />

                    <g transform="translate(90, {fluidY - 12})">
                        <rect
                            x="0"
                            y="0"
                            width="54"
                            height="24"
                            rx="12"
                            fill="var(--md-sys-color-surface-variant)"
                            stroke="var(--md-sys-color-outline)"
                            stroke-width="1.5"
                        />
                        <text
                            id="banner-percentage-text"
                            x="27"
                            y="16"
                            fill="var(--md-sys-color-tertiary-complement)"
                            font-family="monospace"
                            font-size="11"
                            font-weight="700"
                            text-anchor="middle"
                        >
                            {pauseThresh ? `${pauseThresh}%` : "--%"}
                        </text>
                    </g>

                    <path
                        d="M 53 85 L 37 110 L 48 110 L 45 135 L 61 110 L 50 110 Z"
                        fill="var(--md-sys-color-surface)"
                        opacity="0.3"
                    />
                </g>
            </g>

            <!-- System Info Line -->
            <text
                x="400"
                y="370"
                fill="var(--md-sys-color-on-surface-variant)"
                font-family="system-ui, sans-serif"
                font-size="30"
                font-weight="300"
                opacity="0.85"
                text-anchor="middle"
            >
                {systemInfoLine}
            </text>
        </svg>
    </div>

    <div class="grid grid-2">
        <div class="m3-card" style="margin-bottom: 0;">
            <div class="card-header">
                <span class="card-title">
                    {t("health")}
                </span><IMaterialSymbolsFavorite class="mi-icon" />
            </div>
            <div id="bat-health" class="card-value">{health}</div>
        </div>
        <div class="m3-card" style="margin-bottom: 0;">
            <div class="card-header">
                <span class="card-title">
                    {t("temperature")}
                </span><IMaterialSymbolsThermostat class="mi-icon" />
            </div>
            <div id="bat-temp" class="card-value">{temperature}</div>
        </div>
        <div class="m3-card" style="margin-bottom: 0;">
            <div class="card-header">
                <span class="card-title">
                    {t("current")}
                </span><IMaterialSymbolsSwapCalls class="mi-icon" />
            </div>
            <div id="bat-current" class="card-value">{current}</div>
        </div>
        <div class="m3-card" style="margin-bottom: 0;">
            <div class="card-header">
                <span class="card-title">
                    {t("voltage")}
                </span><IMaterialSymbolsBolt class="mi-icon" />
            </div>
            <div id="bat-voltage" class="card-value">{voltage}</div>
        </div>
    </div>

    <!-- Daemon (accd) -->
    <section class="m3-card">
        <div class="header-row section-divider">
            <div class="title-group">
                <IMaterialSymbolsBuild class="mi-icon" />
                <div class="section-title">{t("daemon")}</div>
            </div>
            <div class="status-group">
                <button
                    type="button"
                    class={[
                        "version-tag",
                        "pid-tag",
                        { clickable: canOpenProcessInfo },
                    ]}
                    aria-disabled={!canOpenProcessInfo}
                    aria-label={canOpenProcessInfo
                        ? t("processInfo")
                        : undefined}
                    onclick={openProcessInfo}
                    {@attach fromAction(smoothWidth, () => daemonTagLabel)}
                >
                    {#key daemonTagLabel}
                        <span
                            class="status-label"
                            in:fade={{ duration: 220, easing: cubicOut }}
                        >
                            {daemonTagLabel}
                        </span>
                    {/key}
                </button>
                <span
                    id="bat-status"
                    class={currentState}
                    {@attach fromAction(smoothWidth, () => daemonStatus)}
                >
                    {#key daemonStatus}
                        <span
                            class="status-label"
                            in:fade={{ duration: 220, easing: cubicOut }}
                        >
                            {daemonStatus}
                        </span>
                    {/key}
                </span>
            </div>
        </div>

        <div class="btn-row">
            <button
                type="button"
                id="btn-start"
                onclick={() => controlDaemon("start")}
                class="m3-btn btn-primary"
                disabled={isDaemonBusy || isSectionDisabled || isRunning}
            >
                {t("start")}
            </button>
            <button
                type="button"
                id="btn-stop"
                onclick={() => controlDaemon("stop")}
                class="m3-btn btn-danger"
                disabled={isDaemonBusy || isSectionDisabled || !isRunning}
            >
                {t("stop")}
            </button>
            <button
                type="button"
                id="btn-banner-restart"
                onclick={() => controlDaemon("restart")}
                class="m3-btn btn-restart-action"
                disabled={isDaemonBusy || isSectionDisabled || !isRunning}
            >
                {t("restart")}
            </button>
        </div>
    </section>

    <!-- Charging Switch -->
    <section class="m3-card">
        <div class="header-row section-divider">
            <div class="title-group">
                <IMaterialSymbolsSwitch class="mi-icon" />
                <div class="section-title">{t("chargingSwitchSection")}</div>
            </div>
            {@render resetSectionBtn("switch")}
        </div>

        <!-- Current Switch -->
        <div class="setting-wrapper">
            <div class="setting-row input-row">
                <div class="label-group">
                    <div class="label-text">{t("currentSwitch")}</div>
                    <button
                        type="button"
                        class="info-btn"
                        onclick={(e) => {
                            e.stopPropagation();
                            toggleDescription("cs_current");
                        }}
                        aria-label={t("infoCurrentSwitchLabel")}
                    >
                        <IMaterialSymbolsInfo class="mi-icon" />
                    </button>
                </div>
                <div class="m3-input-display">
                    {currentSwitch || "—"}
                </div>
            </div>
            {#if activeDescriptions.cs_current}
                <div
                    class="toggle-description"
                    transition:slide={{ duration: 250, easing: cubicOut }}
                >
                    {@html t("descriptionCurrentSwitch")}
                </div>
            {/if}
        </div>

        <!-- Switch Selector Dropdown Modal Trigger (Input Style) -->
        <div
            class={[
                "setting-wrapper",
                { "disabled-section": isSectionDisabled },
            ]}
        >
            <div class="setting-row input-row">
                <div class="label-group">
                    <div class="label-text">{t("workingSwitches")}</div>
                    <button
                        type="button"
                        class="info-btn"
                        onclick={(e) => {
                            e.stopPropagation();
                            toggleDescription("chargingSwitch");
                        }}
                        aria-label={t("infoChargingSwitchLabel")}
                    >
                        <IMaterialSymbolsInfo class="mi-icon" />
                    </button>
                </div>

                <button
                    type="button"
                    class="m3-input select-trigger-btn"
                    onclick={() => {
                        if (availableSwitches.length > 0) {
                            showSwitchModal = true;
                        }
                    }}
                    disabled={isSavingSwitch ||
                        availableSwitches.length === 0 ||
                        isSectionDisabled}
                >
                    <span class="select-trigger-text">
                        {matchingSwitches
                            ? currentSwitch
                            : availableSwitches.length === 0
                              ? t("switchSelectPrompt")
                              : t("selectWorkingSwitchPrompt")}
                    </span>
                    <IMaterialSymbolsArrowDropDown class="mi-icon" />
                </button>
            </div>

            {#if activeDescriptions.chargingSwitch}
                <div
                    class="toggle-description"
                    transition:slide={{ duration: 250, easing: cubicOut }}
                >
                    {@html t("descriptionWorkingSwitches")}
                </div>
            {/if}
        </div>

        <!-- Manual Override Input -->
        <div
            class={[
                "setting-wrapper",
                { "disabled-section": isSectionDisabled },
            ]}
        >
            <div class="setting-row input-row">
                <div class="label-group">
                    <div class="label-text">{t("manualOverride")}</div>
                    <button
                        type="button"
                        class="info-btn"
                        onclick={(e) => {
                            e.stopPropagation();
                            toggleDescription("cs_manual");
                        }}
                        aria-label={t("infoManualOverrideLabel")}
                    >
                        <IMaterialSymbolsInfo class="mi-icon" />
                    </button>
                </div>
                <input
                    type="text"
                    class="m3-input"
                    placeholder={t("manualSwitchPlaceholder")}
                    bind:value={manualSwitchInput}
                    disabled={isSectionDisabled}
                >
            </div>
            {#if activeDescriptions.cs_manual}
                <div
                    class="toggle-description"
                    transition:slide={{ duration: 250, easing: cubicOut }}
                >
                    {@html t("descriptionManualOverride")}
                </div>
            {/if}
        </div>

        <!-- Force Off -->
        <div
            class={[
                "setting-wrapper",
                { "disabled-section": isSectionDisabled },
            ]}
        >
            <div class="setting-row">
                <div class="label-group">
                    <div class="label-text">{t("forceOff")}</div>
                    <button
                        type="button"
                        class="info-btn"
                        onclick={(e) => {
                            e.stopPropagation();
                            toggleDescription("fo");
                        }}
                        aria-label={t("infoForceOffLabel")}
                    >
                        <IMaterialSymbolsInfo class="mi-icon" />
                    </button>
                </div>
                <label class="m3-switch">
                    <input
                        type="checkbox"
                        aria-label={t("forceOff")}
                        bind:checked={fo}
                        onchange={(e) =>
                            toggleSetting("fo", e.currentTarget.checked)}
                        disabled={isSectionDisabled}
                    >
                    <span class="slider"></span>
                </label>
            </div>
            {#if activeDescriptions.fo}
                <div
                    class="toggle-description"
                    transition:slide={{ duration: 250, easing: cubicOut }}
                >
                    {@html t("descriptionForceOff")}
                </div>
            {/if}
        </div>

        <!-- Action Buttons -->
        <div class="btn-row multi-btn viewer-spacing section-divider-top">
            <button
                type="button"
                onclick={applyManualSwitch}
                class="m3-btn btn-secondary m3-btn-centered"
                disabled={!manualSwitchValue(manualSwitchInput) ||
                    manualUnchanged}
            >
                <span>{t("applyManual")}</span>
            </button>

            <button
                type="button"
                onclick={handleTestAll}
                class="m3-btn btn-primary m3-btn-centered"
                disabled={switchBannerMode === "detecting"}
            >
                {#if testAllState === "running"}
                    <span class="btn-leading-icon">
                        <span class="m3-spinner"></span>
                    </span>
                    <span>{t("cancel")}</span>
                {:else if testAllState === "done"}
                    <span>{t("close")}</span>
                {:else}
                    <span>{t("testAll")}</span>
                {/if}
            </button>
        </div>

        <!-- Terminal Viewer for Test All -->
        {#if testAllState !== "idle"}
            <div
                class="collapsible-box"
                transition:slide={{ duration: 300, easing: cubicOut }}
            >
                <div
                    class="log-box viewer-spacing"
                    style="height: 250px;"
                    bind:this={testAllContainer}
                    {@attach fromAction(resizable, () => "acc_testall_height")}
                >
                    {testAllLogs}
                </div>
            </div>
        {/if}
    </section>

    {#snippet resetSectionBtn(id)}
        <button
            type="button"
            class="info-btn reset-section-btn"
            onclick={() => resetSection(id)}
            aria-label={t("resetSectionLabel")}
            title={t("resetSectionLabel")}
        >
            <IMaterialSymbolsResetWrench class="mi-icon" />
        </button>
    {/snippet}

    {#snippet noSwitchHint()}
        {#if noSwitch}
            <div
                class="section-hint"
                transition:slideNoFade={{ duration: 250, easing: cubicOut }}
            >
                {t("takesEffectWithSwitch")}
            </div>
        {/if}
    {/snippet}

    <!-- Charging Thresholds -->
    <section class={["m3-card", { "disabled-section": isSectionDisabled }]}>
        <div class="header-row section-divider header-wrap">
            <div class="title-group">
                <IMaterialSymbolsBatteryChargingFull class="mi-icon" />
                <div class="section-title">{t("capacityThresholds")}</div>
            </div>
            {@render resetSectionBtn("thresholds")}
            {@render noSwitchHint()}
        </div>

        <div class="slider-wrapper">
            <div class="flex justify-between">
                <div class="label-text">{t("resumeAt")}</div>
                <div class="thresh-label">{resumeThresh}%</div>
            </div>
            <div
                class="slider-container resume"
                style="--percent: {resumeThresh}%;"
            >
                <input
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    disabled={isSectionDisabled}
                    bind:value={resumeThresh}
                    oninput={() => handleSliderChange("resume")}
                >
                <div class="slider-track-visual">
                    <div class="slider-track-fill"></div>
                </div>
            </div>
        </div>

        <div class="slider-wrapper stop-spacing">
            <div class="flex justify-between">
                <div class="label-text">{t("pauseAt")}</div>
                <div class="thresh-label">{pauseThresh}%</div>
            </div>
            <div
                class="slider-container pause"
                style="--percent: {pauseThresh}%;"
            >
                <input
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    disabled={isSectionDisabled}
                    bind:value={pauseThresh}
                    oninput={() => handleSliderChange("pause")}
                >
                <div class="slider-track-visual">
                    <div class="slider-track-fill"></div>
                </div>
            </div>
        </div>

        <div class="slider-wrapper stop-spacing">
            <div class="flex justify-between">
                <div class="label-text">{t("shutdownAt")}</div>
                <div class="thresh-label">{shutdownThresh}%</div>
            </div>
            <div
                class="slider-container shutdown"
                style="--percent: {shutdownThresh}%;"
            >
                <input
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    disabled={isSectionDisabled}
                    bind:value={shutdownThresh}
                    oninput={() => handleSliderChange("shutdown")}
                >
                <div class="slider-track-visual">
                    <div class="slider-track-fill"></div>
                </div>
            </div>
        </div>
    </section>

    <!-- Temperature Thresholds -->
    <section class={["m3-card", { "disabled-section": isSectionDisabled }]}>
        <div class="header-row section-divider header-wrap">
            <div class="title-group">
                <IMaterialSymbolsThermometerAlert class="mi-icon" />
                <div class="section-title">{t("temperatureThresholds")}</div>
            </div>
            {@render resetSectionBtn("temperature")}
            {@render noSwitchHint()}
        </div>

        <div class="slider-wrapper">
            <div class="flex justify-between">
                <div class="label-text">{t("resumeAt")}</div>
                <div class="thresh-label">{resumeTemp} °C</div>
            </div>
            <div
                class="slider-container resume"
                style="--percent: {tempPercent(resumeTemp)}%;"
            >
                <input
                    type="range"
                    min={TEMP_MIN}
                    max={TEMP_MAX}
                    step="1"
                    disabled={isSectionDisabled}
                    bind:value={resumeTemp}
                    oninput={() => handleTempSliderChange("resume")}
                >
                <div class="slider-track-visual">
                    <div class="slider-track-fill"></div>
                </div>
            </div>
        </div>

        <div class="slider-wrapper stop-spacing">
            <div class="flex justify-between">
                <div class="label-text">{t("pauseAt")}</div>
                <div class="thresh-label">{maxTemp} °C</div>
            </div>
            <div
                class="slider-container pause"
                style="--percent: {tempPercent(maxTemp)}%;"
            >
                <input
                    type="range"
                    min={TEMP_MIN}
                    max={TEMP_MAX}
                    step="1"
                    disabled={isSectionDisabled}
                    bind:value={maxTemp}
                    oninput={() => handleTempSliderChange("max")}
                >
                <div class="slider-track-visual">
                    <div class="slider-track-fill"></div>
                </div>
            </div>
        </div>

        <div class="slider-wrapper stop-spacing">
            <div class="flex justify-between">
                <div class="label-text">{t("shutdownAt")}</div>
                <div class="thresh-label">{shutdownTemp} °C</div>
            </div>
            <div
                class="slider-container shutdown"
                style="--percent: {tempPercent(shutdownTemp)}%;"
            >
                <input
                    type="range"
                    min={TEMP_MIN}
                    max={TEMP_MAX}
                    step="1"
                    disabled={isSectionDisabled}
                    bind:value={shutdownTemp}
                    oninput={() => handleTempSliderChange("shutdown")}
                >
                <div class="slider-track-visual">
                    <div class="slider-track-fill"></div>
                </div>
            </div>
        </div>
    </section>

    <!-- Idle Mode -->
    <section class={["m3-card", { "disabled-section": isSectionDisabled }]}>
        <div class="header-row section-divider header-wrap">
            <div class="title-group">
                <IMaterialSymbolsEnergySavingsLeaf class="mi-icon" />
                <div class="section-title">{t("idleMode")}</div>
            </div>
            {@render resetSectionBtn("idle")}
            {@render noSwitchHint()}
        </div>

        <!-- Allow Idle Above Pause -->
        <div class="setting-wrapper">
            <div class="setting-row">
                <div class="label-group">
                    <div class="label-text">{t("allowIdleAbovePause")}</div>
                    <button
                        type="button"
                        class="info-btn"
                        onclick={() => toggleDescription("aiapc")}
                        aria-label={t("infoAllowIdleAbovePauseLabel")}
                    >
                        <IMaterialSymbolsInfo class="mi-icon" />
                    </button>
                </div>
                <label class="m3-switch">
                    <input
                        type="checkbox"
                        aria-label={t("allowIdleAbovePause")}
                        bind:checked={aiapc}
                        disabled={isSectionDisabled}
                        onchange={(e) =>
                            toggleSetting("aiapc", e.currentTarget.checked)}
                    >
                    <span class="slider"></span>
                </label>
            </div>
            {#if activeDescriptions.aiapc}
                <div
                    class="toggle-description"
                    transition:slide={{ duration: 250, easing: cubicOut }}
                >
                    {t("descriptionAllowIdleAbovePause")}
                </div>
            {/if}
        </div>

        <!-- Prioritize Idle Mode -->
        <div class="setting-wrapper">
            <div class="setting-row">
                <div class="label-group">
                    <div class="label-text">{t("prioritizeIdleMode")}</div>
                    <button
                        type="button"
                        class="info-btn"
                        onclick={() => toggleDescription("pbim")}
                        aria-label={t("infoPrioritizeIdleModeLabel")}
                    >
                        <IMaterialSymbolsInfo class="mi-icon" />
                    </button>
                </div>
                <label class="m3-switch">
                    <input
                        type="checkbox"
                        aria-label={t("prioritizeIdleMode")}
                        bind:checked={pbim}
                        disabled={isSectionDisabled}
                        onchange={(e) =>
                            toggleSetting("pbim", e.currentTarget.checked)}
                    >
                    <span class="slider"></span>
                </label>
            </div>
            {#if activeDescriptions.pbim}
                <div
                    class="toggle-description"
                    transition:slide={{ duration: 250, easing: cubicOut }}
                >
                    {t("descriptionPrioritizeIdleMode")}
                </div>
            {/if}
        </div>

        <!-- Off Mid -->
        <div class="setting-wrapper">
            <div class="setting-row">
                <div class="label-group">
                    <div class="label-text">{t("offMid")}</div>
                    <button
                        type="button"
                        class="info-btn"
                        onclick={() => toggleDescription("om")}
                        aria-label={t("infoOffMidLabel")}
                    >
                        <IMaterialSymbolsInfo class="mi-icon" />
                    </button>
                </div>
                <label class="m3-switch">
                    <input
                        type="checkbox"
                        aria-label={t("offMid")}
                        bind:checked={om}
                        disabled={isSectionDisabled}
                        onchange={(e) =>
                            toggleSetting("om", e.currentTarget.checked)}
                    >
                    <span class="slider"></span>
                </label>
            </div>
            {#if activeDescriptions.om}
                <div
                    class="toggle-description"
                    transition:slide={{ duration: 250, easing: cubicOut }}
                >
                    {t("descriptionOffMid")}
                </div>
            {/if}
        </div>

        <!-- Idle Apps -->
        <div class="setting-wrapper">
            <!-- biome-ignore lint/a11y/useSemanticElements: Existing interactive row; refactoring to a native button is deferred. -->
            <div
                class="setting-row interactive"
                onclick={() => !isSectionDisabled && openIdleAppsModal()}
                onkeydown={(e) => {
                    if (isSectionDisabled) return;
                    if (e.key === "Enter" || e.key === " ") openIdleAppsModal();
                }}
                tabindex={isSectionDisabled ? -1 : 0}
                role="button"
                aria-disabled={isSectionDisabled}
            >
                <div class="label-group">
                    <div class="label-text">{t("idleApps")}</div>
                    <button
                        type="button"
                        class="info-btn"
                        onclick={(e) => {
                            e.stopPropagation();
                            toggleDescription("ia");
                        }}
                        aria-label={t("infoIdleAppsLabel")}
                    >
                        <IMaterialSymbolsInfo class="mi-icon" />
                    </button>
                </div>
                <div class="idle-apps-value">
                    <span class="idle-apps-count">
                        {t("idleAppsCount", { count: idleApps.length })}
                    </span>
                    <IMaterialSymbolsChevronRight class="mi-icon" />
                </div>
            </div>
            {#if activeDescriptions.ia}
                <div
                    class="toggle-description"
                    transition:slide={{ duration: 250, easing: cubicOut }}
                >
                    {t("descriptionIdleApps")}
                </div>
            {/if}
        </div>
    </section>

    <!-- Idle Apps Modal -->
    <IdleAppsModal
        bind:this={idleAppsModal}
        bind:isOpen={showAppModal}
        bind:showSystemApps
        bind:searchQuery
        bind:selectedApps
        bind:userAppsList
        bind:systemAppsList
        {idleApps}
        onConfirm={saveIdleApps}
    />

    <!-- Reset Battery Stats -->
    <section class={["m3-card", { "disabled-section": isSectionDisabled }]}>
        <div class="header-row section-divider">
            <div class="title-group">
                <IMaterialSymbolsSync class="mi-icon" />
                <div class="section-title">{t("resetBatteryStats")}</div>
            </div>
            {@render resetSectionBtn("stats")}
        </div>

        <!-- On Pause -->
        <div class="setting-wrapper">
            <div class="setting-row">
                <div class="label-group">
                    <div class="label-text">{t("onPause")}</div>
                    <button
                        type="button"
                        class="info-btn"
                        onclick={() => toggleDescription("rbsp")}
                        aria-label={t("infoOnPauseLabel")}
                    >
                        <IMaterialSymbolsInfo class="mi-icon" />
                    </button>
                </div>
                <label class="m3-switch">
                    <input
                        type="checkbox"
                        aria-label={t("onPause")}
                        bind:checked={rbsp}
                        disabled={isSectionDisabled}
                        onchange={(e) =>
                            toggleSetting("rbsp", e.currentTarget.checked)}
                    >
                    <span class="slider"></span>
                </label>
            </div>
            {#if activeDescriptions.rbsp}
                <div
                    class="toggle-description"
                    transition:slide={{ duration: 250, easing: cubicOut }}
                >
                    {t("descriptionOnPause")}
                </div>
            {/if}
        </div>

        <!-- On Unplug -->
        <div class="setting-wrapper">
            <div class="setting-row">
                <div class="label-group">
                    <div class="label-text">{t("onUnplug")}</div>
                    <button
                        type="button"
                        class="info-btn"
                        onclick={() => toggleDescription("rbsu")}
                        aria-label={t("infoOnUnplugLabel")}
                    >
                        <IMaterialSymbolsInfo class="mi-icon" />
                    </button>
                </div>
                <label class="m3-switch">
                    <input
                        type="checkbox"
                        aria-label={t("onUnplug")}
                        bind:checked={rbsu}
                        disabled={isSectionDisabled}
                        onchange={(e) =>
                            toggleSetting("rbsu", e.currentTarget.checked)}
                    >
                    <span class="slider"></span>
                </label>
            </div>
            {#if activeDescriptions.rbsu}
                <div
                    class="toggle-description"
                    transition:slide={{ duration: 250, easing: cubicOut }}
                >
                    {t("descriptionOnUnplug")}
                </div>
            {/if}
        </div>

        <!-- On Plug -->
        <div class="setting-wrapper">
            <div class="setting-row">
                <div class="label-group">
                    <div class="label-text">{t("onPlug")}</div>
                    <button
                        type="button"
                        class="info-btn"
                        onclick={() => toggleDescription("rbspl")}
                        aria-label={t("infoOnPlugLabel")}
                    >
                        <IMaterialSymbolsInfo class="mi-icon" />
                    </button>
                </div>
                <label class="m3-switch">
                    <input
                        type="checkbox"
                        aria-label={t("onPlug")}
                        bind:checked={rbspl}
                        disabled={isSectionDisabled}
                        onchange={(e) =>
                            toggleSetting("rbspl", e.currentTarget.checked)}
                    >
                    <span class="slider"></span>
                </label>
            </div>
            {#if activeDescriptions.rbspl}
                <div
                    class="toggle-description"
                    transition:slide={{ duration: 250, easing: cubicOut }}
                >
                    {t("descriptionOnPlug")}
                </div>
            {/if}
        </div>
    </section>

    <!-- Config File -->
    <section class={["m3-card", { "disabled-section": isSectionDisabled }]}>
        <div class="header-row header-split" {@attach fromAction(headerSplit)}>
            <div class="header-main">
                <div class="title-group">
                    <IMaterialSymbolsEditNote class="mi-icon" />
                    <div class="section-title">{t("config")}</div>
                </div>
                {#if isEditorOpen}
                    <div class="config-controls">
                        <button
                            type="button"
                            class={[
                                "log-poll-btn",
                                { active: isConfigSearchOpen },
                            ]}
                            onclick={() => {
                                isConfigSearchOpen = !isConfigSearchOpen;
                                if (!isConfigSearchOpen) configSearchQuery = "";
                            }}
                            title={t("searchConfig")}
                            in:fade={{ duration: 180, easing: cubicOut }}
                            out:fade={{ duration: 140, easing: cubicOut }}
                        >
                            <IMaterialSymbolsSearch />
                        </button>

                        <button
                            type="button"
                            class="log-poll-btn"
                            onclick={undoConfig}
                            disabled={!canUndo}
                            title={t("undo")}
                            in:fade={{ duration: 180, easing: cubicOut }}
                            out:fade={{ duration: 140, easing: cubicOut }}
                        >
                            <IMaterialSymbolsUndo />
                        </button>

                        <button
                            type="button"
                            class="log-poll-btn"
                            onclick={redoConfig}
                            disabled={!canRedo}
                            title={t("redo")}
                            in:fade={{ duration: 180, easing: cubicOut }}
                            out:fade={{ duration: 140, easing: cubicOut }}
                        >
                            <IMaterialSymbolsRedo />
                        </button>

                        <button
                            type="button"
                            class="log-poll-btn"
                            onclick={() => scrollToEdge(editorScroller, false)}
                            title={t("jumpToTop")}
                            in:fade={{ duration: 180, easing: cubicOut }}
                            out:fade={{ duration: 140, easing: cubicOut }}
                        >
                            <IMaterialSymbolsVerticalAlignTop />
                        </button>

                        <button
                            type="button"
                            class="log-poll-btn"
                            onclick={() => scrollToEdge(editorScroller, true)}
                            title={t("jumpToBottom")}
                            in:fade={{ duration: 180, easing: cubicOut }}
                            out:fade={{ duration: 140, easing: cubicOut }}
                        >
                            <IMaterialSymbolsVerticalAlignBottom />
                        </button>
                    </div>
                {/if}
            </div>

            <div class="header-end">
                <button
                    type="button"
                    class="arrow-toggle-btn"
                    onclick={toggleEditor}
                    aria-label={isEditorOpen
                        ? t("collapseConfigFile")
                        : t("expandConfigFile")}
                    aria-expanded={isEditorOpen}
                >
                    <div
                        id="arrow-editor"
                        class={["dropdown-arrow", { open: isEditorOpen }]}
                    >
                        ▼
                    </div>
                </button>
            </div>
        </div>
        {#if isEditorOpen}
            <div
                id="editor-area"
                class="collapsible-box"
                transition:slideNoFade={{ duration: 300, easing: cubicOut }}
            >
                {#if isConfigSearchOpen}
                    <div
                        class="inline-search-bar"
                        transition:slideNoFade={{
                            duration: 200,
                            easing: cubicOut,
                        }}
                    >
                        <IMaterialSymbolsSearch class="mi-icon search-icon" />
                        <div class="search-input-wrap">
                            <input
                                type="text"
                                class="inline-search-input-field"
                                placeholder=""
                                aria-label={t("searchConfig")}
                                bind:value={configSearchQuery}
                            >
                            {#if !configSearchQuery}
                                <span
                                    class="search-placeholder"
                                    in:fly={{
                                        y: 6,
                                        duration: 180,
                                        easing: cubicOut,
                                    }}
                                    out:fly={{
                                        y: -6,
                                        duration: 120,
                                        easing: cubicOut,
                                    }}
                                >
                                    {t("searchConfigPlaceholder")}
                                </span>
                            {/if}
                        </div>
                        <div class="search-nav-controls">
                            <span
                                style="display: inline-grid; justify-items: end;"
                            >
                                {#if configCountLabel}
                                    {#key configCountLabel}
                                        <span
                                            class="search-count"
                                            style="grid-area: 1 / 1;"
                                            in:fly|global={{
                                                y: 6,
                                                duration: 180,
                                                easing: cubicOut,
                                            }}
                                            out:fly|global={{
                                                y: -6,
                                                duration: 120,
                                                easing: cubicOut,
                                            }}
                                        >
                                            {configCountLabel}
                                        </span>
                                    {/key}
                                {/if}
                            </span>

                            <span
                                style="display: inline-grid; place-items: center; width: 24px; height: 24px;"
                            >
                                {#if configSearchQuery}
                                    <button
                                        type="button"
                                        class="clear-search-btn"
                                        onclick={(e) => {
                                            e.stopPropagation();
                                            configSearchQuery = "";
                                        }}
                                        aria-label={t("clearSearch")}
                                        transition:scale={{
                                            duration: 150,
                                            easing: cubicOut,
                                        }}
                                    >
                                        <IMaterialSymbolsClose
                                            class="mi-icon"
                                        />
                                    </button>
                                {/if}
                            </span>

                            <button
                                type="button"
                                class="search-nav-btn"
                                onclick={() => navigateConfigSearch(-1)}
                                title={t("previous")}
                                disabled={configMatches().length === 0}
                            >
                                <IMaterialSymbolsKeyboardArrowUp
                                    class="mi-icon"
                                />
                            </button>
                            <button
                                type="button"
                                class="search-nav-btn"
                                onclick={() => navigateConfigSearch(1)}
                                title={t("next")}
                                disabled={configMatches().length === 0}
                            >
                                <IMaterialSymbolsKeyboardArrowDown
                                    class="mi-icon"
                                />
                            </button>
                        </div>
                    </div>
                {/if}

                <div
                    class="editor-container-wrapper viewer-spacing"
                    bind:this={editorScroller}
                    onscroll={handleEditorScroll}
                    {@attach fromAction(resizable, () => "acc_editor_height")}
                >
                    <div class="editor-stack">
                        <div class="editor-backdrop">
                            {@html highlightedConfigContent}&#8203;
                        </div>
                        <textarea
                            id="config-textarea"
                            class="editor-textarea"
                            spellcheck="false"
                            bind:value={configText}
                            bind:this={editorContainer}
                            onclick={() => {
                                if (editorContainer)
                                    editorContainer.readOnly = false;
                            }}
                            onfocus={() => {
                                if (editorContainer && !isConfigSearchOpen)
                                    editorContainer.readOnly = false;
                            }}
                            oninput={recordEdit}
                        ></textarea>
                    </div>
                </div>
                <div class="btn-row">
                    <button
                        type="button"
                        onclick={resetConfig}
                        class="m3-btn btn-danger m3-btn-centered"
                        disabled={isSaving || isResetting}
                    >
                        {#if isResetting && resetButtonText === "Resetting..."}
                            <span class="btn-leading-icon">
                                <span class="m3-spinner"></span>
                            </span>
                            <span>{resetButtonText}</span>
                        {:else}
                            <span>{resetButtonText}</span>
                        {/if}
                    </button>

                    <button
                        type="button"
                        onclick={saveRawConfig}
                        class="m3-btn btn-primary m3-btn-centered"
                        disabled={isSaving || isResetting}
                    >
                        {#if isSaving && saveButtonText === "Saving..."}
                            <span class="btn-leading-icon">
                                <span class="m3-spinner"></span>
                            </span>
                            <span>{saveButtonText}</span>
                        {:else}
                            <span>{saveButtonText}</span>
                        {/if}
                    </button>
                </div>
            </div>
        {/if}
    </section>

    <!-- Logs -->
    <section class="m3-card">
        <div class="header-row header-split" {@attach fromAction(headerSplit)}>
            <div class="header-main">
                <div class="title-group">
                    <IMaterialSymbolsTerminal class="mi-icon" />
                    <div class="section-title">{t("logs")}</div>
                </div>
                {#if isLogsOpen}
                    <div class="logs-controls">
                        <button
                            type="button"
                            class={[
                                "log-poll-btn",
                                { active: isLogsSearchOpen },
                            ]}
                            onclick={() => {
                                isLogsSearchOpen = !isLogsSearchOpen;
                                if (!isLogsSearchOpen) logsSearchQuery = "";
                            }}
                            title={t("searchLogs")}
                            in:fade={{ duration: 180, easing: cubicOut }}
                            out:fade={{ duration: 140, easing: cubicOut }}
                        >
                            <IMaterialSymbolsSearch />
                        </button>

                        <button
                            type="button"
                            class="log-poll-btn {isLogsPolling
                                ? "polling"
                                : ""}"
                            onclick={() => {
                                if (isLogsPolling) {
                                    pauseLogs();
                                } else {
                                    startPollingLogs();
                                }
                            }}
                            aria-label={isLogsPolling
                                ? t("pauseLogPolling")
                                : t("startLogPolling")}
                            title={isLogsPolling ? t("pause") : t("play")}
                            in:fade={{ duration: 180, easing: cubicOut }}
                            out:fade={{ duration: 140, easing: cubicOut }}
                        >
                            {#if isLogsPolling}
                                <IMaterialSymbolsPause />
                            {:else}
                                <IMaterialSymbolsPlayArrow />
                            {/if}
                        </button>
                    </div>
                {/if}
            </div>

            <div class="header-end">
                <!-- Segmented Control Button -->
                <div class="log-type-selector">
                    <button
                        type="button"
                        class="log-tab-btn {isLogsOpen &&
                        activeLogType === "volatile"
                            ? "active"
                            : ""}"
                        onclick={() => switchLogs("volatile")}
                    >
                        {t("volatile")}
                    </button>
                    <button
                        type="button"
                        class="log-tab-btn {isLogsOpen &&
                        activeLogType === "persistent"
                            ? "active"
                            : ""}"
                        onclick={() => switchLogs("persistent")}
                    >
                        {t("persistent")}
                    </button>
                </div>
            </div>
        </div>

        {#if isLogsOpen}
            <div
                id="logs-area"
                class="collapsible-box"
                transition:slideNoFade={{ duration: 300, easing: cubicOut }}
            >
                {#if isLogsSearchOpen}
                    <div
                        class="inline-search-bar"
                        transition:slideNoFade={{
                            duration: 200,
                            easing: cubicOut,
                        }}
                    >
                        <IMaterialSymbolsSearch class="mi-icon search-icon" />
                        <div class="search-input-wrap">
                            <input
                                type="text"
                                class="inline-search-input-field"
                                placeholder=""
                                aria-label={t("searchLogs")}
                                bind:value={logsSearchQuery}
                            >
                            {#if !logsSearchQuery}
                                <span
                                    class="search-placeholder"
                                    in:fly={{
                                        y: 6,
                                        duration: 180,
                                        easing: cubicOut,
                                    }}
                                    out:fly={{
                                        y: -6,
                                        duration: 120,
                                        easing: cubicOut,
                                    }}
                                >
                                    {t("searchLogsPlaceholder")}
                                </span>
                            {/if}
                        </div>
                        <div class="search-nav-controls">
                            <span
                                style="display: inline-grid; justify-items: end;"
                            >
                                {#if logsCountLabel}
                                    {#key logsCountLabel}
                                        <span
                                            class="search-count"
                                            style="grid-area: 1 / 1;"
                                            in:fly|global={{
                                                y: 6,
                                                duration: 180,
                                                easing: cubicOut,
                                            }}
                                            out:fly|global={{
                                                y: -6,
                                                duration: 120,
                                                easing: cubicOut,
                                            }}
                                        >
                                            {logsCountLabel}
                                        </span>
                                    {/key}
                                {/if}
                            </span>

                            <span
                                style="display: inline-grid; place-items: center; width: 24px; height: 24px;"
                            >
                                {#if logsSearchQuery}
                                    <button
                                        type="button"
                                        class="clear-search-btn"
                                        onclick={(e) => {
                                            e.stopPropagation();
                                            logsSearchQuery = "";
                                        }}
                                        aria-label={t("clearSearch")}
                                        transition:scale={{
                                            duration: 150,
                                            easing: cubicOut,
                                        }}
                                    >
                                        <IMaterialSymbolsClose
                                            class="mi-icon"
                                        />
                                    </button>
                                {/if}
                            </span>

                            <button
                                type="button"
                                class="search-nav-btn"
                                onclick={() => navigateLogsSearch(-1)}
                                title={t("previous")}
                                disabled={logsMatches().length === 0}
                            >
                                <IMaterialSymbolsKeyboardArrowUp
                                    class="mi-icon"
                                />
                            </button>
                            <button
                                type="button"
                                class="search-nav-btn"
                                onclick={() => navigateLogsSearch(1)}
                                title={t("next")}
                                disabled={logsMatches().length === 0}
                            >
                                <IMaterialSymbolsKeyboardArrowDown
                                    class="mi-icon"
                                />
                            </button>
                        </div>
                    </div>
                {/if}

                <div
                    class="log-box viewer-spacing"
                    bind:this={logContainer}
                    onscroll={handleLogScroll}
                    {@attach fromAction(resizable, () => "acc_logs_height")}
                >
                    {#key activeLogType}
                        <div in:fade={{ duration: 250, easing: cubicOut }}>
                            {@html highlightedLogsContent}
                        </div>
                    {/key}
                </div>

                <div class="btn-row">
                    <button
                        type="button"
                        onclick={clearLogs}
                        disabled={activeLogType === "persistent"}
                        class="m3-btn btn-danger m3-btn-centered"
                    >
                        <span>{t("clear")}</span>
                    </button>
                    <button
                        type="button"
                        onclick={exportLogs}
                        disabled={isExportingLogs || isSectionDisabled}
                        class="m3-btn btn-primary m3-btn-centered"
                    >
                        {#if isExportingLogs}
                            <span class="btn-leading-icon">
                                <span class="m3-spinner"></span>
                            </span>
                            <span>{t("exporting")}</span>
                        {:else}
                            <span>{t("export")}</span>
                        {/if}
                    </button>
                </div>
            </div>
        {/if}
    </section>

    <!-- Backup & Restore -->
    <section class={["m3-card", { "disabled-section": isSectionDisabled }]}>
        <div class="header-row section-divider">
            <div class="title-group">
                <IMaterialSymbolsFileExport class="mi-icon" />
                <div class="section-title">{t("backupRestore")}</div>
            </div>
        </div>

        <div class="btn-row">
            <button
                type="button"
                onclick={() => openExportBrowser()}
                disabled={isTransferringConfig || isSectionDisabled}
                class="m3-btn btn-primary m3-btn-centered"
            >
                <span>{t("export")}</span>
            </button>
            <button
                type="button"
                onclick={() => openImportBrowser()}
                disabled={isTransferringConfig || isSectionDisabled}
                class="m3-btn btn-primary m3-btn-centered"
            >
                <span>{t("import")}</span>
            </button>
        </div>
    </section>
    <a
        href="https://github.com/Infiniti151/acc-with-webui"
        class="github-footer-banner"
        onclick={(e) => {
            e.preventDefault();
            e.stopPropagation();

            exec(
                `am start -a android.intent.action.VIEW -d "${e.currentTarget.href}"`,
            );
        }}
    >
        <div class="footer-banner-inner">
            <div class="footer-banner-top">
                <div class="footer-left-group">
                    <div class="github-icon-container">
                        <svg
                            width="22"
                            height="22"
                            viewBox="0 0 24 24"
                            fill="currentColor"
                            aria-hidden="true"
                        >
                            <path
                                d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z"
                            />
                        </svg>
                    </div>
                    <div class="repo-details">
                        <div class="repo-name">Infiniti151/acc-with-webui</div>
                        <div class="repo-action-label">{t("viewOnGitHub")}</div>
                    </div>
                </div>
                <div class="footer-right-group">
                    <span class="version-tag">v{version}</span>
                    <IMaterialSymbolsOpenInNew class="mi-icon open-icon" />
                </div>
            </div>

            <div class="footer-banner-bottom">
                <span class="repo-name">ACC</span>
                <span class="version-tag">{accVersion}</span>
            </div>
        </div>
    </a>
</div>

<DropdownModal
    isOpen={showLangModal}
    title={t("selectLanguage")}
    options={availableLocales}
    bind:selectedValue={currentLocale}
    icon={IMaterialSymbolsTranslate}
    onSelect={handleLanguageSelect}
    onClose={() => (showLangModal = false)}
/>

<DropdownModal
    isOpen={showSwitchModal && availableSwitches.length > 0}
    title={t("selectWorkingSwitch")}
    options={availableSwitches}
    bind:selectedValue={currentSwitch}
    icon={IMaterialSymbolsSwitch}
    onSelect={handleSelectSwitch}
    onClose={() => (showSwitchModal = false)}
/>

<ProcessInfoModal
    bind:isOpen={showProcessInfo}
    pid={daemonPid}
    onClose={() => (showProcessInfo = false)}
/>

<DirectoryBrowserModal {browser} />

<Toast />

<BannerStack />
