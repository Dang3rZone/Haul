/* The PC or NAS library (#67): one SMB share, reached with libsmb2 (LGPL-2.1), read only for now. Its settings,
 * the password included, live in /data/haul/library: Files and the tree walker never touch that file, and no
 * answer carries the password, only whether one is set. Every SMB call runs on a thread of its own with a
 * bigger stack, since libsmb2's stack use is unknown and request threads have about 64 KB. */
#include "library.h"

#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include <smb2/smb2.h>
#include <smb2/libsmb2.h>

#include "games.h"
#include "log.h"
#include "meta.h"
#include "tree.h"

#define SETTINGS "/data/haul/library"
#define FIELD_MAX 256
#define STACK (256 * 1024)
#define TIMEOUT 10
#define PARAM_MAX (64 * 1024)
#define SIZES_MAX 128

typedef struct {
  char host[FIELD_MAX], share[FIELD_MAX], user[FIELD_MAX], pass[FIELD_MAX];
} settings_t;

typedef struct job job_t;
struct job {
  settings_t s;
  void (*work)(job_t *j, struct smb2_context *smb2);
  const char *name;  /* size and icon: the game's name in the share's top folder */
  const char *error; /* why the share failed: login, access, share, unreachable or failed */
  strbuf_t *out;     /* games: the list */
  unsigned char *icon; /* icon: the PNG, NULL when the game has none */
  size_t icon_len;
  uint64_t total, free, size;
  int space, sized;
};

/* Folder sizes by name, kept until the folder's modified time (in ns) changes. Cleared when the settings change. */
static struct {
  char name[FIELD_MAX];
  uint64_t mtime, size;
} sizes[SIZES_MAX];
static size_t sizes_next;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;

static void
settings_path(char *out) {
  snprintf(out, PATH_MAX, "%s" SETTINGS, drives_root_prefix());
}

int
library_is_settings(const char *path) {
  char file[PATH_MAX];
  size_t len;

  settings_path(file);
  len = strlen(file);
  return !strncmp(path, file, len) && (!path[len] || !strcmp(path + len, ".tmp"));
}

static char *
field(settings_t *s, const char *key) {
  return !strcmp(key, "host") ? s->host : !strcmp(key, "share") ? s->share : !strcmp(key, "user") ? s->user : !strcmp(key, "pass") ? s->pass : NULL;
}

/* -1 when no library is set. */
static int
load(settings_t *s) {
  char file[PATH_MAX], line[FIELD_MAX + 8], *value, *to;
  FILE *f;

  memset(s, 0, sizeof(*s));
  settings_path(file);
  if(!(f = fopen(file, "r"))) return -1;
  while(fgets(line, sizeof(line), f)) {
    if(!(value = strchr(line, '='))) continue;
    *value++ = 0;
    value[strcspn(value, "\n")] = 0;
    if((to = field(s, line))) snprintf(to, FIELD_MAX, "%s", value);
  }
  fclose(f);
  return s->host[0] && s->share[0] ? 0 : -1;
}

static int
save(const settings_t *s) {
  char file[PATH_MAX];
  strbuf_t body = {0};
  int ret;

  snprintf(file, sizeof(file), "%s/data/haul", drives_root_prefix());
  mkdir(file, 0777);
  settings_path(file);
  strbuf_appendf(&body, "host=%s\nshare=%s\nuser=%s\npass=%s\n", s->host, s->share, s->user, s->pass);
  ret = body.failed ? -1 : tree_write_file(file, body.data, body.len, 0600);
  if(body.data) memset(body.data, 0, body.len);
  strbuf_free(&body);
  return ret;
}

static void
forget_sizes(void) {
  pthread_mutex_lock(&lock);
  memset(sizes, 0, sizeof(sizes));
  sizes_next = 0;
  pthread_mutex_unlock(&lock);
}

static const char *
failure(struct smb2_context *smb2) {
  switch((uint32_t)smb2_get_nterror(smb2)) {
  case SMB2_STATUS_LOGON_FAILURE:
  case SMB2_STATUS_WRONG_PASSWORD:
  case SMB2_STATUS_NO_SUCH_USER:
  case SMB2_STATUS_PASSWORD_EXPIRED:
  case SMB2_STATUS_ACCOUNT_DISABLED:
    return "login";
  case SMB2_STATUS_ACCESS_DENIED:
    return "access";
  case SMB2_STATUS_BAD_NETWORK_NAME:
    return "share";
  case 0:
    return "unreachable";
  default:
    return "failed";
  }
}

