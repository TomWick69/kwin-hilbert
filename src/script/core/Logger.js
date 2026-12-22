// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert Core: Logger
 * ============================================================================
 * Writes to KWin's log in the systemd journal. Scripts cannot write files, so the
 * hilbert-osd service copies these lines to ~/.config/hilbert/hilbert.log.
 */

export const Logger = {
    _log: function(level, category, message) {
        print(`[Hilbert] [${level}] [${category}] ${message}`);
    },
    info: function(category, message) { Logger._log("INFO", category, message); },
    warn: function(category, message) { Logger._log("WARN", category, message); }
};
