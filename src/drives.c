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

static size_t
mounted(drive_t *out) {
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
    /* Scan roots: the base folder (/data on Internal, else the drive's root), its homebrew/ and its
     * etaHEN/games/, where loaders look by default. */
    if(i == 0) snprintf(d->roots[0], sizeof(d->roots[0]), "%s/data", prefix);
    else snprintf(d->roots[0], sizeof(d->roots[0]), "%s", d->path);
    if(snprintf(d->apps, sizeof(d->apps), "%s/user/app", i ? d->path : prefix) >= (int)sizeof(d->apps) ||
       snprintf(d->appmeta, sizeof(d->appmeta), "%s/user/appmeta", i ? d->path : prefix) >= (int)sizeof(d->appmeta) ||
       snprintf(d->roots[1], sizeof(d->roots[1]), "%s/homebrew", d->roots[0]) >= (int)sizeof(d->roots[1]) ||
       snprintf(d->roots[2], sizeof(d->roots[2]), "%s/etaHEN/games", d->roots[0]) >= (int)sizeof(d->roots[2])) continue;
    count++;
  }
  return count;
}

drives_t *
drives_read(void) {
  drives_t *drives = malloc(sizeof(drives_t));

  if(drives) drives->count = mounted(drives->drive);
  return drives;
}

/* Finds the mounted drive that owns `path`: a scan root itself, or with `item` set, a direct child of
 * one. Copies the drive id into `drive_id` when given. Returns 0 when found. */
int
drives_locate(const drives_t *drives, const char *path, int item, char *drive_id, size_t size) {
  const char *name = strrchr(path, '/');
  size_t parent_len = strlen(path);
  int found = -1;

  if(item) {
    if(!name || !name[1] || !strcmp(name, "/.") || !strcmp(name, "/..")) return -1;
    parent_len = (size_t)(name - path);
  }
  for(size_t i = 0; i < drives->count && found; i++) {
    const drive_t *d = &drives->drive[i];
    for(size_t r = 0; r < DRIVE_ROOTS && found; r++) {
      if(strlen(d->roots[r]) != parent_len || strncmp(d->roots[r], path, parent_len)) continue;
      found = 0;
      if(drive_id) snprintf(drive_id, size, "%s", d->id);
    }
  }
  return found;
}

int
drives_app_item(const drives_t *drives, const char *path, char *appmeta) {
  const char *name = strrchr(path, '/');
  int found = -1;

  if(!name || !name[1] || !strcmp(name, "/.") || !strcmp(name, "/..")) return -1;
  for(size_t i = 0; i < drives->count && found; i++) {
    const drive_t *d = &drives->drive[i];
    if(strlen(d->apps) != (size_t)(name - path) || strncmp(d->apps, path, name - path)) continue;
    found = 0;
    if(appmeta) snprintf(appmeta, PATH_MAX, "%s", d->appmeta);
  }
  return found;
}

enum MHD_Result
api_drives(struct MHD_Connection *conn, const drives_t *drives) {
  strbuf_t body = {0};

  strbuf_append(&body, "{\"drives\":[");
  for(size_t i = 0; i < drives->count; i++) {
    const drive_t *d = &drives->drive[i];
    strbuf_appendf(&body, "%s{\"id\":\"%s\",\"label\":\"%s\",\"path\":", i ? "," : "", d->id, d->label);
    strbuf_append_json_string(&body, d->path);
    strbuf_append(&body, ",\"roots\":[");
    for(size_t r = 0; r < DRIVE_ROOTS; r++) {
      if(r) strbuf_append(&body, ",");
      strbuf_append_json_string(&body, d->roots[r]);
    }
    strbuf_appendf(&body, "],\"total\":%llu,\"free\":%llu}", d->total, d->free);
  }
  strbuf_append(&body, "]}");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}
