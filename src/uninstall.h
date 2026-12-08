#pragma once

#include <limits.h>

/* Clean uninstall: when Delete in Games or Reclaim removes the last copy of a game a loader registered, its
 * tile, app folder and appmeta go too, through the console's own uninstall call, and so does the loader's
 * cache. Saves stay. */
typedef struct {
  char title_id[16];
  char cache[PATH_MAX]; /* "" when the loader gave none */
} uninstall_t;

/* Reads what the uninstall needs from the loader, before the game at `path` is deleted. -1 when no loader
 * answers or it doesn't list the game. */
int uninstall_prepare(const char *path, uninstall_t *u);
/* After the delete: when no copy of the title is left, makes the uninstall call, waits for the app folder and
 * appmeta to go, removes the cache and logs what was removed and anything left. Otherwise logs why not. */
void uninstall_finish(const uninstall_t *u);
