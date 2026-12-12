#pragma once

#include <microhttpd.h>

#include "drives.h"

/* POST /api/probe/launch?id=[&fn=system][&user=]: launches a title, see probe.c. */
enum MHD_Result api_probe_launch(struct MHD_Connection *conn, const drives_t *drives);
