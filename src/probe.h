#pragma once

#include <microhttpd.h>

#include "drives.h"

/* Throwaway #250 probe: the console's package installer. Only Nine Sols (PPSA25414). */
enum MHD_Result api_probe_install(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_probe_status(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_probe_pkg(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_probe_libpkg(struct MHD_Connection *conn, const drives_t *drives);
