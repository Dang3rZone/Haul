/* Downloads for the Files view. A file is sent as it is, a folder as an uncompressed tar built while it
 * streams. Both are a list of parts with a known length, so any byte range can be served and a stopped
 * download picks up where it was. Data is read into MHD's buffer with pread (never sendfile). */
#include "download.h"

#include <dirent.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#include "http.h"

#define BLOCK 512ULL
#define USTAR_SIZE_MAX 077777777777ULL
#define HEADER_MAX (PATH_MAX + 4 * BLOCK)
/* The console's default socket send buffer is too small to fill a gigabit link. */
#define SEND_BUFFER (512 * 1024)
#define READ_BLOCK (1024 * 1024)

typedef struct {
  char *path;
  int dir;
  unsigned long long size;
  long long mtime;
  size_t head;              /* tar header bytes before the data, 0 for a single file */
  unsigned long long start; /* where this part starts in the stream */
} part_t;

typedef struct {
  part_t *parts;
  size_t count;
  size_t cap;
  size_t skip; /* tar names start here in each path, so the archive unpacks into the folder's own name */
  int tar;
  unsigned long long offset; /* first byte of the requested range */
  char *header;
  size_t header_part;
  int fd;
  size_t fd_part;
} download_t;

static void
download_free(void *cls) {
  download_t *d = cls;

  for(size_t i = 0; i < d->count; i++) free(d->parts[i].path);
  if(d->fd >= 0) close(d->fd);
  free(d->parts);
  free(d->header);
  free(d);
}

static unsigned long long
padded(const download_t *d, unsigned long long size) {
  return d->tar ? (size + BLOCK - 1) / BLOCK * BLOCK : size;
}

static size_t
pax_record(char *out, const char *key, const char *value) {
  size_t body = strlen(key) + strlen(value) + 3, len = body + 1;

  while(len != body + (size_t)snprintf(NULL, 0, "%zu", len)) len = body + (size_t)snprintf(NULL, 0, "%zu", len);
  return (size_t)sprintf(out, "%zu %s=%s\n", len, key, value);
}

static void
ustar(char *h, const char *name, char type, unsigned long long size, long long mtime) {
  unsigned sum = 0;

  memset(h, 0, BLOCK);
  snprintf(h, 100, "%s", name);
  sprintf(h + 100, "%07o", type == '5' ? 0755 : 0644);
  sprintf(h + 108, "%07o", 0);
  sprintf(h + 116, "%07o", 0);
  sprintf(h + 124, "%011llo", size > USTAR_SIZE_MAX ? 0 : size);
  sprintf(h + 136, "%011llo", mtime < 0 || mtime > (long long)USTAR_SIZE_MAX ? 0 : (unsigned long long)mtime);
  memset(h + 148, ' ', 8);
  h[156] = type;
  memcpy(h + 257, "ustar\0" "00", 8);
  for(size_t i = 0; i < BLOCK; i++) sum += (unsigned char)h[i];
  sprintf(h + 148, "%06o", sum);
}

/* Writes the header blocks for one entry and returns their length. A pax header comes first when the
 * name doesn't fit ustar's 100 bytes or the size its 8 GB, which game files often pass. */
static size_t
tar_header(char *out, const download_t *d, const part_t *p) {
  char name[PATH_MAX + 2], size[32];
  size_t pax = 0;

  snprintf(name, sizeof(name), "%s%s", p->path + d->skip, p->dir ? "/" : "");
  snprintf(size, sizeof(size), "%llu", p->size);
  if(strlen(name) >= 100) pax += pax_record(out + BLOCK + pax, "path", name);
  if(p->size > USTAR_SIZE_MAX) pax += pax_record(out + BLOCK + pax, "size", size);
  if(pax) {
    size_t blocks = (pax + BLOCK - 1) / BLOCK * BLOCK;
    memset(out + BLOCK + pax, 0, blocks - pax);
    ustar(out, "PaxHeader", 'x', pax, p->mtime);
    out += BLOCK + blocks;
    pax = BLOCK + blocks;
  }
  ustar(out, name, p->dir ? '5' : '0', p->size, p->mtime);
  return pax + BLOCK;
}

