#pragma once

#include <limits.h>

/* The game the console is running, and which copy of it runs. */
typedef struct {
  char title_id[16];   /* "" when no game runs */
  char path[PATH_MAX]; /* the running copy, "" when it can't be pinned down */
  int installed;       /* the console's own install runs */
} running_t;

/* Reads what runs now. Asks nothing more when no game runs. */
void running_read(running_t *r);
/* True when the listed game at `path` is the running copy. When the copy can't be pinned down, every copy
 * with the title ID counts. */
int running_is(const running_t *r, const char *path, const char *title_id, int installed);
/* True when moving, renaming or deleting `path` would touch the running game: `path` is the running copy,
 * inside it or holds it. Installed copies aren't checked, since Haul never changes them. */
int running_blocks(const char *path);
