/* Files actions: new folder, rename, delete, copy and move. They change things only where Files may
 * (see files_writable), and deletes, copies and moves go through the task queue. */
#include "files.h"

#include <errno.h>
#include <limits.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

#include "http.h"
#include "log.h"
#include "repack.h"
#include "running.h"
#include "tasks.h"

#define ARG(name) MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, name)

enum MHD_Result
api_files_mkdir(struct MHD_Connection *conn, const drives_t *drives) {
  const char *parent = ARG("path"), *name = ARG("name");
  char path[PATH_MAX];
  strbuf_t body = {0};

  if(!parent || !files_valid_path(parent) || !tasks_valid_name(name)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path or name");
  if(!files_writable(drives, parent, 1, NULL)) return http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive");
  if(snprintf(path, sizeof(path), "%s/%s", parent, name) >= (int)sizeof(path)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "path too long");
  if(mkdir(path, 0777)) {
    return errno == EEXIST ? http_send_error(conn, MHD_HTTP_CONFLICT, "exists") : http_send_error(conn, MHD_HTTP_NOT_FOUND, strerror(errno));
  }
  log_line("new folder %s: done", path);
  strbuf_append(&body, "{\"path\":");
  strbuf_append_json_string(&body, path);
  strbuf_append(&body, "}");
  return http_send_json(conn, MHD_HTTP_CREATED, &body);
}

enum MHD_Result
api_files_rename(struct MHD_Connection *conn, const drives_t *drives) {
  const char *path = ARG("path"), *name = ARG("name");
  char dest[PATH_MAX];
  struct stat st;
  strbuf_t body = {0};

  if(!path || !files_valid_path(path) || !tasks_valid_name(name)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path or name");
  if(!files_writable(drives, path, 0, NULL)) return http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive");
  if(lstat(path, &st)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  if(tasks_busy(path, 0)) return http_send_error(conn, MHD_HTTP_CONFLICT, "in use by another task");
  if(running_blocks(path)) return http_send_error(conn, MHD_HTTP_CONFLICT, "close the game first");
  if(repack_shelved(path)) return http_send_error(conn, MHD_HTTP_CONFLICT, "confirm or put back the removed languages first");
  if(snprintf(dest, sizeof(dest), "%.*s/%s", (int)(strrchr(path, '/') - path), path, name) >= (int)sizeof(dest)) {
    return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "path too long");
  }
  if(!lstat(dest, &st)) return http_send_error(conn, MHD_HTTP_CONFLICT, "exists");
  if(rename(path, dest)) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, strerror(errno));
  log_line("rename %s -> %s: done", path, dest);
  strbuf_append(&body, "{\"path\":");
  strbuf_append_json_string(&body, dest);
  strbuf_append(&body, "}");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

enum MHD_Result
api_files_delete(struct MHD_Connection *conn, const drives_t *drives) {
  const char *path = ARG("path"), *uninstall = ARG("uninstall");
  struct stat st;

  if(!path || !files_valid_path(path)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  if(!files_writable(drives, path, 0, NULL)) return http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive");
  if(lstat(path, &st)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  return tasks_queue_delete(conn, path, uninstall && !strcmp(uninstall, "1"));
}

/* Copies can read from anywhere on the game drives, including installed games (to back them up). A move
 * takes its source away, so it needs the same rights as a delete. Both write only where Files may change things. */
static enum MHD_Result
queue_paste(struct MHD_Connection *conn, const drives_t *drives, int kind) {
  const char *src = ARG("path"), *dest = ARG("dest");
  char from[16] = "internal", to[16];
  struct stat st;

  if(!src || !dest || !files_valid_path(src) || !files_valid_path(dest)) {
    return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  }
  if(!(kind == TASK_MOVE ? files_writable(drives, src, 0, from) : files_on_game_drive(drives, src)) || !files_writable(drives, dest, 1, to)) {
    return http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive");
  }
  if(lstat(src, &st) || !(S_ISREG(st.st_mode) || S_ISDIR(st.st_mode))) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  if(lstat(dest, &st) || !S_ISDIR(st.st_mode)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "destination not found");
  for(size_t i = 0; kind == TASK_COPY && i < drives->count; i++) {
    const drive_t *d = &drives->drive[i];
    size_t len = strlen(d->path);
    if(strcmp(d->id, "internal") && !strncmp(src, d->path, len) && src[len] == '/') snprintf(from, sizeof(from), "%s", d->id);
  }
  return tasks_queue(conn, kind, src, dest, ARG("name"), from, to);
}

enum MHD_Result
api_files_copy(struct MHD_Connection *conn, const drives_t *drives) {
  return queue_paste(conn, drives, TASK_COPY);
}

enum MHD_Result
api_files_move(struct MHD_Connection *conn, const drives_t *drives) {
  return queue_paste(conn, drives, TASK_MOVE);
}