static void *
connect_and_work(void *arg) {
  job_t *j = arg;
  struct smb2_context *smb2 = smb2_init_context();

  if(!smb2) {
    j->error = "failed";
    return NULL;
  }
  smb2_set_security_mode(smb2, SMB2_NEGOTIATE_SIGNING_ENABLED);
  smb2_set_timeout(smb2, TIMEOUT);
  if(j->s.pass[0]) smb2_set_password(smb2, j->s.pass);
  if(smb2_connect_share(smb2, j->s.host, j->s.share, j->s.user[0] ? j->s.user : NULL) < 0) {
    j->error = failure(smb2);
  } else {
    j->work(j, smb2);
    smb2_disconnect_share(smb2);
  }
  smb2_destroy_context(smb2);
  return NULL;
}

static void
run(job_t *j) {
  pthread_attr_t attr;
  pthread_t thread;

  pthread_attr_init(&attr);
  pthread_attr_setstacksize(&attr, STACK);
  if(pthread_create(&thread, &attr, connect_and_work, j)) j->error = "failed";
  else pthread_join(thread, NULL);
  pthread_attr_destroy(&attr);
}

/* Opens the share's top folder, which fails when the user lacks rights on the folder itself, and reads its
 * space. */
static void
check(job_t *j, struct smb2_context *smb2) {
  struct smb2dir *dir = smb2_opendir(smb2, "");
  struct smb2_statvfs v;

  if(!dir) {
    j->error = failure(smb2);
    return;
  }
  smb2_closedir(smb2, dir);
  if(!smb2_statvfs(smb2, "", &v)) {
    j->total = (uint64_t)v.f_bsize * v.f_blocks;
    j->free = (uint64_t)v.f_bsize * v.f_bavail;
    j->space = 1;
  }
}

static enum MHD_Result
send_settings(struct MHD_Connection *conn, const job_t *j) {
  strbuf_t body = {0};

  strbuf_append(&body, "{\"library\":{\"host\":");
  strbuf_append_json_string(&body, j->s.host);
  strbuf_append(&body, ",\"share\":");
  strbuf_append_json_string(&body, j->s.share);
  strbuf_append(&body, ",\"user\":");
  strbuf_append_json_string(&body, j->s.user);
  strbuf_appendf(&body, ",\"password\":%s,\"error\":", j->s.pass[0] ? "true" : "false");
  if(j->error) strbuf_append_json_string(&body, j->error);
  else strbuf_append(&body, "null");
  if(j->space) strbuf_appendf(&body, ",\"total\":%llu,\"free\":%llu}}", (unsigned long long)j->total, (unsigned long long)j->free);
  else strbuf_append(&body, ",\"total\":null,\"free\":null}}");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

enum MHD_Result
api_library(struct MHD_Connection *conn, const drives_t *drives) {
  job_t j = {.work = check};
  strbuf_t body = {0};

  (void)drives;
  if(load(&j.s)) {
    strbuf_append(&body, "{\"library\":null}");
    return http_send_json(conn, MHD_HTTP_OK, &body);
  }
  run(&j);
  return send_settings(conn, &j);
}

static int
valid(const char *value, int name) {
  size_t len = strlen(value);

  return len < FIELD_MAX && !strchr(value, '\n') && !strchr(value, '\r') && (!name || (len && !strpbrk(value, "/\\")));
}

/* The settings a test or save asks for. Without X-Library-Pass the saved password is kept, but only for the same
 * address, share and user, so it's never sent to a server someone else typed in. */
static int
requested(struct MHD_Connection *conn, settings_t *s) {
  const char *keys[] = {"host", "share", "user"};
  const char *pass = MHD_lookup_connection_value(conn, MHD_HEADER_KIND, "X-Library-Pass");
  settings_t saved;

  memset(s, 0, sizeof(*s));
  for(int i = 0; i < 3; i++) {
    const char *value = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, keys[i]);
    if(!value || !valid(value, i < 2)) return -1;
    snprintf(field(s, keys[i]), FIELD_MAX, "%s", value);
  }
  if(pass) {
    if(!valid(pass, 0)) return -1;
    snprintf(s->pass, FIELD_MAX, "%s", pass);
  } else if(!load(&saved) && !strcmp(saved.host, s->host) && !strcmp(saved.share, s->share) && !strcmp(saved.user, s->user)) {
    memcpy(s->pass, saved.pass, FIELD_MAX);
  }
  return 0;
}

