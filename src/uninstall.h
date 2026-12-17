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
/* POST /api/uninstall?id=: Reclaim's Uninstall of an installed game (#68), with the console's own call, saves kept.
 * Then the title's empty app folders on every drive go. {} once app.pkg is gone (waits up to 30 s). 403 for
 * anything not a game (not a title ID, system titles, Haul's tile, apps), 404 when it isn't installed, 409 while
 * it runs or a task uses it, 500 when the install is still there. */
enum MHD_Result api_uninstall(struct MHD_Connection *conn, const drives_t *drives);
