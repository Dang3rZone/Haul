#pragma once

#include <microhttpd.h>
#include <sys/stat.h>

/* Sends a regular file, or a folder as a tar, with Range support. `st` is the lstat of `path`. */
enum MHD_Result download_send(struct MHD_Connection *conn, const char *path, const struct stat *st);
