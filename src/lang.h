#pragma once

#include <microhttpd.h>

#include "drives.h"

/* GET /api/files/languages?path=: the languages a game folder declares, each with the bytes of the files that
 * name it alone. */
enum MHD_Result api_files_languages(struct MHD_Connection *conn, const drives_t *drives);
