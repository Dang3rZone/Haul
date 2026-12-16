#pragma once

#include <microhttpd.h>

#include "drives.h"

/* Clean uninstall: when Delete in Games or Reclaim removes the last copy of a game a loader registered, its
 * tile, app folder and appmeta go too, through the console's own uninstall call. Saves stay. The loader's
 * cache stays: no loader's API says where it is, and the loader keeps it mounted. */

/* Reads the title ID (16 bytes) the loader lists for the game at `path`, before it is deleted. -1 when no
 * loader answers or it doesn't list the game. */
int uninstall_prepare(const char *path, char *title_id);
/* After the delete: when no copy of the title is left, makes the uninstall call, waits for the app folder and
 * appmeta to go and logs what was removed and anything left. Otherwise logs why not. */
void uninstall_finish(const char *title_id);
/* GET /api/leftovers: {leftovers: [{titleId, name, drive, kind, size}]}, what's left of games that are gone. kind
 * is registration (the loader lists the title with its game gone and no copy is left) or folders (empty user/app
 * folders and appmeta, with no user/app folder of the title holding anything on any drive). */
enum MHD_Result api_leftovers(struct MHD_Connection *conn, const drives_t *drives);
/* POST /api/leftovers/clean?id=: checks the title again, then makes the uninstall call for a registration, or
 * removes the empty app folders and appmeta. {} once all of it went. */
enum MHD_Result api_leftovers_clean(struct MHD_Connection *conn, const drives_t *drives);
/* #68 probe, throwaway. GET /api/probe/install?id=: per drive whether user/app/<ID> and its app.pkg (size) and
 * appmeta/<ID> exist, with the drive's free space, and each user's PS5 and PS4 save folder of the title (size). */
enum MHD_Result api_probe_install(struct MHD_Connection *conn, const drives_t *drives);
/* POST /api/probe/uninstall-install?id=: the uninstall call on a real install, waiting up to 120 s for its app
 * folder to go. Refuses anything not shaped like a title ID, HAUL00001, NPXS, app tiles, the running title and
 * titles with no app.pkg. */
enum MHD_Result api_probe_uninstall_install(struct MHD_Connection *conn, const drives_t *drives);
