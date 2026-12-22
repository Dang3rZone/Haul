#include "tasks.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#ifdef __PROSPERO__
#include <sys/mount.h>
#else
#include <sys/vfs.h>
#endif
#include <unistd.h>

#include "drives.h"
#include "files.h"
#include "games.h"
#include "http.h"
#include "install.h"
#include "library.h"
#include "log.h"
#include "notify.h"
#include "repack.h"
#include "running.h"
#include "tree.h"
#include "uninstall.h"
#include "untar.h"

#define COPY_CHUNK (1024 * 1024)
#define HISTORY_MAX 20
#define TEMP_PREFIX ".haul-"
#define TEMP_LIST "/data/haul/temp"
/* An upload's Replace while it swaps: the old copy's aside path, a NUL, then its own path. */
#define REPLACE_STATE "/data/haul/replace"
#define ASIDE_PREFIX ".replaced"
#define AVAIL(vfs) ((unsigned long long)(vfs).f_bavail * (vfs).f_frsize)
#define WORKER_STACK (64 * 1024)
#define FAT32_FILE_MAX 0xFFFFFFFFULL

typedef enum { QUEUED, RUNNING, DONE, FAILED, CANCELED } state_t;

static const char *state_names[] = {"queued", "running", "done", "failed", "canceled"};
static const char *kind_names[] = {"move", "copy", "delete", "upload", "remove languages", "put back languages", "install"};

typedef struct task {
  unsigned id;
  char src[PATH_MAX];
  char dest[PATH_MAX];
  char to_drive[16];
  int kind;  /* TASK_MOVE, TASK_COPY, TASK_DELETE, TASK_UPLOAD (src is then the file name), TASK_LANGUAGES, TASK_RESTORE or TASK_INSTALL */
  uint64_t drop; /* TASK_LANGUAGES: the languages removed */
  int copy;  /* bytes are copied (a copy, or a move between drives) */
  int uninstall; /* a delete that also uninstalls the last copy of a registered game */
  unsigned long long total;
  unsigned long long need;
  unsigned long long done;
  state_t state;
  int cancel;
  char error[128];
  struct task *next;
} task_t;

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t wake = PTHREAD_COND_INITIALIZER;
static task_t *tasks;
static unsigned next_id = 1;
static int worker_running;

static int
is_active(const task_t *t) {
  return t->state == QUEUED || t->state == RUNNING;
}

static int
canceled(task_t *t) {
  int cancel;

  pthread_mutex_lock(&lock);
  cancel = t->cancel;
  pthread_mutex_unlock(&lock);
  return cancel;
}

/* Waits until the data is on the disk. sync() isn't enough: it may return before the buffers are written. */
static int
flush(int fd) {
#ifndef __PROSPERO__
  /* Lets the Linux tests fail every flush with the errno HAUL_FAIL_FLUSH names. */
  const char *fail = getenv("HAUL_FAIL_FLUSH");

  if(fail) {
    errno = atoi(fail);
    return -1;
  }
#endif
  return fsync(fd);
}

static int
flush_path(const char *path) {
  int fd = open(path, O_RDONLY);
  int ret = fd < 0 ? -1 : flush(fd);

  if(fd >= 0) close(fd);
  return ret;
}

static int
copy_file(task_t *t, const char *src, const char *dst, mode_t mode, char *buf) {
  int in = open(src, O_RDONLY);
  int out = in < 0 ? -1 : open(dst, O_WRONLY | O_CREAT | O_EXCL, mode & 0777);
  ssize_t n = 0;
  int ret = -1;

  while(out >= 0 && !canceled(t) && (n = read(in, buf, COPY_CHUNK)) > 0) {
    for(ssize_t off = 0, w; off < n; off += w) {
      if((w = write(out, buf + off, (size_t)(n - off))) <= 0) {
        n = -1;
        break;
      }
    }
    if(n < 0) break;
#ifndef __PROSPERO__
    /* Lets the Linux tests hold a copy running until they cancel it: HAUL_SLOW_COPY milliseconds a chunk. */
    if(getenv("HAUL_SLOW_COPY")) usleep(atoi(getenv("HAUL_SLOW_COPY")) * 1000);
#endif
    pthread_mutex_lock(&lock);
    t->done += (unsigned long long)n;
    pthread_mutex_unlock(&lock);
  }
  if(out >= 0 && n == 0 && !flush(out)) ret = 0;
  if(out >= 0 && close(out) && !ret) ret = -1;
  if(in >= 0) close(in);
  return ret;
}

typedef struct {
  task_t *task;
  size_t src_len; /* What follows the source's path is the same below the copy. */
  const char *dst;
  char *buf;
} copy_t;

/* Copies one entry of the source tree to the same place in the copy. Folders come before what they hold. */
static int
copy_entry(const char *path, const struct stat *st, void *ctx) {
  copy_t *c = ctx;
  char dst[PATH_MAX];

  if(canceled(c->task) || snprintf(dst, sizeof(dst), "%s%s", c->dst, path + c->src_len) >= (int)sizeof(dst)) return 1;
  if(S_ISREG(st->st_mode)) return copy_file(c->task, path, dst, st->st_mode, c->buf) ? 1 : 0;
  if(S_ISDIR(st->st_mode)) return mkdir(dst, 0777) ? 1 : 0;
  if(S_ISLNK(st->st_mode)) {
    char target[PATH_MAX];
    ssize_t n = readlink(path, target, sizeof(target) - 1);

    if(n < 0) return 1;
    target[n] = 0;
    return symlink(target, dst) ? 1 : 0;
  }
  return 0;
}

/* What went wrong in words a user can act on. Anything else keeps the system's own text. */
static const char *
plain_error(int err) {
  switch(err) {
  case ENOSPC: return "the drive is full";
  case EIO: return "the drive couldn't be read or written, check its connection";
  case EROFS: return "the drive is read-only";
  case ENOENT: return "it was moved or deleted meanwhile";
  case EACCES:
  case EPERM: return "the console didn't allow it";
  case ENAMETOOLONG: return "a name or path is too long";
  case EHOSTUNREACH:
  case ETIMEDOUT:
  case ECONNRESET:
  case ENOTCONN:
  case EPIPE: return "the PC or NAS stopped answering";
  default: return strerror(err);
  }
}

