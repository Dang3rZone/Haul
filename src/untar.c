#include "untar.h"

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "tasks.h"

#define BLOCK 512
#define NOT_TAR "not a tar"
#define ONE_FOLDER "the tar must hold exactly one folder"

struct untar {
  int (*flush)(int fd);
  unsigned long long max_file;
  unsigned long long left; /* data bytes left in the current entry */
  unsigned long long size; /* the next entry's size from a pax header */
  int has_size;
  size_t pad;              /* padding after the entry's data, up to the next block */
  size_t used;             /* header bytes gathered */
  size_t pax_used;         /* pax data bytes gathered */
  int pax;                 /* the current entry is a pax header */
  int fd;                  /* the file being written, or -1 */
  int ended;               /* the end marker arrived, anything after it is dropped */
  int seen;                /* an entry arrived */
  const char *error;
  char head[BLOCK];
  char top[NAME_MAX + 1];  /* the one folder's name */
  char root[PATH_MAX];
  char path[PATH_MAX];     /* the next entry's path, from a pax header or its own header */
  char out[PATH_MAX];
  char paxbuf[2 * PATH_MAX + 1];
};

static int
fail(untar_t *x, const char *why) {
  x->error = why;
  return -1;
}

/* An octal field, NUL or space terminated. */
static int
octal(const char *f, size_t n, unsigned long long *v) {
  size_t i = 0;

  *v = 0;
  while(i < n && f[i] == ' ') i++;
  if(i == n || f[i] < '0' || f[i] > '7') return -1;
  for(; i < n && f[i] >= '0' && f[i] <= '7'; i++) *v = *v * 8 + (unsigned)(f[i] - '0');
  return i == n || !f[i] || f[i] == ' ' ? 0 : -1;
}

