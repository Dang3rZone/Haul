#pragma once

#include <microhttpd.h>

#include "drives.h"
#include "library.h"

/* POST /api/install?path=: queues installing a game package from a game drive or the library (#250). */
enum MHD_Result api_install(struct MHD_Connection *conn, const drives_t *drives);
/* GET /api/install/pkg: the running install's package, with Range, for the console's installer. */
enum MHD_Result api_install_pkg(struct MHD_Connection *conn, const drives_t *drives);
/* Runs an install task: hands the console a link to the package, reports the bytes served through `step` and
 * waits for the install. NULL once it's done, else why not. A nonzero `step` cancels it. Worker thread only. */
const char *install_run(const char *path, library_step_t step, void *ctx);
