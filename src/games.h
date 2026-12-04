#pragma once

#include <microhttpd.h>

#include "drives.h"

#define GAMES_NAME_MAX 256

int games_is_movable(const char *path);
/* Copies the 9 character title ID found in `name` into `out` (16 bytes), or "" when there is none. */
void games_title_id(const char *name, char *out);
enum MHD_Result api_games(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_size(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_icon(struct MHD_Connection *conn, const drives_t *drives);
