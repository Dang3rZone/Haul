#pragma once

#include <microhttpd.h>

#include "drives.h"
#include "json.h"

/* GET /api/loader?path=: {registered} is true when the game loader on the console lists a game at
 * `path` or inside it. */
/* True when a game loader answers on the console. */
int loader_answers(void);
/* Copies the path of the game the loader lists as mounted with `title_id` into `path`. -1 when none. */
int loader_mounted(const char *title_id, char *path, size_t size);
/* The loader's game list, asked once for many loader_title_id lookups. NULL when no loader answers.
 * Free `reply` when done. */
const char *loader_games(strbuf_t *reply);
/* Copies the title ID the loader lists for the game at `path` into `title_id` (16 bytes). -1 when none. */
int loader_title_id(const char *list, const char *path, char *title_id);
/* True when the loader lists the game at `path` as mounted: the copy its tile uses. */
int loader_mounted_at(const char *list, const char *path);
/* Copies the loader's cache for the game at `path` into `cache` (PATH_MAX bytes): a path its entry gives under
 * /data, other than the game's own and ending in /<title_id>. Haul never assumes where a loader keeps it.
 * -1 when there's none. */
int loader_cache(const char *list, const char *path, const char *title_id, char *cache);
/* True when the loader lists a game with `title_id` whose own path still exists. */
int loader_copy_left(const char *list, const char *title_id);
enum MHD_Result api_loader(struct MHD_Connection *conn, const drives_t *drives);
