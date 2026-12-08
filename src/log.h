#pragma once

#include <microhttpd.h>

#include "drives.h"

/* Appends a timestamped line to /data/haul/log. At 256 KB the log becomes log.1 and a new one starts. */
void log_line(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
/* GET /api/diagnostics: plain text to paste into a bug report. Version, firmware, loader, drives and
 * the log's last lines. */
enum MHD_Result api_diagnostics(struct MHD_Connection *conn, const drives_t *drives);
/* GET /api/log: all of Haul's log, log.1 then log, oldest first. */
enum MHD_Result api_log(struct MHD_Connection *conn, const drives_t *drives);
