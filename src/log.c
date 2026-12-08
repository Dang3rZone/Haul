/* Haul's log, and the diagnostics report built from it for bug reports. */
#include "log.h"

#include <limits.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#ifdef __PROSPERO__
#include <ps5/kernel.h>
#include <sys/mount.h>
#else
#include <sys/vfs.h>
#endif

#include "http.h"
#include "json.h"
#include "loader.h"

#define LOG_MAX (256 * 1024)
#define REPORT_LINES 50

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;

static void
log_path(char *out, const char *suffix) {
  snprintf(out, PATH_MAX, "%s/data/haul/log%s", drives_root_prefix(), suffix);
}

void
log_line(const char *fmt, ...) {
  char path[PATH_MAX], old[PATH_MAX], stamp[32];
  time_t now = time(NULL);
  struct tm tm;
  struct stat st;
  va_list ap;
  FILE *f;

  log_path(path, "");
  strftime(stamp, sizeof(stamp), "%Y-%m-%d %H:%M:%S", localtime_r(&now, &tm));
  pthread_mutex_lock(&lock);
  if(!stat(path, &st) && st.st_size >= LOG_MAX) {
    log_path(old, ".1");
    rename(path, old);
  }
  snprintf(old, sizeof(old), "%s/data/haul", drives_root_prefix());
  mkdir(old, 0777);
  if((f = fopen(path, "a"))) {
    fprintf(f, "%s ", stamp);
    va_start(ap, fmt);
    vfprintf(f, fmt, ap);
    va_end(ap);
    fputc('\n', f);
    fclose(f);
  }
  pthread_mutex_unlock(&lock);
}

/* Reads the log file with this suffix ("" or ".1") into the heap, since request threads have a small stack.
 * NULL when it's missing or memory ran out. Called with the lock held, so a rotation can't land midway. */
static char *
log_read(const char *suffix, size_t *len) {
  char path[PATH_MAX];
  char *buf;
  FILE *f;

  log_path(path, suffix);
  if(!(f = fopen(path, "rb"))) return NULL;
  if((buf = malloc(LOG_MAX + 1))) {
    *len = fread(buf, 1, LOG_MAX, f);
    buf[*len] = 0;
  }
  fclose(f);
  return buf;
}

/* Appends the log's last REPORT_LINES lines. */
static void
log_tail(strbuf_t *out) {
  const char *from;
  size_t len = 0;
  int ends = 0;
  char *buf;

  pthread_mutex_lock(&lock);
  buf = log_read("", &len);
  pthread_mutex_unlock(&lock);
  if(!buf || !len) {
    strbuf_append(out, "(empty)\n");
    free(buf);
    return;
  }
  /* Step back to just after the line end that starts the last REPORT_LINES lines. */
  for(from = buf + len; from > buf; from--) {
    if(from[-1] == '\n' && from != buf + len && ++ends == REPORT_LINES) break;
  }
  strbuf_append(out, from);
  free(buf);
}

enum MHD_Result
api_log(struct MHD_Connection *conn, const drives_t *drives) {
  const char *suffixes[] = {".1", ""};
  strbuf_t body = {0};

  (void)drives;
  pthread_mutex_lock(&lock);
  for(int i = 0; i < 2; i++) {
    size_t len;
    char *buf = log_read(suffixes[i], &len);

    if(buf) strbuf_append(&body, buf);
    free(buf);
  }
  pthread_mutex_unlock(&lock);
  strbuf_append(&body, ""); /* so no log yet still answers, empty */
  return http_send_text(conn, &body);
}

/* "ufs", "exfatfs" and so on on the console. The Linux build gives the filesystem's magic number. */
static void
fs_type(const char *path, char *out, size_t size) {
  struct statfs fs;

  if(statfs(path, &fs)) snprintf(out, size, "unknown");
#ifdef __PROSPERO__
  else snprintf(out, size, "%s", fs.f_fstypename);
#else
  else snprintf(out, size, "0x%lx", (unsigned long)fs.f_type);
#endif
}

enum MHD_Result
api_diagnostics(struct MHD_Connection *conn, const drives_t *drives) {
  strbuf_t body = {0};

  strbuf_appendf(&body, "Haul %s\n", HAUL_VERSION);
#ifdef __PROSPERO__
  /* The firmware is BCD in the top 16 bits: 0x1300 is 13.00. */
  strbuf_appendf(&body, "Firmware: %x.%02x\n", kernel_get_fw_version() >> 24, (kernel_get_fw_version() >> 16) & 0xff);
#else
  strbuf_append(&body, "Firmware: Linux build\n");
#endif
  strbuf_appendf(&body, "Loader: %s\nDrives:\n", loader_answers() ? "answering" : "not answering");
  for(size_t i = 0; i < drives->count; i++) {
    const drive_t *d = &drives->drive[i];
    char type[32];

    fs_type(d->path, type, sizeof(type));
    strbuf_appendf(&body, "  %s %s, %.1f GB free of %.1f GB, %s\n", d->label, d->path, d->free / 1e9, d->total / 1e9, type);
  }
  strbuf_appendf(&body, "Log, last %d lines:\n", REPORT_LINES);
  log_tail(&body);
  return http_send_text(conn, &body);
}
