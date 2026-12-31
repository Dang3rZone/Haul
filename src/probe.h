#pragma once

#include <microhttpd.h>

#include "drives.h"

/* GET /api/probe/tone?seconds=N: plays beeps through the console's own sound output. 0 stops them. */
enum MHD_Result api_probe_tone(struct MHD_Connection *conn, const drives_t *drives);