static void
finish(task_t *t, state_t state, const char *error) {
  static const char *states[] = {"queued", "running", "done", "failed", "canceled"};
  static const char *done_words[] = {"moved", "copied", "deleted", "uploaded", "trimmed", "restored", "installed"};
  const char *name = strrchr(t->src, '/') ? strrchr(t->src, '/') + 1 : t->src;

  pthread_mutex_lock(&lock);
  t->state = state;
  if(error) snprintf(t->error, sizeof(t->error), "%s", error);
  pthread_cond_signal(&wake); /* Queued tasks wait while an upload runs. */
  pthread_mutex_unlock(&lock);
  log_line("%s %s%s%s: %s%s%s", kind_names[t->kind], t->src, t->dest[0] ? " -> " : "", t->dest, states[state],
           error ? ", " : "", error ? error : "");
  /* A console notification, so the end of a long task is seen from a game. A cancel was the user's own doing. */
  if(state == DONE) notify_user("Haul: %s %s", name, error ? error : done_words[t->kind]);
  if(state == FAILED) notify_user("Haul: %s could not be %s: %s", name, done_words[t->kind], error ? error : "unknown error");
}

static unsigned long long
free_space(const char *path) {
  struct statvfs vfs;

  return statvfs(path, &vfs) ? 0 : (unsigned long long)vfs.f_bavail * vfs.f_frsize;
}

/* Writes `data` to the file `file` in Haul's own folder (a drive root prefix in front) and syncs it. Returns 0
 * once it's on disk. */
static int
note(const char *file, const char *data, size_t len) {
  char path[PATH_MAX];
  int fd, failed;

  snprintf(path, sizeof(path), "%s/data/haul", drives_root_prefix());
  mkdir(path, 0777);
  snprintf(path, sizeof(path), "%s%s", drives_root_prefix(), file);
  if((fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0666)) < 0) return -1;
  failed = write(fd, data, len) != (ssize_t)len || fsync(fd);
  return close(fd) || failed ? -1 : 0;
}

/* Writes the temp copy's path to Haul's own folder before copying, so the next start removes it even
 * outside the scan roots. One worker means one temp at a time, so the list is one line. It isn't cleared
 * after the rename: at start nothing runs, so a listed path that still exists is a leftover. Best effort,
 * a failed write doesn't stop the copy. */
static void
note_temp(const char *temp) {
  note(TEMP_LIST, temp, strlen(temp));
}

/* Creates `dir` and its missing parents (a drive's etaHEN/games before the first move into it). Folders
 * that exist are left as they are. */
static void
make_dirs(const char *dir) {
  char path[PATH_MAX];

  snprintf(path, sizeof(path), "%s", dir);
  for(char *p = path + 1; (p = strchr(p, '/')); *p++ = '/') {
    *p = 0;
    mkdir(path, 0777);
  }
  mkdir(path, 0777);
}

/* Adds a copied chunk to the task's progress. Nonzero once it's canceled. */
static int
step(void *ctx, unsigned long long bytes) {
  task_t *t = ctx;

  pthread_mutex_lock(&lock);
  t->done += bytes;
  pthread_mutex_unlock(&lock);
  return canceled(t);
}

/* Writes the trimmed packs into a hidden temp beside the game, removed at start if Haul stops meanwhile. */
static void
run_languages(task_t *t) {
  char temp[PATH_MAX];
  const char *err;

  if(t->kind == TASK_RESTORE) {
    err = repack_restore(t->src);
    return finish(t, err ? FAILED : DONE, err);
  }
  /* A plain folder's files are only renamed into the shelf: no temp and no space needed. */
  if(strcmp(games_folder_packing(t->src), "zstd")) {
    err = repack_remove(t->src, t->drop, NULL, step, t);
    return finish(t, err ? FAILED : DONE, err);
  }
  if(free_space(t->src) < t->need) return finish(t, FAILED, "not enough space");
  if(snprintf(temp, sizeof(temp), "%.*s/" TEMP_PREFIX "%u", (int)(strrchr(t->src, '/') - t->src), t->src, t->id) >= (int)sizeof(temp)) {
    return finish(t, FAILED, "path too long");
  }
  note_temp(temp);
  tree_remove(temp);
  err = mkdir(temp, 0777) ? plain_error(errno) : repack_remove(t->src, t->drop, temp, step, t);
  tree_remove(temp);
  if(err && canceled(t)) return finish(t, CANCELED, NULL);
  finish(t, err ? FAILED : DONE, err);
}

/* A move into the library: copied into a hidden temp on the share and renamed into place there, then the console
 * copy goes. A failure or cancel leaves the console copy as it was. */
static void
run_to_library(task_t *t) {
  int err = library_copy_in(t->src, t->dest, t->id, step, t);

  if(err) return finish(t, canceled(t) ? CANCELED : FAILED, canceled(t) ? NULL : plain_error(-err));
  tree_remove(t->src);
  finish(t, DONE, tree_exists(t->src) ? "copied, but the original could not be fully deleted" : NULL);
}

/* Copies into a hidden temp name, renames it into place once complete, and only then deletes the
 * original (kept for a copy). A failure or cancel removes the partial copy and leaves the original
 * untouched. A delete removes the whole tree. A library game is copied out of the share the same way. */
