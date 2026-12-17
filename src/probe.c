/* Throwaway #250 probe, never merged. The installer call's types follow the package installer credited in the
 * README (GPL-3.0). */
#include "probe.h"

#include <limits.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef __PROSPERO__
#include <sys/mount.h>
#else
#include <sys/vfs.h>
#endif
#include <sys/stat.h>

#include "download.h"
#include "http.h"
#include "log.h"
#include "meta.h"

#define TEST_ID "PPSA25414"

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

/* The calls crashed Haul on a 64 KB request thread, so they get a thread of their own. Initialized once:
 * launcher.c only does it when the tile changes. */
#define INSTALL_STACK (512 * 1024)

typedef struct {
  pkg_metadata_t meta;
  pkg_info_t info;
  playgo_info_t *playgo;
  int init, code;
} install_t;

static void *
install(void *arg) {
  static int ready;
  install_t *in = arg;

  if(!ready && !(in->init = sceAppInstUtilInitialize())) ready = 1;
  if(ready) in->code = sceAppInstUtilInstallByPackage(&in->meta, &in->info, in->playgo);
  return NULL;
}
#endif

/* Only Nine Sols' package, and only plain path characters, so the path goes into a URL as it is. */
static const char *
test_path(struct MHD_Connection *conn) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  size_t len = path ? strlen(path) : 0;

  if(len < 5 || len >= PATH_MAX - 64 || !strstr(path, TEST_ID) || strcmp(path + len - 4, ".pkg")) return NULL;
  for(const char *c = path; *c; c++) {
    if(!(*c >= 'a' && *c <= 'z') && !(*c >= 'A' && *c <= 'Z') && !(*c >= '0' && *c <= '9') && !strchr("/._-", *c)) return NULL;
  }
  return path;
}

/* POST /api/probe/install?path=<.pkg>&via=path|http. path hands the installer the file's path (/data as
 * /user/data), http a URL to /api/probe/pkg on Haul. */
enum MHD_Result
api_probe_install(struct MHD_Connection *conn, const drives_t *drives) {
  const char *path = test_path(conn), *via = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "via");
  char uri[PATH_MAX + 64], content_id[META_CONTENT_ID_MAX] = "", name[256] = "", version[32] = "";
  int dlc = 0, update = 0, icon = 0;
  strbuf_t body = {0};

  (void)drives;
  if(!path || !via || (strcmp(via, "path") && strcmp(via, "http"))) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path or via");
  if(!strcmp(via, "http")) snprintf(uri, sizeof(uri), "http://127.0.0.1:8910/api/probe/pkg?path=%s", path);
  else snprintf(uri, sizeof(uri), "%s%s", strncmp(path, "/data/", 6) ? "" : "/user", path);
  meta_package(path, content_id, &dlc, &update, name, version, &icon);
#ifdef __PROSPERO__
  install_t in = {{uri, "", "", content_id, name[0] ? name : TEST_ID, "", 0, 0}, {{0}, 0, 0}, NULL, 0, -1};
  pthread_attr_t attr;
  pthread_t thread;

  if(!(in.playgo = calloc(1, sizeof(*in.playgo)))) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  log_line("probe install %s: calling, content %s", uri, content_id);
  pthread_attr_init(&attr);
  pthread_attr_setstacksize(&attr, INSTALL_STACK);
  if(!pthread_create(&thread, &attr, install, &in)) pthread_join(thread, NULL);
  pthread_attr_destroy(&attr);
  free(in.playgo);
  log_line("probe install %s: init 0x%08x, code 0x%08x, content %s", uri, (unsigned)in.init, (unsigned)in.code, in.info.content_id);
  strbuf_appendf(&body, "{\"uri\":\"%s\",\"contentId\":\"%s\",\"init\":\"0x%08x\",\"code\":\"0x%08x\",\"reported\":\"%.48s\",\"type\":%d,\"platform\":%d}",
                 uri, content_id, (unsigned)in.init, (unsigned)in.code, in.info.content_id, in.info.type, in.info.platform);
  return http_send_json(conn, MHD_HTTP_OK, &body);
#else
  (void)body;
  log_line("probe install %s: console only, content %s", uri, content_id);
  return http_send_error(conn, MHD_HTTP_NOT_IMPLEMENTED, "console only");
#endif
}

/* GET /api/probe/install/status: the install's app.pkg size and the free space on each drive that takes
 * installs, plus whether the appmeta is there. -1 for a missing app.pkg. */
enum MHD_Result
api_probe_status(struct MHD_Connection *conn, const drives_t *drives) {
  static const char *roots[] = {"/user", "/mnt/ext1", "/mnt/ext0"};
  char path[PATH_MAX];
  struct stat st;
  struct statfs fs;
  strbuf_t body = {0};

  (void)drives;
  strbuf_append(&body, "{\"drives\":[");
  for(size_t i = 0; i < sizeof(roots) / sizeof(*roots); i++) {
    snprintf(path, sizeof(path), "%s%s/user/app/" TEST_ID "/app.pkg", drives_root_prefix(), roots[i]);
    long long size = lstat(path, &st) ? -1 : (long long)st.st_size;
    snprintf(path, sizeof(path), "%s%s", drives_root_prefix(), roots[i]);
    long long free_bytes = statfs(path, &fs) ? -1 : (long long)fs.f_bavail * (long long)fs.f_bsize;
    strbuf_appendf(&body, "%s{\"root\":\"%s\",\"appPkg\":%lld,\"free\":%lld}", i ? "," : "", roots[i], size, free_bytes);
  }
  snprintf(path, sizeof(path), "%s/user/appmeta/" TEST_ID, drives_root_prefix());
  strbuf_appendf(&body, "],\"appmeta\":%s}", lstat(path, &st) ? "false" : "true");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

/* GET /api/probe/pkg?path=: the package with Range, like a Files download, logging how the installer asks. */
enum MHD_Result
api_probe_pkg(struct MHD_Connection *conn, const drives_t *drives) {
  const char *path = test_path(conn);
  const char *range = MHD_lookup_connection_value(conn, MHD_HEADER_KIND, "Range");
  const char *agent = MHD_lookup_connection_value(conn, MHD_HEADER_KIND, "User-Agent");
  struct stat st;

  (void)drives;
  log_line("probe pkg %s: range %s, agent %s", path ? path : "(refused)", range ? range : "none", agent ? agent : "none");
  if(!path) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  if(lstat(path, &st) || !S_ISREG(st.st_mode)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  return download_send(conn, path, &st);
}
