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

/* Appends the log's last REPORT_LINES lines. The log is read from the heap: request threads have a small stack. */
static void
log_tail(strbuf_t *out) {
  char path[PATH_MAX];
  char *buf = malloc(LOG_MAX + 1);
  const char *from;
  size_t len = 0;
  int ends = 0;
  FILE *f;

  log_path(path, "");
  pthread_mutex_lock(&lock);
  if(buf && (f = fopen(path, "rb"))) {
    len = fread(buf, 1, LOG_MAX, f);
    fclose(f);
  }
  pthread_mutex_unlock(&lock);
  if(!buf) return;
  buf[len] = 0;
  /* Step back to just after the line end that starts the last REPORT_LINES lines. */
  for(from = buf + len; from > buf; from--) {
    if(from[-1] == '\n' && from != buf + len && ++ends == REPORT_LINES) break;
  }
  strbuf_append(out, len ? from : "(empty)\n");
  free(buf);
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
  struct MHD_Response *resp;
  enum MHD_Result ret;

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
  if(body.failed || !body.data) {
    strbuf_free(&body);
    return MHD_NO;
  }
  resp = MHD_create_response_from_buffer(body.len, body.data, MHD_RESPMEM_MUST_FREE);
  if(!resp) {
    strbuf_free(&body);
    return MHD_NO;
  }
  MHD_add_response_header(resp, MHD_HTTP_HEADER_CONTENT_TYPE, "text/plain; charset=utf-8");
  ret = MHD_queue_response(conn, MHD_HTTP_OK, resp);
  MHD_destroy_response(resp);
  return ret;
}