static void
run(task_t *t) {
  char parent[PATH_MAX];
  char temp[PATH_MAX];
  const char *name;
  char *buf;
  copy_t c;
  int err;

  if(t->kind == TASK_LANGUAGES || t->kind == TASK_RESTORE) return run_languages(t);
  if(t->kind == TASK_INSTALL) {
    const char *error = install_run(t->src, step, t);

    return finish(t, !error ? DONE : canceled(t) ? CANCELED : FAILED, canceled(t) ? NULL : error);
  }
  if(t->kind == TASK_DELETE) {
    char title_id[16];
    int clean = t->uninstall && !uninstall_prepare(t->src, title_id);

    tree_remove(t->src);
    if(tree_exists(t->src)) return finish(t, DONE, "could not be fully deleted");
    if(clean) uninstall_finish(title_id);
    return finish(t, DONE, NULL);
  }
  if(library_is_path(t->dest)) return run_to_library(t);
  name = strrchr(t->dest, '/') + 1;
  snprintf(parent, sizeof(parent), "%.*s", (int)(name - 1 - t->dest), t->dest);
  make_dirs(parent);
  if(!t->copy) {
    struct statvfs vfs;
    tree_size_t size;

    if(!rename(t->src, t->dest)) return finish(t, DONE, NULL);
    if(errno != EXDEV) return finish(t, FAILED, plain_error(errno));
    /* The system refused a same drive rename: copy, measured like a move across drives (#50). */
    if(statvfs(parent, &vfs) || tree_measure(t->src, vfs.f_bsize ? vfs.f_bsize : 4096, &size)) {
      return finish(t, FAILED, "could not read the source");
    }
    t->copy = 1;
    t->total = size.bytes;
    t->need = size.need;
  }
  if(free_space(parent) < t->need) return finish(t, FAILED, "not enough space");
  /* Named after the task, not the item, so a 255-byte name still fits. */
  if(snprintf(temp, sizeof(temp), "%s/" TEMP_PREFIX "%u", parent, t->id) >= (int)sizeof(temp)) {
    return finish(t, FAILED, "path too long");
  }
  if(!(buf = malloc(COPY_CHUNK))) return finish(t, FAILED, "out of memory");
  note_temp(temp);
  tree_remove(temp);
  c = (copy_t){t, strlen(t->src), temp, buf};
  if(library_is_path(t->src)) err = -library_copy_out(t->src, temp, step, t);
  else err = tree_walk(t->src, copy_entry, NULL, &c) ? (errno ? errno : EIO) : 0;
  if(err) {
    const char *error = plain_error(err);
    int was_canceled = canceled(t);

    free(buf);
    tree_remove(temp);
    return finish(t, was_canceled ? CANCELED : FAILED, was_canceled ? NULL : error);
  }
  free(buf);
  if(rename(temp, t->dest)) {
    const char *error = plain_error(errno);

    tree_remove(temp);
    return finish(t, FAILED, error);
  }
  /* Every copied file was flushed. Flush the folder too, so the new name is on the disk before the
   * original goes: pulling a USB drive or losing power now can't lose the game. */
  if(flush_path(parent)) return finish(t, FAILED, "the copy could not be flushed to disk, so the original was kept");
  if(t->kind == TASK_COPY) return finish(t, DONE, NULL);
  if(library_is_path(t->src)) return finish(t, DONE, library_remove(t->src) ? "copied, but the original could not be fully deleted" : NULL);
  tree_remove(t->src);
  finish(t, DONE, tree_exists(t->src) ? "copied, but the original could not be fully deleted" : NULL);
}

static void *
worker(void *arg) {
  (void)arg;
  for(;;) {
    task_t *t;

    pthread_mutex_lock(&lock);
    for(;;) {
      int uploading = 0;

      /* An upload runs on its request's thread, and it counts as the one running task. */
      for(t = tasks; t; t = t->next) uploading |= t->kind == TASK_UPLOAD && t->state == RUNNING;
      for(t = tasks; t && t->state != QUEUED; t = t->next) {}
      if(t && !uploading) break;
      pthread_cond_wait(&wake, &lock);
    }
    t->state = RUNNING;
    pthread_mutex_unlock(&lock);
    run(t);
  }
  return NULL;
}

/* Drops the oldest finished tasks beyond the history limit. Called with the lock held. */
static void
prune(void) {
  size_t count = 0;

  for(task_t *t = tasks; t; t = t->next) count++;
  for(task_t **p = &tasks; *p && count > HISTORY_MAX;) {
    if(is_active(*p)) {
      p = &(*p)->next;
      continue;
    }
    task_t *old = *p;
    *p = old->next;
    free(old);
    count--;
  }
}

int
tasks_valid_name(const char *name) {
  return name && name[0] && !strchr(name, '/') && strcmp(name, ".") && strcmp(name, "..") &&
         strncmp(name, TEMP_PREFIX, strlen(TEMP_PREFIX)) && strlen(name) <= NAME_MAX;
}

/* True if `dest` exists or an active task is about to create it. `share` holds the library's top folder names for a
 * move into it, whose paths aren't on the console. Called with the lock held. */
static int
taken(const char *dest, const tree_list_t *share) {
  struct stat st;

  for(size_t i = 0; share && i < share->count; i++) {
    if(!strcmp(share->items[i], strrchr(dest, '/') + 1)) return 1;
  }
  if(!share && !lstat(dest, &st)) return 1;
  for(task_t *t = tasks; t; t = t->next) {
    if(is_active(t) && !strcmp(t->dest, dest)) return 1;
  }
  return 0;
}

/* "Name (2)", keeping a file's extension: "Game (2).exfat". Called with the lock held. */
static void
suggest(const char *root, const char *name, int is_file, const tree_list_t *share, char *out, size_t size) {
  const char *dot = is_file ? strrchr(name, '.') : NULL;
  int stem = dot && dot != name ? (int)(dot - name) : (int)strlen(name);

  for(int n = 2; n < 1000; n++) {
    char dest[PATH_MAX];

    snprintf(out, size, "%.*s (%d)%s", stem, name, n, name + stem);
    if(snprintf(dest, sizeof(dest), "%s/%s", root, out) < (int)sizeof(dest) && !taken(dest, share)) return;
  }
}

/* 409 with a free name to use instead. Called with the lock held. */
static enum MHD_Result
answer_exists(struct MHD_Connection *conn, const char *root, const char *name, int is_file, const tree_list_t *share) {
  char suggestion[NAME_MAX + 16] = "";
  strbuf_t body = {0};

  suggest(root, name, is_file, share, suggestion, sizeof(suggestion));
  strbuf_append(&body, "{\"error\":\"exists\",\"suggestion\":");
  strbuf_append_json_string(&body, suggestion);
  strbuf_append(&body, "}");
  return http_send_json(conn, MHD_HTTP_CONFLICT, &body);
}

static enum MHD_Result
answer_no_space(struct MHD_Connection *conn, const char *what, const char *root, unsigned long long need,
                unsigned long long avail) {
  strbuf_t body = {0};

  log_line("refused %s -> %s: not enough space, need %llu bytes, %llu free", what, root, need, avail);
  strbuf_appendf(&body, "{\"error\":\"not enough space\",\"need\":%llu,\"free\":%llu}", need, avail);
  return http_send_json(conn, 507, &body);
}

