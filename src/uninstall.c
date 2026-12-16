/* Clean uninstall (#48). Never touched: installs (app.pkg on any drive), app tiles, Haul's own tile, and
 * anything while no loader answers. Saves are never touched: the console's call keeps them. */
#include "uninstall.h"

#include <dirent.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include <limits.h>

#include "drives.h"
#include "games.h"
#include "json.h"
#include "http.h"
#include "loader.h"
#include "log.h"
#include "meta.h"
#include "repack.h"
#include "running.h"
#include "sqlite.h"
#include "tree.h"

#ifdef __PROSPERO__
#include <stdint.h>

#include <ps5/kernel.h>

/* The probe saw the folders gone within 10 s. */
#define WAIT_SECONDS 30
#else
/* The Linux stand-in removes them before it returns. */
#define WAIT_SECONDS 1
#endif

/* sceAppInstUtilAppUnInstall. It returns 0 even for a title that's already gone, so only the folders tell. */
static void
uninstall_call(const char *title_id, const char *app, const char *meta) {
#ifdef __PROSPERO__
  int (*uninstall)(const char *) = 0;
  uint32_t handle;

  (void)app;
  (void)meta;
  if(!kernel_dynlib_handle(-1, "libSceAppInstUtil.sprx", &handle)) {
    uninstall = (void *)kernel_dynlib_resolve(-1, handle, "Sx4TTyrQccE");
  }
  if(uninstall) uninstall(title_id);
#else
  /* For the tests: with HAUL_UNINSTALL set, notes the title ID in that file and removes the folders like the
   * console does. Without it the call changes nothing. */
  const char *file = getenv("HAUL_UNINSTALL");
  FILE *f;

  if(!file || !(f = fopen(file, "a"))) return;
  fprintf(f, "%s\n", title_id);
  fclose(f);
  tree_remove(app);
  tree_remove(meta);
#endif
}

typedef struct {
  const char *want; /* "/user/app/<title ID>/sce_sys" */
  const char *title_id;
  int registered;   /* 1 when found and it's the loader's, -1 when found and it isn't */
} record_t;

static int
metadata_path(const sqlite_value_t *cols, int count, void *ctx) {
  record_t *r = ctx;
  static const char key[] = "_metadata_path";

  if(count < 4 || cols[0].type != SQLITE_TEXT || cols[0].len != strlen(r->title_id) || memcmp(cols[0].text, r->title_id, cols[0].len) ||
     cols[2].type != SQLITE_TEXT || cols[2].len != strlen(key) || memcmp(cols[2].text, key, cols[2].len))
    return 0;
  if(r->registered >= 0)
    r->registered = cols[3].type == SQLITE_TEXT && cols[3].len == strlen(r->want) && !memcmp(cols[3].text, r->want, cols[3].len) ? 1 : -1;
  return 0;
}

/* True when the console's own records say a loader registered the title: its metadata sits in its app
 * folder's sce_sys, where an install keeps it in /user/appmeta. The console's uninstall call removes the
 * title wherever it is installed, M.2 included, so anything else is never uninstalled. */
static int
loader_registered(const char *title_id) {
  char path[PATH_MAX], want[64];
  record_t r = {want, title_id, 0};

  snprintf(want, sizeof(want), "/user/app/%s/sce_sys", title_id);
  if(snprintf(path, sizeof(path), "%s/system_data/priv/mms/appinfo.db", drives_root_prefix()) >= (int)sizeof(path) ||
     sqlite_rows(path, "tbl_appinfo", NULL, NULL, metadata_path, &r))
    return 0;
  return r.registered == 1;
}