static int
add(download_t *d, const char *path, const struct stat *st) {
  part_t *p;

  if(d->count == d->cap) {
    size_t cap = d->cap ? d->cap * 2 : 64;
    part_t *parts = realloc(d->parts, cap * sizeof(part_t));
    if(!parts) return -1;
    d->parts = parts;
    d->cap = cap;
  }
  p = &d->parts[d->count];
  if(!(p->path = strdup(path))) return -1;
  p->dir = S_ISDIR(st->st_mode);
  p->size = p->dir ? 0 : (unsigned long long)st->st_size;
  p->mtime = st->st_mtime;
  d->count++;
  return 0;
}

static int
by_path(const void *a, const void *b) {
  return strcmp(((const part_t *)a)->path, ((const part_t *)b)->path);
}

/* Lists the folder breadth first without recursion (request threads have a small stack), with lstat only,
 * keeping folders and regular files. Each folder's entries are sorted so a resumed request sees the same
 * layout. */
static int
walk(download_t *d) {
  char *path = malloc(PATH_MAX);

  if(!path) return -1;
  for(size_t i = 0; i < d->count; i++) {
    size_t first = d->count;
    struct dirent *e;
    DIR *dir;

    if(!d->parts[i].dir || !(dir = opendir(d->parts[i].path))) continue;
    while((e = readdir(dir))) {
      struct stat st;
      if(!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..")) continue;
      if(snprintf(path, PATH_MAX, "%s/%s", d->parts[i].path, e->d_name) >= PATH_MAX) continue;
      if(lstat(path, &st) || !(S_ISDIR(st.st_mode) || S_ISREG(st.st_mode))) continue;
      if(add(d, path, &st)) {
        closedir(dir);
        free(path);
        return -1;
      }
    }
    closedir(dir);
    qsort(d->parts + first, d->count - first, sizeof(part_t), by_path);
  }
  free(path);
  return 0;
}

static ssize_t
read_part(void *cls, uint64_t pos, char *buf, size_t max) {
  download_t *d = cls;
  size_t lo = 0, hi = d->count;
  unsigned long long at = d->offset + pos, in, end;
  part_t *p;

  while(hi - lo > 1) {
    size_t mid = (lo + hi) / 2;
    if(d->parts[mid].start <= at) lo = mid;
    else hi = mid;
  }
  p = &d->parts[lo];
  in = at - p->start;
  if(in < p->head) {
    if(d->header_part != lo) tar_header(d->header, d, p);
    d->header_part = lo;
    if(max > p->head - in) max = p->head - in;
    memcpy(buf, d->header + in, max);
    return (ssize_t)max;
  }
  in -= p->head;
  if(in < p->size) {
    ssize_t n;
    if(d->fd_part != lo) {
      if(d->fd >= 0) close(d->fd);
      d->fd = open(p->path, O_RDONLY);
      d->fd_part = lo;
    }
    if(max > p->size - in) max = p->size - in;
    if(d->fd < 0) return MHD_CONTENT_READER_END_WITH_ERROR;
    if((n = pread(d->fd, buf, max, (off_t)in)) < 0) return MHD_CONTENT_READER_END_WITH_ERROR;
    if(n > 0) return n;
  }
  /* Tar padding and end blocks, or the rest of a file that shrank while it was sent: zeros keep the
   * length that was promised. */
  end = lo + 1 < d->count ? d->parts[lo + 1].start - p->start - p->head : padded(d, p->size) + 2 * BLOCK * d->tar;
  if(in < end && max > end - in) max = end - in;
  memset(buf, 0, max);
  return (ssize_t)max;
}

/* Only "bytes=a-b", "bytes=a-" and "bytes=-n". Anything else is ignored and the whole thing is sent. */
static int
parse_range(const char *range, unsigned long long total, unsigned long long *from, unsigned long long *to) {
  char *end;

  if(!range || strncmp(range, "bytes=", 6) || strchr(range, ',')) return 0;
  range += 6;
  if(*range == '-') {
    unsigned long long n = strtoull(range + 1, &end, 10);
    if(*end || end == range + 1) return 0;
    if(!n || !total) return -1;
    *from = n > total ? 0 : total - n;
    *to = total - 1;
    return 1;
  }
  *from = strtoull(range, &end, 10);
  if(end == range || *end != '-') return 0;
  range = end + 1;
  *to = *range ? strtoull(range, &end, 10) : total - 1;
  if(*range && (*end || *to < *from)) return 0;
  if(*from >= total) return -1;
  if(*to >= total) *to = total - 1;
  return 1;
}

enum MHD_Result
download_send(struct MHD_Connection *conn, const char *path, const struct stat *st) {
  const char *name = strrchr(path, '/') + 1;
  const char *if_range = MHD_lookup_connection_value(conn, MHD_HEADER_KIND, MHD_HTTP_HEADER_IF_RANGE);
  const union MHD_ConnectionInfo *info = MHD_get_connection_info(conn, MHD_CONNECTION_INFO_CONNECTION_FD);
  download_t *d = calloc(1, sizeof(download_t));
  unsigned long long total = 0, from = 0, to, hash = 14695981039346656037ULL;
  char etag[24], value[64], *disposition;
  struct MHD_Response *resp;
  enum MHD_Result ret;
  int ranged, sndbuf = SEND_BUFFER;

  if(info) setsockopt(info->connect_fd, SOL_SOCKET, SO_SNDBUF, &sndbuf, sizeof(sndbuf));
  if(!d) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  d->fd = -1;
  d->fd_part = d->header_part = (size_t)-1;
  d->tar = S_ISDIR(st->st_mode);
  d->skip = (size_t)(name - path);
  if(add(d, path, st) || (d->tar && walk(d)) || !(d->header = malloc(HEADER_MAX))) {
    download_free(d);
    return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  }
  for(size_t i = 0; i < d->count; i++) {
    part_t *p = &d->parts[i];
    p->start = total;
    p->head = d->tar ? tar_header(d->header, d, p) : 0;
    total += p->head + padded(d, p->size);
    for(const char *c = p->path; *c; c++) hash = (hash ^ (unsigned char)*c) * 1099511628211ULL;
    hash = (hash ^ p->size ^ ((unsigned long long)p->mtime << 20)) * 1099511628211ULL;
  }
  total += 2 * BLOCK * d->tar;
  snprintf(etag, sizeof(etag), "\"%016llx\"", hash);
  to = total ? total - 1 : 0;
  ranged = if_range && strcmp(if_range, etag) ? 0
           : parse_range(MHD_lookup_connection_value(conn, MHD_HEADER_KIND, MHD_HTTP_HEADER_RANGE), total, &from, &to);
  if(ranged < 0) {
    download_free(d);
    if(!(resp = MHD_create_response_from_buffer(0, "", MHD_RESPMEM_PERSISTENT))) return MHD_NO;
    snprintf(value, sizeof(value), "bytes */%llu", total);
    MHD_add_response_header(resp, MHD_HTTP_HEADER_CONTENT_RANGE, value);
    ret = MHD_queue_response(conn, MHD_HTTP_RANGE_NOT_SATISFIABLE, resp);
    MHD_destroy_response(resp);
    return ret;
  }
  d->offset = from;
  if(!(resp = MHD_create_response_from_callback(total ? to - from + 1 : 0, READ_BLOCK, read_part, d, download_free))) {
    download_free(d);
    return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  }
  if((disposition = malloc(3 * strlen(name) + 64))) {
    char *o = disposition + sprintf(disposition, "attachment; filename*=UTF-8''");
    for(const unsigned char *c = (const unsigned char *)name; *c; c++) {
      o += strchr("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-_", *c) ? sprintf(o, "%c", *c)
                                                                                            : sprintf(o, "%%%02X", *c);
    }
    strcpy(o, d->tar ? ".tar" : "");
    MHD_add_response_header(resp, MHD_HTTP_HEADER_CONTENT_DISPOSITION, disposition);
    free(disposition);
  }
  MHD_add_response_header(resp, MHD_HTTP_HEADER_CONTENT_TYPE, d->tar ? "application/x-tar" : "application/octet-stream");
  MHD_add_response_header(resp, MHD_HTTP_HEADER_ACCEPT_RANGES, "bytes");
  MHD_add_response_header(resp, MHD_HTTP_HEADER_ETAG, etag);
  if(ranged) {
    snprintf(value, sizeof(value), "bytes %llu-%llu/%llu", from, to, total);
    MHD_add_response_header(resp, MHD_HTTP_HEADER_CONTENT_RANGE, value);
  }
  ret = MHD_queue_response(conn, ranged ? MHD_HTTP_PARTIAL_CONTENT : MHD_HTTP_OK, resp);
  MHD_destroy_response(resp);
  return ret;
}
