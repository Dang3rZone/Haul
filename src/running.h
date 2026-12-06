#pragma once

#include <limits.h>
#include <microhttpd.h>

#include "drives.h"

/* The game the console is running, and which copy of it runs. */
typedef struct {
  char title_id[16];   /* "" when no game runs */
  char path[PATH_MAX]; /* the running copy, "" when it can't be pinned down */
  int installed;       /* the console's own install runs */
} running_t;

/* Reads what runs now. Asks nothing more when no game runs. */
void running_read(running_t *r);
/* True when moving, renaming or deleting `path` would touch the running game: `path` is the running copy,
 * inside it or holds it. Installed copies aren't checked, since Haul never changes them. */
int running_blocks(const char *path);
/* GET /api/running: {titleId, path, installed}. titleId is null when no game runs, path null when the copy
 * can't be pinned down (then every copy with the title ID counts), installed true when the console's install
 * runs. The page asks every few seconds and marks the copy itself. */
enum MHD_Result api_running(struct MHD_Connection *conn, const drives_t *drives);
