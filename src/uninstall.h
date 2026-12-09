#pragma once

/* Clean uninstall: when Delete in Games or Reclaim removes the last copy of a game a loader registered, its
 * tile, app folder and appmeta go too, through the console's own uninstall call. Saves stay. The loader's
 * cache stays: no loader's API says where it is, and the loader keeps it mounted. */

/* Reads the title ID (16 bytes) the loader lists for the game at `path`, before it is deleted. -1 when no
 * loader answers or it doesn't list the game. */
int uninstall_prepare(const char *path, char *title_id);
/* After the delete: when no copy of the title is left, makes the uninstall call, waits for the app folder and
 * appmeta to go and logs what was removed and anything left. Otherwise logs why not. */
void uninstall_finish(const char *title_id);