static enum MHD_Result
test_or_save(struct MHD_Connection *conn, int keep) {
  job_t j = {.work = check};

  if(requested(conn, &j.s)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad settings");
  run(&j);
  if(j.error) return http_send_error(conn, MHD_HTTP_BAD_GATEWAY, j.error);
  if(keep) {
    if(save(&j.s)) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "could not save " SETTINGS);
    forget_sizes();
    log_line("library: saved //%s/%s as %s", j.s.host, j.s.share, j.s.user[0] ? j.s.user : "guest");
  }
  return send_settings(conn, &j);
}

enum MHD_Result
api_library_test(struct MHD_Connection *conn, const drives_t *drives) {
  (void)drives;
  return test_or_save(conn, 0);
}

enum MHD_Result
api_library_save(struct MHD_Connection *conn, const drives_t *drives) {
  (void)drives;
  return test_or_save(conn, 1);
}

enum MHD_Result
api_library_remove(struct MHD_Connection *conn, const drives_t *drives) {
  char file[PATH_MAX];
  strbuf_t body = {0};

  (void)drives;
  settings_path(file);
  if(unlink(file)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "no library");
  forget_sizes();
  log_line("library: removed");
  strbuf_append(&body, "{\"library\":null}");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

/* Whether `path` on the share is a regular file. */
static int
is_file(struct smb2_context *smb2, const char *path, struct smb2_stat_64 *st) {
  return smb2_stat(smb2, path, st) >= 0 && st->smb2_type == SMB2_TYPE_FILE;
}

/* Reads a folder game's sce_sys/param.json over the share. -1 when it has none or it can't be read. */
static int
param_json(struct smb2_context *smb2, const char *folder, char *title_id, char *name, char *version) {
  char path[FIELD_MAX + 32];
  struct smb2_stat_64 st;
  struct smb2fh *fh;
  char *json;
  int len;

  snprintf(path, sizeof(path), "%s/eboot.bin", folder);
  if(!is_file(smb2, path, &st)) return -1;
  snprintf(path, sizeof(path), "%s/sce_sys/param.json", folder);
  if(!(fh = smb2_open(smb2, path, O_RDONLY))) return -1;
  if((json = malloc(PARAM_MAX + 1)) && (len = smb2_pread(smb2, fh, (uint8_t *)json, PARAM_MAX, 0)) >= 0) {
    json[len] = 0;
    meta_param_json_text(json, title_id, name, version);
  }
  smb2_close(smb2, fh);
  free(json);
  return name[0] ? 0 : -1;
}

/* A file on the share, read like a local one by the package reader. */
typedef struct {
  struct smb2_context *smb2;
  struct smb2fh *fh;
} share_file_t;

/* smb2_pread until `len` bytes or the end of the file, since one read can bring back less. */
static size_t
share_read(void *file, unsigned long long offset, void *buf, size_t len) {
  share_file_t *f = file;
  size_t got = 0;
  int n;

  while(got < len && (n = smb2_pread(f->smb2, f->fh, (uint8_t *)buf + got, len - got, offset + got)) > 0) got += n;
  return got;
}

/* A package's title ID, name, version, DLC or update and whether it has an icon, from its header over the share.
 * Left empty when it can't be read. */
static void
package(struct smb2_context *smb2, const char *file, char *title_id, char *name, char *version, int *dlc, int *update, int *icon) {
  share_file_t f = {smb2, smb2_open(smb2, file, O_RDONLY)};
  meta_file_t reader = {share_read, &f};
  char content_id[META_CONTENT_ID_MAX];

  if(!f.fh) return;
  if(!meta_package_read(&reader, content_id, dlc, update, name, version, icon)) games_title_id(content_id, title_id);
  smb2_close(smb2, f.fh);
}

/* Lists the games in the share's top folder: folder games named by their param.json, packages by their header,
 * images by their file name (and a package whose header can't be read). */
static void
list(job_t *j, struct smb2_context *smb2) {
  struct smb2dir *dir = smb2_opendir(smb2, "");
  struct smb2dirent *e;
  int n = 0;

  if(!dir) {
    j->error = failure(smb2);
    return;
  }
  strbuf_append(j->out, "{\"games\":[");
  while((e = smb2_readdir(smb2, dir))) {
    char title_id[16] = "", name[META_NAME_MAX] = "", version[META_VERSION_MAX] = "", path[3 * FIELD_MAX + 16];
    const char *kind = NULL;
    struct smb2_stat_64 st;
    int dlc = 0, update = 0, icon = 0;

    if(e->name[0] == '.' || strlen(e->name) >= FIELD_MAX) continue;
    if(e->st.smb2_type == SMB2_TYPE_DIRECTORY) {
      if(param_json(smb2, e->name, title_id, name, version)) continue;
      kind = "folder";
      snprintf(path, sizeof(path), "%s/sce_sys/icon0.png", e->name);
      icon = is_file(smb2, path, &st);
    } else if(e->st.smb2_type == SMB2_TYPE_FILE && (kind = games_file_kind(e->name)) && strcmp(kind, "payload")) {
      if(!strcmp(kind, "package")) package(smb2, e->name, title_id, name, version, &dlc, &update, &icon);
      if(!title_id[0]) games_title_id(e->name, title_id);
      if(!name[0]) snprintf(name, sizeof(name), "%s", e->name);
    } else {
      continue;
    }
    strbuf_appendf(j->out, "%s{\"drive\":\"library\",\"kind\":\"%s\",\"name\":", n++ ? "," : "", kind);
    strbuf_append_json_string(j->out, name);
    strbuf_append(j->out, ",\"titleId\":");
    if(title_id[0]) strbuf_append_json_string(j->out, title_id);
    else strbuf_append(j->out, "null");
    strbuf_append(j->out, ",\"path\":");
    snprintf(path, sizeof(path), "smb://%s/%s/%s", j->s.host, j->s.share, e->name);
    strbuf_append_json_string(j->out, path);
    strbuf_appendf(j->out, ",\"icon\":%s", icon ? "true" : "false");
    if(version[0]) {
      strbuf_append(j->out, ",\"version\":");
      strbuf_append_json_string(j->out, version);
    }
    if(dlc) strbuf_append(j->out, ",\"dlc\":true");
    if(update) strbuf_append(j->out, ",\"update\":true");
    if(e->st.smb2_type == SMB2_TYPE_FILE) strbuf_appendf(j->out, ",\"size\":%llu}", (unsigned long long)e->st.smb2_size);
    else strbuf_append(j->out, ",\"size\":null}");
  }
  strbuf_append(j->out, "]}");
  smb2_closedir(smb2, dir);
}

enum MHD_Result
api_library_games(struct MHD_Connection *conn, const drives_t *drives) {
  strbuf_t body = {0};
  job_t j = {.work = list, .out = &body};

  (void)drives;
  if(load(&j.s)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "no library");
  run(&j);
  if(j.error) {
    strbuf_free(&body);
    return http_send_error(conn, MHD_HTTP_BAD_GATEWAY, j.error);
  }
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

static int
cached(const char *name, uint64_t mtime, uint64_t *size) {
  int hit = 0;

  pthread_mutex_lock(&lock);
  for(size_t i = 0; i < SIZES_MAX && !hit; i++) {
    if((hit = sizes[i].name[0] && sizes[i].mtime == mtime && !strcmp(sizes[i].name, name))) *size = sizes[i].size;
  }
  pthread_mutex_unlock(&lock);
  return hit;
}

static void
remember(const char *name, uint64_t mtime, uint64_t size) {
  pthread_mutex_lock(&lock);
  snprintf(sizes[sizes_next].name, FIELD_MAX, "%s", name);
  sizes[sizes_next].mtime = mtime;
  sizes[sizes_next].size = size;
  sizes_next = (sizes_next + 1) % SIZES_MAX;
  pthread_mutex_unlock(&lock);
}

/* A file's size, or a folder's regular files added up, walked with a queue (no recursion). A folder is measured
 * once until its own modified time changes: a change deeper inside doesn't show until then. */
static void
measure(job_t *j, struct smb2_context *smb2) {
  tree_list_t folders = {0};
  struct smb2_stat_64 st;
  uint64_t size = 0, mtime;
  int ok;

  if(smb2_stat(smb2, j->name, &st) < 0) {
    j->error = failure(smb2);
    return;
  }
  if(st.smb2_type != SMB2_TYPE_DIRECTORY) {
    j->size = st.smb2_size;
    j->sized = 1;
    return;
  }
  mtime = st.smb2_mtime * 1000000000ULL + st.smb2_mtime_nsec;
  if((j->sized = cached(j->name, mtime, &j->size))) return;
  ok = !tree_list_push(&folders, j->name);
  for(size_t i = 0; ok && i < folders.count; i++) {
    struct smb2dir *dir = smb2_opendir(smb2, folders.items[i]);
    struct smb2dirent *e;

    if(!(ok = dir != NULL)) break;
    while(ok && (e = smb2_readdir(smb2, dir))) {
      char path[PATH_MAX];

      if(!strcmp(e->name, ".") || !strcmp(e->name, "..")) continue;
      if(e->st.smb2_type == SMB2_TYPE_FILE) size += e->st.smb2_size;
      else if(e->st.smb2_type == SMB2_TYPE_DIRECTORY)
        ok = snprintf(path, sizeof(path), "%s/%s", folders.items[i], e->name) < (int)sizeof(path) && !tree_list_push(&folders, path);
    }
    smb2_closedir(smb2, dir);
  }
  tree_list_clear(&folders);
  if(ok) {
    remember(j->name, mtime, size);
    j->size = size;
    j->sized = 1;
  }
}

/* Takes the game a size or icon request names: one of the share's top folder entries, as `smb://<host>/<share>/<name>`.
 * Sends the error and returns -1 for anything else. */
static int
game_arg(struct MHD_Connection *conn, job_t *j, enum MHD_Result *ret) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  char base[3 * FIELD_MAX];

  if(load(&j->s)) {
    *ret = http_send_error(conn, MHD_HTTP_NOT_FOUND, "no library");
    return -1;
  }
  snprintf(base, sizeof(base), "smb://%s/%s/", j->s.host, j->s.share);
  j->name = path && !strncmp(path, base, strlen(base)) ? path + strlen(base) : NULL;
  if(!j->name || !valid(j->name, 1) || !strcmp(j->name, ".") || !strcmp(j->name, "..")) {
    *ret = http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
    return -1;
  }
  return 0;
}

/* GET /api/library/size?path=smb://<host>/<share>/<name>: one game in the share's top folder. size is null when
 * something below couldn't be read. */
enum MHD_Result
api_library_size(struct MHD_Connection *conn, const drives_t *drives) {
  job_t j = {.work = measure};
  strbuf_t body = {0};
  enum MHD_Result ret;

  (void)drives;
  if(game_arg(conn, &j, &ret)) return ret;
  run(&j);
  if(j.error) return http_send_error(conn, MHD_HTTP_BAD_GATEWAY, j.error);
  if(j.sized) strbuf_appendf(&body, "{\"size\":%llu}", (unsigned long long)j.size);
  else strbuf_append(&body, "{\"size\":null}");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

/* A game's icon: a package's icon entry, or a folder's sce_sys/icon0.png, at most ICON_MAX bytes. */
static void
read_icon(job_t *j, struct smb2_context *smb2) {
  const char *kind = games_file_kind(j->name);
  char path[FIELD_MAX + 32];
  struct smb2_stat_64 st;
  share_file_t f = {smb2, NULL};
  meta_file_t reader = {share_read, &f};

  if(kind && !strcmp(kind, "package")) {
    if(!(f.fh = smb2_open(smb2, j->name, O_RDONLY))) return;
    j->icon = meta_package_icon_read(&reader, &j->icon_len);
  } else {
    snprintf(path, sizeof(path), "%s/sce_sys/icon0.png", j->name);
    if(kind || !is_file(smb2, path, &st) || !st.smb2_size || st.smb2_size > ICON_MAX || !(f.fh = smb2_open(smb2, path, O_RDONLY))) return;
    if((j->icon = malloc(st.smb2_size)) && (j->icon_len = share_read(&f, 0, j->icon, st.smb2_size)) != st.smb2_size) {
      free(j->icon);
      j->icon = NULL;
    }
  }
  smb2_close(smb2, f.fh);
}

enum MHD_Result
api_library_icon(struct MHD_Connection *conn, const drives_t *drives) {
  job_t j = {.work = read_icon};
  enum MHD_Result ret;

  (void)drives;
  if(game_arg(conn, &j, &ret)) return ret;
  run(&j);
  if(j.error) {
    free(j.icon);
    return http_send_error(conn, MHD_HTTP_BAD_GATEWAY, j.error);
  }
  if(!j.icon) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  return http_send_png(conn, j.icon, j.icon_len);
}
