#pragma once

#include <microhttpd.h>

#include "drives.h"

enum MHD_Result api_probe_msgbuf(struct MHD_Connection *conn, const drives_t *drives);
