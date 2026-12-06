#pragma once

#include <microhttpd.h>

#include "drives.h"

/* GET /api/loader?path=: {registered} is true when the game loader on the console lists a game at
 * `path` or inside it. */
/* True when a game loader answers on the console. */
int loader_answers(void);
/* Copies the path of the game the loader lists as mounted with `title_id` into `path`. -1 when none. */
int loader_mounted(const char *title_id, char *path, size_t size);
enum MHD_Result api_loader(struct MHD_Connection *conn, const drives_t *drives);
