// SPDX-FileCopyrightText: 2026 Infiniti151
// SPDX-License-Identifier: GPL-3.0-or-later

// Base Directories
export const ACC_DATA_DIR = "/data/adb/vr25/acc-data";
export const ACC_MODULE_DIR = "/data/adb/modules/acc";
export const ACC_RUNTIME_DIR = "/dev/.vr25/acc";
export const TMP_DIR = "/data/local/tmp";

// Config & Module Files
export const CONFIG_PATH = `${ACC_DATA_DIR}/config.txt`;
export const DEFAULT_CONFIG_PATH = `${ACC_MODULE_DIR}/default-config.txt`;
export const PROP_PATH = `${ACC_MODULE_DIR}/module.prop`;

// Backup & Restore
export const BROWSER_ROOT = "/storage/emulated/0";
export const CONFIG_BACKUP_PATH = `${ACC_DATA_DIR}/config.pre-import.txt`;
export const CONFIG_IMPORT_TMP = `${ACC_DATA_DIR}/config.import.tmp`;

// Logs
export const LOGS_PERSISTENT_GLOB = `${ACC_DATA_DIR}/logs/*.log`;
export const LOGS_VOLATILE_GLOB = `${ACC_RUNTIME_DIR}/*.log`;
export const EXPORT_FLAG = `${TMP_DIR}/acc_export_done`;
export const EXPORT_DIR = `${BROWSER_ROOT}/Download`;

// Charging Switch - Test All
export const TEST_LOG = `${TMP_DIR}/acc_test_all.log`;
export const TEST_HB = `${TMP_DIR}/acc_test_all.hb`; // heartbeat touched by the page
export const TEST_KILLED = `${TMP_DIR}/acc_test_all.killed`; // set when the watchdog stopped a test
