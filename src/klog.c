/* The console log: the kernel's message buffer, kept in memory with the time Haul first saw each line.
 * Haul reads the kern.msgbuf snapshot dmesg uses and never opens /dev/klog: one process at a time can
 * open it, and tools that serve the log over the network may hold it. */
#include "klog.h"

#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#ifdef __PROSPERO__
#include <sys/types.h>
#include <sys/sysctl.h>
#endif

#include "http.h"

/* The console's buffer is a 128 KiB ring that holds about 3 minutes, so a 20 s poll keeps up. */
#define SNAP_MAX (256 * 1024)
#define POLL_SECONDS 20
#define KEEP (1024 * 1024)
/* Lines repeat, so a single line can't say where the last snapshot ended: a long tail of it can. */
#define TAIL 4096
#define STACK (64 * 1024)

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static strbuf_t kept;
static char *snap;
static char tail[TAIL];
static size_t tail_len;

/* Reads the snapshot into `snap` and returns its length, 0 when it can't be read. The Linux build reads
 * the file HAUL_KLOG names, for the tests. */
static size_t
snapshot(void) {
  size_t len = SNAP_MAX;
#ifdef __PROSPERO__
  if(sysctlbyname("kern.msgbuf", snap, &len, NULL, 0)) return 0;
#else
  const char *path = getenv("HAUL_KLOG");
  FILE *f;

  if(!path || !(f = fopen(path, "rb"))) return 0;
  len = fread(snap, 1, SNAP_MAX, f);
  fclose(f);
#endif
  return len;
}

/* Where the previous snapshot's tail ends in this one (its last match, so repeats never come back twice),
 * or 0 when it isn't there. */
static size_t
after_tail(size_t len) {
  for(size_t at = len >= tail_len ? len - tail_len + 1 : 0; at-- > 0;) {
    if(!memcmp(snap + at, tail, tail_len)) return at + tail_len;
  }
  return 0;
}

/* Adds the lines new since the last snapshot, stamped now. Called with the lock held. */
static void
poll_locked(void) {
  size_t len, from;
  time_t now = time(NULL);
  struct tm tm;
  char stamp[32];

  if(!snap && !(snap = malloc(SNAP_MAX))) return;
  len = snapshot();
  for(size_t i = 0; i < len; i++) {
    if(!snap[i]) snap[i] = '\n';
  }
  /* The last line may still be being written: it's taken next time. */
  while(len && snap[len - 1] != '\n') len--;
  if(!len) return;
  strftime(stamp, sizeof(stamp), "%Y-%m-%d %H:%M:%S", localtime_r(&now, &tm));
  if(!tail_len || !(from = after_tail(len))) {
    /* The ring is full, so its first line starts midway. */
    from = (size_t)((char *)memchr(snap, '\n', len) - snap) + 1;
    if(tail_len) strbuf_appendf(&kept, "%s console lines may be missing here\n", stamp);
  }
  for(size_t end; from < len; from = end + 1) {
    end = (size_t)((char *)memchr(snap + from, '\n', len - from) - snap);
    if(end > from) strbuf_appendf(&kept, "%s %.*s\n", stamp, (int)(end - from), snap + from);
  }
  tail_len = len < TAIL ? len : TAIL;
  memcpy(tail, snap + len - tail_len, tail_len);
  if(kept.len > KEEP) {
    char *nl = memchr(kept.data + kept.len - KEEP, '\n', KEEP);
    size_t drop = nl ? (size_t)(nl - kept.data) + 1 : kept.len;

    memmove(kept.data, kept.data + drop, kept.len - drop + 1);
    kept.len -= drop;
  }
}

static void *
poller(void *arg) {
  (void)arg;
  for(;;) {
    pthread_mutex_lock(&lock);
    poll_locked();
    pthread_mutex_unlock(&lock);
    sleep(POLL_SECONDS);
  }
  return NULL;
}

void
klog_start(void) {
  pthread_t thread;
  pthread_attr_t attr;

  pthread_attr_init(&attr);
  pthread_attr_setstacksize(&attr, STACK);
  if(!pthread_create(&thread, &attr, poller, NULL)) pthread_detach(thread);
  pthread_attr_destroy(&attr);
}

/* Reads the console log first, so the answer is as fresh as it can be. */
enum MHD_Result
api_klog(struct MHD_Connection *conn, const drives_t *drives) {
  strbuf_t body = {0};

  (void)drives;
  pthread_mutex_lock(&lock);
  poll_locked();
  strbuf_append(&body, kept.data ? kept.data : "");
  pthread_mutex_unlock(&lock);
  return http_send_text(conn, &body);
}