/* Why the title must not be uninstalled, or NULL. */
static const char *
refusal(const drives_t *drives, const char *title_id) {
  char id[16];

  games_title_id(title_id, id);
  if(strcmp(id, title_id)) return "not a title ID";
  if(!strcmp(title_id, "HAUL00001")) return "Haul's own tile";
  for(size_t i = 0; i < drives->count; i++) {
    char path[PATH_MAX];
    struct stat st;
    int category;

    /* A path too long to check counts as refused. */
    if(snprintf(path, sizeof(path), "%s/%s/app.pkg", drives->drive[i].apps, title_id) >= (int)sizeof(path) ||
       !lstat(path, &st)) return "it's installed";
    if(snprintf(path, sizeof(path), "%s/%s/sce_sys/param.json", drives->drive[i].apps, title_id) >= (int)sizeof(path) ||
       (category = meta_category(path)) == 65536 || category == 66048) return "it's an app tile";
  }
  return NULL;
}

/* Why a registration must stay, or NULL. `games` is Haul's listing. Copies are game paths only: Haul's listing
 * and each loader entry's own path. */
static const char *
blocked(const drives_t *drives, const char *list, const strbuf_t *games, const char *title_id) {
  const char *why = refusal(drives, title_id);
  char key[32];

  if(why) return why;
  if(!loader_registered(title_id)) return "the console doesn't list it as a loader's game";
  snprintf(key, sizeof(key), "\"titleId\":\"%s\"", title_id);
  return games->failed || strstr(games->data, key) || loader_copy_left(list, title_id) ? "a copy is left" : NULL;
}

/* Makes the uninstall call, waits for the app folder and appmeta to go and logs what was removed and anything
 * left. Returns 0 when both went. */
static int
uninstall_now(const drives_t *drives, const char *title_id) {
  char app[PATH_MAX], meta[PATH_MAX];
  int left;

  /* A loader registers its games on internal storage. */
  if(snprintf(app, sizeof(app), "%s/%s", drives->drive[0].apps, title_id) >= (int)sizeof(app) ||
     snprintf(meta, sizeof(meta), "%s/%s", drives->drive[0].appmeta, title_id) >= (int)sizeof(meta)) {
    log_line("uninstall %s: skipped, path too long", title_id);
    return -1;
  }
  uninstall_call(title_id, app, meta);
  for(int s = 0; s < WAIT_SECONDS && (tree_exists(app) || tree_exists(meta)); s++) sleep(1);
  left = tree_exists(app) || tree_exists(meta);
  log_line("uninstall %s: app folder %s, appmeta %s", title_id, tree_exists(app) ? "left" : "removed",
           tree_exists(meta) ? "left" : "removed");
  return left ? -1 : 0;
}

int
uninstall_prepare(const char *path, char *title_id) {
  strbuf_t reply = {0};
  const char *list = loader_games(&reply);
  int found = list && !loader_title_id(list, path, title_id);

  if(!list) log_line("uninstall %s: skipped, no loader answers", path);
  strbuf_free(&reply);
  return found ? 0 : -1;
}

void
uninstall_finish(const char *title_id) {
  drives_t *drives = drives_read();
  strbuf_t reply = {0}, games = {0};
  const char *list = loader_games(&reply), *why = NULL;

  if(!drives) why = "out of memory";
  else if(!list) why = "no loader answers";
  else {
    games_list(drives, &games);
    why = blocked(drives, list, &games, title_id);
  }
  if(why) log_line("uninstall %s: skipped, %s", title_id, why);
  else uninstall_now(drives, title_id);
  strbuf_free(&reply);
  strbuf_free(&games);
  free(drives);
}

/* Leftovers (#48): what's left of a game that's gone. */
enum { NONE, REGISTRATION, FOLDERS };
static const char *const kinds[] = {"", "registration", "folders"};

/* True when `path` is a folder with nothing in it. */
static int
empty_folder(const char *path) {
  DIR *dir = opendir(path);
  struct dirent *e;
  int empty = dir != NULL;

  while(empty && (e = readdir(dir))) empty = !strcmp(e->d_name, ".") || !strcmp(e->d_name, "..");
  if(dir) closedir(dir);
  return empty;
}

/* The title's app folder (`apps` true) or appmeta on drive `i`, "" when the path doesn't fit. */
static void
part(const drives_t *drives, size_t i, int apps, const char *title_id, char *path) {
  if(snprintf(path, PATH_MAX, "%s/%s", apps ? drives->drive[i].apps : drives->drive[i].appmeta, title_id) >= PATH_MAX) {
    path[0] = 0;
  }
}

