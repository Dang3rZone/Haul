#pragma once

#include <microhttpd.h>

#include "drives.h"
#include "json.h"

int games_is_movable(const char *path);
/* "payload", "package" or "image" for a game file's name, else NULL. */
const char *games_file_kind(const char *name);
/* A game folder's packing: "zstd" (ampr_zstd.index at its top), else "lz4" (ampr_assets.index), else "plain". */
const char *games_folder_packing(const char *dir);
/* Copies the 9 character title ID found in `name` into `out` (16 bytes), or "" when there is none. */
void games_title_id(const char *name, char *out);
/* Appends the games on every drive to `body` as a JSON object. */
void games_list(const drives_t *drives, strbuf_t *body);
enum MHD_Result api_games(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_size(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_icon(struct MHD_Connection *conn, const drives_t *drives);
