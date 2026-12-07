#pragma once

#include <stddef.h>

/* Unpacks a tar as it streams in, for a restore. The tar must hold exactly one folder: its contents go
 * into `root`, which must exist, so the folder's own name doesn't matter. Reads ustar and the pax `path`
 * and `size` records Haul's downloads write. Takes regular files and folders only, and refuses absolute
 * paths, `.` and `..`. One file is open at a time, and each is flushed once complete. */
typedef struct untar untar_t;

/* `max_file` is the biggest file the drive can hold, 0 for no limit. `flush` waits until a file is on the
 * disk. NULL when out of memory. */
untar_t *untar_open(const char *root, unsigned long long max_file, int (*flush)(int fd));
/* Takes the next `n` bytes. Returns 0, or -1 on failure: see untar_error. */
int untar_feed(untar_t *x, const char *data, size_t n);
/* Checks the tar ended where it should. Returns 0 or -1 like untar_feed. */
int untar_end(untar_t *x);
/* Why the last call failed, or NULL when errno says it. */
const char *untar_error(const untar_t *x);
/* Closes any open file and frees `x`. What was written stays. */
void untar_free(untar_t *x);
