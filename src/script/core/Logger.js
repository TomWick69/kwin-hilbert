// SPDX-FileCopyrightText: 2026 Hilbert Contributors
// SPDX-FileCopyrightText: 2026 Direktor Contributors (upstream base)
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ============================================================================
 * Hilbert Core: Real-Time In-Memory Ring Buffer & File Logger
 * ============================================================================
 * Captures executions, window placements, closures, rule evaluations, signals,
 * errors, and warnings into a high-performance in-memory ring buffer (up to 1000 entries).
 * Also dumps logs to ~/.config/hilbert/log.txt when requested or during hot-reload.
 */

export function HilbertLogger(maxSize = 1000) {
    this.maxSize = maxSize;
    this.buffer = new Array(maxSize);
    this._head = 0;
    this._count = 0;
}


HilbertLogger.prototype._formatTimestamp = function() {
        const d = new Date();
        const pad = (n) => (n < 10 ? "0" + n : n);
        const ms = d.getMilliseconds();
        const msStr = ms < 10 ? "00" + ms : (ms < 100 ? "0" + ms : "" + ms);
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${msStr}`;
    }

HilbertLogger.prototype.log = function(level, category, message, details = null) {
        const timestamp = this._formatTimestamp();
        let formatted = `[${timestamp}] [${level}] [${category}] ${message}`;
        if (details) {
            try {
                formatted += typeof details === "string" ? ` | ${details}` : ` | ${JSON.stringify(details)}`;
            } catch (e) {}
        }

        // Print to KWin's system journal
        print(formatted);

        // O(1) circular ring buffer write (no O(N) Array.shift())
        const writeIdx = (this._head + this._count) % this.maxSize;
        this.buffer[writeIdx] = formatted;
        if (this._count < this.maxSize) {
            this._count++;
        } else {
            this._head = (this._head + 1) % this.maxSize;
        }
    }

HilbertLogger.prototype.info = function(category, message, details = null) {
        this.log("INFO", category, message, details);
    }

HilbertLogger.prototype.warn = function(category, message, details = null) {
        this.log("WARN", category, message, details);
    }

HilbertLogger.prototype.error = function(category, message, details = null) {
        this.log("ERROR", category, message, details);
    }

HilbertLogger.prototype.debug = function(category, message, details = null) {
        this.log("DEBUG", category, message, details);
    }

    /**
     * Retrieves recent logs formatted as a single multiline string.
     * @param {number} [limit=250]
     * @returns {string}
     */
HilbertLogger.prototype.getLogsText = function(limit = 250) {
        if (this._count === 0) {
            return "[Hilbert Logger] No log entries recorded yet in current session.";
        }
        const take = Math.min(limit, this._count);
        const start = (this._head + (this._count - take)) % this.maxSize;
        const out = new Array(take);
        for (let i = 0; i < take; i++) {
            out[i] = this.buffer[(start + i) % this.maxSize];
        }
        return out.join("\n");
    }

HilbertLogger.prototype.dumpToFile = function() {
        // In Plasma 6 DeclarativeScript, ring buffer logs are retrieved via D-Bus or KConfig summary
        return false;
    }

export const Logger = new HilbertLogger(1000);
