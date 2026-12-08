#pragma once

#include <microhttpd.h>

#include "drives.h"

enum MHD_Result api_probe_loader(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_probe_uninstall(struct MHD_Connection *conn, const drives_t *drives);