static enum MHD_Result
answer_shelved(struct MHD_Connection *conn) {
  return http_send_error(conn, MHD_HTTP_CONFLICT, "confirm or put back the removed languages first");
}

/* statvfs of a destination root, or of its nearest existing parent while the root does not exist yet
 * (a drive's homebrew or etaHEN/games folder before the first move into it). That folder's path goes
 * into `path` (PATH_MAX bytes). */
static int
root_vfs(const char *root, struct statvfs *vfs, char *path) {
  char *slash;

  snprintf(path, PATH_MAX, "%s", root);
  while(statvfs(path, vfs)) {
    if(!(slash = strrchr(path, '/')) || slash == path) return -1;
    *slash = 0;
  }
  return 0;
}

enum MHD_Result
api_move(struct MHD_Connection *conn, const drives_t *drives) {
  const char *src = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  const char *root = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "dest");
  const char *name = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "name");
  char from_drive[16] = "library";
  char to_drive[16] = "library";
  char existing[PATH_MAX];
  struct statvfs vfs;

  if(!src || !root) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "missing path or dest");
  /* A library game goes to a console drive, and a console game to the library's top folder (#67). */
  if(strlen(src) >= PATH_MAX || (library_is_path(src) ? library_is_path(root) || library_check_path(src, 0)
                                                     : drives_locate(drives, src, 1, from_drive, sizeof(from_drive)) || !games_is_movable(src))) {
    return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  }
  if(strlen(root) >= PATH_MAX || (library_is_path(root) ? library_check_path(root, 1)
                                                       : drives_locate(drives, root, 0, to_drive, sizeof(to_drive)) || root_vfs(root, &vfs, existing))) {
    return http_send_error(conn, MHD_HTTP_NOT_FOUND, "destination not found");
  }
  return tasks_queue(conn, TASK_MOVE, src, root, name, from_drive, to_drive);
}

/* Gives the task the next id and adds it to the list. Called with the lock held. */
static void
add(task_t *t) {
  task_t **tail = &tasks;

  t->id = next_id++;
  prune();
  while(*tail) tail = &(*tail)->next;
  *tail = t;
}

/* Starts the worker thread if needed and wakes it. Called with the lock held. */
static void
enqueue(task_t *t) {
  t->state = QUEUED;
  add(t);
  if(!worker_running) {
    pthread_t thread;
    pthread_attr_t attr;

    /* Set in both builds, so the Linux tests run the worker with the console's small stack. */
    pthread_attr_init(&attr);
    pthread_attr_setstacksize(&attr, WORKER_STACK);
    worker_running = !pthread_create(&thread, &attr, worker, NULL);
    pthread_attr_destroy(&attr);
    if(worker_running) pthread_detach(thread);
  }
  pthread_cond_signal(&wake);
}

/* True when one path is the other or inside it. "" holds every path, a library one (smb://) too. */
static int
overlap(const char *a, const char *b) {
  size_t la = strlen(a), lb = strlen(b);

  return !strncmp(a, b, la < lb ? la : lb) && (!la || !lb || la == lb || (la < lb ? b[la] : a[lb]) == '/');
}

/* True if an active task reads or writes `path`, something inside it or a folder that holds it. With `changes`,
 * only what a task will change or delete: a copy and an install only read their source. Called with the lock held. */
static int
busy(const char *path, int changes) {
  for(task_t *o = tasks; o; o = o->next) {
    if(!is_active(o)) continue;
    if((!(changes && (o->kind == TASK_COPY || o->kind == TASK_INSTALL)) && overlap(o->src, path)) || (o->dest[0] && overlap(o->dest, path))) return 1;
  }
  return 0;
}

/* FAT32 can't hold a file of 4 GB or more. The Linux build also treats paths under HAUL_FAT32 as FAT32,
 * for the tests. */
static int
is_fat32(const char *path) {
  struct statfs fs;
#ifdef __PROSPERO__
  return !statfs(path, &fs) && !strcmp(fs.f_fstypename, "msdosfs");
#else
  const char *fake = getenv("HAUL_FAT32");

  if(fake && fake[0] && !strncmp(path, fake, strlen(fake))) return 1;
  return !statfs(path, &fs) && fs.f_type == 0x4d44; /* MSDOS_SUPER_MAGIC */
#endif
}

/* The drive's free space (`avail`) less what queued and running copies onto it still have to write. Called with the
 * lock held. */
static unsigned long long
unreserved(unsigned long long avail, const char *drive) {
  for(task_t *o = tasks; o; o = o->next) {
    if(!is_active(o) || !o->copy || strcmp(o->to_drive, drive)) continue;
    avail -= avail < o->need - o->done ? avail : o->need - o->done;
  }
  return avail;
}

