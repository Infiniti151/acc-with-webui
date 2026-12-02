#!/system/bin/sh
#
# SPDX-FileCopyrightText: 2026 Infiniti151
# SPDX-License-Identifier: GPL-3.0-or-later

MODDIR="${0%/*}"
TEST_FILES="/data/local/tmp/acc_test_all.log /data/local/tmp/acc_test_all.hb"

# Detect language and load shell translations
. "$MODDIR/utils.sh"
load_translations "$MODDIR"

echo "========================================"
echo "       ACC Daemon Action Controller     "
echo "========================================"

# Is a charging-switch test (acc -t) running? It needs the daemon stopped.
test_running() {
    pgrep -f '[a]cc/acc .* (-t|--test)( |$)' >/dev/null 2>&1
}

# Move accd to root cgroup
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

# Initialize ACC environment if needed
test -f /dev/acca || /data/adb/vr25/acc/service.sh

# Toggle daemon
if pgrep -xo accd.sh >/dev/null 2>&1; then
    echo "$TXT_RUNNING"
    echo "$TXT_STOPPING"
    /dev/acca -D stop
    STATUS="❌"
    echo "$TXT_STOPPED"
else
    echo "$TXT_STOPPED_STATE"

    if test_running; then
        echo "$TXT_TEST_RUNNING"
        echo "$TXT_WAIT_TEST"
        echo "========================================"
        exit 0
    fi
    rm -f "$TEST_FILES"   # stale leftovers from an interrupted test

    echo "$TXT_STARTING"
    setsid nohup /dev/acca -D start >/dev/null 2>&1 < /dev/null &

    # Brief delay to let the daemon process initialize, then migrate immediately
    sleep 0.3
    move_accd

    STATUS="✅"
    echo "$TXT_STARTED"
fi

update_module_description "$STATUS"

echo "========================================"
