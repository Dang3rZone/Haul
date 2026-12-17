/* Installing a game package (#250). The console's installer gets a link to a package Haul serves itself, from a
 * game drive or the library, and installs it on its own. The installer call's types follow the package installer in
 * owendswang/ps5-web-file-manager (GPL-3.0). */
#include "install.h"

#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#include "download.h"
#include "games.h"
#include "http.h"
#include "meta.h"
#include "running.h"
#include "tasks.h"

/* Internal must keep this much free by statfs whatever drive installs: the console counts about 1.3 GB less, and
 * refused an install to the M.2 with 1.1 GB free on Internal (#250 probe). */
#define MARGIN (3ULL * 1024 * 1024 * 1024)
/* Seconds the console may ask for nothing before the install counts as failed. HAUL_INSTALL_STALL on Linux, for the
 * tests. */
#ifdef __PROSPERO__
#define STALL 120
#else
#define STALL (getenv("HAUL_INSTALL_STALL") ? atoi(getenv("HAUL_INSTALL_STALL")) : 120)
#endif
#define READ_BLOCK (1024 * 1024)

typedef struct {
  char content_id[META_CONTENT_ID_MAX], name[META_NAME_MAX], version[META_VERSION_MAX];
  int dlc, update;
  unsigned long long size;
} pkg_t;

/* The install that runs: the package its link serves, the bytes served and when the last went. */
static struct {
  char path[PATH_MAX];
  unsigned long long size, served;
  time_t last;
  int active;
} current;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;

#ifdef __PROSPERO__
typedef struct {
  const char *uri, *ex_uri, *playgo_scenario_id, *content_id, *content_name, *icon_url;
  uint32_t slot, is_playgo_enabled;
} pkg_metadata_t;

typedef struct {
  char content_id[48];
  int type, platform;
} pkg_info_t;

typedef struct {
  char languages[30][8];
  char scenario_ids[64][3];
  char content_ids[64][48];
  long unknown[810];
} playgo_info_t;

_Static_assert(sizeof(pkg_metadata_t) == 0x38, "metadata size");
_Static_assert(sizeof(playgo_info_t) == 0x2700, "playgo size");

int sceAppInstUtilInitialize(void);
int sceAppInstUtilInstallByPackage(const pkg_metadata_t *, pkg_info_t *, playgo_info_t *);

/* 0 once the console took the install. Initialized once here, whatever it answers, since the tile may already have
 * done it at start. */
static int
install_call(const char *uri, const pkg_t *p) {
  static int ready;
  pkg_metadata_t meta = {uri, "", "", p->content_id, p->name[0] ? p->name : p->content_id, "", 0, 0};
  pkg_info_t info = {{0}, 0, 0};
  playgo_info_t *playgo = calloc(1, sizeof(*playgo));
  int err;

  if(!playgo) return -1;
  if(!ready) sceAppInstUtilInitialize();
  ready = 1;
  err = sceAppInstUtilInstallByPackage(&meta, &info, playgo);
  free(playgo);
  return err;
}
#else
/* For the tests: notes the link in the file HAUL_INSTALL names and answers HAUL_INSTALL_CODE (hex), else 0. The test
 * then reads the link the way the console does. */
static int
install_call(const char *uri, const pkg_t *p) {
  const char *file = getenv("HAUL_INSTALL"), *code = getenv("HAUL_INSTALL_CODE");
  FILE *f;

  (void)p;
  if(file && (f = fopen(file, "a"))) {
    fprintf(f, "%s\n", uri);
    fclose(f);
  }
  return code ? (int)strtoul(code, NULL, 16) : 0;
}
#endif

static const char *
read_header(const meta_file_t *f, unsigned long long size, void *ctx) {
  pkg_t *p = ctx;
  int icon;

  p->size = size;
  meta_package_read(f, p->content_id, &p->dlc, &p->update, p->name, p->version, &icon);
  return NULL;
}

/* The package's size and header, its content ID left empty when it isn't a game package. NULL, or why it can't be
 * read. */
static const char *
package(const char *path, pkg_t *p) {
  struct stat st;
  int icon;

  memset(p, 0, sizeof(*p));
  if(library_is_path(path)) return library_read_file(path, read_header, p);
  if(lstat(path, &st) || !S_ISREG(st.st_mode)) return "not found";
  p->size = (unsigned long long)st.st_size;
  meta_package(path, p->content_id, &p->dlc, &p->update, p->name, p->version, &icon);
  return NULL;
}

