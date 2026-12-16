/* Read-only listing of any folder on the console, for the Files view. */
#include "files.h"

#include <dirent.h>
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
#include "meta.h"
#include "http.h"
#include "library.h"
#include "tasks.h"
#include "tree.h"

typedef struct {
  char name[256];
  int folder;
  int link;
  int regular;
  unsigned long long size;
  long long mtime;
  char title[META_NAME_MAX];
} entry_t;

/* Accepts the root itself, or a path below it without empty, "." or ".." parts. Never the library's settings file. */
int
files_valid_path(const char *path) {
  const char *prefix = drives_root_prefix();
  size_t len = strlen(prefix);

  if(strlen(path) >= PATH_MAX || strncmp(path, prefix, len) || path[len] != '/' || library_is_settings(path)) return 0;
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
int
files_writable(const drives_t *drives, const char *path, int allow_root, char *drive_id) {
  const char *prefix = drives_root_prefix();
  int found = 0;

  for(size_t i = 0; i < drives->count && !found; i++) {
    const drive_t *d = &drives->drive[i];
    char base[PATH_MAX], user[PATH_MAX];
    size_t len, ulen;
    int internal = !strcmp(d->id, "internal");

    snprintf(base, sizeof(base), "%s", internal ? prefix : d->path);
    if(internal) strncat(base, "/data", sizeof(base) - strlen(base) - 1);
    len = strlen(base);
    if(strncmp(path, base, len) || (path[len] && path[len] != '/') || (!path[len] && !allow_root)) continue;
    ulen = (size_t)snprintf(user, sizeof(user), "%s/user", base);
    if(!internal && !strncmp(path, user, ulen) && (!path[ulen] || path[ulen] == '/')) continue;
    found = 1;
    if(drive_id) snprintf(drive_id, 16, "%s", d->id);
  }
  return found;
}

/* The game in a folder: its own param.json or param.sfo, then, for a folder named after a title ID, the
 * console's appmeta copy (still there for leftovers whose game is gone) and an installed PS4 game's app.pkg.
 * `version` may be NULL. Returns 0 when found. */
static int
find_game(const char *path, const char *name, char *title_id, char *title, char *version) {
  char id[16];
  char param[PATH_MAX];

  title_id[0] = title[0] = 0;
  games_title_id(name, id);
  /* PS5 titles use param.json, PS4 (CUSA) titles param.sfo. */
  for(int i = 0; i < 5 && (i < 2 || id[0]); i++) {
    const char *file = i % 2 ? "param.sfo" : "param.json";
    int n = i < 2   ? snprintf(param, sizeof(param), "%s/sce_sys/%s", path, file)
            : i < 4 ? snprintf(param, sizeof(param), "%s/user/appmeta/%s/%s", drives_root_prefix(), id, file)
                    : snprintf(param, sizeof(param), "%s/app.pkg", path);
    if(n < (int)sizeof(param) && !meta_read(param, title_id, title, version)) return 0;
  }
  title[0] = 0;
  return -1;
}

static int
compare(const void *a, const void *b) {
  const entry_t *x = a, *y = b;
  if(x->folder != y->folder) return y->folder - x->folder;
  return strcmp(x->name, y->name);
}

enum MHD_Result
api_files(struct MHD_Connection *conn, const drives_t *drives) {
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
  if(strcmp(arg, root) && !files_valid_path(arg)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  if(!(dir = opendir(arg))) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  snprintf(base, sizeof(base), "%s", strcmp(arg, "/") ? arg : "");

  while((e = readdir(dir))) {
    char path[PATH_MAX];
    struct stat st;
    entry_t *entry;

    if(!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..")) continue;
    if(snprintf(path, sizeof(path), "%s/%s", base, e->d_name) >= (int)sizeof(path) || library_is_settings(path) || lstat(path, &st)) continue;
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
    /* Listings only look inside folders named after a title ID, which keeps big folders quick. A package
     * names itself in its header, as in Games. */
    entry->title[0] = 0;
    if(entry->folder) {
      char id[16];
      games_title_id(e->d_name, id);
      if(id[0]) find_game(path, e->d_name, id, entry->title, NULL);
    } else if(entry->regular && games_file_kind(e->d_name) && !strcmp(games_file_kind(e->d_name), "package")) {
      char content_id[META_CONTENT_ID_MAX], version[META_VERSION_MAX];
      int dlc, update, icon;
      meta_package(path, content_id, &dlc, &update, entry->title, version, &icon);
    }
  }
  closedir(dir);
  qsort(entries, count, sizeof(entry_t), compare);
  game = files_on_game_drive(drives, arg);

  strbuf_append(&body, "{\"root\":");
  strbuf_append_json_string(&body, root);
  strbuf_append(&body, ",\"path\":");
  strbuf_append_json_string(&body, arg);
  strbuf_appendf(&body, ",\"writable\":%s", files_writable(drives, arg, 1, NULL) ? "true" : "false");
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
       * a folder that isn't one. Nothing downloads while a task uses it. */
      char child[PATH_MAX];
      int fits = snprintf(child, sizeof(child), "%s/%s", base, entry->name) < (int)sizeof(child);
      strbuf_appendf(&body, ",\"writable\":%s,\"downloadable\":%s", fits && files_writable(drives, child, 0, NULL) ? "true" : "false",
                     fits && (entry->regular || (entry->folder && (game || files_on_game_drive(drives, child)))) && !tasks_busy(child, 1) ? "true" : "false");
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
int
files_on_game_drive(const drives_t *drives, const char *path) {
  char data[PATH_MAX];
  int found = 0;

  snprintf(data, sizeof(data), "%s/data", drives_root_prefix());
  for(size_t i = 0; i <= drives->count && !found; i++) {
    const char *base = i < drives->count ? drives->drive[i].path : data;
    size_t len = strlen(base);
    found = !strncmp(path, base, len) && (!path[len] || path[len] == '/');
  }
  return found;
}

/* A folder's size and file count from one walk, and its game when it is one. */
enum MHD_Result
api_files_info(struct MHD_Connection *conn, const drives_t *drives) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  const char *file, *kind;
  tree_size_t size = {0};
  strbuf_t body = {0};
  struct stat st;
  char title_id[16], name[META_NAME_MAX], version[META_VERSION_MAX], content_id[META_CONTENT_ID_MAX];
  int measured = 1, found;

  if(!path || !files_valid_path(path)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  if(lstat(path, &st)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  file = strrchr(path, '/') + 1;
  version[0] = 0;
  if(S_ISDIR(st.st_mode)) {
    if(!files_on_game_drive(drives, path)) return http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive");
    /* A tree that couldn't be fully read has no known size or count, rather than a partial one. */
    measured = !tree_measure(path, 1, &size);
    found = !find_game(path, file, title_id, name, version);
  } else {
    int dlc, update, icon;

    /* A game file names itself as in Games: a package in its header, an image by its file name. */
    kind = S_ISREG(st.st_mode) ? games_file_kind(file) : NULL;
    if(!kind || !strcmp(kind, "payload")) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "Info is for folders and game files");
    size.bytes = (unsigned long long)st.st_size;
    size.files = 1;
    title_id[0] = name[0] = 0;
    if(!strcmp(kind, "package") && !meta_package(path, content_id, &dlc, &update, name, version, &icon)) games_title_id(content_id, title_id);
    if(!title_id[0]) games_title_id(file, title_id);
    if(!name[0]) snprintf(name, sizeof(name), "%s", file);
    found = !!title_id[0];
  }
  if(measured) strbuf_appendf(&body, "{\"size\":%llu,\"files\":%llu,\"game\":", size.bytes, size.files);
  else strbuf_append(&body, "{\"size\":null,\"files\":null,\"game\":");
  if(!found) strbuf_append(&body, "null}");
  else {
    strbuf_append(&body, "{\"titleId\":");
    strbuf_append_json_string(&body, title_id);
    strbuf_append(&body, ",\"name\":");
    strbuf_append_json_string(&body, name);
    strbuf_append(&body, ",\"version\":");
    if(version[0]) strbuf_append_json_string(&body, version);
    else strbuf_append(&body, "null");
    strbuf_append(&body, "}}");
  }
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

#define SEARCH_MAX 200

typedef struct {
  const char *query;
  const char *root;  /* the walk's own top, which isn't a result */
  const char *skip;  /* the drive's user/ folder, which the console manages, or NULL */
  const char *drive;
  strbuf_t *body;
  int count;
} search_t;

static int
contains(const char *text, const char *query) {
  size_t len = strlen(query);

  for(; *text; text++) {
    if(!strncasecmp(text, query, len)) return 1;
  }
  return 0;
}

/* Skips the console's user/ folder and Haul's .haul- temps. Stops at SEARCH_MAX + 1 to tell there are more. */
static int
search_visit(const char *path, const struct stat *st, void *ctx) {
  search_t *s = ctx;
  const char *name = strrchr(path, '/') + 1;
  char id[16], title_id[16], title[META_NAME_MAX];
  int folder = S_ISDIR(st->st_mode);

  if((s->skip && !strcmp(path, s->skip)) || !strncmp(name, ".haul-", 6)) return -1;
  if(!strcmp(path, s->root)) return 0;
  title[0] = 0;
  games_title_id(name, id);
  if(folder && id[0]) find_game(path, name, title_id, title, NULL);
  if(!contains(name, s->query) && !(title[0] && contains(title, s->query))) return 0;
  if(s->count++ == SEARCH_MAX) return 1;
  strbuf_append(s->body, s->count > 1 ? ",{\"path\":" : "{\"path\":");
  strbuf_append_json_string(s->body, path);
  strbuf_append(s->body, ",\"drive\":");
  strbuf_append_json_string(s->body, s->drive);
  strbuf_appendf(s->body, ",\"folder\":%s,\"title\":", folder ? "true" : "false");
  if(title[0]) strbuf_append_json_string(s->body, title);
  else strbuf_append(s->body, "null");
  strbuf_append(s->body, "}");
  return 0;
}

/* Names (and game names) matching `q` on every game drive: /data, every other drive except its user/ folder,
 * and each drive's installs (user/app). It takes as long as walking them all, and stops after SEARCH_MAX. */
enum MHD_Result
api_files_search(struct MHD_Connection *conn, const drives_t *drives) {
  const char *q = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "q");
  strbuf_t body = {0};
  search_t s = {q, NULL, NULL, NULL, &body, 0};

  if(!q || !q[0] || strlen(q) > 255) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad search");
  strbuf_append(&body, "{\"results\":[");
  for(size_t i = 0; i < drives->count && s.count <= SEARCH_MAX; i++) {
    const drive_t *d = &drives->drive[i];
    const char *tops[2] = {d->roots[0], d->apps};
    char user[PATH_MAX];

    if(snprintf(user, sizeof(user), "%s/user", d->roots[0]) >= (int)sizeof(user)) continue;
    s.drive = d->label;
    for(int j = 0; j < 2 && s.count <= SEARCH_MAX; j++) {
      s.root = tops[j];
      s.skip = !j && strcmp(d->id, "internal") ? user : NULL;
      tree_walk(s.root, search_visit, NULL, &s);
    }
  }
  strbuf_appendf(&body, "],\"more\":%s}", s.count > SEARCH_MAX ? "true" : "false");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

/* Files anywhere (regular files only, like the viewer), folders only on game drives since the whole tree
 * is walked. */
enum MHD_Result
api_files_download(struct MHD_Connection *conn, const drives_t *drives) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  struct stat st;

  if(!path || !files_valid_path(path)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  if(lstat(path, &st)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  if(!S_ISREG(st.st_mode) && !S_ISDIR(st.st_mode)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "not a file or folder");
  if(S_ISDIR(st.st_mode) && !files_on_game_drive(drives, path)) return http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive");
  /* A move or delete would pull it away mid-download. */
  if(tasks_busy(path, 1)) return http_send_error(conn, MHD_HTTP_CONFLICT, "in use by another task");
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
api_files_read(struct MHD_Connection *conn, const drives_t *drives) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  const char *type = "text/plain; charset=utf-8";
  const char *dot;
  struct MHD_Response *resp;
  enum MHD_Result ret;
  struct stat st;
  size_t len = 0;
  char *data;
  int fd;

  if(!path || !files_valid_path(path)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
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
