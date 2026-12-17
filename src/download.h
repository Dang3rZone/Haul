#pragma once

#include <microhttpd.h>
#include <sys/stat.h>

/* Sends a regular file, or a folder as a tar, with Range support. `st` is the lstat of `path`. */
enum MHD_Result download_send(struct MHD_Connection *conn, const char *path, const struct stat *st);
/* A Range header for `total` bytes: 1 and the first and last byte, 0 to send it all (no Range, or one this doesn't
 * take: only "bytes=a-b", "bytes=a-" and "bytes=-n"), -1 when it can't be satisfied. */
int download_range(const char *range, unsigned long long total, unsigned long long *from, unsigned long long *to);