/* The title's app.pkg on Internal and the M.2, the drives the console installs on. Zeroed where there's none. */
static void
app_pkgs(const char *title_id, struct stat *st) {
  static const char *const drives[] = {"", "/mnt/ext1"};

  for(size_t i = 0; i < 2; i++) {
    char path[PATH_MAX];

    snprintf(path, sizeof(path), "%s%s/user/app/%s/app.pkg", drives_root_prefix(), drives[i], title_id);
    if(lstat(path, &st[i])) memset(&st[i], 0, sizeof(st[i]));
  }
}

/* Versions compare part by part as numbers ("1.0" is "01.00.000"). An empty one matches nothing. */
static int
same_version(const char *a, const char *b) {
  unsigned x[3] = {0}, y[3] = {0};

  return sscanf(a, "%u.%u.%u", &x[0], &x[1], &x[2]) >= 1 && sscanf(b, "%u.%u.%u", &y[0], &y[1], &y[2]) >= 1 &&
         !memcmp(x, y, sizeof(x));
}

/* True when the title is installed in `version`. An M.2 install keeps its appmeta on Internal too. */
static int
installed(const char *title_id, const char *version) {
  char path[PATH_MAX], id[16], name[META_NAME_MAX], have[META_VERSION_MAX] = "";
  struct stat st[2];

  app_pkgs(title_id, st);
  if(!st[0].st_ino && !st[1].st_ino) return 0;
  snprintf(path, sizeof(path), "%s/user/appmeta/%s/param.json", drives_root_prefix(), title_id);
  return !meta_param_json(path, id, name, have) && same_version(have, version);
}

/* Whether the console has room for `size` bytes. Its install location setting picks the drive (M.2 or Internal) and
 * Haul can't read it, so either may take it, and Internal keeps MARGIN free either way. */
static int
room(const drives_t *drives, unsigned long long size) {
  unsigned long long internal = 0, m2 = 0;

  for(size_t i = 0; i < drives->count; i++) {
    if(!strcmp(drives->drive[i].id, "internal")) internal = drives->drive[i].free;
    if(!strcmp(drives->drive[i].id, "m2")) m2 = drives->drive[i].free;
  }
  return internal >= MARGIN && (internal - MARGIN >= size || m2 >= size);
}

enum MHD_Result
api_install(struct MHD_Connection *conn, const drives_t *drives) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  const char *name = path ? strrchr(path, '/') : NULL, *kind = name ? games_file_kind(name + 1) : NULL, *error;
  char title_id[16];
  running_t running;
  pkg_t p;

  if(!kind || strcmp(kind, "package") ||
     (library_is_path(path) ? library_check_path(path, 0) : drives_locate(drives, path, 1, NULL, 0))) {
    return http_send_error(conn, MHD_HTTP_FORBIDDEN, "not a package on a game drive or in the library");
  }
  if((error = package(path, &p))) {
    return http_send_error(conn, library_is_path(path) && strcmp(error, "not found") ? MHD_HTTP_BAD_GATEWAY : MHD_HTTP_NOT_FOUND, error);
  }
  games_title_id(p.content_id, title_id);
  if(!title_id[0]) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "not a game package");
  if(p.dlc || p.update) return http_send_error(conn, MHD_HTTP_FORBIDDEN, "DLC and updates can't be installed yet");
  running_read(&running);
  if(!strcmp(running.title_id, title_id)) return http_send_error(conn, MHD_HTTP_CONFLICT, "close the game first");
  if(installed(title_id, p.version)) return http_send_error(conn, MHD_HTTP_CONFLICT, "this version is already installed");
  if(!room(drives, p.size)) return http_send_error(conn, 507, "not enough space");
  return tasks_queue_install(conn, path, p.size);
}

