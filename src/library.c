/* The PC or NAS library (#67): one SMB share, reached with libsmb2 (LGPL-2.1). Games move to and from it like
 * any drive, through a hidden temp (see the moves at the end). Its settings,
 * the password included, live in /data/haul/library: Files and the tree walker never touch that file, and no
 * answer carries the password, only whether one is set. Every SMB call runs on a thread of its own with a
 * bigger stack, since libsmb2's stack use is unknown and request threads have about 64 KB. */
#include "library.h"

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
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
#define TIMEOUT 30                    /* seconds a request may take: a NAS spinning up its drives (#244) */
#define PARAM_MAX (64 * 1024)
#define SIZES_MAX 128
#define DEPTH 8                       /* requests in flight while copying: the probe's speed (#67) */
#define CHUNK_MAX (4 * 1024 * 1024)   /* bytes a request */
#define TEMP_PREFIX ".haul-"
#define TEMP_NOTE "/data/haul/library-temp"

typedef struct {
  char host[FIELD_MAX], share[FIELD_MAX], user[FIELD_MAX], pass[FIELD_MAX];
} settings_t;

typedef struct job job_t;

/* One request in flight: which buffer, and the part of the file it carries. */
typedef struct {
  job_t *j;
  int i;
  uint64_t at;
  uint32_t len;
} slot_t;

/* A file copied to or from the share with DEPTH requests in flight. */
typedef struct {
  struct smb2_context *smb2;
  struct smb2fh *fh;
  int fd, write, pending;
  uint32_t chunk;
  uint64_t next, total;
  unsigned char *buf[DEPTH];
  slot_t slot[DEPTH];
} pipe_t;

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
  /* Moves: the console side (the item moved in, or the temp copied out into), the temp on the share, what was
   * measured, the share's top folder names, the copy and 0 or a negative errno. */
  const char *local, *temp;
  unsigned long long cluster;
  tree_size_t tree;
  tree_list_t *names;
  library_step_t step;
  void *ctx;
  pipe_t pipe;
  int err, temp_left;
};
/* A move to the share is running, so the noted temp is in use. */
static int moving;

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

typedef int (*share_visit_t)(struct smb2_context *smb2, const char *path, const struct smb2_stat_64 *st, void *ctx);

/* Walks `root` on the share (`st` its stat) without recursion: `root` first, then breadth first, folders before what
 * they hold. `folders`, when given, gets every folder, parents first. Returns what `visit` returned to stop it
 * (nonzero), -1 when a folder couldn't be listed or a path didn't fit, else 0. */
static int
share_walk(struct smb2_context *smb2, const char *root, const struct smb2_stat_64 *st, share_visit_t visit, void *ctx,
           tree_list_t *folders) {
  tree_list_t own = {0}, *list = folders ? folders : &own;
  int ret = visit(smb2, root, st, ctx);

  if(!ret && st->smb2_type == SMB2_TYPE_DIRECTORY && tree_list_push(list, root)) ret = -1;
  for(size_t i = 0; !ret && st->smb2_type == SMB2_TYPE_DIRECTORY && i < list->count; i++) {
    struct smb2dir *dir = smb2_opendir(smb2, list->items[i]);
    struct smb2dirent *e;

    if(!dir) {
      ret = -1;
      break;
    }
    while(!ret && (e = smb2_readdir(smb2, dir))) {
      char path[PATH_MAX];

      if(!strcmp(e->name, ".") || !strcmp(e->name, "..")) continue;
      if(snprintf(path, sizeof(path), "%s/%s", list->items[i], e->name) >= (int)sizeof(path)) ret = -1;
      else if(!(ret = visit(smb2, path, &e->st, ctx)) && e->st.smb2_type == SMB2_TYPE_DIRECTORY && tree_list_push(list, path)) ret = -1;
    }
    smb2_closedir(smb2, dir);
  }
  tree_list_clear(&own);
  return ret;
}

static int
remove_file(struct smb2_context *smb2, const char *path, const struct smb2_stat_64 *st, void *ctx) {
  (void)ctx;
  return st->smb2_type != SMB2_TYPE_DIRECTORY && smb2_unlink(smb2, path) < 0;
}

