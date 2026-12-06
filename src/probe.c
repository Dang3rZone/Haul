#include "probe.h"

#include <stdarg.h>
#include <stdio.h>

#include "http.h"
#include "json.h"

typedef void (*probe_fn)(strbuf_t *out);

#ifdef __PROSPERO__
#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <pthread.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#include <ps5/kernel.h>

#include "log.h"
#include "ps5/elfldr.h"

#define BIG_STACK (1024 * 1024)
#define READ_BLOCK (64 * 1024)
#define UPDATE_PATH "/data/haul/update.elf"
#define RELEASE_URL "https://github.com/Dang3rZone/Haul/releases/latest/download/haul.elf"
#define MANAGER_PORT 8084
/* Every check but a client certificate: server, host name, both dates and a known CA. */
#define HTTPS_CHECKS 0x3D

int sceLncUtilInitialize(void);
int sceLncUtilGetAppIdOfRunningBigApp(void);
int sceLncUtilGetAppTitleId(uint32_t app_id, char *title_id);
int sceSystemServiceGetAppIdOfRunningBigApp(void);
int sceSystemServiceGetAppTitleId(int app_id, char *title_id);
int sceNetInit(void);
int sceNetPoolCreate(const char *name, int size, int flags);
int sceSslInit(size_t pool);
int sceHttpInit(int net, int ssl, size_t pool);
int sceHttpCreateTemplate(int ctx, const char *agent, int version, int proxy);
int sceHttpDeleteTemplate(int tmpl);
int sceHttpsEnableOption(int id, uint32_t flags);
int sceHttpsGetSslError(int id, int *err, uint32_t *detail);
int sceHttpCreateConnectionWithURL(int tmpl, const char *url, int keep_alive);
int sceHttpDeleteConnection(int conn);
int sceHttpCreateRequestWithURL(int conn, int method, const char *url, uint64_t length);
int sceHttpDeleteRequest(int req);
int sceHttpSendRequest(int req, const void *data, size_t size);
int sceHttpGetStatusCode(int req, int *status);
int sceHttpReadData(int req, void *data, size_t size);

/* One probe at a time, so the lazily made HTTP context and getmntinfo's buffer are safe. */
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static int http_ctx = -1;

typedef struct {
  probe_fn fn;
  strbuf_t *out;
} job_t;

static void
say(strbuf_t *out, const char *fmt, ...) {
  char line[2048];
  va_list ap;

  va_start(ap, fmt);
  vsnprintf(line, sizeof(line), fmt, ap);
  va_end(ap);
  log_line("probe: %s", line);
  if(!out) return;
  strbuf_append(out, line);
  strbuf_append(out, "\n");
}

static void *
run_job(void *arg) {
  job_t *job = arg;

  /* A job without output runs after the reply, so the reply goes out before anything can stop Haul. */
  if(!job->out) sleep(1);
  pthread_mutex_lock(&lock);
  job->fn(job->out);
  pthread_mutex_unlock(&lock);
  if(!job->out) free(job);
  return NULL;
}

/* Runs fn on a thread with a big stack: the system's network and TLS calls may need more than a request
 * thread has. With out, waits for it. Without, it runs a second later. */
static void
run(probe_fn fn, strbuf_t *out) {
  job_t now;
  job_t *job = out ? &now : malloc(sizeof(*job));
  pthread_attr_t attr;
  pthread_t thread;
  int err;

  if(!job) return;
  job->fn = fn;
  job->out = out;
  pthread_attr_init(&attr);
  pthread_attr_setstacksize(&attr, BIG_STACK);
  err = pthread_create(&thread, &attr, run_job, job);
  pthread_attr_destroy(&attr);
  if(err) {
    say(out, "pthread_create: %s", strerror(err));
    if(!out) free(job);
  } else if(out) {
    pthread_join(thread, NULL);
  } else {
    pthread_detach(thread);
  }
}

static void
probe_kernel(strbuf_t *out) {
  uint8_t target = 0, utok = 0, qa[16] = {0};
  uint32_t sec = 0;
  int r_target = kernel_get_targetid(&target);
  int r_sec = kernel_get_secflags(&sec);
  int r_utok = kernel_get_utokflags(&utok);
  int r_qa = kernel_get_qaflags(qa);

  say(out, "firmware 0x%08x", kernel_get_fw_version());
  say(out, "target id 0x%02x (ret %d), secflags 0x%x (ret %d), utokflags 0x%02x (ret %d), qaflags[1] 0x%02x qaflags[2] 0x%02x (ret %d)",
      target, r_target, sec, r_sec, utok, r_utok, qa[1], qa[2], r_qa);
  say(out, "debug mode as the ELF loader sets it: %s",
      target == 0x82 && (utok & 1) && (sec & 0x14) == 0x14 && (qa[1] & 3) == 3 && (qa[2] & 1) ? "yes" : "no");
}