/* What's left of `title_id`: a registration whose game is gone (the loader lists it with source_available false,
 * no copy is left), else folders when no drive has a user/app folder of it with anything inside and some drive has
 * an empty one or its appmeta. Never the running title, system apps (NPXS), installs, app tiles or Haul's tile. */
static int
leftover(const drives_t *drives, const char *list, const strbuf_t *games, const char *running, const char *title_id) {
  char path[PATH_MAX];
  struct stat st;
  int parts = 0;

  if(!strncmp(title_id, "NPXS", 4) || !strcmp(title_id, running) || refusal(drives, title_id)) return NONE;
  /* The loader keeps listing a title until its next pass, so it counts only while something of it is left. */
  if(list && loader_source_gone(list, title_id)) {
    if(blocked(drives, list, games, title_id)) return NONE;
    for(int apps = 0; apps < 2; apps++) part(drives, 0, apps, title_id, path), parts += path[0] && !lstat(path, &st);
    return parts ? REGISTRATION : NONE;
  }
  for(size_t i = 0; i < drives->count; i++) {
    part(drives, i, 1, title_id, path);
    if(!path[0]) return NONE;
    if(!lstat(path, &st)) {
      if(!S_ISDIR(st.st_mode) || !empty_folder(path)) return NONE;
      parts++;
    }
    part(drives, i, 0, title_id, path);
    if(!path[0]) return NONE;
    parts += !lstat(path, &st);
  }
  return parts ? FOLDERS : NONE;
}

/* Everything a leftover check needs, read once. Free with done(). */
typedef struct {
  strbuf_t reply, games;
  const char *list;
  running_t running;
} state_t;

static void
start(const drives_t *drives, state_t *s) {
  memset(s, 0, sizeof(*s));
  s->list = loader_games(&s->reply);
  games_list(drives, &s->games);
  running_read(&s->running);
}

static void
done(state_t *s) {
  strbuf_free(&s->reply);
  strbuf_free(&s->games);
}

/* Adds `title_id` to the list when it's a leftover not listed yet. */
static void
add(const drives_t *drives, const state_t *s, const char *title_id, strbuf_t *body, const char **sep) {
  static const char *const params[] = {"param.json", "param.sfo"};
  char key[32], path[PATH_MAX], param[PATH_MAX], name[META_NAME_MAX] = "", id[16];
  const char *drive = NULL;
  unsigned long long size = 0;
  int kind;

  snprintf(key, sizeof(key), "\"titleId\":\"%s\"", title_id);
  if(body->data && strstr(body->data, key)) return;
  if((kind = leftover(drives, s->list, &s->games, s->running.title_id, title_id)) == NONE) return;
  for(size_t i = 0; i < drives->count; i++) {
    for(int apps = 0; apps < 2; apps++) {
      tree_size_t ts;

      part(drives, i, apps, title_id, path);
      if(!tree_exists(path)) continue;
      if(!drive) drive = drives->drive[i].id;
      /* Only the title's own folders: its metadata and pictures. */
      if(!tree_measure(path, 1, &ts)) size += ts.bytes;
      for(int p = 0; !apps && p < 2 && !name[0]; p++) {
        if(snprintf(param, sizeof(param), "%s/%s", path, params[p]) < (int)sizeof(param)) meta_read(param, id, name, NULL);
      }
    }
  }
  strbuf_appendf(body, "%s{\"titleId\":\"%s\",\"name\":", *sep, title_id);
  strbuf_append_json_string(body, name);
  strbuf_appendf(body, ",\"drive\":\"%s\",\"kind\":\"%s\",\"size\":%llu}", drive ? drive : drives->drive[0].id,
                 kinds[kind], size);
  *sep = ",";
}

