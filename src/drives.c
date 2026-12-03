#include "drives.h"

#include <limits.h>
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
} drive_t;

static const drive_t candidates[] = {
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
static const char *
root_prefix(void) {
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

enum MHD_Result
api_drives(struct MHD_Connection *conn) {
  strbuf_t body = {0};
  const char *sep = "";

  strbuf_append(&body, "{\"drives\":[");
  for(size_t i = 0; i < sizeof(candidates) / sizeof(candidates[0]); i++) {
    const drive_t *d = &candidates[i];
    char path[PATH_MAX];
    struct stat st;
    struct statvfs vfs;

    snprintf(path, sizeof(path), "%s%s", root_prefix(), d->path);
    if(stat(path, &st) || !S_ISDIR(st.st_mode) || statvfs(path, &vfs)) continue;
    if(!is_mounted(path, i == 0)) continue;
    strbuf_appendf(&body, "%s{\"id\":\"%s\",\"label\":\"%s\",\"path\":", sep, d->id, d->label);
    strbuf_append_json_string(&body, path);
    strbuf_appendf(&body, ",\"total\":%llu,\"free\":%llu}",
                   (unsigned long long)vfs.f_blocks * vfs.f_frsize,
                   (unsigned long long)vfs.f_bavail * vfs.f_frsize);
    sep = ",";
  }
  strbuf_append(&body, "]}");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}
