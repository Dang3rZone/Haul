#pragma once

#include <microhttpd.h>

#include "drives.h"

/* POST /api/play?id=[&replace=1]: starts a game by its title ID for the console's signed-in user, as its home
 * screen tile would. 409 {error, titleId} while another game runs, unless replace=1. See Play in DESIGN.md. */
/* The signed-in user's ID, 0 when nobody is. On Linux, HAUL_USER (decimal), else 1. */
unsigned play_user(void);
enum MHD_Result api_play(struct MHD_Connection *conn, const drives_t *drives);
