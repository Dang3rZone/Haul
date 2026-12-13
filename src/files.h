#pragma once

#include <microhttpd.h>

#include "drives.h"

/* The console's root, or a path below it without empty, "." or ".." parts. */
int files_valid_path(const char *path);
/* Where Files may change things (see files.c). Copies the drive id (16 bytes) when given. */
int files_writable(const drives_t *drives, const char *path, int allow_root, char *drive_id);
/* On a game drive: /data or a drive's mount, where whole trees may be walked. */
int files_on_game_drive(const drives_t *drives, const char *path);

enum MHD_Result api_files(struct MHD_Connection *conn, const drives_t *drives);
/* Names matching ?q= on every game drive. */
enum MHD_Result api_files_search(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_files_info(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_files_read(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_files_download(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_files_mkdir(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_files_rename(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_files_delete(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_files_copy(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_files_move(struct MHD_Connection *conn, const drives_t *drives);
