/* Read-only listing of any folder on the console, for the Files view. */
#include "files.h"

#include <dirent.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#include "drives.h"
#include "games.h"
#include "http.h"

typedef struct {
  char name[256];
  int folder;
  int link;
  unsigned long long size;
  long long mtime;
  char title[GAMES_NAME_MAX];
} entry_t;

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
    entry->size = S_ISREG(st.st_mode) ? (unsigned long long)st.st_size : 0;
    entry->mtime = (long long)st.st_mtime;
    if(entry->folder) find_title(path, e->d_name, entry->title);
    else entry->title[0] = 0;
  }
  closedir(dir);
  qsort(entries, count, sizeof(entry_t), compare);

  strbuf_append(&body, "{\"root\":");
  strbuf_append_json_string(&body, root);
  strbuf_append(&body, ",\"path\":");
  strbuf_append_json_string(&body, arg);
  strbuf_append(&body, ",\"entries\":[");
  for(size_t i = 0; i < count; i++) {
    entry_t *entry = &entries[i];
    strbuf_append(&body, i ? ",{\"name\":" : "{\"name\":");
    strbuf_append_json_string(&body, entry->name);
    strbuf_appendf(&body, ",\"folder\":%s,\"link\":%s,\"size\":", entry->folder ? "true" : "false",
                   entry->link ? "true" : "false");
    if(entry->folder || entry->link) strbuf_append(&body, "null");
    else strbuf_appendf(&body, "%llu", entry->size);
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
