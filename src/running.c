/* Which game runs, and which copy. The system service gives the running title ID. The game's sandbox
 * mounts its app0 from /system_ex/app/<ID> when a loader mounted the game, and from the install's image
 * otherwise. /system_ex/app/<ID> is mounted from the game's folder, or from a loader's own cache for images
 * and packages, so the loader's mounted entry for the title names the copy first. */
#include "running.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef __PROSPERO__
#include <sys/mount.h>
#endif

#include "drives.h"
#include "games.h"
#include "http.h"
#include "json.h"
#include "loader.h"

#ifdef __PROSPERO__
int sceSystemServiceGetAppIdOfRunningBigApp(void);
int sceSystemServiceGetAppTitleId(int app_id, char *title_id);
#endif

/* The running title ID into `out` (16 bytes), or "". */
static void
running_title(char *out) {
  char id[16] = "";
#ifdef __PROSPERO__
  int app = sceSystemServiceGetAppIdOfRunningBigApp();

  /* With no game running the call answers an error code, which is negative. */
  if(app <= 0 || sceSystemServiceGetAppTitleId(app, id)) id[0] = 0;
  id[sizeof(id) - 1] = 0;
#else
  /* HAUL_RUNNING fakes the running title ID for the tests. */
  snprintf(id, sizeof(id), "%s", getenv("HAUL_RUNNING") ? getenv("HAUL_RUNNING") : "");
#endif
  games_title_id(id, out);
}

/* Copies the source of the mount on `on` into `from` (PATH_MAX). -1 when nothing is mounted right there. */
static int
mount_source(const char *on, char *from) {
#ifdef __PROSPERO__
  struct statfs fs;

  if(statfs(on, &fs) || strcmp(fs.f_mntonname, on)) return -1;
  snprintf(from, PATH_MAX, "%s", fs.f_mntfromname);
  return 0;
#else
  /* HAUL_MOUNTS fakes those two mounts for the tests: lines of "<on>=<from>". */
  const char *p = getenv("HAUL_MOUNTS");
  size_t len = strlen(on);

  for(; p && *p; p = strchr(p, '\n') ? strchr(p, '\n') + 1 : "") {
    if(!strncmp(p, on, len) && p[len] == '=') {
      p += len + 1;
      snprintf(from, PATH_MAX, "%.*s", (int)(strchr(p, '\n') ? strchr(p, '\n') - p : (long)strlen(p)), p);
      return 0;
    }
  }
  return -1;
#endif
}

void
running_read(running_t *r) {
  char on[64];
  char from[PATH_MAX];

  r->path[0] = 0;
  r->installed = 0;
  running_title(r->title_id);
  if(!r->title_id[0]) return;
  snprintf(on, sizeof(on), "/mnt/sandbox/%s_000/app0", r->title_id);
  if(mount_source(on, from)) return;
  snprintf(on, sizeof(on), "/system_ex/app/%s", r->title_id);
  if(strcmp(from, on)) {
    r->installed = 1;
    return;
  }
  if(loader_mounted(r->title_id, r->path, sizeof(r->path)) && mount_source(on, r->path)) r->path[0] = 0;
  /* Loaders may name /data by its /user/data alias. */
  if(!strncmp(r->path, "/user/data/", 11)) memmove(r->path, r->path + 5, strlen(r->path + 5) + 1);
}

/* True when `path` is `dir` or inside it. */
static int
within(const char *path, const char *dir) {
  size_t len = strlen(dir);

  return !strncmp(path, dir, len) && (!path[len] || path[len] == '/');
}

int
running_blocks(const char *path) {
  running_t r;
  strbuf_t list = {0};
  drives_t *drives;
  char key[32];
  char copy[PATH_MAX];
  const char *p;
  int blocks = 0;

  running_read(&r);
  if(!r.title_id[0] || r.installed) return 0;
  if(r.path[0]) return within(path, r.path) || within(r.path, path);
  /* The copy can't be pinned down: every listed copy with the title ID counts. */
  if(!(drives = drives_read())) return 1;
  games_list(drives, &list);
  snprintf(key, sizeof(key), "\"titleId\":\"%s\"", r.title_id);
  for(p = list.data; !blocks && p && (p = strstr(p, key)) && (p = json_string(p, "path", copy, sizeof(copy)));) {
    blocks = within(path, copy) || within(copy, path);
  }
  strbuf_free(&list);
  free(drives);
  return blocks;
}

enum MHD_Result
api_running(struct MHD_Connection *conn, const drives_t *drives) {
  strbuf_t body = {0};
  running_t r;

  (void)drives;
  running_read(&r);
  if(!r.title_id[0]) {
    strbuf_append(&body, "{\"titleId\":null}");
    return http_send_json(conn, MHD_HTTP_OK, &body);
  }
  strbuf_appendf(&body, "{\"titleId\":\"%s\",\"path\":", r.title_id);
  if(r.path[0]) strbuf_append_json_string(&body, r.path);
  else strbuf_append(&body, "null");
  strbuf_appendf(&body, ",\"installed\":%s}", r.installed ? "true" : "false");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}