/* tasks_queue, with the library's top folder names, free space and cluster size for a move into it (`share`). */
static enum MHD_Result
queue(struct MHD_Connection *conn, int kind, const char *src, const char *root, const char *name, const char *from_drive,
      const char *to_drive, const tree_list_t *share, unsigned long long share_free, unsigned long long share_cluster) {
  char existing[PATH_MAX] = "";
  tree_size_t size;
  struct statvfs vfs = {0};
  struct stat st;
  strbuf_t body = {0};
  const char *fail;
  task_t *t;

  if(!name) name = strrchr(src, '/') + 1;
  if(kind == TASK_MOVE && running_blocks(src)) return http_send_error(conn, MHD_HTTP_CONFLICT, "close the game first");
  if(kind == TASK_MOVE && repack_shelved(src)) return answer_shelved(conn);
  if(!tasks_valid_name(name)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "invalid name");
  if(share) vfs.f_bsize = share_cluster;
  else if(root_vfs(root, &vfs, existing)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "destination not found");
  if(!(t = calloc(1, sizeof(*t)))) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  snprintf(t->src, sizeof(t->src), "%s", src);
  snprintf(t->to_drive, sizeof(t->to_drive), "%s", to_drive);
  t->kind = kind;
  t->copy = kind == TASK_COPY || strcmp(from_drive, to_drive) != 0;
  /* Moving onto itself does nothing. Copying onto itself is a name clash: offer a new name below. */
  if(snprintf(t->dest, sizeof(t->dest), "%s/%s", root, name) >= (int)sizeof(t->dest) ||
     (kind == TASK_MOVE && !strcmp(t->dest, src))) {
    free(t);
    return http_send_error(conn, MHD_HTTP_CONFLICT, "already there");
  }
  if(!strncmp(t->dest, src, strlen(src)) && t->dest[strlen(src)] == '/') {
    free(t);
    return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "can't go inside itself");
  }
  if(t->copy) {
    /* A library game is measured over the share. */
    if(library_is_path(src) ? (fail = library_measure(src, vfs.f_bsize ? vfs.f_bsize : 4096, &size)) != NULL
                            : tree_measure(src, vfs.f_bsize ? vfs.f_bsize : 4096, &size) && (fail = "could not read the source")) {
      free(t);
      return http_send_error(conn, library_is_path(src) ? MHD_HTTP_BAD_GATEWAY : MHD_HTTP_INTERNAL_SERVER_ERROR, fail);
    }
    if(!share && size.largest > FAT32_FILE_MAX && is_fat32(existing)) {
      free(t);
      return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "a file is over 4 GB, which a FAT32 drive can't hold");
    }
    t->total = size.bytes;
    t->need = size.need;
  }

  pthread_mutex_lock(&lock);
  for(task_t *o = tasks; o; o = o->next) {
    if(is_active(o) && !strcmp(o->src, src)) {
      pthread_mutex_unlock(&lock);
      free(t);
      return http_send_error(conn, MHD_HTTP_CONFLICT, "already queued");
    }
  }
  if(kind == TASK_MOVE && busy(src, 0)) {
    pthread_mutex_unlock(&lock);
    free(t);
    return http_send_error(conn, MHD_HTTP_CONFLICT, "in use by another task");
  }
  if(taken(t->dest, share)) {
    int is_file = library_is_path(src) ? games_file_kind(name) != NULL : !lstat(src, &st) && S_ISREG(st.st_mode);
    enum MHD_Result answer = answer_exists(conn, root, name, is_file, share);

    pthread_mutex_unlock(&lock);
    free(t);
    return answer;
  }
  if(t->copy) {
    unsigned long long avail = unreserved(share ? share_free : AVAIL(vfs), t->to_drive);
    unsigned long long need = t->need;

    if(need > avail) {
      enum MHD_Result answer = answer_no_space(conn, src, root, need, avail);

      pthread_mutex_unlock(&lock);
      free(t);
      return answer;
    }
  }
  enqueue(t);
  strbuf_appendf(&body, "{\"id\":%u}", t->id);
  pthread_mutex_unlock(&lock);
  return http_send_json(conn, MHD_HTTP_ACCEPTED, &body);
}

enum MHD_Result
tasks_queue(struct MHD_Connection *conn, int kind, const char *src, const char *root, const char *name,
            const char *from_drive, const char *to_drive) {
  tree_list_t names = {0};
  unsigned long long avail = 0, cluster = 0;
  /* Asked once, before the lock, since the share can take seconds to answer. */
  const char *fail = library_is_path(root) ? library_space(&avail, &cluster, &names) : NULL;
  enum MHD_Result ret = fail ? http_send_error(conn, MHD_HTTP_BAD_GATEWAY, fail)
                             : queue(conn, kind, src, root, name, from_drive, to_drive, library_is_path(root) ? &names : NULL, avail, cluster);

  tree_list_clear(&names);
  return ret;
}

enum MHD_Result
tasks_queue_delete(struct MHD_Connection *conn, const char *path, int uninstall) {
  strbuf_t body = {0};
  task_t *t;

  if(running_blocks(path)) return http_send_error(conn, MHD_HTTP_CONFLICT, "close the game first");
  if(repack_shelved(path)) return answer_shelved(conn);
  if(!(t = calloc(1, sizeof(*t)))) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  snprintf(t->src, sizeof(t->src), "%s", path);
  t->kind = TASK_DELETE;
  t->uninstall = uninstall;
  pthread_mutex_lock(&lock);
  if(busy(path, 0)) {
    pthread_mutex_unlock(&lock);
    free(t);
    return http_send_error(conn, MHD_HTTP_CONFLICT, "in use by another task");
  }
  enqueue(t);
  strbuf_appendf(&body, "{\"id\":%u}", t->id);
  pthread_mutex_unlock(&lock);
  return http_send_json(conn, MHD_HTTP_ACCEPTED, &body);
}

enum MHD_Result
tasks_queue_install(struct MHD_Connection *conn, const char *path, unsigned long long size) {
  strbuf_t body = {0};
  task_t *t;

  if(!(t = calloc(1, sizeof(*t)))) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  snprintf(t->src, sizeof(t->src), "%s", path);
  t->kind = TASK_INSTALL;
  t->total = size;
  pthread_mutex_lock(&lock);
  if(busy(path, 1)) {
    pthread_mutex_unlock(&lock);
    free(t);
    return http_send_error(conn, MHD_HTTP_CONFLICT, "in use by another task");
  }
  enqueue(t);
  strbuf_appendf(&body, "{\"id\":%u}", t->id);
  pthread_mutex_unlock(&lock);
  return http_send_json(conn, MHD_HTTP_ACCEPTED, &body);
}

