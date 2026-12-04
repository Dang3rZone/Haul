/* Read-only listing of any folder on the console, for the Files view. */
#include "files.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>

#include "download.h"
#include "drives.h"
#include "games.h"
#include "http.h"
#include "tasks.h"

typedef struct {
  char name[256];
  int folder;
  int link;
  int regular;
  unsigned long long size;
  long long mtime;
  char title[GAMES_NAME_MAX];
} entry_t;

static int on_game_drive(const char *path);

/* Accepts the root itself, or a path below it without empty, "." or ".." parts. */
static int
valid_path(const char *path, const char *prefix) {
  size_t len = strlen(prefix);

  if(strlen(path) >= PATH_MAX || strncmp(path, prefix, len) || path[len] != '/') return 0;
  if(!path[len + 1]) return 1;
  for(const char *p = path + len; *p; ) {
    const char *part = p + 1;
    size_t n = strcspn(part, "/");
    if(!n || (n == 1 && part[0] == '.') || (n == 2 && part[0] == '.' && part[1] == '.')) return 0;
    p = part + n;
  }
  return 1;
}

/* Where Files may change things: /data on internal storage, and the M.2, extended storage and USB drives,
 * except their user/ folder, which the console manages (installed games live there). Never system folders.
 * With `allow_root`, the area's own top folder counts too (to create or paste into it, never to delete or
 * rename it). Copies the drive id (16 bytes) when given. */
static int
writable_area(const char *path, int allow_root, char *drive_id) {
  const char *prefix = drives_root_prefix();
  drive_t *drives = malloc(sizeof(drive_t) * DRIVES_MAX);
  size_t count;
  int found = 0;

  if(!drives) return 0;
  count = drives_mounted(drives);
  for(size_t i = 0; i < count && !found; i++) {
    char base[PATH_MAX], user[PATH_MAX];
    size_t len, ulen;
    int internal = !strcmp(drives[i].id, "internal");

    snprintf(base, sizeof(base), "%s", internal ? prefix : drives[i].path);
    if(internal) strncat(base, "/data", sizeof(base) - strlen(base) - 1);
    len = strlen(base);
    if(strncmp(path, base, len) || (path[len] && path[len] != '/') || (!path[len] && !allow_root)) continue;
    ulen = (size_t)snprintf(user, sizeof(user), "%s/user", base);
    if(!internal && !strncmp(path, user, ulen) && (!path[ulen] || path[ulen] == '/')) continue;
    found = 1;
    if(drive_id) snprintf(drive_id, 16, "%s", drives[i].id);
  }
  free(drives);
  return found;
}

static int
valid_name(const char *name) {
  return name && name[0] && !strchr(name, '/') && strcmp(name, ".") && strcmp(name, "..") &&
         strncmp(name, ".haul-", 6) && strlen(name) < 256;
}

/* The game name for a folder named after a title ID: from its own param.json or param.sfo, or from the
 * console's appmeta copy, which is still there for leftovers whose game is gone. */
static void
find_title(const char *path, const char *name, char *title) {
  char id[16];
  char param[PATH_MAX];

  title[0] = 0;
  games_title_id(name, id);
  if(!id[0]) return;
  /* PS5 titles use param.json, PS4 (CUSA) titles param.sfo. */
  for(int i = 0; i < 4; i++) {
    const char *file = i % 2 ? "param.sfo" : "param.json";
    int n = i < 2 ? snprintf(param, sizeof(param), "%s/sce_sys/%s", path, file)
                  : snprintf(param, sizeof(param), "%s/user/appmeta/%s/%s", drives_root_prefix(), id, file);
    if(n < (int)sizeof(param) && !games_title_name(param, title)) return;
  }
  /* Installed PS4 games: only an app.pkg, with param.sfo inside. */
  if(snprintf(param, sizeof(param), "%s/app.pkg", path) < (int)sizeof(param) && !games_title_name(param, title)) return;
  title[0] = 0;
}

