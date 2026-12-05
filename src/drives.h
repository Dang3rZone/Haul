#pragma once

#include <limits.h>
#include <stddef.h>

#include <microhttpd.h>

#define DRIVES_MAX 11
#define DRIVE_ROOTS 3

typedef struct {
  const char *id;
  const char *label;
  char path[PATH_MAX];
  char roots[DRIVE_ROOTS][PATH_MAX];
  char apps[PATH_MAX];    /* Installed titles: <drive>/user/app, or /user/app on internal storage. */
  char appmeta[PATH_MAX]; /* Their metadata and icons. */
  unsigned long long total;
  unsigned long long free;
} drive_t;

typedef struct {
  drive_t drive[DRIVES_MAX];
  size_t count;
} drives_t;

/* Reads the mounted drives: a stat and statvfs per drive, so a request reads them once and passes them
 * along. NULL when out of memory. Free with free(). */
drives_t *drives_read(void);
/* "" on the console. On Linux, HAUL_ROOT: the folder that stands in for the console's /. */
const char *drives_root_prefix(void);
int drives_locate(const drives_t *drives, const char *path, int item, char *drive_id, size_t size);
/* Returns 0 when `path` is an installed title (a direct child of a drive's apps folder), copying that
 * drive's appmeta folder (PATH_MAX bytes) when given. */
int drives_app_item(const drives_t *drives, const char *path, char *appmeta);
enum MHD_Result api_drives(struct MHD_Connection *conn, const drives_t *drives);