enum MHD_Result
tasks_queue_languages(struct MHD_Connection *conn, int kind, const char *game, const char *shelf, uint64_t drop,
                      unsigned long long need, const char *drive) {
  strbuf_t body = {0};
  struct statvfs vfs;
  task_t *t;

  if(statvfs(game, &vfs)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  if(!(t = calloc(1, sizeof(*t)))) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  snprintf(t->src, sizeof(t->src), "%s", game);
  /* The shelf as dest, so Confirm waits for the task. */
  snprintf(t->dest, sizeof(t->dest), "%s", shelf);
  snprintf(t->to_drive, sizeof(t->to_drive), "%s", drive);
  t->kind = kind;
  t->drop = drop;
  /* Counted like a copy, so copies queued onto the drive leave room for the new packs. */
  t->copy = kind == TASK_LANGUAGES;
  t->need = t->total = need;
  pthread_mutex_lock(&lock);
  if(busy(game, 0)) {
    pthread_mutex_unlock(&lock);
    free(t);
    return http_send_error(conn, MHD_HTTP_CONFLICT, "in use by another task");
  }
  if(t->copy && need > unreserved(AVAIL(vfs), drive)) {
    enum MHD_Result answer = answer_no_space(conn, game, game, need, unreserved(AVAIL(vfs), drive));

    pthread_mutex_unlock(&lock);
    free(t);
    return answer;
  }
  enqueue(t);
  strbuf_appendf(&body, "{\"id\":%u}", t->id);
  pthread_mutex_unlock(&lock);
  return http_send_json(conn, MHD_HTTP_ACCEPTED, &body);
}

enum MHD_Result
api_tasks(struct MHD_Connection *conn, const drives_t *drives) {
  strbuf_t body = {0};

  strbuf_append(&body, "{\"tasks\":[");
  pthread_mutex_lock(&lock);
  for(task_t *t = tasks; t; t = t->next) {
    strbuf_appendf(&body, "%s{\"id\":%u,\"from\":", t == tasks ? "" : ",", t->id);
    strbuf_append_json_string(&body, t->src);
    strbuf_appendf(&body, ",\"kind\":\"%s\",\"to\":", kind_names[t->kind]);
    if(t->dest[0]) strbuf_append_json_string(&body, t->dest);
    else strbuf_append(&body, "null");
    strbuf_appendf(&body, ",\"state\":\"%s\",\"done\":%llu,\"total\":%llu,\"error\":", state_names[t->state],
                   t->done, t->total);
    if(t->error[0]) strbuf_append_json_string(&body, t->error);
    else strbuf_append(&body, "null");
    strbuf_append(&body, "}");
  }
  pthread_mutex_unlock(&lock);
  strbuf_append(&body, "]}");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

enum MHD_Result
api_task_cancel(struct MHD_Connection *conn, const drives_t *drives) {
  const char *arg = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "id");
  unsigned id = arg ? (unsigned)strtoul(arg, NULL, 10) : 0;
  int found = 0;
  strbuf_t body = {0};

  pthread_mutex_lock(&lock);
  for(task_t *t = tasks; t; t = t->next) {
    if(t->id != id || !is_active(t)) continue;
    found = 1;
    t->cancel = 1;
    if(t->state == QUEUED) t->state = CANCELED;
  }
  pthread_mutex_unlock(&lock);
  if(!found) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "no such active task");
  strbuf_append(&body, "{}");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

/* An upload streams on its request's thread, between the request's calls. */
typedef struct {
  task_t *task;      /* NULL once stopped */
  const char *error; /* why it stopped, answered when the body ends */
  int fd;
  untar_t *untar; /* a restore's tar, unpacked as it comes in, else NULL */
  char *buf;
  size_t used;
  int replace;
  char temp[PATH_MAX];
} upload_t;

typedef struct {
  char dir[PATH_MAX];
  char dest[PATH_MAX];
  char drive[16];
  unsigned long long size;
  unsigned long long need;
  int tar;
  int replace; /* the name is taken and the upload replaces what has it */
} upload_args_t;

/* Checks an upload of `name` (`size` bytes) into the folder `path`, which Files must be able to change. With
 * `tar=1` the body is a tar of one folder, unpacked as it comes in as the folder `name`. With `replace=1` a taken
 * name is fine: the upload replaces what has it once complete (see replace_swap). Called with the lock held.
 * Returns 0, or answers the request and returns -1. */
static int
upload_check(struct MHD_Connection *conn, const drives_t *drives, upload_args_t *a, enum MHD_Result *answer) {
  const char *dir = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  const char *name = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "name");
  const char *size = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "size");
  const char *tar = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "tar");
  const char *replace = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "replace");
  unsigned long long bsize, avail;
  struct statvfs vfs;
  struct stat st;
  char *end;

  a->tar = tar && !strcmp(tar, "1");
  a->replace = replace && !strcmp(replace, "1");
  if(!dir || !size || !files_valid_path(dir) || !tasks_valid_name(name) ||
     snprintf(a->dest, sizeof(a->dest), "%s/%s", dir, name) >= (int)sizeof(a->dest)) {
    return *answer = http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path or name"), -1;
  }
  snprintf(a->dir, sizeof(a->dir), "%s", dir);
  a->size = strtoull(size, &end, 10);
  if(*end || !size[0]) return *answer = http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad size"), -1;
  if(!files_writable(drives, dir, 1, a->drive)) return *answer = http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive"), -1;
  if(lstat(dir, &st) || !S_ISDIR(st.st_mode) || statvfs(dir, &vfs)) {
    return *answer = http_send_error(conn, MHD_HTTP_NOT_FOUND, "destination not found"), -1;
  }
  if(!a->tar && a->size > FAT32_FILE_MAX && is_fat32(dir)) {
    return *answer = http_send_error(conn, MHD_HTTP_BAD_REQUEST, "the file is over 4 GB, which a FAT32 drive can't hold"), -1;
  }
  /* Writing into the running game's folder. A folder that only holds it is fine. */
  if(running_blocks(a->dest)) return *answer = http_send_error(conn, MHD_HTTP_CONFLICT, "close the game first"), -1;
  for(task_t *t = tasks; t; t = t->next) {
    if(is_active(t)) return *answer = http_send_error(conn, MHD_HTTP_CONFLICT, "wait for the running task"), -1;
  }
  /* No task runs, so a taken name is one that exists. The running game was refused above. */
  if(taken(a->dest, NULL) && !a->replace) return *answer = answer_exists(conn, dir, name, !a->tar, NULL), -1;
  if(a->replace && repack_shelved(a->dest)) {
    return *answer = http_send_error(conn, MHD_HTTP_CONFLICT, "confirm or put back the removed languages first"), -1;
  }
  /* A replaced copy stays until the new one is complete, so free space is room for both. Rounded up to the drive's
   * cluster size, like a copy. */
  bsize = vfs.f_bsize ? vfs.f_bsize : 4096;
  a->need = (a->size + bsize - 1) / bsize * bsize;
  avail = (unsigned long long)vfs.f_bavail * vfs.f_frsize;
  if(a->need > avail) return *answer = answer_no_space(conn, name, dir, a->need, avail), -1;
  return 0;
}