static void
probe_title(strbuf_t *out, const char *api, int app_id, int lnc, char title[16]) {
  char id[16] = {0};
  int ret;

  if(app_id <= 0) return;
  ret = lnc ? sceLncUtilGetAppTitleId(app_id, id) : sceSystemServiceGetAppTitleId(app_id, id);
  id[sizeof(id) - 1] = 0;
  say(out, "%s title ID of 0x%08x: ret 0x%08x \"%s\"", api, app_id, ret, id);
  if(!ret && id[0] && !title[0]) memcpy(title, id, sizeof(id));
}

static void
probe_game(strbuf_t *out) {
  char title[16] = "";
  struct statfs *mnt;
  int lnc, sys, n;

  lnc = sceLncUtilGetAppIdOfRunningBigApp();
  sys = sceSystemServiceGetAppIdOfRunningBigApp();
  say(out, "running big app before init: lnc 0x%08x, system service 0x%08x", lnc, sys);
  say(out, "sceLncUtilInitialize: 0x%08x", sceLncUtilInitialize());
  lnc = sceLncUtilGetAppIdOfRunningBigApp();
  sys = sceSystemServiceGetAppIdOfRunningBigApp();
  say(out, "running big app after init: lnc 0x%08x, system service 0x%08x", lnc, sys);
  probe_title(out, "lnc", lnc, 1, title);
  probe_title(out, "system service", sys, 0, title);
  n = getmntinfo(&mnt, MNT_NOWAIT);
  say(out, "mounts: %d, showing those with \"%s\" or app0", n, title);
  for(int i = 0; i < n; i++) {
    if((title[0] && (strstr(mnt[i].f_mntfromname, title) || strstr(mnt[i].f_mntonname, title))) ||
       strstr(mnt[i].f_mntonname, "app0")) {
      say(out, "  %s -> %s (%s)", mnt[i].f_mntfromname, mnt[i].f_mntonname, mnt[i].f_fstypename);
    }
  }
}

