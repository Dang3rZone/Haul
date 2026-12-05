#pragma once

#include <microhttpd.h>

#include "drives.h"

/* GET /api/loader?path=: {registered} is true when the game loader on the console lists a game at
 * `path` or inside it. */
/* True when a game loader answers on the console. */
int loader_answers(void);
enum MHD_Result api_loader(struct MHD_Connection *conn, const drives_t *drives);
