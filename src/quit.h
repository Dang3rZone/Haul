#pragma once

#include <microhttpd.h>

#include "drives.h"

/* POST /api/quit: stops Haul a second after the reply, so it doesn't sit in memory while you play (#49).
 * 409 with why while a task is queued or running. */
enum MHD_Result api_quit(struct MHD_Connection *conn, const drives_t *drives);
