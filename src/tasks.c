#include "tasks.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <unistd.h>

#include "drives.h"
#include "games.h"
#include "http.h"

#define COPY_CHUNK (1024 * 1024)
#define HISTORY_MAX 20
#define TEMP_PREFIX ".haul-"
#define TEMP_LIST "/data/haul/temp"

typedef enum { QUEUED, RUNNING, DONE, FAILED, CANCELED } state_t;

static const char *state_names[] = {"queued", "running", "done", "failed", "canceled"};
static const char *kind_names[] = {"move", "copy", "delete"};

typedef struct task {
  unsigned id;
  char src[PATH_MAX];
  char dest[PATH_MAX];
  char to_drive[16];
  int kind;  /* TASK_MOVE, TASK_COPY or TASK_DELETE */
  int copy;  /* bytes are copied (a copy, or a move between drives) */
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

/* Adds up the bytes to copy and the space they take on the target, each file rounded up to a whole
 * cluster: on exFAT many small files use far more space than their sizes add up to. */
static int
measure(char *path, size_t len, size_t cap, unsigned long long cluster, unsigned long long *total,
        unsigned long long *need) {
  struct stat st;
  struct dirent *e;
  DIR *dir;
  int ret = 0;

  if(lstat(path, &st)) return -1;
  *need += S_ISREG(st.st_mode) ? ((unsigned long long)st.st_size + cluster - 1) / cluster * cluster : cluster;
  if(S_ISREG(st.st_mode)) *total += (unsigned long long)st.st_size;
  if(!S_ISDIR(st.st_mode)) return 0;
  if(!(dir = opendir(path))) return -1;
  while(!ret && (e = readdir(dir))) {
    size_t n = strlen(e->d_name);

    if(!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..")) continue;
    if(len + 1 + n >= cap) {
      ret = -1;
      break;
    }
    path[len] = '/';
    memcpy(path + len + 1, e->d_name, n + 1);
    ret = measure(path, len + 1 + n, cap, cluster, total, need);
    path[len] = 0;
  }
  closedir(dir);
  return ret;
}

static void
remove_tree(const char *path) {
  struct stat st;
  struct dirent *e;
  DIR *dir;

  if(lstat(path, &st)) return;
  if(!S_ISDIR(st.st_mode)) {
    unlink(path);
    return;
  }
  if((dir = opendir(path))) {
    while((e = readdir(dir))) {
      char child[PATH_MAX];

      if(!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..")) continue;
      if(snprintf(child, sizeof(child), "%s/%s", path, e->d_name) < (int)sizeof(child)) remove_tree(child);
    }
    closedir(dir);
  }
  rmdir(path);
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
  /* Lets the Linux tests check that a failed flush keeps the original. */
  if(getenv("HAUL_FAIL_FLUSH")) {
    errno = EIO;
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
    pthread_mutex_lock(&lock);
    t->done += (unsigned long long)n;
    pthread_mutex_unlock(&lock);
  }
  if(out >= 0 && n == 0 && !flush(out)) ret = 0;
  if(out >= 0 && close(out) && !ret) ret = -1;
  if(in >= 0) close(in);
  return ret;
}

static int
copy_tree(task_t *t, const char *src, const char *dst, char *buf) {
  struct stat st;
  struct dirent *e;
  DIR *dir;
  int ret = 0;

  if(canceled(t) || lstat(src, &st)) return -1;
  if(S_ISREG(st.st_mode)) return copy_file(t, src, dst, st.st_mode, buf);
  if(S_ISLNK(st.st_mode)) {
    char target[PATH_MAX];
    ssize_t n = readlink(src, target, sizeof(target) - 1);

    if(n < 0) return -1;
    target[n] = 0;
    return symlink(target, dst);
  }
  if(!S_ISDIR(st.st_mode)) return 0;
  if(mkdir(dst, 0777) || !(dir = opendir(src))) return -1;
  while(!ret && (e = readdir(dir))) {
    char s[PATH_MAX];
    char d[PATH_MAX];

    if(!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..")) continue;
    if(snprintf(s, sizeof(s), "%s/%s", src, e->d_name) >= (int)sizeof(s) ||
       snprintf(d, sizeof(d), "%s/%s", dst, e->d_name) >= (int)sizeof(d)) {
      ret = -1;
      break;
    }
    ret = copy_tree(t, s, d, buf);
  }
  closedir(dir);
  return ret;
}

static void
finish(task_t *t, state_t state, const char *error) {
  pthread_mutex_lock(&lock);
  t->state = state;
  if(error) snprintf(t->error, sizeof(t->error), "%s", error);
  pthread_mutex_unlock(&lock);
}

static unsigned long long
free_space(const char *path) {
  struct statvfs vfs;

  return statvfs(path, &vfs) ? 0 : (unsigned long long)vfs.f_bavail * vfs.f_frsize;
}

/* Writes the temp copy's path to Haul's own folder before copying, so the next start removes it even
 * outside the scan roots. One worker means one temp at a time, so the list is one line. It isn't cleared
 * after the rename: at start nothing runs, so a listed path that still exists is a leftover. Best effort,
 * a failed write doesn't stop the copy. */
static void
note_temp(const char *temp) {
  char path[PATH_MAX];
  int fd;

  snprintf(path, sizeof(path), "%s/data/haul", drives_root_prefix());
  mkdir(path, 0777);
  snprintf(path, sizeof(path), "%s" TEMP_LIST, drives_root_prefix());
  if((fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0666)) < 0) return;
  if(write(fd, temp, strlen(temp)) == (ssize_t)strlen(temp)) fsync(fd);
  close(fd);
}

/* Copies into a hidden temp name, renames it into place once complete, and only then deletes the
 * original (kept for a copy). A failure or cancel removes the partial copy and leaves the original
 * untouched. A delete removes the whole tree. */
static void
run(task_t *t) {
  char parent[PATH_MAX];
  char temp[PATH_MAX];
  const char *name;
  char *buf;

  if(t->kind == TASK_DELETE) {
    remove_tree(t->src);
    return finish(t, DONE, access(t->src, F_OK) ? NULL : "could not be fully deleted");
  }
  name = strrchr(t->dest, '/') + 1;
  snprintf(parent, sizeof(parent), "%.*s", (int)(name - 1 - t->dest), t->dest);
  mkdir(parent, 0777);
  if(!t->copy) {
    if(!rename(t->src, t->dest)) return finish(t, DONE, NULL);
    if(errno != EXDEV) return finish(t, FAILED, strerror(errno));
    t->copy = 1;
  }
  if(free_space(parent) < t->need) return finish(t, FAILED, "not enough space");
  if(snprintf(temp, sizeof(temp), "%s/" TEMP_PREFIX "%s", parent, name) >= (int)sizeof(temp)) {
    return finish(t, FAILED, "path too long");
  }
  if(!(buf = malloc(COPY_CHUNK))) return finish(t, FAILED, "out of memory");
  note_temp(temp);
  remove_tree(temp);
  if(copy_tree(t, t->src, temp, buf)) {
    const char *error = strerror(errno);
    int was_canceled = canceled(t);

    free(buf);
    remove_tree(temp);
    return finish(t, was_canceled ? CANCELED : FAILED, was_canceled ? NULL : error);
  }
  free(buf);
  if(rename(temp, t->dest)) {
    const char *error = strerror(errno);

    remove_tree(temp);
    return finish(t, FAILED, error);
  }
  /* Every copied file was flushed. Flush the folder too, so the new name is on the disk before the
   * original goes: pulling a USB drive or losing power now can't lose the game. */
  if(flush_path(parent)) return finish(t, FAILED, "the copy could not be flushed to disk, so the original was kept");
  if(t->kind == TASK_COPY) return finish(t, DONE, NULL);
  remove_tree(t->src);
  finish(t, DONE, access(t->src, F_OK) ? NULL : "copied, but the original could not be fully deleted");
}

static void *
worker(void *arg) {
  (void)arg;
  for(;;) {
    task_t *t;

    pthread_mutex_lock(&lock);
    for(;;) {
      for(t = tasks; t && t->state != QUEUED; t = t->next) {}
      if(t) break;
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

static int
valid_name(const char *name) {
  return name[0] && !strchr(name, '/') && strcmp(name, ".") && strcmp(name, "..") &&
         strncmp(name, TEMP_PREFIX, strlen(TEMP_PREFIX)) && strlen(name) < NAME_MAX;
}

/* True if `dest` exists or an active task is about to create it. Called with the lock held. */
static int
taken(const char *dest) {
  struct stat st;

  if(!lstat(dest, &st)) return 1;
  for(task_t *t = tasks; t; t = t->next) {
    if(is_active(t) && !strcmp(t->dest, dest)) return 1;
  }
  return 0;
}

/* "Name (2)", keeping a file's extension: "Game (2).exfat". Called with the lock held. */
static void
suggest(const char *root, const char *name, int is_file, char *out, size_t size) {
  const char *dot = is_file ? strrchr(name, '.') : NULL;
  int stem = dot && dot != name ? (int)(dot - name) : (int)strlen(name);

  for(int n = 2; n < 1000; n++) {
    char dest[PATH_MAX];

    snprintf(out, size, "%.*s (%d)%s", stem, name, n, name + stem);
    if(snprintf(dest, sizeof(dest), "%s/%s", root, out) < (int)sizeof(dest) && !taken(dest)) return;
  }
}

/* statvfs of a destination root, or of its parent while the root does not exist yet (a drive's
 * homebrew folder before the first move into it). */
static int
root_vfs(const char *root, struct statvfs *vfs) {
  char parent[PATH_MAX];

  if(!statvfs(root, vfs)) return 0;
  snprintf(parent, sizeof(parent), "%.*s", (int)(strrchr(root, '/') - root), root);
  return statvfs(parent, vfs);
}

enum MHD_Result
api_move(struct MHD_Connection *conn) {
  const char *src = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  const char *root = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "dest");
  const char *name = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "name");
  char from_drive[16];
  char to_drive[16];
  struct statvfs vfs;

  if(!src || !root) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "missing path or dest");
  if(strlen(src) >= PATH_MAX || drives_locate(src, 1, from_drive, sizeof(from_drive)) || !games_is_movable(src)) {
    return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  }
  if(strlen(root) >= PATH_MAX || drives_locate(root, 0, to_drive, sizeof(to_drive)) || root_vfs(root, &vfs)) {
    return http_send_error(conn, MHD_HTTP_NOT_FOUND, "destination not found");
  }
  return tasks_queue(conn, TASK_MOVE, src, root, name, from_drive, to_drive);
}

/* Starts the worker thread if needed and wakes it. Called with the lock held. */
static void
enqueue(task_t *t) {
  t->id = next_id++;
  t->state = QUEUED;
  prune();
  task_t **tail = &tasks;
  while(*tail) tail = &(*tail)->next;
  *tail = t;
  if(!worker_running) {
    pthread_t thread;

    worker_running = !pthread_create(&thread, NULL, worker, NULL);
    if(worker_running) pthread_detach(thread);
  }
  pthread_cond_signal(&wake);
}

/* True if an active task reads or writes under `path`. Called with the lock held. */
static int
busy(const char *path) {
  size_t len = strlen(path);

  for(task_t *o = tasks; o; o = o->next) {
    if(!is_active(o)) continue;
    if((!strncmp(o->src, path, len) && (!o->src[len] || o->src[len] == '/')) ||
       (o->dest[0] && !strncmp(o->dest, path, len) && (!o->dest[len] || o->dest[len] == '/'))) return 1;
  }
  return 0;
}

enum MHD_Result
tasks_queue(struct MHD_Connection *conn, int kind, const char *src, const char *root, const char *name,
            const char *from_drive, const char *to_drive) {
  char walk[PATH_MAX];
  struct statvfs vfs;
  struct stat st;
  strbuf_t body = {0};
  task_t *t;

  if(!name) name = strrchr(src, '/') + 1;
  if(!valid_name(name)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "invalid name");
  if(root_vfs(root, &vfs)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "destination not found");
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
  snprintf(walk, sizeof(walk), "%s", src);
  if(t->copy && measure(walk, strlen(walk), sizeof(walk), vfs.f_bsize ? vfs.f_bsize : 4096, &t->total, &t->need)) {
    free(t);
    return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "could not read the source");
  }

  pthread_mutex_lock(&lock);
  for(task_t *o = tasks; o; o = o->next) {
    if(is_active(o) && !strcmp(o->src, src)) {
      pthread_mutex_unlock(&lock);
      free(t);
      return http_send_error(conn, MHD_HTTP_CONFLICT, "already queued");
    }
  }
  if(kind == TASK_MOVE && busy(src)) {
    pthread_mutex_unlock(&lock);
    free(t);
    return http_send_error(conn, MHD_HTTP_CONFLICT, "in use by another task");
  }
  if(taken(t->dest)) {
    char suggestion[NAME_MAX + 16] = "";

    suggest(root, name, !lstat(src, &st) && S_ISREG(st.st_mode), suggestion, sizeof(suggestion));
    pthread_mutex_unlock(&lock);
    free(t);
    strbuf_append(&body, "{\"error\":\"exists\",\"suggestion\":");
    strbuf_append_json_string(&body, suggestion);
    strbuf_append(&body, "}");
    return http_send_json(conn, MHD_HTTP_CONFLICT, &body);
  }
  if(t->copy) {
    unsigned long long avail = (unsigned long long)vfs.f_bavail * vfs.f_frsize;
    unsigned long long need = t->need;

    for(task_t *o = tasks; o; o = o->next) {
      if(!is_active(o) || !o->copy || strcmp(o->to_drive, t->to_drive)) continue;
      avail -= avail < o->need - o->done ? avail : o->need - o->done;
    }
    if(need > avail) {
      pthread_mutex_unlock(&lock);
      free(t);
      strbuf_appendf(&body, "{\"error\":\"not enough space\",\"need\":%llu,\"free\":%llu}", need, avail);
      return http_send_json(conn, 507, &body);
    }
  }
  enqueue(t);
  strbuf_appendf(&body, "{\"id\":%u}", t->id);
  pthread_mutex_unlock(&lock);
  return http_send_json(conn, MHD_HTTP_ACCEPTED, &body);
}

enum MHD_Result
tasks_queue_delete(struct MHD_Connection *conn, const char *path) {
  strbuf_t body = {0};
  task_t *t;

  if(!(t = calloc(1, sizeof(*t)))) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  snprintf(t->src, sizeof(t->src), "%s", path);
  t->kind = TASK_DELETE;
  pthread_mutex_lock(&lock);
  if(busy(path)) {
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
api_tasks(struct MHD_Connection *conn) {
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
api_task_cancel(struct MHD_Connection *conn) {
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

int
tasks_busy(const char *path) {
  int ret;

  pthread_mutex_lock(&lock);
  ret = busy(path);
  pthread_mutex_unlock(&lock);
  return ret;
}

size_t
tasks_clean_leftovers(void) {
  drive_t *drives = malloc(sizeof(drive_t) * DRIVES_MAX);
  size_t count, removed = 0;
  char list[PATH_MAX];
  char temp[PATH_MAX];
  int fd;
  ssize_t n;

  snprintf(list, sizeof(list), "%s" TEMP_LIST, drives_root_prefix());
  if((fd = open(list, O_RDONLY)) >= 0) {
    n = read(fd, temp, sizeof(temp) - 1);
    close(fd);
    temp[n > 0 ? n : 0] = 0;
    /* Only ever a hidden temp copy, whatever the file holds. */
    if(strrchr(temp, '/') && !strncmp(strrchr(temp, '/') + 1, TEMP_PREFIX, strlen(TEMP_PREFIX)) && !access(temp, F_OK)) {
      remove_tree(temp);
      removed++;
    }
    unlink(list);
  }
  if(!drives) return 0;
  count = drives_mounted(drives);
  for(size_t i = 0; i < count; i++) {
    for(size_t r = 0; r < DRIVE_ROOTS; r++) {
      DIR *dir = opendir(drives[i].roots[r]);
      struct dirent *e;

      if(!dir) continue;
      while((e = readdir(dir))) {
        char path[PATH_MAX];

        if(strncmp(e->d_name, TEMP_PREFIX, strlen(TEMP_PREFIX)) ||
           snprintf(path, sizeof(path), "%s/%s", drives[i].roots[r], e->d_name) >= (int)sizeof(path)) continue;
        remove_tree(path);
        removed++;
      }
      closedir(dir);
    }
  }
  free(drives);
  return removed;
}