/* Adds the leftovers among the title ID folders of `dir`. */
static void
add_folders(const drives_t *drives, const state_t *s, const char *dir, strbuf_t *body, const char **sep) {
  DIR *d = opendir(dir);
  struct dirent *e;

  while(d && (e = readdir(d))) {
    char id[16];

    games_title_id(e->d_name, id);
    if(!strcmp(id, e->d_name)) add(drives, s, id, body, sep);
  }
  if(d) closedir(d);
}

enum MHD_Result
api_leftovers(struct MHD_Connection *conn, const drives_t *drives) {
  strbuf_t body = {0};
  const char *sep = "";
  char id[16];
  state_t s;

  start(drives, &s);
  strbuf_append(&body, "{\"leftovers\":[");
  for(const char *p = s.list; p && (p = json_string(p, "title_id", id, sizeof(id)));) add(drives, &s, id, &body, &sep);
  for(size_t i = 0; i < drives->count; i++) {
    add_folders(drives, &s, drives->drive[i].apps, &body, &sep);
    add_folders(drives, &s, drives->drive[i].appmeta, &body, &sep);
  }
  repack_orphans(drives, &body, &sep);
  strbuf_append(&body, "]}");
  done(&s);
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

/* Removes a folders leftover: the empty app folders (rmdir, which never takes a folder with anything inside) and
 * the appmeta. Logs it. Returns 0 when all of it went. */
static int
remove_folders(const drives_t *drives, const char *title_id) {
  char path[PATH_MAX];

  for(size_t i = 0; i < drives->count; i++) {
    for(int apps = 0; apps < 2; apps++) {
      part(drives, i, apps, title_id, path);
      if(!tree_exists(path)) continue;
      errno = 0;
      if(apps) rmdir(path);
      else tree_remove(path);
      if(tree_exists(path)) {
        log_line("leftover %s: %s left: %s", title_id, path, errno ? strerror(errno) : "not removed");
        return -1;
      }
    }
  }
  log_line("leftover %s: removed", title_id);
  return 0;
}

enum MHD_Result
api_leftovers_clean(struct MHD_Connection *conn, const drives_t *drives) {
  const char *title_id = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "id");
  strbuf_t body = {0};
  int kind;
  state_t s;

  if(!title_id) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "no id");
  start(drives, &s);
  kind = leftover(drives, s.list, &s.games, s.running.title_id, title_id);
  done(&s);
  if(kind == NONE) return http_send_error(conn, MHD_HTTP_CONFLICT, "not a leftover");
  if(kind == REGISTRATION ? uninstall_now(drives, title_id) : remove_folders(drives, title_id)) {
    return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "could not be fully removed");
  }
  strbuf_append(&body, "{}");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

/* #68 probe, throwaway: what the console's uninstall call does to a real install. */

/* Adds `path`'s size to the body as `"<key>":bytes`, or null when it isn't there. */
static void
probe_size(strbuf_t *body, const char *key, const char *path) {
  struct stat st;
  tree_size_t size = {0};

  if(lstat(path, &st)) {
    strbuf_appendf(body, "\"%s\":null", key);
    return;
  }
  tree_measure(path, 1, &size);
  strbuf_appendf(body, "\"%s\":%llu", key, size.bytes);
}

