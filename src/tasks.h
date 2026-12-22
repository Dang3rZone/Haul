#pragma once

#include <microhttpd.h>
#include <stdint.h>

#include "drives.h"

enum MHD_Result api_move(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_tasks(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_task_cancel(struct MHD_Connection *conn, const drives_t *drives);

enum { TASK_MOVE, TASK_COPY, TASK_DELETE, TASK_UPLOAD, TASK_LANGUAGES, TASK_RESTORE, TASK_INSTALL };

/* Queues a move or copy of `src` into the folder `root` (as `name`, or its own name), after checking
 * the name, clashes and space. Drive ids decide whether bytes are copied. Answers the request. */
enum MHD_Result tasks_queue(struct MHD_Connection *conn, int kind, const char *src, const char *root, const char *name,
                            const char *from_drive, const char *to_drive);
/* Queues deleting `path` (a file or a whole folder) unless another task is using it, with `uninstall` a clean
 * uninstall too (see uninstall.h). Answers the request. */
enum MHD_Result tasks_queue_delete(struct MHD_Connection *conn, const char *path, int uninstall);
/* Queues installing the package `path` (`size` bytes) unless a task changes it, see install.h. Answers the request. */
enum MHD_Result tasks_queue_install(struct MHD_Connection *conn, const char *path, unsigned long long size);
/* Queues removing the languages `drop` from the game folder `game` (TASK_LANGUAGES, with `need` bytes free on
 * the drive `drive`) or putting back its shelf (TASK_RESTORE), see repack.h. Answers the request. */
enum MHD_Result tasks_queue_languages(struct MHD_Connection *conn, int kind, const char *game, const char *shelf, uint64_t drop,
                                      unsigned long long need, const char *drive);
/* GET /api/files/upload: whether an upload may start, checked before any data is sent. */
enum MHD_Result api_upload_check(struct MHD_Connection *conn, const drives_t *drives);
/* POST /api/files/upload: streams the body into a hidden temp and renames it into place once complete.
 * Called for every part of the request, with the state it keeps between them. */
enum MHD_Result tasks_upload(struct MHD_Connection *conn, const char *data, size_t *size, void **state);
/* Ends an upload whose connection closed before its last part, and deletes the half file. */
void tasks_upload_lost(void **state);
/* A name a file or folder may get: no "/", not "." or "..", not Haul's hidden ".haul-" prefix. */
int tasks_valid_name(const char *name);
/* True while a queued or running task reads or writes `path`, something inside it or a folder that holds it.
 * With `changes`, only what a task will change or delete: a copy only reads its source. */
int tasks_busy(const char *path, int changes);
/* Removes the hidden .haul-<task id> copies an interrupted move or copy left behind (Haul relaunched
 * mid-move, a crash, rest mode, a pulled drive): any in the scan roots, and the one listed in
 * /data/haul/temp. Puts back a languages removal stopped mid-swap first (repack.h), and finishes or undoes an
 * upload's Replace stopped mid-swap. Call at start, before any task can run. Returns how many. */
size_t tasks_clean_leftovers(void);