static int
compare(const void *a, const void *b) {
  const entry_t *x = a, *y = b;
  if(x->folder != y->folder) return y->folder - x->folder;
  return strcmp(x->name, y->name);
}

enum MHD_Result
api_files(struct MHD_Connection *conn) {
  const char *prefix = drives_root_prefix();
  const char *arg = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  char root[PATH_MAX];
  char base[PATH_MAX];
  entry_t *entries = NULL;
  size_t count = 0, cap = 0;
  strbuf_t body = {0};
  struct dirent *e;
  DIR *dir;
  int game;

  snprintf(root, sizeof(root), "%s", prefix[0] ? prefix : "/");
  if(!arg || !arg[0]) arg = root;
  if(strcmp(arg, root) && !valid_path(arg, prefix)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  if(!(dir = opendir(arg))) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  snprintf(base, sizeof(base), "%s", strcmp(arg, "/") ? arg : "");

  while((e = readdir(dir))) {
    char path[PATH_MAX];
    struct stat st;
    entry_t *entry;

    if(!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..")) continue;
    if(snprintf(path, sizeof(path), "%s/%s", base, e->d_name) >= (int)sizeof(path) || lstat(path, &st)) continue;
    if(count == cap) {
      entry_t *grown = realloc(entries, sizeof(entry_t) * (cap = cap ? cap * 2 : 64));
      if(!grown) break;
      entries = grown;
    }
    entry = &entries[count++];
    snprintf(entry->name, sizeof(entry->name), "%s", e->d_name);
    entry->link = S_ISLNK(st.st_mode);
    /* lstat only: following links while listing panicked the console. A link is opened when clicked. */
    entry->folder = S_ISDIR(st.st_mode);
    entry->regular = S_ISREG(st.st_mode);
    entry->size = S_ISREG(st.st_mode) ? (unsigned long long)st.st_size : 0;
    entry->mtime = (long long)st.st_mtime;
    if(entry->folder) find_title(path, e->d_name, entry->title);
    else entry->title[0] = 0;
  }
  closedir(dir);
  qsort(entries, count, sizeof(entry_t), compare);
  game = on_game_drive(arg);

  strbuf_append(&body, "{\"root\":");
  strbuf_append_json_string(&body, root);
  strbuf_append(&body, ",\"path\":");
  strbuf_append_json_string(&body, arg);
  strbuf_appendf(&body, ",\"writable\":%s", writable_area(arg, 1, NULL) ? "true" : "false");
  strbuf_append(&body, ",\"entries\":[");
  for(size_t i = 0; i < count; i++) {
    entry_t *entry = &entries[i];
    strbuf_append(&body, i ? ",{\"name\":" : "{\"name\":");
    strbuf_append_json_string(&body, entry->name);
    strbuf_appendf(&body, ",\"folder\":%s,\"link\":%s,\"size\":", entry->folder ? "true" : "false",
                   entry->link ? "true" : "false");
    if(entry->folder || entry->link) strbuf_append(&body, "null");
    else strbuf_appendf(&body, "%llu", entry->size);
    {
      /* Folders download only on game drives (the whole tree is walked); a drive's root can be listed from
       * a folder that isn't one. */
      char child[PATH_MAX];
      int fits = snprintf(child, sizeof(child), "%s/%s", base, entry->name) < (int)sizeof(child);
      strbuf_appendf(&body, ",\"writable\":%s,\"downloadable\":%s", fits && writable_area(child, 0, NULL) ? "true" : "false",
                     fits && (entry->regular || (entry->folder && (game || on_game_drive(child)))) ? "true" : "false");
    }
    strbuf_appendf(&body, ",\"mtime\":%lld,\"title\":", entry->mtime);
    if(entry->title[0]) strbuf_append_json_string(&body, entry->title);
    else strbuf_append(&body, "null");
    strbuf_append(&body, "}");
  }
  strbuf_append(&body, "]}");
  free(entries);
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

/* Folder sizes walk the whole tree, so they're only worked out on game drives (internal storage,
 * /data, M.2, extended storage, USB), never in system folders. */
static int
on_game_drive(const char *path) {
  const char *prefix = drives_root_prefix();
  char data[PATH_MAX];
  drive_t *drives = malloc(sizeof(drive_t) * DRIVES_MAX);
  size_t count;
  int found = 0;

  if(!drives) return 0;
  count = drives_mounted(drives);
  snprintf(data, sizeof(data), "%s/data", prefix);
  for(size_t i = 0; i <= count && !found; i++) {
    const char *base = i < count ? drives[i].path : data;
    size_t len = strlen(base);
    found = !strncmp(path, base, len) && (!path[len] || path[len] == '/');
  }
  free(drives);
  return found;
}

enum MHD_Result
api_files_size(struct MHD_Connection *conn) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  strbuf_t body = {0};
  struct stat st;

  if(!path || !valid_path(path, drives_root_prefix())) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  if(!on_game_drive(path)) return http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive");
  if(lstat(path, &st)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  strbuf_appendf(&body, "{\"size\":%llu}", games_tree_size(path));
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

/* Files anywhere (regular files only, like the viewer), folders only on game drives since the whole tree
 * is walked. */
enum MHD_Result
api_files_download(struct MHD_Connection *conn) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  struct stat st;

  if(!path || !valid_path(path, drives_root_prefix())) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  if(lstat(path, &st)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  if(!S_ISREG(st.st_mode) && !S_ISDIR(st.st_mode)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "not a file or folder");
  if(S_ISDIR(st.st_mode) && !on_game_drive(path)) return http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive");
  return download_send(conn, path, &st);
}

#define VIEW_MAX (8 * 1024 * 1024)

static const struct {
  const char *ext;
  const char *type;
} view_types[] = {
  {".png", "image/png"}, {".jpg", "image/jpeg"}, {".jpeg", "image/jpeg"}, {".gif", "image/gif"},
  {".webp", "image/webp"}, {".bmp", "image/bmp"},
};

/* For the file viewer. Only regular files (never device nodes or pipes, which can block or worse), read
 * into memory (sendfile is unreliable on the console), and at most 8 MB. Anything that isn't an image is
 * sent as plain text; the page decides what it can show. */
enum MHD_Result
api_files_read(struct MHD_Connection *conn) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  const char *type = "text/plain; charset=utf-8";
  const char *dot;
  struct MHD_Response *resp;
  enum MHD_Result ret;
  struct stat st;
  size_t len = 0;
  char *data;
  int fd;

  if(!path || !valid_path(path, drives_root_prefix())) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  if(lstat(path, &st)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  if(!S_ISREG(st.st_mode)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "not a file");
  if(st.st_size > VIEW_MAX) return http_send_error(conn, 413, "too big to view");
  if((fd = open(path, O_RDONLY)) < 0) return http_send_error(conn, MHD_HTTP_FORBIDDEN, "can't be read");
  if(!(data = malloc((size_t)st.st_size + 1))) {
    close(fd);
    return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  }
  while(len < (size_t)st.st_size) {
    ssize_t n = read(fd, data + len, (size_t)st.st_size - len);
    if(n <= 0) break;
    len += (size_t)n;
  }
  close(fd);
  if((dot = strrchr(path, '.'))) {
    for(size_t i = 0; i < sizeof(view_types) / sizeof(view_types[0]); i++) {
      if(!strcasecmp(dot, view_types[i].ext)) type = view_types[i].type;
    }
  }
  if(!(resp = MHD_create_response_from_buffer(len, data, MHD_RESPMEM_MUST_FREE))) {
    free(data);
    return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  }
  MHD_add_response_header(resp, MHD_HTTP_HEADER_CONTENT_TYPE, type);
  MHD_add_response_header(resp, MHD_HTTP_HEADER_CACHE_CONTROL, "no-store");
  ret = MHD_queue_response(conn, MHD_HTTP_OK, resp);
  MHD_destroy_response(resp);
  return ret;
}

#define ARG(name) MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, name)

enum MHD_Result
api_files_mkdir(struct MHD_Connection *conn) {
  const char *parent = ARG("path"), *name = ARG("name");
  char path[PATH_MAX];
  strbuf_t body = {0};

  if(!parent || !valid_path(parent, drives_root_prefix()) || !valid_name(name)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path or name");
  if(!writable_area(parent, 1, NULL)) return http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive");
  if(snprintf(path, sizeof(path), "%s/%s", parent, name) >= (int)sizeof(path)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "path too long");
  if(mkdir(path, 0777)) {
    return errno == EEXIST ? http_send_error(conn, MHD_HTTP_CONFLICT, "exists") : http_send_error(conn, MHD_HTTP_NOT_FOUND, strerror(errno));
  }
  strbuf_append(&body, "{\"path\":");
  strbuf_append_json_string(&body, path);
  strbuf_append(&body, "}");
  return http_send_json(conn, MHD_HTTP_CREATED, &body);
}

enum MHD_Result
api_files_rename(struct MHD_Connection *conn) {
  const char *path = ARG("path"), *name = ARG("name");
  char dest[PATH_MAX];
  struct stat st;
  strbuf_t body = {0};

  if(!path || !valid_path(path, drives_root_prefix()) || !valid_name(name)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path or name");
  if(!writable_area(path, 0, NULL)) return http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive");
  if(lstat(path, &st)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  if(tasks_busy(path)) return http_send_error(conn, MHD_HTTP_CONFLICT, "in use by another task");
  if(snprintf(dest, sizeof(dest), "%.*s/%s", (int)(strrchr(path, '/') - path), path, name) >= (int)sizeof(dest)) {
    return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "path too long");
  }
  if(!lstat(dest, &st)) return http_send_error(conn, MHD_HTTP_CONFLICT, "exists");
  if(rename(path, dest)) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, strerror(errno));
  strbuf_append(&body, "{\"path\":");
  strbuf_append_json_string(&body, dest);
  strbuf_append(&body, "}");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

enum MHD_Result
api_files_delete(struct MHD_Connection *conn) {
  const char *path = ARG("path");
  struct stat st;

  if(!path || !valid_path(path, drives_root_prefix())) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  if(!writable_area(path, 0, NULL)) return http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive");
  if(lstat(path, &st)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  return tasks_queue_delete(conn, path);
}

/* Copies can read from anywhere on the game drives, including installed games (to back them up). A move
 * takes its source away, so it needs the same rights as a delete. Both write only where Files may change things. */
static enum MHD_Result
queue_paste(struct MHD_Connection *conn, int kind) {
  const char *src = ARG("path"), *dest = ARG("dest");
  char from[16] = "internal", to[16];
  struct stat st;
  drive_t *drives;

  if(!src || !dest || !valid_path(src, drives_root_prefix()) || !valid_path(dest, drives_root_prefix())) {
    return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  }
  if(!(kind == TASK_MOVE ? writable_area(src, 0, from) : on_game_drive(src)) || !writable_area(dest, 1, to)) {
    return http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive");
  }
  if(lstat(src, &st) || !(S_ISREG(st.st_mode) || S_ISDIR(st.st_mode))) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  if(lstat(dest, &st) || !S_ISDIR(st.st_mode)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "destination not found");
  if(kind == TASK_COPY && (drives = malloc(sizeof(drive_t) * DRIVES_MAX))) {
    size_t count = drives_mounted(drives);
    for(size_t i = 0; i < count; i++) {
      size_t len = strlen(drives[i].path);
      if(strcmp(drives[i].id, "internal") && !strncmp(src, drives[i].path, len) && src[len] == '/') snprintf(from, sizeof(from), "%s", drives[i].id);
    }
    free(drives);
  }
  return tasks_queue(conn, kind, src, dest, ARG("name"), from, to);
}

enum MHD_Result
api_files_copy(struct MHD_Connection *conn) {
  return queue_paste(conn, TASK_COPY);
}

enum MHD_Result
api_files_move(struct MHD_Connection *conn) {
  return queue_paste(conn, TASK_MOVE);
}
