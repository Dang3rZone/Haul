#pragma once

#include <microhttpd.h>

#include "drives.h"

/* Throwaway console probes for #106 and self-update. Every line also goes to Haul's log. */

/* GET /api/probe: kernel flags, the running app from both system calls and its mounts, the payload
 * manager's info and Haul's status there. */
enum MHD_Result api_probe(struct MHD_Connection *conn, const drives_t *drives);
/* POST /api/probe/update: two bad certificates that must fail, then the latest release's haul.elf, which
 * is spawned a second after the reply. */
enum MHD_Result api_probe_update(struct MHD_Connection *conn, const drives_t *drives);
/* POST /api/probe/manager: update through the payload manager's API, and launch a second after the reply. */
enum MHD_Result api_probe_manager(struct MHD_Connection *conn, const drives_t *drives);
