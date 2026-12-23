<!--
SPDX-FileCopyrightText: 2026 Infiniti151
SPDX-License-Identifier: GPL-3.0-or-later
-->

<script>
    import { fromAction } from "svelte/attachments";
    import { cubicOut } from "svelte/easing";
    import { fade, fly } from "svelte/transition";
    import { t } from "../i18n.js";
    import { exec } from "../utils/exec.js";
    import { setBodyScrollLock } from "../utils/ui.js";

    let {
        isOpen = $bindable(false),
        pid = null,
        onClose = () => {},
    } = $props();

    let info = $state(null); // parsed process data, or { gone: true }

    const REFRESH_MS = 2000;
    const CLK_TCK = 100; // clock ticks per second used by /proc/<pid>/stat

    const infoCmd = (p) =>
        `
    d=/proc/${p}
    [ -d $d ] || { echo "@@gone"; exit 0; }
    echo "@@stat"; cat $d/stat 2>/dev/null
    echo "@@status"; cat $d/status 2>/dev/null
    echo "@@uptime"; cat /proc/uptime
    echo "@@cmdline"; tr '\\0' ' ' < $d/cmdline 2>/dev/null; echo
    echo "@@exe"; readlink $d/exe 2>/dev/null
    echo "@@cwd"; readlink $d/cwd 2>/dev/null
    echo "@@fds"; ls $d/fd 2>/dev/null | wc -l
    echo "@@cgroup"; cat $d/cgroup 2>/dev/null
    echo "@@context"; cat $d/attr/current 2>/dev/null; echo
    echo "@@children"; pgrep -P ${p} 2>/dev/null | wc -l
    pp=$(grep '^PPid:' $d/status 2>/dev/null | cut -f2)
    echo "@@parent"; cat /proc/$pp/comm 2>/dev/null
  `;

    function parse(raw, startedRef) {
        const s = {};
        let cur = null;
        for (const line of raw.split("\n")) {
            if (line.startsWith("@@")) {
                cur = line.slice(2).trim();
                s[cur] = [];
            } else if (cur) {
                s[cur].push(line);
            }
        }
        const one = (k) => (s[k] || []).join("\n").trim();

        if (s.gone) return { gone: true };

        const stat = one("stat");
        const open = stat.indexOf("(");
        const close = stat.lastIndexOf(")");
        if (open < 0 || close < 0) return { gone: true }; // exited mid-read

        const f = stat.slice(close + 2).split(" ");
        const num = (i) => Number(f[i]) || 0;

        const status = {};
        for (const line of s.status || []) {
            const i = line.indexOf(":");
            if (i > 0) status[line.slice(0, i)] = line.slice(i + 1).trim();
        }
        const kb = (k) => {
            const n = parseInt(status[k], 10);
            return Number.isFinite(n) ? n : null;
        };

        const uptime = parseFloat(one("uptime")) || 0;
        const elapsed = Math.max(0, uptime - num(19) / CLK_TCK);
        const cpu = (num(11) + num(12)) / CLK_TCK;
        // keep the start time fixed between refreshes instead of jittering by 1s
        if (startedRef.ms == null) startedRef.ms = Date.now() - elapsed * 1000;

        const tokens = one("cmdline").split(/\s+/).filter(Boolean);
        const si = tokens.findIndex((a) => a.endsWith("accd.sh"));

        const first = (v) => (v || "").split(/\s+/)[0];
        const idName = (v) => (first(v) === "0" ? "0 (root)" : first(v));

        const ppid = num(1);
        const parentName = one("parent");

        return {
            comm: stat.slice(open + 1, close),
            state: status.State || "",
            ppid,
            parentName,
            threads: status.Threads || "",
            children: parseInt(one("children"), 10) || 0,
            startedAt: startedRef.ms,
            elapsed,
            cpu,
            cpuAvg: elapsed > 0 ? (cpu / elapsed) * 100 : 0,
            rss: kb("VmRSS"),
            vsize: kb("VmSize"),
            swap: kb("VmSwap"),
            fds: parseInt(one("fds"), 10) || 0,
            nice: f[16],
            volCtx: status.voluntary_ctxt_switches,
            invCtx: status.nonvoluntary_ctxt_switches,
            exe: one("exe"),
            cwd: one("cwd"),
            cmdline: tokens.join(" "),
            script: si >= 0 ? tokens[si] : "",
            config: si >= 0 ? tokens[si + 1] || "" : "",
            uid: idName(status.Uid),
            gid: idName(status.Gid),
            context: one("context"),
            cgroup: (s.cgroup || [])
                .map((l) => l.trim())
                .filter(Boolean)
                .slice(0, 6)
                .join("\n"),
        };
    }

    // Animates the modal's height when its content changes size
    function smoothHeight(node, { duration = 320 } = {}) {
        let prev = node.getBoundingClientRect().height;
        let anim = null;

        const ro = new ResizeObserver(() => {
            if (anim) return;
            const to = node.getBoundingClientRect().height;
            const from = prev;
            prev = to;
            const reduce = window.matchMedia(
                "(prefers-reduced-motion: reduce)",
            ).matches;
            if (reduce || Math.abs(from - to) < 1) return;

            node.classList.add("resizing");
            const a = node.animate(
                [{ height: `${from}px` }, { height: `${to}px` }],
                {
                    duration,
                    easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
                },
            );
            anim = a;
            const done = () => {
                if (anim !== a) return;
                anim = null;
                node.classList.remove("resizing");
                prev = node.getBoundingClientRect().height;
            };
            a.onfinish = a.oncancel = done;
        });
        ro.observe(node);

        return {
            destroy() {
                ro.disconnect();
                anim?.cancel();
            },
        };
    }

    function fmtDuration(sec) {
        sec = Math.floor(sec);
        const d = Math.floor(sec / 86400);
        const h = Math.floor((sec % 86400) / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const parts = [];
        if (d) parts.push(`${d}d`);
        if (d || h) parts.push(`${h}h`);
        if (d || h || m) parts.push(`${m}m`);
        parts.push(`${sec % 60}s`);
        return parts.join(" ");
    }

    function fmtKb(kb) {
        if (kb == null) return "";
        return kb < 1024 ? `${kb} KB` : `${(kb / 1024).toFixed(1)} MB`;
    }

    let sections = $derived.by(() => {
        const i = info;
        if (!i || i.gone) return [];

        const groups = [
            {
                title: t("procSectionProcess"),
                rows: [
                    ["PID", String(pid)],
                    [
                        t("procParent"),
                        i.ppid
                            ? `${i.ppid}${i.parentName ? ` (${i.parentName})` : ""}`
                            : "",
                    ],
                    ["State", i.state],
                    ["Threads", i.threads],
                    [t("procChildren"), String(i.children)],
                    [t("procStarted"), new Date(i.startedAt).toLocaleString()],
                    [t("procUptime"), fmtDuration(i.elapsed)],
                ],
            },
            {
                title: t("procSectionCommand"),
                rows: [
                    [t("procExecutable"), i.exe],
                    [t("procCmdline"), i.cmdline],
                    [t("procScript"), i.script],
                    [t("config"), i.config],
                    [t("procCwd"), i.cwd],
                ],
            },
            {
                title: t("procSectionResources"),
                rows: [
                    [
                        t("procCpuTime"),
                        i.cpu < 60
                            ? `${i.cpu.toFixed(2)}s`
                            : fmtDuration(i.cpu),
                    ],
                    [t("procCpuAvg"), `${i.cpuAvg.toFixed(2)}%`],
                    ["Memory (RSS)", fmtKb(i.rss)],
                    ["Virtual memory", fmtKb(i.vsize)],
                    ["Swap", i.swap ? fmtKb(i.swap) : ""],
                    [t("procFds"), String(i.fds)],
                    ["Nice", i.nice],
                    [
                        "Context switches",
                        i.volCtx != null ? `${i.volCtx} / ${i.invCtx}` : "",
                    ],
                ],
            },
            {
                title: t("procSectionSecurity"),
                rows: [
                    [t("procUser"), i.uid],
                    [t("procGroup"), i.gid],
                    ["SELinux context", i.context],
                    ["Cgroup", i.cgroup],
                ],
            },
        ];

        return groups
            .map((g) => ({
                ...g,
                rows: g.rows.filter(([, v]) => v != null && v !== ""),
            }))
            .filter((g) => g.rows.length);
    });

    // Load now and keep refreshing while the modal is open
    $effect(() => {
        if (!isOpen || !pid) {
            info = null;
            return;
        }

        const target = pid;
        const startedRef = { ms: null };
        let cancelled = false;
        let busy = false;

        const load = async () => {
            if (busy) return;
            busy = true;
            try {
                const res = await exec(infoCmd(target));
                if (cancelled || res.errno !== 0) return;
                info = parse(res.stdout || "", startedRef);
            } catch (e) {
                console.error("Process info error:", e);
            } finally {
                busy = false;
            }
        };

        load();
        const timer = setInterval(load, REFRESH_MS);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    });

    $effect(() => setBodyScrollLock(isOpen));
</script>

{#if isOpen}
    <div
        class="modal-backdrop"
        transition:fade={{ duration: 250, easing: cubicOut }}
        role="presentation"
    >
        <div
            class="m3-modal process-info-modal"
            {@attach fromAction(smoothHeight)}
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
                    <IMaterialSymbolsMemory class="mi-icon" />
                    <h3 class="modal-title">{t("processInfo")}</h3>
                </div>
                <button
                    type="button"
                    class="modal-close-btn"
                    onclick={() => onClose()}
                    aria-label={t("close")}
                >
                    <IMaterialSymbolsClose class="mi-icon" />
                </button>
            </div>

            <div class="proc-scroll">
                {#if info?.gone}
                    <div class="empty-state">
                        <IMaterialSymbolsInbox class="mi-icon" />
                        <p>{t("procGone")}</p>
                    </div>
                {:else if !info}
                    <div class="empty-state">
                        <p>{t("procLoading")}</p>
                    </div>
                {:else}
                    <div
                        in:fade={{ duration: 300, delay: 60, easing: cubicOut }}
                    >
                        {#each sections as sec (sec.title)}
                            <div class="proc-section">
                                <div class="proc-section-title">
                                    {sec.title}
                                </div>
                                <div class="proc-card">
                                    {#each sec.rows as [key, value] (key)}
                                        <div class="proc-row">
                                            <span class="proc-key">{key}</span>
                                            <span class="proc-val"
                                                >{value}</span
                                            >
                                        </div>
                                    {/each}
                                </div>
                            </div>
                        {/each}
                    </div>
                {/if}
            </div>
        </div>
    </div>
{/if}
