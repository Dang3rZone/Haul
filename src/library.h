#pragma once
#include "drives.h"
#include "http.h"
/* Whether `path` is the library's settings file (or its temp copy), which holds the share's password. Files and
 * the tree walker never touch it. */
int library_is_settings(const char *path);
enum MHD_Result api_library(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_library_test(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_library_save(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_library_remove(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_library_games(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_library_size(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_library_icon(struct MHD_Connection *conn, const drives_t *drives);