enum MHD_Result
api_probe_install(struct MHD_Connection *conn, const drives_t *drives) {
  const char *title_id = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "id");
  char id[16], path[PATH_MAX];
  strbuf_t body = {0};
  struct dirent *e;
  struct stat st;
  const char *sep = "";
  DIR *dir;

  if(!title_id) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "no id");
  games_title_id(title_id, id);
  if(strcmp(id, title_id)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "not a title ID");
  strbuf_append(&body, "{\"drives\":[");
  for(size_t i = 0; i < drives->count; i++) {
    strbuf_appendf(&body, "%s{\"id\":\"%s\",", i ? "," : "", drives->drive[i].id);
    snprintf(path, sizeof(path), "%s/%s", drives->drive[i].apps, title_id);
    strbuf_appendf(&body, "\"app\":%s,", lstat(path, &st) ? "false" : "true");
    snprintf(path, sizeof(path), "%s/%s/app.pkg", drives->drive[i].apps, title_id);
    probe_size(&body, "pkg", path);
    snprintf(path, sizeof(path), "%s/%s", drives->drive[i].appmeta, title_id);
    strbuf_appendf(&body, ",\"appmeta\":%s,\"free\":%llu}", lstat(path, &st) ? "false" : "true", drives->drive[i].free);
  }
  strbuf_append(&body, "],\"saves\":[");
  snprintf(path, sizeof(path), "%s/user/home", drives_root_prefix());
  if((dir = opendir(path))) {
    while((e = readdir(dir))) {
      char save[PATH_MAX];

      if(e->d_name[0] == '.') continue;
      strbuf_appendf(&body, "%s{\"user\":", sep);
      strbuf_append_json_string(&body, e->d_name);
      if(snprintf(save, sizeof(save), "%s/%s/savedata_prospero/%s", path, e->d_name, title_id) >= (int)sizeof(save)) save[0] = 0;
      strbuf_append(&body, ",");
      probe_size(&body, "ps5", save);
      if(snprintf(save, sizeof(save), "%s/%s/savedata/%s", path, e->d_name, title_id) >= (int)sizeof(save)) save[0] = 0;
      strbuf_append(&body, ",");
      probe_size(&body, "ps4", save);
      strbuf_append(&body, "}");
      sep = ",";
    }
    closedir(dir);
  }
  strbuf_append(&body, "]}");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

enum MHD_Result
api_probe_uninstall_install(struct MHD_Connection *conn, const drives_t *drives) {
  const char *title_id = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "id");
  char id[16], app[PATH_MAX], meta[PATH_MAX], path[PATH_MAX];
  unsigned long long before;
  strbuf_t body = {0};
  running_t running;
  drives_t *after;
  struct stat st;
  size_t at = drives->count;
  int s, category;

  if(!title_id) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "no id");
  games_title_id(title_id, id);
  if(strcmp(id, title_id) || !strcmp(title_id, "HAUL00001") || !strncmp(title_id, "NPXS", 4)) {
    return http_send_error(conn, MHD_HTTP_CONFLICT, "refused");
  }
  running_read(&running);
  if(!strcmp(running.title_id, title_id)) return http_send_error(conn, MHD_HTTP_CONFLICT, "running");
  for(size_t i = 0; i < drives->count; i++) {
    snprintf(path, sizeof(path), "%s/%s/sce_sys/param.json", drives->drive[i].apps, title_id);
    if((category = meta_category(path)) == 65536 || category == 66048) return http_send_error(conn, MHD_HTTP_CONFLICT, "app tile");
    snprintf(path, sizeof(path), "%s/%s/app.pkg", drives->drive[i].apps, title_id);
    if(at == drives->count && !lstat(path, &st) && S_ISREG(st.st_mode)) at = i;
  }
  if(at == drives->count) return http_send_error(conn, MHD_HTTP_CONFLICT, "no app.pkg");
  snprintf(app, sizeof(app), "%s/%s", drives->drive[at].apps, title_id);
  snprintf(meta, sizeof(meta), "%s/%s", drives->drive[at].appmeta, title_id);
  before = drives->drive[at].free;
  uninstall_call(title_id, app, meta);
  for(s = 0; s < 120 && tree_exists(app); s++) sleep(1);
  after = drives_read();
  strbuf_appendf(&body, "{\"drive\":\"%s\",\"seconds\":%d,\"appGone\":%s,\"appmetaGone\":%s,\"freeBefore\":%llu,\"freeAfter\":", drives->drive[at].id, s,
                 tree_exists(app) ? "false" : "true", tree_exists(meta) ? "false" : "true", before);
  if(after && at < after->count && !strcmp(after->drive[at].id, drives->drive[at].id)) strbuf_appendf(&body, "%llu}", after->drive[at].free);
  else strbuf_append(&body, "null}");
  free(after);
  log_line("probe uninstall-install %s on %s: %d s, app folder %s, appmeta %s", title_id, drives->drive[at].id, s,
           tree_exists(app) ? "left" : "removed", tree_exists(meta) ? "left" : "removed");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}
