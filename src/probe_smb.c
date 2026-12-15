/* Throwaway probe for #67, never merged: POST /api/probe/smb?op=ls|read|write&host=&share=&path=&user=[&mb=][&depth=]
 * with the password in the X-Smb-Pass header, so it's never in a URL or the log. Built only with HAUL_SMB (the PS5
 * build), on its own thread with a big stack, since libsmb2's stack use on the request threads is unknown. */
#ifdef HAUL_SMB
#include "probe_smb.h"
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <smb2/smb2.h>
#include <smb2/libsmb2.h>

#define STACK (512 * 1024)
#define MIB (1024 * 1024)
#define CHUNK_MAX (4 * MIB)
#define DEPTH_MAX 8
#define ENTRIES_MAX 200

typedef struct {
  const char *op, *host, *share, *path, *user, *pass;
  uint64_t bytes;
  int depth;
  strbuf_t out;
} job_t;

typedef struct pipe pipe_t;
typedef struct {
  pipe_t *p;
  int i;
} slot_t;

/* `depth` reads or writes in flight on one file, each slot reissued from its callback until `total` is covered. */
struct pipe {
  struct smb2_context *smb2;
  struct smb2fh *fh;
  uint8_t *buf[DEPTH_MAX];
  slot_t slot[DEPTH_MAX];
  uint32_t chunk;
  uint64_t next, total, done;
  int depth, pending, error, write;
};

static double
now(void) {
  struct timespec t;

  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec + t.tv_nsec / 1e9;
}

static void issue(pipe_t *p, int i);

static void
done_cb(struct smb2_context *smb2, int status, void *data, void *cb_data) {
  slot_t *s = cb_data;

  (void)smb2;
  (void)data;
  s->p->pending--;
  /* total never passes the file's size, so a 0 byte answer is a failure too. */
  if(status <= 0) {
    if(!s->p->error) s->p->error = status ? status : -EIO;
    return;
  }
  s->p->done += status;
  if(!s->p->error) issue(s->p, s->i);
}

static void
issue(pipe_t *p, int i) {
  uint32_t n;
  int r;

  if(p->next >= p->total) return;
  n = p->total - p->next < p->chunk ? (uint32_t)(p->total - p->next) : p->chunk;
  r = p->write ? smb2_pwrite_async(p->smb2, p->fh, p->buf[i], n, p->next, done_cb, &p->slot[i])
               : smb2_pread_async(p->smb2, p->fh, p->buf[i], n, p->next, done_cb, &p->slot[i]);
  if(r < 0) {
    p->error = r;
    return;
  }
  p->next += n;
  p->pending++;
}

/* Times the transfer and adds bytes, seconds and MB/s (10^6 bytes) to the answer. */
static void
transfer(job_t *j, pipe_t *p) {
  struct pollfd fd;
  double start = now(), secs;
  int i;

  for(i = 0; i < p->depth && (p->buf[i] = calloc(1, p->chunk)); i++) {
    p->slot[i].p = p;
    p->slot[i].i = i;
  }
  if(i < p->depth) p->error = -ENOMEM;
  for(i = 0; i < p->depth && !p->error; i++) issue(p, i);
  while(p->pending) {
    fd.fd = smb2_get_fd(p->smb2);
    fd.events = smb2_which_events(p->smb2);
    fd.revents = 0;
    if(poll(&fd, 1, 1000) < 0 || smb2_service(p->smb2, fd.revents) < 0) {
      if(!p->error) p->error = -EIO;
      break;
    }
  }
  secs = now() - start;
  strbuf_appendf(&j->out, ",\"chunk\":%u,\"depth\":%d,\"bytes\":%llu,\"seconds\":%.2f,\"mbPerSec\":%.1f", p->chunk,
                 p->depth, (unsigned long long)p->done, secs, secs > 0 ? p->done / 1e6 / secs : 0);
  if(p->error) {
    strbuf_append(&j->out, ",\"error\":");
    strbuf_append_json_string(&j->out, strerror(-p->error));
    strbuf_append(&j->out, ",\"smb\":");
    strbuf_append_json_string(&j->out, smb2_get_error(p->smb2));
  }
}

static void
fail(job_t *j, struct smb2_context *smb2, const char *what) {
  strbuf_append(&j->out, ",\"error\":");
  strbuf_append_json_string(&j->out, what);
  strbuf_append(&j->out, ",\"smb\":");
  strbuf_append_json_string(&j->out, smb2_get_error(smb2));
}

