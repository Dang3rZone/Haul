#include "drives.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/statvfs.h>

#ifdef __PROSPERO__
#include <sys/mount.h>
#include <sys/param.h>
#endif

#include "http.h"

typedef struct {
  const char *id;
  const char *label;
  const char *path;
} candidate_t;

static const candidate_t candidates[DRIVES_MAX] = {
  {"internal", "Internal", "/user"},
  {"m2", "M.2 SSD", "/mnt/ext1"},
  {"ext", "Extended storage", "/mnt/ext0"},
  {"usb0", "USB 1", "/mnt/usb0"},
  {"usb1", "USB 2", "/mnt/usb1"},
  {"usb2", "USB 3", "/mnt/usb2"},
  {"usb3", "USB 4", "/mnt/usb3"},
  {"usb4", "USB 5", "/mnt/usb4"},
  {"usb5", "USB 6", "/mnt/usb5"},
  {"usb6", "USB 7", "/mnt/usb6"},
  {"usb7", "USB 8", "/mnt/usb7"},
};

/* Tests on Linux point Haul at a fake console tree; the PS5 build always uses the real paths. */
const char *
drives_root_prefix(void) {
#ifdef __PROSPERO__
  return "";
#else
  const char *root = getenv("HAUL_ROOT");
  return root ? root : "";
#endif
}

/* An empty mount point such as /mnt/usb3 reports the parent file system, so only a mount root counts. */
static int
is_mounted(const char *path, int internal) {
#ifdef __PROSPERO__
  struct statfs fs;

  return internal || (!statfs(path, &fs) && !strcmp(path, fs.f_mntonname));
#else
  (void)path;
  (void)internal;
  return 1;
#endif
}

size_t
drives_mounted(drive_t *out) {
  size_t count = 0;

  for(size_t i = 0; i < DRIVES_MAX; i++) {
    drive_t *d = &out[count];
    struct stat st;
    struct statvfs vfs;
    const char *prefix = drives_root_prefix();

    snprintf(d->path, sizeof(d->path), "%s%s", prefix, candidates[i].path);
    if(stat(d->path, &st) || !S_ISDIR(st.st_mode) || statvfs(d->path, &vfs)) continue;
    if(!is_mounted(d->path, i == 0)) continue;
    d->id = candidates[i].id;
    d->label = candidates[i].label;
    d->total = (unsigned long long)vfs.f_blocks * vfs.f_frsize;
    d->free = (unsigned long long)vfs.f_bavail * vfs.f_frsize;
    if(i == 0) {
      snprintf(d->roots[0], sizeof(d->roots[0]), "%s/data", prefix);
      snprintf(d->roots[1], sizeof(d->roots[1]), "%s/data/homebrew", prefix);
      snprintf(d->apps, sizeof(d->apps), "%s/user/app", prefix);
      snprintf(d->appmeta, sizeof(d->appmeta), "%s/user/appmeta", prefix);
    } else {
      if(snprintf(d->apps, sizeof(d->apps), "%s/user/app", d->path) >= (int)sizeof(d->apps) ||
         snprintf(d->appmeta, sizeof(d->appmeta), "%s/user/appmeta", d->path) >= (int)sizeof(d->appmeta)) continue;
      snprintf(d->roots[0], sizeof(d->roots[0]), "%s", d->path);
      if(snprintf(d->roots[1], sizeof(d->roots[1]), "%s/homebrew", d->path) >= (int)sizeof(d->roots[1])) continue;
    }
    count++;
  }
  return count;
}

/* Finds the mounted drive that owns `path`: a scan root itself, or with `item` set, a direct child of
 * one. Copies the drive id into `drive_id` when given. Returns 0 when found. */
int
drives_locate(const char *path, int item, char *drive_id, size_t size) {
  const char *name = strrchr(path, '/');
  drive_t *drives;
  size_t parent_len = strlen(path);
  size_t count;
  int found = -1;

  if(item) {
    if(!name || !name[1] || !strcmp(name, "/.") || !strcmp(name, "/..")) return -1;
    parent_len = (size_t)(name - path);
  }
  if(!(drives = malloc(sizeof(drive_t) * DRIVES_MAX))) return -1;
  count = drives_mounted(drives);
  for(size_t i = 0; i < count && found; i++) {
    for(size_t r = 0; r < DRIVE_ROOTS && found; r++) {
      if(strlen(drives[i].roots[r]) != parent_len || strncmp(drives[i].roots[r], path, parent_len)) continue;
      found = 0;
      if(drive_id) snprintf(drive_id, size, "%s", drives[i].id);
    }
  }
  free(drives);
  return found;
}

int
drives_app_item(const char *path, char *appmeta) {
  const char *name = strrchr(path, '/');
  drive_t *drives;
  size_t count;
  int found = -1;

  if(!name || !name[1] || !strcmp(name, "/.") || !strcmp(name, "/..")) return -1;
  if(!(drives = malloc(sizeof(drive_t) * DRIVES_MAX))) return -1;
  count = drives_mounted(drives);
  for(size_t i = 0; i < count && found; i++) {
    if(strlen(drives[i].apps) != (size_t)(name - path) || strncmp(drives[i].apps, path, name - path)) continue;
    found = 0;
    if(appmeta) snprintf(appmeta, PATH_MAX, "%s", drives[i].appmeta);
  }
  free(drives);
  return found;
}

enum MHD_Result
api_drives(struct MHD_Connection *conn) {
  drive_t *drives = malloc(sizeof(drive_t) * DRIVES_MAX);
  strbuf_t body = {0};
  size_t count;

  if(!drives) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  count = drives_mounted(drives);
  strbuf_append(&body, "{\"drives\":[");
  for(size_t i = 0; i < count; i++) {
    strbuf_appendf(&body, "%s{\"id\":\"%s\",\"label\":\"%s\",\"path\":", i ? "," : "", drives[i].id,
                   drives[i].label);
    strbuf_append_json_string(&body, drives[i].path);
    strbuf_append(&body, ",\"roots\":[");
    strbuf_append_json_string(&body, drives[i].roots[0]);
    strbuf_append(&body, ",");
    strbuf_append_json_string(&body, drives[i].roots[1]);
    strbuf_appendf(&body, "],\"total\":%llu,\"free\":%llu}", drives[i].total, drives[i].free);
  }
  strbuf_append(&body, "]}");
  free(drives);
  return http_send_json(conn, MHD_HTTP_OK, &body);
}