const char *
install_run(const char *path, library_step_t step, void *ctx) {
  static char refused[64]; /* the worker is the only caller */
  char uri[64], title_id[16];
  struct stat before[2], now[2];
  unsigned long long reported = 0;
  const char *error = NULL;
  int code, done = 0;
  pkg_t p;

  if((error = package(path, &p))) return error;
  games_title_id(p.content_id, title_id);
  app_pkgs(title_id, before);
  pthread_mutex_lock(&lock);
  snprintf(current.path, sizeof(current.path), "%s", path);
  current.size = p.size;
  current.served = 0;
  current.last = time(NULL);
  current.active = 1;
  pthread_mutex_unlock(&lock);
  snprintf(uri, sizeof(uri), "http://127.0.0.1:%u/api/install/pkg", http_port());
  if((code = install_call(uri, &p))) {
    snprintf(refused, sizeof(refused), "the console refused it (0x%08x)", (unsigned)code);
    error = refused;
  }
  /* The console writes app.pkg at full size only when it's done, so a new one means installed. Until then, progress
   * is the bytes served, kept short of the end. */
  while(!error && !done) {
    unsigned long long served;
    time_t last;

    sleep(1);
    pthread_mutex_lock(&lock);
    served = current.served < p.size ? current.served : p.size - 1;
    last = current.last;
    pthread_mutex_unlock(&lock);
    app_pkgs(title_id, now);
    for(size_t i = 0; i < 2; i++) done |= now[i].st_ino && (now[i].st_ino != before[i].st_ino || now[i].st_mtime != before[i].st_mtime);
    if(done) served = p.size;
    if(step(ctx, served > reported ? served - reported : 0)) error = "canceled";
    else if(!done && time(NULL) - last > STALL) error = "the console stopped reading the package";
    if(served > reported) reported = served;
  }
  pthread_mutex_lock(&lock);
  current.active = 0;
  pthread_mutex_unlock(&lock);
  return error;
}

/* One request of the console's: a drive's package read with pread, or the library's stream. A request still running
 * when the install ends finishes, and the next is refused. */
typedef struct {
  int fd, pipe;
  unsigned long long from;
} serve_t;

static ssize_t
serve_read(void *cls, uint64_t pos, char *buf, size_t max) {
  serve_t *s = cls;
  ssize_t n = s->pipe ? read(s->fd, buf, max) : pread(s->fd, buf, max, (off_t)(s->from + pos));
  /* The length was promised, so ending early is an error. */
  if(n <= 0) return MHD_CONTENT_READER_END_WITH_ERROR;
  pthread_mutex_lock(&lock);
  current.served += (unsigned long long)n;
  current.last = time(NULL);
  pthread_mutex_unlock(&lock);
  return n;
}

static void
serve_free(void *cls) {
  serve_t *s = cls;

  close(s->fd);
  free(s);
}

enum MHD_Result
api_install_pkg(struct MHD_Connection *conn, const drives_t *drives) {
  char path[PATH_MAX], value[64];
  unsigned long long size, from = 0, to;
  struct MHD_Response *resp;
  enum MHD_Result ret;
  struct stat st;
  serve_t *s;
  int active, ranged;

  (void)drives;
  pthread_mutex_lock(&lock);
  active = current.active;
  snprintf(path, sizeof(path), "%s", current.path);
  size = current.size;
  pthread_mutex_unlock(&lock);
  if(!active) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "no install running");
  to = size - 1;
  if((ranged = download_range(MHD_lookup_connection_value(conn, MHD_HEADER_KIND, MHD_HTTP_HEADER_RANGE), size, &from, &to)) < 0) {
    return http_send_error(conn, MHD_HTTP_RANGE_NOT_SATISFIABLE, "bad range");
  }
  if(!(s = calloc(1, sizeof(*s)))) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  s->from = from;
  s->pipe = library_is_path(path);
  s->fd = s->pipe ? library_stream(path, from, to) : lstat(path, &st) || !S_ISREG(st.st_mode) ? -1 : open(path, O_RDONLY);
  if(s->fd < 0) {
    free(s);
    return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  }
  if(!(resp = MHD_create_response_from_callback(to - from + 1, READ_BLOCK, serve_read, s, serve_free))) {
    serve_free(s);
    return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  }
  MHD_add_response_header(resp, MHD_HTTP_HEADER_ACCEPT_RANGES, "bytes");
  if(ranged) {
    snprintf(value, sizeof(value), "bytes %llu-%llu/%llu", from, to, size);
    MHD_add_response_header(resp, MHD_HTTP_HEADER_CONTENT_RANGE, value);
  }
  ret = MHD_queue_response(conn, ranged ? MHD_HTTP_PARTIAL_CONTENT : MHD_HTTP_OK, resp);
  MHD_destroy_response(resp);
  return ret;
}