static void
list(job_t *j, struct smb2_context *smb2) {
  struct smb2_statvfs v;
  struct smb2dir *dir;
  struct smb2dirent *e;
  int n = 0;

  if(!smb2_statvfs(smb2, j->path, &v))
    strbuf_appendf(&j->out, ",\"total\":%llu,\"free\":%llu", (unsigned long long)v.f_bsize * v.f_blocks,
                   (unsigned long long)v.f_bsize * v.f_bavail);
  if(!(dir = smb2_opendir(smb2, j->path))) {
    fail(j, smb2, "opendir");
    return;
  }
  strbuf_append(&j->out, ",\"entries\":[");
  while((e = smb2_readdir(smb2, dir)) && n < ENTRIES_MAX) {
    strbuf_append(&j->out, n++ ? ",{\"name\":" : "{\"name\":");
    strbuf_append_json_string(&j->out, e->name);
    strbuf_appendf(&j->out, ",\"dir\":%s,\"size\":%llu}", e->st.smb2_type == SMB2_TYPE_DIRECTORY ? "true" : "false",
                   (unsigned long long)e->st.smb2_size);
  }
  strbuf_appendf(&j->out, "],\"more\":%s", e ? "true" : "false");
  smb2_closedir(smb2, dir);
}

static void
move_data(job_t *j, struct smb2_context *smb2, int write) {
  pipe_t p = {.smb2 = smb2, .depth = j->depth, .write = write, .total = j->bytes};
  struct smb2_stat_64 st = {0};
  strbuf_t file = {0};
  int i;

  p.chunk = write ? smb2_get_max_write_size(smb2) : smb2_get_max_read_size(smb2);
  if(p.chunk > CHUNK_MAX || !p.chunk) p.chunk = CHUNK_MAX;
  /* A write only ever touches <path>/.haul-probe, deleted afterwards. */
  if(write) strbuf_appendf(&file, "%s%s.haul-probe", j->path, *j->path ? "/" : "");
  else strbuf_append(&file, j->path);
  if(file.failed) fail(j, smb2, "out of memory");
  else if(!write && smb2_stat(smb2, file.data, &st) < 0) fail(j, smb2, "stat");
  else if(!(p.fh = smb2_open(smb2, file.data, write ? O_WRONLY | O_CREAT | O_TRUNC : O_RDONLY))) fail(j, smb2, "open");
  else {
    if(!write && st.smb2_size < p.total) p.total = st.smb2_size;
    transfer(j, &p);
    smb2_close(smb2, p.fh);
    if(write) strbuf_appendf(&j->out, ",\"deleted\":%s", smb2_unlink(smb2, file.data) ? "false" : "true");
    for(i = 0; i < p.depth; i++) free(p.buf[i]);
  }
  strbuf_free(&file);
}

static void *
worker(void *arg) {
  job_t *j = arg;
  struct smb2_context *smb2 = smb2_init_context();
  double start = now();

  strbuf_append(&j->out, "{\"op\":");
  strbuf_append_json_string(&j->out, j->op);
  if(!smb2) {
    strbuf_append(&j->out, ",\"error\":\"no context\"}");
    return NULL;
  }
  smb2_set_security_mode(smb2, SMB2_NEGOTIATE_SIGNING_ENABLED);
  smb2_set_timeout(smb2, 20);
  if(*j->pass) smb2_set_password(smb2, j->pass);
  if(smb2_connect_share(smb2, j->host, j->share, *j->user ? j->user : NULL) < 0) {
    fail(j, smb2, "connect");
  } else {
    strbuf_appendf(&j->out, ",\"connectMs\":%.0f,\"dialect\":\"0x%04x\",\"maxRead\":%u,\"maxWrite\":%u",
                   (now() - start) * 1000, smb2_get_dialect(smb2), smb2_get_max_read_size(smb2),
                   smb2_get_max_write_size(smb2));
    if(!strcmp(j->op, "ls")) list(j, smb2);
    else move_data(j, smb2, !strcmp(j->op, "write"));
    smb2_disconnect_share(smb2);
  }
  smb2_destroy_context(smb2);
  strbuf_append(&j->out, "}");
  return NULL;
}

static const char *
arg(struct MHD_Connection *conn, const char *key) {
  const char *v = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, key);

  return v ? v : "";
}

enum MHD_Result
api_probe_smb(struct MHD_Connection *conn, const drives_t *drives) {
  const char *pass = MHD_lookup_connection_value(conn, MHD_HEADER_KIND, "X-Smb-Pass");
  job_t j = {.op = arg(conn, "op"), .host = arg(conn, "host"), .share = arg(conn, "share"),
             .path = arg(conn, "path"), .user = arg(conn, "user"), .pass = pass ? pass : ""};
  long mb = atol(arg(conn, "mb")), depth = atol(arg(conn, "depth"));
  pthread_attr_t attr;
  pthread_t thread;

  (void)drives;
  if((strcmp(j.op, "ls") && strcmp(j.op, "read") && strcmp(j.op, "write")) || !*j.host || !*j.share)
    return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "op (ls, read or write), host and share are needed");
  j.bytes = (uint64_t)(mb > 0 && mb <= 65536 ? mb : 1024) * MIB;
  j.depth = depth > 0 && depth <= DEPTH_MAX ? (int)depth : 1;
  pthread_attr_init(&attr);
  pthread_attr_setstacksize(&attr, STACK);
  if(pthread_create(&thread, &attr, worker, &j)) {
    pthread_attr_destroy(&attr);
    return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "no thread");
  }
  pthread_attr_destroy(&attr);
  pthread_join(thread, NULL);
  return http_send_json(conn, MHD_HTTP_OK, &j.out);
}
#endif