static int
valid(const char *h) {
  unsigned long long want;
  unsigned sum = 0;

  for(size_t i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? ' ' : (unsigned char)h[i];
  return !memcmp(h + 257, "ustar", 5) && !octal(h + 148, 8, &want) && want == sum;
}

/* Any part a name Files wouldn't take. An empty first part also refuses absolute paths. */
static int
unsafe(const char *p) {
  char part[NAME_MAX + 1];

  for(;;) {
    const char *slash = strchr(p, '/');
    size_t n = slash ? (size_t)(slash - p) : strlen(p);

    if(n > NAME_MAX) return 1;
    memcpy(part, p, n);
    part[n] = 0;
    if(!tasks_valid_name(part)) return 1;
    if(!slash) return 0;
    p = slash + 1;
  }
}

/* Reads `len key=value\n` records. Only path and size matter. */
static int
pax_read(untar_t *x) {
  char *p = x->paxbuf, *end = p + x->pax_used;

  *end = 0;
  while(p < end) {
    char *sp, *eq, *val;
    unsigned long len = strtoul(p, &sp, 10);
    size_t vlen;

    if(sp == p || *sp != ' ' || len <= (size_t)(sp - p) + 1 || len > (size_t)(end - p) || p[len - 1] != '\n' ||
       !(eq = memchr(sp, '=', p + len - sp))) {
      return -1;
    }
    val = eq + 1;
    vlen = (size_t)(p + len - 1 - val);
    if(eq - sp == 5 && !memcmp(sp + 1, "path", 4)) {
      if(!vlen || vlen >= sizeof(x->path) || memchr(val, 0, vlen)) return -1;
      memcpy(x->path, val, vlen);
      x->path[vlen] = 0;
    } else if(eq - sp == 5 && !memcmp(sp + 1, "size", 4)) {
      x->size = strtoull(val, &sp, 10);
      if(!vlen || sp != val + vlen) return -1;
      x->has_size = 1;
    }
    p += len;
  }
  return 0;
}

/* The current entry's data is all in. */
static int
entry_done(untar_t *x) {
  int fd = x->fd;

  if(x->pax) {
    x->pax = 0;
    return pax_read(x) ? fail(x, NOT_TAR) : 0;
  }
  if(fd < 0) return 0;
  x->fd = -1;
  if(x->flush(fd)) {
    int err = errno;

    close(fd);
    errno = err;
    return -1;
  }
  return close(fd);
}

static int
begin(untar_t *x, unsigned long long size) {
  x->left = size;
  x->pad = (BLOCK - size % BLOCK) % BLOCK;
  return size ? 0 : entry_done(x);
}

static int
header(untar_t *x) {
  const char *h = x->head, *rest, *slash;
  unsigned long long size;
  size_t len, first;
  char type = h[156];
  int i;

  for(i = 0; i < BLOCK && !h[i]; i++) {}
  if(i == BLOCK) return x->ended = 1, 0;
  if(!valid(h) || octal(h + 124, 12, &size)) return fail(x, NOT_TAR);
  if(type == 'x') {
    if(size >= sizeof(x->paxbuf)) return fail(x, NOT_TAR);
    x->pax = 1;
    x->pax_used = 0;
    return begin(x, size);
  }
  if(type != '0' && type != '\0' && type != '5') return fail(x, "the tar holds something other than files and folders");
  if(x->has_size) size = x->size;
  if(!x->path[0]) snprintf(x->path, sizeof(x->path), "%.155s%s%.100s", h + 345, h[345] ? "/" : "", h);
  x->has_size = 0;
  len = strlen(x->path);
  while(len && x->path[len - 1] == '/') x->path[--len] = 0;
  if(unsafe(x->path)) return fail(x, "the tar holds a path Haul won't restore");
  slash = strchr(x->path, '/');
  first = slash ? (size_t)(slash - x->path) : len;
  /* The first entry names the one folder. */
  if(!x->seen) snprintf(x->top, sizeof(x->top), "%.*s", (int)first, x->path);
  if(strlen(x->top) != first || memcmp(x->top, x->path, first)) return fail(x, ONE_FOLDER);
  x->seen = 1;
  rest = slash ? slash + 1 : "";
  if(!*rest && type != '5') return fail(x, ONE_FOLDER);
  if(snprintf(x->out, sizeof(x->out), "%s/%s", x->root, rest) >= (int)sizeof(x->out)) return errno = ENAMETOOLONG, -1;
  x->path[0] = 0;
  if(type == '5') {
    /* The folder itself is the root. */
    if(*rest && mkdir(x->out, 0777) && errno != EEXIST) return -1;
  } else {
    if(x->max_file && size > x->max_file) return fail(x, "a file in the tar is over 4 GB, which a FAT32 drive can't hold");
    if((x->fd = open(x->out, O_WRONLY | O_CREAT | O_EXCL, 0666)) < 0) return -1;
  }
  return begin(x, size);
}

untar_t *
untar_open(const char *root, unsigned long long max_file, int (*flush)(int fd)) {
  untar_t *x = calloc(1, sizeof(*x));

  if(!x) return NULL;
  snprintf(x->root, sizeof(x->root), "%s", root);
  x->max_file = max_file;
  x->flush = flush;
  x->fd = -1;
  return x;
}

int
untar_feed(untar_t *x, const char *data, size_t n) {
  x->error = NULL;
  while(n && !x->ended) {
    size_t k;

    if(x->left) {
      k = n < x->left ? n : (size_t)x->left;
      if(x->pax) {
        memcpy(x->paxbuf + x->pax_used, data, k);
        x->pax_used += k;
      } else {
        for(size_t off = 0; x->fd >= 0 && off < k;) {
          ssize_t w = write(x->fd, data + off, k - off);

          if(w <= 0) return -1;
          off += (size_t)w;
        }
      }
      x->left -= k;
      if(!x->left && entry_done(x)) return -1;
    } else if(x->pad) {
      k = n < x->pad ? n : x->pad;
      x->pad -= k;
    } else {
      k = BLOCK - x->used < n ? BLOCK - x->used : n;
      memcpy(x->head + x->used, data, k);
      x->used += k;
      if(x->used == BLOCK) {
        x->used = 0;
        if(header(x)) return -1;
      }
    }
    data += k;
    n -= k;
  }
  return 0;
}

int
untar_end(untar_t *x) {
  x->error = NULL;
  if(!x->ended) return fail(x, "the tar is cut short");
  return x->seen ? 0 : fail(x, "the tar is empty");
}

const char *
untar_error(const untar_t *x) {
  return x->error;
}

void
untar_free(untar_t *x) {
  if(!x) return;
  if(x->fd >= 0) close(x->fd);
  free(x);
}
