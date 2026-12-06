#pragma once

#include <microhttpd.h>

#include "drives.h"

/* POST /api/update: has the payload manager update Haul from the source it was installed from, and start
 * the new version a second after the reply. The new Haul stops this one when it starts. Answers
 * {"version"} once the newer copy is stored, else 409 with why. */
enum MHD_Result api_update(struct MHD_Connection *conn, const drives_t *drives);