/* One request to the payload manager's local API on loopback. Says its reply's body. */
static void
manager(strbuf_t *out, const char *method, const char *path) {
  struct sockaddr_in addr = {.sin_family = AF_INET, .sin_port = htons(MANAGER_PORT)};
  struct timeval tv = {.tv_sec = 120};
  char *buf = malloc(READ_BLOCK);
  const char *body;
  size_t len = 0;
  ssize_t n;
  int fd;

  if(!buf) return;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  len = snprintf(buf, READ_BLOCK,
                 "%s /api/v1/%s HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nX-PLDMGR-Request: 1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                 method, path, MANAGER_PORT);
  if((fd = socket(AF_INET, SOCK_STREAM, 0)) < 0) {
    say(out, "manager %s %s: socket: %s", method, path, strerror(errno));
    free(buf);
    return;
  }
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
  if(connect(fd, (struct sockaddr *)&addr, sizeof(addr)) || send(fd, buf, len, 0) != (ssize_t)len) {
    say(out, "manager %s %s: %s", method, path, strerror(errno));
  } else {
    len = 0;
    while(len < READ_BLOCK - 1 && (n = recv(fd, buf + len, READ_BLOCK - 1 - len, 0)) > 0) len += n;
    buf[len] = 0;
    body = strstr(buf, "\r\n\r\n");
    say(out, "manager %s %s: %s", method, path, body ? body + 4 : buf);
  }
  close(fd);
  free(buf);
}

static int
https_init(strbuf_t *out) {
  int net, ssl;

  if(http_ctx >= 0) return 0;
  say(out, "sceNetInit: 0x%08x", sceNetInit());
  net = sceNetPoolCreate("haul", 16 * 1024, 0);
  ssl = net < 0 ? -1 : sceSslInit(128 * 1024);
  http_ctx = ssl < 0 ? -1 : sceHttpInit(net, ssl, 32 * 1024);
  say(out, "net pool 0x%08x, ssl 0x%08x, http 0x%08x", net, ssl, http_ctx);
  if(http_ctx < 0) http_ctx = -1;
  return http_ctx < 0;
}

/* GETs url with every certificate check on and no callback that could wave a failure through. Saves the
 * body to path when given. Returns the bytes read, or -1. */
static long
fetch(strbuf_t *out, const char *url, const char *path) {
  int tmpl = -1, conn = -1, req = -1, status = 0, ret = 0, ssl_err = 0;
  uint32_t detail = 0;
  time_t start = time(NULL);
  long total = -1;
  char *buf = NULL;
  FILE *f = NULL;

  if(https_init(out)) return -1;
  if((ret = tmpl = sceHttpCreateTemplate(http_ctx, "Haul/" HAUL_VERSION, 2, 1)) < 0) goto done;
  if((ret = sceHttpsEnableOption(tmpl, HTTPS_CHECKS)) < 0) goto done;
  if((ret = conn = sceHttpCreateConnectionWithURL(tmpl, url, 0)) < 0) goto done;
  if((ret = req = sceHttpCreateRequestWithURL(conn, 0, url, 0)) < 0) goto done;
  if((ret = sceHttpSendRequest(req, NULL, 0)) < 0) {
    sceHttpsGetSslError(req, &ssl_err, &detail);
    goto done;
  }
  if((ret = sceHttpGetStatusCode(req, &status)) < 0 || status != 200) goto done;
  if(!(buf = malloc(READ_BLOCK)) || (path && !(f = fopen(path, "wb")))) {
    ret = -errno;
    goto done;
  }
  total = 0;
  while((ret = sceHttpReadData(req, buf, READ_BLOCK)) > 0) {
    if(f && fwrite(buf, 1, ret, f) != (size_t)ret) break;
    total += ret;
  }
  if(ret != 0) total = -1;
done:
  if(f && fclose(f)) total = -1;
  say(out, "%s: ret 0x%08x, HTTP %d, TLS error 0x%08x detail 0x%x, %ld bytes in %lds", url, ret, status,
      ssl_err, detail, total, (long)(time(NULL) - start));
  free(buf);
  if(req >= 0) sceHttpDeleteRequest(req);
  if(conn >= 0) sceHttpDeleteConnection(conn);
  if(tmpl >= 0) sceHttpDeleteTemplate(tmpl);
  return total;
}

/* Starts the downloaded Haul in a new process, as the ELF loader starts its own server. The new Haul then
 * stops this one by its process name and takes the port. */
static void
spawn_update(strbuf_t *out) {
  static char *const argv[] = {"haul.elf", NULL};
  pid_t self = getpid(), pid;
  uint8_t caps[16];
  uint64_t authid;
  intptr_t vnode;
  uint8_t *elf = NULL;
  struct stat st;
  FILE *f = NULL;

  if(stat(UPDATE_PATH, &st) || !(elf = malloc(st.st_size)) || !(f = fopen(UPDATE_PATH, "rb")) ||
     fread(elf, 1, st.st_size, f) != (size_t)st.st_size) {
    say(out, "spawn: could not read " UPDATE_PATH ": %s", strerror(errno));
  } else if(elfldr_sanity_check(elf, st.st_size)) {
    say(out, "spawn: " UPDATE_PATH " is not a PS5 ELF");
  } else if(!(vnode = kernel_get_proc_rootdir(self)) || kernel_get_ucred_caps(self, caps) ||
            !(authid = kernel_get_ucred_authid(self))) {
    say(out, "spawn: could not save this process's privileges");
  } else {
    if(elfldr_raise_privileges(self)) {
      say(out, "spawn: elfldr_raise_privileges failed");
    } else {
      signal(SIGCHLD, SIG_IGN);
      errno = 0;
      pid = elfldr_spawn(-1, argv, elf, st.st_size);
      say(out, "spawn: elfldr_spawn pid %d, errno %d (%s)", pid, errno, strerror(errno));
    }
    say(out, "spawn: restore jaildir %d, rootdir %d, caps %d, authid %d", kernel_set_proc_jaildir(self, vnode),
        kernel_set_proc_rootdir(self, vnode), kernel_set_ucred_caps(self, caps),
        kernel_set_ucred_authid(self, authid));
  }
  if(f) fclose(f);
  free(elf);
}

static void
probe_all(strbuf_t *out) {
  say(out, "Haul %s probe", HAUL_VERSION);
  probe_kernel(out);
  probe_game(out);
  manager(out, "GET", "info");
  manager(out, "GET", "status?id=haul");
}

static void
probe_update(strbuf_t *out) {
  fetch(out, "https://self-signed.badssl.com/", NULL);
  fetch(out, "https://wrong.host.badssl.com/", NULL);
  if(fetch(out, RELEASE_URL, UPDATE_PATH) > 0) {
    say(out, "spawning " UPDATE_PATH " in 1 s. Its result is in the log (/api/diagnostics)");
    run(spawn_update, NULL);
  } else {
    say(out, "not spawning: the download failed");
  }
}

static void
manager_launch(strbuf_t *out) {
  manager(out, "POST", "launch?id=haul");
}

static void
probe_manager(strbuf_t *out) {
  manager(out, "POST", "update?id=haul");
  say(out, "launching Haul through the payload manager in 1 s. Its result is in the log (/api/diagnostics)");
  run(manager_launch, NULL);
}
#else
static void
ps5_only(strbuf_t *out) {
  strbuf_append(out, "probe: PS5 only\n");
}

#define probe_all ps5_only
#define probe_update ps5_only
#define probe_manager ps5_only
#define run(fn, out) fn(out)
#endif

/* The reply is plain text, sent with the JSON helper to keep the probe small. */
static enum MHD_Result
reply(struct MHD_Connection *conn, probe_fn fn) {
  strbuf_t out = {0};

  run(fn, &out);
  return http_send_json(conn, MHD_HTTP_OK, &out);
}

enum MHD_Result
api_probe(struct MHD_Connection *conn, const drives_t *drives) {
  (void)drives;
  return reply(conn, probe_all);
}

enum MHD_Result
api_probe_update(struct MHD_Connection *conn, const drives_t *drives) {
  (void)drives;
  return reply(conn, probe_update);
}

enum MHD_Result
api_probe_manager(struct MHD_Connection *conn, const drives_t *drives) {
  (void)drives;
  return reply(conn, probe_manager);
}
