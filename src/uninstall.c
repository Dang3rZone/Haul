/* Clean uninstall (#48). Never touched: installs (app.pkg on any drive), app tiles, Haul's own tile, and
 * anything while no loader answers. Saves are never touched: the console's call keeps them. */
#include "uninstall.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "drives.h"
#include "games.h"
#include "json.h"
#include "loader.h"
#include "log.h"
#include "meta.h"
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

int
uninstall_prepare(const char *path, uninstall_t *u) {
  strbuf_t reply = {0};
  const char *list = loader_games(&reply);
  int found = list && !loader_title_id(list, path, u->title_id);

  if(!list) log_line("uninstall %s: skipped, no loader answers", path);
  if(found && loader_cache(list, path, u->title_id, u->cache)) u->cache[0] = 0;
  strbuf_free(&reply);
  return found ? 0 : -1;
}

void
uninstall_finish(const uninstall_t *u) {
  drives_t *drives = drives_read();
  strbuf_t reply = {0}, games = {0};
  const char *list = loader_games(&reply), *why = NULL;
  char key[32], app[PATH_MAX], meta[PATH_MAX];

  if(!drives) why = "out of memory";
  else if(!list) why = "no loader answers";
  /* A loader registers its games on internal storage. */
  else if(snprintf(app, sizeof(app), "%s/%s", drives->drive[0].apps, u->title_id) >= (int)sizeof(app) ||
          snprintf(meta, sizeof(meta), "%s/%s", drives->drive[0].appmeta, u->title_id) >= (int)sizeof(meta)) {
    why = "path too long";
  } else if(!(why = refusal(drives, u->title_id))) {
    /* Copies are game paths only: Haul's listing and each loader entry's own path. */
    snprintf(key, sizeof(key), "\"titleId\":\"%s\"", u->title_id);
    games_list(drives, &games);
    if(games.failed || strstr(games.data, key) || loader_copy_left(list, u->title_id)) why = "a copy is left";
  }
  strbuf_free(&reply);
  strbuf_free(&games);
  free(drives);
  if(why) return log_line("uninstall %s: skipped, %s", u->title_id, why);
  uninstall_call(u->title_id, app, meta);
  for(int s = 0; s < WAIT_SECONDS && (!access(app, F_OK) || !access(meta, F_OK)); s++) sleep(1);
  if(u->cache[0]) tree_remove(u->cache);
  log_line("uninstall %s: app folder %s, appmeta %s, %s%s", u->title_id, access(app, F_OK) ? "removed" : "left",
           access(meta, F_OK) ? "removed" : "left",
           !u->cache[0] ? "no cache path from the loader" : access(u->cache, F_OK) ? "cache removed " : "cache left ",
           u->cache);
}
