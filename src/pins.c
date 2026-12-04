/* Pinned destination folders for Files. They live on the console in /data/haul/pins, one path per line,
 * so the PS5 browser and a phone share the same list. */
#include "pins.h"

#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "files.h"
#include "http.h"

#define PINS_MAX 32
#define PINS_FILE "/data/haul/pins"

typedef struct {
  char path[PINS_MAX][PATH_MAX];
  size_t count;
} pins_t;

/* Request threads run at the same time, so a change reads, edits and writes the list under this lock. */
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;

static void
load(pins_t *pins) {
  char file[PATH_MAX], line[PATH_MAX];
  FILE *f;

  pins->count = 0;
  snprintf(file, sizeof(file), "%s" PINS_FILE, drives_root_prefix());
  if(!(f = fopen(file, "r"))) return;
  while(pins->count < PINS_MAX && fgets(line, sizeof(line), f)) {
    line[strcspn(line, "\n")] = 0;
    if(line[0] == '/') memcpy(pins->path[pins->count++], line, strlen(line) + 1);
  }
  fclose(f);
}

/* Writes a temp file, flushes it and renames it over the list, so a crash never leaves half a list. */
static int
save(const pins_t *pins) {
  char file[PATH_MAX], temp[PATH_MAX];
  strbuf_t body = {0};
  int fd, err;

  snprintf(file, sizeof(file), "%s/data/haul", drives_root_prefix());
  mkdir(file, 0777);
  snprintf(file, sizeof(file), "%s" PINS_FILE, drives_root_prefix());
  if(snprintf(temp, sizeof(temp), "%s.tmp", file) >= (int)sizeof(temp)) return -1;
  for(size_t i = 0; i < pins->count; i++) strbuf_appendf(&body, "%s\n", pins->path[i]);
  if(body.failed || (fd = open(temp, O_WRONLY | O_CREAT | O_TRUNC, 0666)) < 0) {
    strbuf_free(&body);
    return -1;
  }
  err = write(fd, body.data ? body.data : "", body.len) != (ssize_t)body.len || fsync(fd);
  close(fd);
  strbuf_free(&body);
  if(err || rename(temp, file)) {
    unlink(temp);
    return -1;
  }
  return 0;
}

/* The list as JSON. A pin whose folder is gone stays listed as missing, so it can be unpinned. */
static enum MHD_Result
send_pins(struct MHD_Connection *conn, const pins_t *pins) {
  strbuf_t body = {0};

  strbuf_append(&body, "{\"pins\":[");
  for(size_t i = 0; i < pins->count; i++) {
    struct stat st;
    strbuf_append(&body, i ? ",{\"path\":" : "{\"path\":");
    strbuf_append_json_string(&body, pins->path[i]);
    strbuf_appendf(&body, ",\"missing\":%s}", lstat(pins->path[i], &st) || !S_ISDIR(st.st_mode) ? "true" : "false");
  }
  strbuf_append(&body, "]}");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

enum MHD_Result
api_pins(struct MHD_Connection *conn, const drives_t *drives) {
  pins_t *pins = malloc(sizeof(pins_t));
  enum MHD_Result ret;

  if(!pins) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  pthread_mutex_lock(&lock);
  load(pins);
  pthread_mutex_unlock(&lock);
  ret = send_pins(conn, pins);
  free(pins);
  return ret;
}

/* Adds or removes `path` and answers with the new list. Only folders where Files may paste can be added.
 * Anything listed can be removed, a missing folder included. */
static enum MHD_Result
change(struct MHD_Connection *conn, const drives_t *drives, int add) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  enum MHD_Result ret;
  pins_t *pins;
  struct stat st;
  size_t i;

  if(!path || !files_valid_path(path)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  if(add && (lstat(path, &st) || !S_ISDIR(st.st_mode))) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  if(add && !files_writable(drives, path, 1, NULL)) return http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive");
  if(!(pins = malloc(sizeof(pins_t)))) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  pthread_mutex_lock(&lock);
  load(pins);
  for(i = 0; i < pins->count && strcmp(pins->path[i], path); i++);
  if(add && i < pins->count) ret = http_send_error(conn, MHD_HTTP_CONFLICT, "already pinned");
  else if(add && pins->count == PINS_MAX) ret = http_send_error(conn, MHD_HTTP_CONFLICT, "too many pins");
  else if(!add && i == pins->count) ret = http_send_error(conn, MHD_HTTP_NOT_FOUND, "not pinned");
  else {
    if(add) snprintf(pins->path[pins->count++], PATH_MAX, "%s", path);
    else memmove(pins->path[i], pins->path[i + 1], (--pins->count - i) * PATH_MAX);
    ret = save(pins) ? http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "could not save the pins") : send_pins(conn, pins);
  }
  pthread_mutex_unlock(&lock);
  free(pins);
  return ret;
}

enum MHD_Result
api_pins_add(struct MHD_Connection *conn, const drives_t *drives) {
  return change(conn, drives, 1);
}

enum MHD_Result
api_pins_remove(struct MHD_Connection *conn, const drives_t *drives) {
  return change(conn, drives, 0);
}