enum MHD_Result
api_upload_check(struct MHD_Connection *conn, const drives_t *drives) {
  upload_args_t a;
  enum MHD_Result answer;
  strbuf_t body = {0};

  pthread_mutex_lock(&lock);
  if(!upload_check(conn, drives, &a, &answer)) {
    strbuf_append(&body, "{}");
    answer = http_send_json(conn, MHD_HTTP_OK, &body);
  }
  pthread_mutex_unlock(&lock);
  return answer;
}

/* Writes what's buffered and counts it as done. */
static int
upload_write(upload_t *u) {
  if(u->untar && untar_feed(u->untar, u->buf, u->used)) return -1;
  for(size_t off = 0; !u->untar && off < u->used;) {
    ssize_t w = write(u->fd, u->buf + off, u->used - off);

    if(w <= 0) return -1;
    off += (size_t)w;
  }
  pthread_mutex_lock(&lock);
  u->task->done += u->used;
  pthread_mutex_unlock(&lock);
  u->used = 0;
  return 0;
}

/* Why writing failed: the tar's own words, or the system's. */
static const char *
upload_error(const upload_t *u) {
  const char *error = u->untar ? untar_error(u->untar) : NULL;

  return error ? error : plain_error(errno);
}

/* Replace: the old copy at `dest` goes aside, the complete new one at `temp` into place, and the old one is deleted
 * under the temp's name, which the next start removes if Haul stops meanwhile. REPLACE_STATE lets that start put
 * the old copy back if it stopped between the two renames (replace_recover). Returns NULL, or what went wrong with
 * the old copy back in place. */
static const char *
replace_swap(const char *temp, const char *dest) {
  char aside[PATH_MAX], state[2 * PATH_MAX];
  const char *slash = strrchr(temp, '/');
  int len;

  if(snprintf(aside, sizeof(aside), "%.*s/" ASIDE_PREFIX "%s", (int)(slash - temp), temp, slash + 1) >= (int)sizeof(aside)) {
    return "path too long";
  }
  len = snprintf(state, sizeof(state), "%s%c%s", aside, 0, dest);
  if(note(REPLACE_STATE, state, (size_t)len)) return "Haul's state could not be saved";
  if(rename(dest, aside)) return plain_error(errno);
  if(rename(temp, dest)) {
    const char *error = plain_error(errno);

    rename(aside, dest);
    return error;
  }
  tree_remove(rename(aside, temp) ? aside : temp);
  snprintf(state, sizeof(state), "%s" REPLACE_STATE, drives_root_prefix());
  unlink(state);
  return NULL;
}

/* Ends an upload that won't complete and deletes the half file: a cancel, a failure or a lost connection. The
 * request stays open and the rest of the body is dropped (see tasks_upload). */
static void
upload_stop(upload_t *u, state_t how, const char *error) {
  if(u->fd >= 0) close(u->fd);
  u->fd = -1;
  untar_free(u->untar);
  u->untar = NULL;
  tree_remove(u->temp);
  finish(u->task, how, error);
  u->task = NULL;
  u->error = error ? error : "canceled";
  free(u->buf);
  u->buf = NULL;
}

/* A cut connection (a cable pulled, Wi-Fi gone) is never closed by the other side, and the upload would hold
 * the task queue forever. TCP keepalive probes find it within about 40 s and the socket fails. MHD's own
 * per-connection timeout isn't used: it has no effect with a thread per connection (1.0.0). */
static void
keep_alive(struct MHD_Connection *conn) {
  const union MHD_ConnectionInfo *info = MHD_get_connection_info(conn, MHD_CONNECTION_INFO_CONNECTION_FD);
  int on = 1, idle = 20, every = 5, count = 4;

  if(!info) return;
  setsockopt(info->connect_fd, SOL_SOCKET, SO_KEEPALIVE, &on, sizeof(on));
  setsockopt(info->connect_fd, IPPROTO_TCP, TCP_KEEPIDLE, &idle, sizeof(idle));
  setsockopt(info->connect_fd, IPPROTO_TCP, TCP_KEEPINTVL, &every, sizeof(every));
  setsockopt(info->connect_fd, IPPROTO_TCP, TCP_KEEPCNT, &count, sizeof(count));
}

/* The first call: checks everything before any data is read, adds the task and opens the temp. */
static enum MHD_Result
upload_start(struct MHD_Connection *conn, void **state) {
  const char *length = MHD_lookup_connection_value(conn, MHD_HEADER_KIND, MHD_HTTP_HEADER_CONTENT_LENGTH);
  drives_t *drives = drives_read();
  upload_t *u = calloc(1, sizeof(*u));
  task_t *t = calloc(1, sizeof(*t));
  enum MHD_Result answer = MHD_YES;
  upload_args_t a;
  int fat32 = 0;

  pthread_mutex_lock(&lock);
  if(!drives || !u || !t || !(u->buf = malloc(COPY_CHUNK))) {
    answer = http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  } else if(upload_check(conn, drives, &a, &answer)) {
    /* Answered. */
  } else if(!length || strtoull(length, NULL, 10) != a.size) {
    answer = http_send_error(conn, MHD_HTTP_BAD_REQUEST, "the length doesn't match the size");
  } else if(snprintf(u->temp, sizeof(u->temp), "%s/" TEMP_PREFIX "%u", a.dir, next_id) >= (int)sizeof(u->temp)) {
    answer = http_send_error(conn, MHD_HTTP_BAD_REQUEST, "path too long");
  } else {
    snprintf(t->src, sizeof(t->src), "%s", strrchr(a.dest, '/') + 1);
    snprintf(t->dest, sizeof(t->dest), "%s", a.dest);
    snprintf(t->to_drive, sizeof(t->to_drive), "%s", a.drive);
    t->kind = TASK_UPLOAD;
    t->copy = 1;
    t->total = a.size;
    t->need = a.need;
    t->state = RUNNING;
    add(t);
    u->task = t;
    u->fd = -1;
    u->replace = a.replace;
    fat32 = a.tar && is_fat32(a.dir);
    *state = u;
  }
  pthread_mutex_unlock(&lock);
  free(drives);
  if(!*state) {
    if(u) free(u->buf);
    free(u);
    free(t);
    return answer;
  }
  keep_alive(conn);
  note_temp(u->temp);
  tree_remove(u->temp);
  if(a.tar ? mkdir(u->temp, 0777) || !(u->untar = untar_open(u->temp, fat32 ? FAT32_FILE_MAX : 0, flush))
           : (u->fd = open(u->temp, O_WRONLY | O_CREAT | O_EXCL, 0777)) < 0) {
    upload_stop(u, FAILED, plain_error(errno));
  }
  return MHD_YES;
}

