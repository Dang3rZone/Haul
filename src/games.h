#pragma once

#include <microhttpd.h>

#include "drives.h"
#include "json.h"
#include "running.h"

int games_is_movable(const char *path);
/* Copies the 9 character title ID found in `name` into `out` (16 bytes), or "" when there is none. */
void games_title_id(const char *name, char *out);
/* Appends the games on every drive to `body` as a JSON object, marking the running copy when `running` is given. */
void games_list(const drives_t *drives, const running_t *running, strbuf_t *body);
enum MHD_Result api_games(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_size(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_icon(struct MHD_Connection *conn, const drives_t *drives);