/* Removes a file or a folder tree on the share: files during the walk, then folders deepest first. 0 when it's
 * gone, or was never there. */
static int
share_remove(struct smb2_context *smb2, const char *path) {
  tree_list_t folders = {0};
  struct smb2_stat_64 st;
  int ret = smb2_stat(smb2, path, &st);

  if(ret < 0) return ret == -ENOENT ? 0 : -1;
  ret = share_walk(smb2, path, &st, remove_file, NULL, &folders) ? -1 : 0;
  for(size_t i = folders.count; !ret && i-- > 0;) ret = smb2_rmdir(smb2, folders.items[i]) < 0 ? -1 : 0;
  tree_list_clear(&folders);
  return ret;
}

/* Notes the share temp a move writes (`smb://<host>/<share>/.haul-<id>`), or clears the note (NULL). A note left
 * behind (the network went before the temp could be removed) is cleaned on the next connection to that share. */
static void
note_temp(const char *temp) {
  char file[PATH_MAX];

  snprintf(file, sizeof(file), "%s" TEMP_NOTE, drives_root_prefix());
  if(!temp) unlink(file);
  else tree_write_file(file, temp, strlen(temp), 0600);
}

static void
clean_noted(const settings_t *s, struct smb2_context *smb2) {
  char file[PATH_MAX], text[3 * FIELD_MAX + 32] = "", base[3 * FIELD_MAX];
  const char *name;
  FILE *f;
  int busy;

  pthread_mutex_lock(&lock);
  busy = moving;
  pthread_mutex_unlock(&lock);
  snprintf(file, sizeof(file), "%s" TEMP_NOTE, drives_root_prefix());
  if(busy || !(f = fopen(file, "r"))) return;
  if(!fgets(text, sizeof(text), f)) text[0] = 0;
  fclose(f);
  snprintf(base, sizeof(base), "smb://%s/%s/", s->host, s->share);
  /* Another share's temp waits for that share. */
  if(strncmp(text, base, strlen(base))) return;
  name = text + strlen(base);
  /* Only ever a hidden temp in the top folder, whatever the file holds. */
  if(strncmp(name, TEMP_PREFIX, strlen(TEMP_PREFIX)) || strchr(name, '/')) return note_temp(NULL);
  if(share_remove(smb2, name)) return;
  log_line("library: removed the unfinished copy %s", text);
  note_temp(NULL);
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
    clean_noted(&j->s, smb2);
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

typedef struct {
  unsigned long long cluster;
  tree_size_t *size;
} count_t;

/* Counts an entry as tree_measure does: a file in whole clusters, anything else one cluster. */
static int
count(struct smb2_context *smb2, const char *path, const struct smb2_stat_64 *st, void *ctx) {
  count_t *c = ctx;
  int file = st->smb2_type == SMB2_TYPE_FILE;

  (void)smb2;
  (void)path;
  c->size->need += file ? (st->smb2_size + c->cluster - 1) / c->cluster * c->cluster : c->cluster;
  c->size->bytes += file ? st->smb2_size : 0;
  c->size->files += file;
  if(file && st->smb2_size > c->size->largest) c->size->largest = st->smb2_size;
  return 0;
}

/* A file's size, or a folder's regular files added up, walked with a queue (no recursion). A folder is measured
 * once until its own modified time changes: a change deeper inside doesn't show until then. */
static void
measure(job_t *j, struct smb2_context *smb2) {
  struct smb2_stat_64 st;
  tree_size_t size = {0};
  count_t c = {4096, &size};
  uint64_t mtime;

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
  if(!share_walk(smb2, j->name, &st, count, &c, NULL)) {
    remember(j->name, mtime, size.bytes);
    j->size = size.bytes;
    j->sized = 1;
  }
}

/* The game `path` names: one of the saved share's top folder entries, as `smb://<host>/<share>/<name>`. */
static int
game_name(job_t *j, const char *path) {
  char base[3 * FIELD_MAX];

  snprintf(base, sizeof(base), "smb://%s/%s/", j->s.host, j->s.share);
  j->name = path && !strncmp(path, base, strlen(base)) ? path + strlen(base) : NULL;
  return !j->name || !valid(j->name, 1) || !strcmp(j->name, ".") || !strcmp(j->name, "..") ? -1 : 0;
}

/* Takes the game a size or icon request names: one of the share's top folder entries, as `smb://<host>/<share>/<name>`.
 * Sends the error and returns -1 for anything else. */
static int
game_arg(struct MHD_Connection *conn, job_t *j, enum MHD_Result *ret) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");

  if(load(&j->s)) {
    *ret = http_send_error(conn, MHD_HTTP_NOT_FOUND, "no library");
    return -1;
  }
  if(game_name(j, path)) {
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

/* Moves (#67 PR 2): a game goes to the share's top folder or comes back from it like any move. Into the share it's
 * copied into a hidden .haul-<task id> there, flushed and renamed into place, out of it into the console's temp,
 * which tasks.c renames. Each file goes with DEPTH requests in flight (the probe measured about gigabit's limit
 * that way). Links aren't copied: a share can't hold them, and games have none. */

/* Reads or writes all of `len` bytes at `at` of a console file. 0, or a negative errno. */
static int
local_io(int fd, unsigned char *buf, size_t len, uint64_t at, int write) {
  for(size_t done = 0; done < len;) {
    ssize_t n = write ? pwrite(fd, buf + done, len - done, (off_t)(at + done)) : pread(fd, buf + done, len - done, (off_t)(at + done));

    if(n <= 0) return n ? -errno : -EIO;
    done += (size_t)n;
  }
  return 0;
}

static void issue(job_t *j, int i);

static void
transferred(struct smb2_context *smb2, int status, void *data, void *cb_data) {
  slot_t *s = cb_data;
  job_t *j = s->j;
  pipe_t *p = &j->pipe;

  (void)smb2;
  (void)data;
  p->pending--;
  if(j->err) return;
  if(status < 0 || (uint32_t)status != s->len) {
    j->err = status < 0 ? status : -EIO;
    return;
  }
  if(!p->write && (j->err = local_io(p->fd, p->buf[s->i], s->len, s->at, 1))) return;
#ifndef __PROSPERO__
  /* Lets the Linux tests hold a copy running until they cancel it: HAUL_SLOW_COPY milliseconds a request. */
  if(getenv("HAUL_SLOW_COPY")) usleep(atoi(getenv("HAUL_SLOW_COPY")) * 1000);
#endif
  if(j->step(j->ctx, s->len)) {
    j->err = -ECANCELED;
    return;
  }
  issue(j, s->i);
}

/* Sends the file's next part through slot `i`, read from the console file first when writing to the share. */
static void
issue(job_t *j, int i) {
  pipe_t *p = &j->pipe;
  slot_t *s = &p->slot[i];
  int r;

  if(j->err || p->next >= p->total) return;
  s->j = j;
  s->i = i;
  s->at = p->next;
  s->len = p->total - p->next < p->chunk ? (uint32_t)(p->total - p->next) : p->chunk;
  if(p->write && (j->err = local_io(p->fd, p->buf[i], s->len, s->at, 0))) return;
  r = p->write ? smb2_pwrite_async(p->smb2, p->fh, p->buf[i], s->len, s->at, transferred, s)
               : smb2_pread_async(p->smb2, p->fh, p->buf[i], s->len, s->at, transferred, s);
  if(r < 0) {
    j->err = r;
    return;
  }
  p->next += s->len;
  p->pending++;
}

/* Copies one file between the console (`fd`) and the share (`path`), to the share when `write`, flushed at the
 * end. 0, or a negative errno in j->err. */
static int
pipe_file(job_t *j, struct smb2_context *smb2, int fd, const char *path, uint64_t size, int write) {
  pipe_t *p = &j->pipe;
  uint32_t most = write ? smb2_get_max_write_size(smb2) : smb2_get_max_read_size(smb2);
  struct pollfd pfd;

  if(!(p->fh = smb2_open(smb2, path, write ? O_WRONLY | O_CREAT | O_EXCL : O_RDONLY))) return j->err = -EIO;
  p->smb2 = smb2;
  p->fd = fd;
  p->write = write;
  p->chunk = most && most < CHUNK_MAX ? most : CHUNK_MAX;
  p->next = 0;
  p->total = size;
  for(int i = 0; i < DEPTH; i++) issue(j, i);
  while(p->pending) {
    pfd.fd = smb2_get_fd(smb2);
    pfd.events = smb2_which_events(smb2);
    pfd.revents = 0;
    /* A cut network ends here: libsmb2 times the requests out after TIMEOUT seconds. */
    if(poll(&pfd, 1, 1000) < 0 || smb2_service(smb2, pfd.revents) < 0) {
      if(!j->err) j->err = -ETIMEDOUT;
      break;
    }
  }
  if(!j->err && write && smb2_fsync(smb2, p->fh) < 0) j->err = -EIO;
  smb2_close(smb2, p->fh);
  if(!j->err && !write && fsync(fd)) j->err = -errno;
  return j->err;
}

typedef struct {
  job_t *j;
  struct smb2_context *smb2;
  size_t src_len; /* What follows the console item's path is the same below the temp. */
} copy_in_t;

/* Copies one entry of the console item into the share temp. Folders come before what they hold. */
static int
copy_in_entry(const char *path, const struct stat *st, void *ctx) {
  copy_in_t *c = ctx;
  job_t *j = c->j;
  char dst[PATH_MAX];
  int fd, r;

  if(snprintf(dst, sizeof(dst), "%s%s", j->temp, path + c->src_len) >= (int)sizeof(dst)) return j->err = -ENAMETOOLONG, 1;
  if(S_ISDIR(st->st_mode)) return (r = smb2_mkdir(c->smb2, dst)) < 0 ? (j->err = r, 1) : 0;
  if(!S_ISREG(st->st_mode)) return 0;
  if((fd = open(path, O_RDONLY)) < 0) return j->err = -errno, 1;
  pipe_file(j, c->smb2, fd, dst, (uint64_t)st->st_size, 1);
  close(fd);
  return j->err ? 1 : 0;
}

static void
copy_in(job_t *j, struct smb2_context *smb2) {
  copy_in_t c = {j, smb2, strlen(j->local)};
  int r;

  /* Task ids start again at 1 with each start, so an older temp of this name may be there. */
  if(share_remove(smb2, j->temp)) {
    j->err = -EIO;
    j->temp_left = 1;
    return;
  }
  if(tree_walk(j->local, copy_in_entry, NULL, &c) && !j->err) j->err = -EIO;
  if(!j->err && (r = smb2_rename(smb2, j->temp, j->name)) < 0) j->err = r;
  if(j->err) j->temp_left = share_remove(smb2, j->temp) != 0;
}

/* Copies one entry of the share's game into the console temp. Folders come before what they hold. */
static int
copy_out_entry(struct smb2_context *smb2, const char *path, const struct smb2_stat_64 *st, void *ctx) {
  job_t *j = ctx;
  char dst[PATH_MAX];
  int fd;

  if(snprintf(dst, sizeof(dst), "%s%s", j->local, path + strlen(j->name)) >= (int)sizeof(dst)) return j->err = -ENAMETOOLONG, 1;
  if(st->smb2_type == SMB2_TYPE_DIRECTORY) return mkdir(dst, 0777) ? (j->err = -errno, 1) : 0;
  if(st->smb2_type != SMB2_TYPE_FILE) return 0;
  if((fd = open(dst, O_WRONLY | O_CREAT | O_EXCL, 0666)) < 0) return j->err = -errno, 1;
  pipe_file(j, smb2, fd, path, st->smb2_size, 0);
  if(close(fd) && !j->err) j->err = -errno;
  return j->err ? 1 : 0;
}

static void
copy_out(job_t *j, struct smb2_context *smb2) {
  struct smb2_stat_64 st;
  int r;

  if((r = smb2_stat(smb2, j->name, &st)) < 0) j->err = r;
  else if(share_walk(smb2, j->name, &st, copy_out_entry, j, NULL) && !j->err) j->err = -EIO;
}

static void
remove_game(job_t *j, struct smb2_context *smb2) {
  if(share_remove(smb2, j->name)) j->err = -EIO;
}

static void
measure_game(job_t *j, struct smb2_context *smb2) {
  struct smb2_stat_64 st;
  count_t c = {j->cluster, &j->tree};

  if(smb2_stat(smb2, j->name, &st) < 0) j->error = failure(smb2);
  else if(share_walk(smb2, j->name, &st, count, &c, NULL)) j->err = -EIO;
}

/* The share's free space, cluster size and top folder names. */
static void
space(job_t *j, struct smb2_context *smb2) {
  struct smb2_statvfs v;
  struct smb2dir *dir;
  struct smb2dirent *e;

  if(smb2_statvfs(smb2, "", &v) || !(dir = smb2_opendir(smb2, ""))) {
    j->error = failure(smb2);
    return;
  }
  j->free = (uint64_t)v.f_bsize * v.f_bavail;
  j->cluster = v.f_bsize;
  while((e = smb2_readdir(smb2, dir))) {
    if(strcmp(e->name, ".") && strcmp(e->name, "..") && tree_list_push(j->names, e->name)) j->error = "failed";
  }
  smb2_closedir(smb2, dir);
}

int
library_is_path(const char *path) {
  return !strncmp(path, "smb://", 6);
}

int
library_check_path(const char *path, int root) {
  char base[3 * FIELD_MAX];
  job_t j;

  memset(&j, 0, sizeof(j));
  if(load(&j.s)) return -1;
  if(!root) return game_name(&j, path);
  snprintf(base, sizeof(base), "smb://%s/%s", j.s.host, j.s.share);
  return strcmp(path, base) ? -1 : 0;
}

/* Runs `work` for the game `path` names. "no library" or "bad path" when there's none, else the share's failure
 * or NULL. */
static const char *
run_for(job_t *j, const char *path) {
  if(load(&j->s)) return "no library";
  if(game_name(j, path)) return "bad path";
  run(j);
  return j->error;
}

const char *
library_measure(const char *path, unsigned long long cluster, tree_size_t *size) {
  job_t j;
  const char *error;

  memset(&j, 0, sizeof(j));
  j.work = measure_game;
  j.cluster = cluster;
  if((error = run_for(&j, path))) return error;
  if(j.err) return "could not read the source";
  *size = j.tree;
  return NULL;
}

const char *
library_space(unsigned long long *avail, unsigned long long *cluster, tree_list_t *names) {
  job_t j;

  memset(&j, 0, sizeof(j));
  j.work = space;
  j.names = names;
  if(load(&j.s)) return "no library";
  run(&j);
  *avail = j.free;
  *cluster = j.cluster ? j.cluster : 4096;
  return j.error;
}

/* Runs a copy with its buffers, which outlive the thread: libsmb2 may still answer a request while it closes. */
static int
copy(job_t *j, const char *path, library_step_t step, void *ctx) {
  int i;

  j->step = step;
  j->ctx = ctx;
  for(i = 0; i < DEPTH && (j->pipe.buf[i] = malloc(CHUNK_MAX)); i++) {}
  /* Any failure to reach the share during a move reads as it no longer answering. */
  if(i < DEPTH) j->err = -ENOMEM;
  else if(run_for(j, path)) j->err = -EHOSTUNREACH;
  for(i = 0; i < DEPTH; i++) free(j->pipe.buf[i]);
  return j->err;
}

int
library_copy_in(const char *src, const char *dest, unsigned id, library_step_t step, void *ctx) {
  char temp[32], note[3 * FIELD_MAX + 32];
  job_t j;

  memset(&j, 0, sizeof(j));
  snprintf(temp, sizeof(temp), TEMP_PREFIX "%u", id);
  snprintf(note, sizeof(note), "%.*s/%s", (int)(strrchr(dest, '/') - dest), dest, temp);
  j.work = copy_in;
  j.local = src;
  j.temp = temp;
  pthread_mutex_lock(&lock);
  moving = 1;
  pthread_mutex_unlock(&lock);
  note_temp(note);
  copy(&j, dest, step, ctx);
  if(!j.temp_left) note_temp(NULL);
  pthread_mutex_lock(&lock);
  moving = 0;
  pthread_mutex_unlock(&lock);
  return j.err;
}

int
library_copy_out(const char *src, const char *temp, library_step_t step, void *ctx) {
  job_t j;

  memset(&j, 0, sizeof(j));
  j.work = copy_out;
  j.local = temp;
  return copy(&j, src, step, ctx);
}

int
library_remove(const char *path) {
  job_t j;

  memset(&j, 0, sizeof(j));
  j.work = remove_game;
  return run_for(&j, path) || j.err ? -1 : 0;
}

/* Probe (#250): a share file in the top folder streamed through pipes by a thread of its own (libsmb2 needs more
 * stack than a request thread has). The thread writes the file's size to `data` (8 bytes, 0 when it can't be
 * opened), reads the range to send from `ctl` (two u64, first and last byte), writes those bytes and closes. */
typedef struct {
  settings_t s;
  char name[FIELD_MAX];
  int data, ctl;
} stream_t;

static int
fd_io(int fd, void *buf, size_t len, int write_it) {
  for(size_t done = 0; done < len;) {
    ssize_t n = write_it ? write(fd, (char *)buf + done, len - done) : read(fd, (char *)buf + done, len - done);
    if(n <= 0) return -1;
    done += (size_t)n;
  }
  return 0;
}

static void *
stream_work(void *arg) {
  stream_t *st = arg;
  struct smb2_context *smb2 = smb2_init_context();
  struct smb2fh *fh = NULL;
  struct smb2_stat_64 info;
  uint64_t size = 0, range[2];
  uint8_t *buf = malloc(CHUNK_MAX);
  int connected = 0;

  if(smb2 && buf) {
    smb2_set_security_mode(smb2, SMB2_NEGOTIATE_SIGNING_ENABLED);
    smb2_set_timeout(smb2, TIMEOUT);
    if(st->s.pass[0]) smb2_set_password(smb2, st->s.pass);
    connected = smb2_connect_share(smb2, st->s.host, st->s.share, st->s.user[0] ? st->s.user : NULL) >= 0;
    if(connected && is_file(smb2, st->name, &info) && (fh = smb2_open(smb2, st->name, O_RDONLY))) size = info.smb2_size;
  }
  if(!fd_io(st->data, &size, sizeof(size), 1) && size && !fd_io(st->ctl, range, sizeof(range), 0)) {
    for(uint64_t at = range[0]; at <= range[1];) {
      int n = smb2_pread(smb2, fh, buf, (uint32_t)(range[1] - at + 1 < CHUNK_MAX ? range[1] - at + 1 : CHUNK_MAX), at);
      if(n <= 0 || fd_io(st->data, buf, (size_t)n, 1)) break;
      at += (uint64_t)n;
    }
  }
  if(fh) smb2_close(smb2, fh);
  if(connected) smb2_disconnect_share(smb2);
  if(smb2) smb2_destroy_context(smb2);
  free(buf);
  close(st->data);
  close(st->ctl);
  memset(&st->s, 0, sizeof(st->s));
  free(st);
  return NULL;
}

int
library_stream(const char *name, unsigned long long *size, int *ctl) {
  stream_t *st = calloc(1, sizeof(*st));
  int data[2] = {-1, -1}, control[2] = {-1, -1};
  pthread_attr_t attr;
  pthread_t thread;
  uint64_t got = 0;
  int started = 0;

  if(!st || load(&st->s) || snprintf(st->name, sizeof(st->name), "%s", name) >= (int)sizeof(st->name) || pipe(data) || pipe(control)) {
    if(data[0] >= 0) close(data[0]), close(data[1]);
    free(st);
    return -1;
  }
  st->data = data[1];
  st->ctl = control[0];
  pthread_attr_init(&attr);
  pthread_attr_setstacksize(&attr, STACK);
  started = !pthread_create(&thread, &attr, stream_work, st);
  pthread_attr_destroy(&attr);
  if(!started) {
    close(data[1]);
    close(control[0]);
    free(st);
  } else {
    pthread_detach(thread);
  }
  if(!started || fd_io(data[0], &got, sizeof(got), 0) || !got) {
    close(data[0]);
    close(control[1]);
    return -1;
  }
  *size = got;
  *ctl = control[1];
  return data[0];
}