/* The last call: everything arrived. Flushes the file and renames it into place, and answers. */
static enum MHD_Result
upload_finish(struct MHD_Connection *conn, void **state) {
  upload_t *u = *state;
  task_t *t = u->task;
  const char *error = u->error;
  struct stat st;
  strbuf_t body = {0};

  if(!t) {
    free(u);
    *state = NULL;
    return http_send_error(conn, strcmp(error, "canceled") ? MHD_HTTP_INTERNAL_SERVER_ERROR : MHD_HTTP_CONFLICT, error);
  }
  if(upload_write(u) || (u->untar ? untar_end(u->untar) : flush(u->fd))) error = upload_error(u);
  if(u->fd >= 0 && close(u->fd) && !error) error = plain_error(errno);
  u->fd = -1;
  if(!error && !lstat(t->dest, &st)) {
    /* rename() would replace a file that took the name meanwhile. */
    error = u->replace ? replace_swap(u->temp, t->dest) : "something else took the name meanwhile";
  } else if(!error && rename(u->temp, t->dest)) {
    error = plain_error(errno);
  }
  if(error) {
    upload_stop(u, FAILED, error);
    return upload_finish(conn, state);
  }
  strbuf_append(&body, "{\"path\":");
  strbuf_append_json_string(&body, t->dest);
  strbuf_append(&body, "}");
  finish(t, DONE, NULL);
  untar_free(u->untar);
  free(u->buf);
  free(u);
  *state = NULL;
  return http_send_json(conn, MHD_HTTP_CREATED, &body);
}

enum MHD_Result
tasks_upload(struct MHD_Connection *conn, const char *data, size_t *size, void **state) {
  upload_t *u = *state;

  if(!u) return upload_start(conn, state);
  if(!*size) return upload_finish(conn, state);
  /* Stopped: the rest is read and dropped, and the answer comes at the end. Closing the connection instead
   * looked like a network error, which a browser may answer by sending the whole upload again. The page
   * stops sending once it sees the task end. */
  if(!u->task) {
    *size = 0;
    return MHD_YES;
  }
  while(*size) {
    size_t n = *size < COPY_CHUNK - u->used ? *size : COPY_CHUNK - u->used;

    memcpy(u->buf + u->used, data, n);
    u->used += n;
    data += n;
    *size -= n;
    if(u->used == COPY_CHUNK && upload_write(u)) {
      upload_stop(u, FAILED, upload_error(u));
      return MHD_YES;
    }
  }
  if(canceled(u->task)) upload_stop(u, CANCELED, NULL);
  return MHD_YES;
}

void
tasks_upload_lost(void **state) {
  upload_t *u = *state;

  if(!u) return;
  if(u->task) upload_stop(u, FAILED, "the connection was lost");
  free(u);
  *state = NULL;
}

int
tasks_busy(const char *path, int changes) {
  int ret;

  pthread_mutex_lock(&lock);
  ret = busy(path, changes);
  pthread_mutex_unlock(&lock);
  return ret;
}

/* A Replace that Haul stopped in the middle of (see replace_swap): with the new copy in place the old one is
 * deleted, without it the old one goes back. */
static void
replace_recover(void) {
  char path[PATH_MAX], state[2 * PATH_MAX + 1];
  const char *slash;
  ssize_t n;
  int fd;
  struct stat st;

  snprintf(path, sizeof(path), "%s" REPLACE_STATE, drives_root_prefix());
  if((fd = open(path, O_RDONLY)) < 0) return;
  n = read(fd, state, sizeof(state) - 1);
  close(fd);
  state[n > 0 ? n : 0] = 0;
  /* Only ever an aside copy and a name beside it, whatever the file holds. */
  if(n > 0 && (size_t)n > strlen(state) + 1 && (slash = strrchr(state, '/'))) {
    const char *dest = state + strlen(state) + 1;
    size_t dir = (size_t)(slash - state) + 1;

    if(!strncmp(slash + 1, ASIDE_PREFIX TEMP_PREFIX, strlen(ASIDE_PREFIX TEMP_PREFIX)) && !strncmp(dest, state, dir) &&
       tasks_valid_name(dest + dir) && !lstat(state, &st)) {
      if(lstat(dest, &st)) rename(state, dest);
      else tree_remove(state);
    }
  }
  unlink(path);
}

size_t
tasks_clean_leftovers(void) {
  drives_t *drives;
  size_t removed = 0;
  char list[PATH_MAX];
  char temp[PATH_MAX];
  int fd;
  ssize_t n;

  repack_recover();
  replace_recover();
  drives = drives_read();
  snprintf(list, sizeof(list), "%s" TEMP_LIST, drives_root_prefix());
  if((fd = open(list, O_RDONLY)) >= 0) {
    n = read(fd, temp, sizeof(temp) - 1);
    close(fd);
    temp[n > 0 ? n : 0] = 0;
    /* Only ever a hidden temp copy, whatever the file holds. */
    if(strrchr(temp, '/') && !strncmp(strrchr(temp, '/') + 1, TEMP_PREFIX, strlen(TEMP_PREFIX)) && tree_exists(temp)) {
      tree_remove(temp);
      removed++;
    }
    unlink(list);
  }
  if(!drives) return 0;
  for(size_t i = 0; i < drives->count; i++) {
    for(size_t r = 0; r < DRIVE_ROOTS; r++) {
      const char *root = drives->drive[i].roots[r];
      DIR *dir = opendir(root);
      struct dirent *e;

      if(!dir) continue;
      while((e = readdir(dir))) {
        char path[PATH_MAX];

        if(strncmp(e->d_name, TEMP_PREFIX, strlen(TEMP_PREFIX)) ||
           snprintf(path, sizeof(path), "%s/%s", root, e->d_name) >= (int)sizeof(path)) continue;
        tree_remove(path);
        removed++;
      }
      closedir(dir);
    }
  }
  free(drives);
  return removed;
}
