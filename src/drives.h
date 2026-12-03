#pragma once

#include <limits.h>
#include <stddef.h>

#include <microhttpd.h>

#define DRIVES_MAX 11
#define DRIVE_ROOTS 2

typedef struct {
  const char *id;
  const char *label;
  char path[PATH_MAX];
  char roots[DRIVE_ROOTS][PATH_MAX];
  unsigned long long total;
  unsigned long long free;
} drive_t;

size_t drives_mounted(drive_t *out);
/* "" on the console. On Linux, HAUL_ROOT: the folder that stands in for the console's /. */
const char *drives_root_prefix(void);
int drives_locate(const char *path, int item, char *drive_id, size_t size);
enum MHD_Result api_drives(struct MHD_Connection *conn);
