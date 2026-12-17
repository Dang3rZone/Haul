#pragma once
#include "drives.h"
#include "http.h"
#include "tree.h"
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

/* Moves to and from the library (#67). A game there is `smb://<host>/<share>/<name>`, the library itself
 * `smb://<host>/<share>`. */
int library_is_path(const char *path);
/* 0 when `path` is a game in the saved share's top folder, or with `root` the share itself. */
int library_check_path(const char *path, int root);
/* A library game's size, need counted in `cluster` byte clusters. NULL, or why it couldn't be measured: no library,
 * bad path, the share's failure (login, access, share, unreachable, failed) or "could not read the source". */
const char *library_measure(const char *path, unsigned long long cluster, tree_size_t *size);
/* The share's free space, cluster size and top folder names. NULL, or the failure as above. */
const char *library_space(unsigned long long *avail, unsigned long long *cluster, tree_list_t *names);
/* Gets each copied chunk's bytes. Nonzero stops the copy (a cancel). */
typedef int (*library_step_t)(void *ctx, unsigned long long bytes);
/* Copies the console item `src` to the library game `dest` through a hidden temp on the share, renamed into place
 * once complete. 0, or a negative errno (-EHOSTUNREACH when the share couldn't be reached). */
int library_copy_in(const char *src, const char *dest, unsigned id, library_step_t step, void *ctx);
/* Copies the library game `src` into the console path `temp`, every file flushed. 0, or a negative errno. */
int library_copy_out(const char *src, const char *temp, library_step_t step, void *ctx);
/* Removes a library game. 0 when it's gone. */
int library_remove(const char *path);
/* Probe (#250): streams a file in the share's top folder. Returns a pipe to read it from and sets its size and
 * `ctl`, where the caller writes the first and last byte to send (two u64) and then closes it. -1 when it can't
 * be opened. */
int library_stream(const char *name, unsigned long long *size, int *ctl);
