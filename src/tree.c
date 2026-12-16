/* Walks over file and folder trees with lstat only: links are never followed. */
#include "tree.h"

#include <dirent.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "library.h"

int
tree_list_push(tree_list_t *l, const char *text) {
  if(l->count == l->cap) {
    size_t cap = l->cap ? l->cap * 2 : 16;
    char **items = realloc(l->items, cap * sizeof(char *));
    if(!items) return -1;
    l->items = items;
    l->cap = cap;
  }
  if(!(l->items[l->count] = strdup(text))) return -1;
  l->count++;
  return 0;
}

void
tree_list_clear(tree_list_t *l) {
  for(size_t i = 0; i < l->count; i++) free(l->items[i]);
  free(l->items);
  memset(l, 0, sizeof(*l));
}

static int
by_name(const void *a, const void *b) {
  return strcmp(*(char *const *)a, *(char *const *)b);
}

/* Reads one folder's entry names, sorted. -1 if it can't be opened or memory runs out. */
static int
read_names(const char *dir_path, tree_list_t *names) {
  DIR *dir = opendir(dir_path);
  struct dirent *e;
  int ret = 0;

  if(!dir) return -1;
  while(!ret && (e = readdir(dir))) {
    if(strcmp(e->d_name, ".") && strcmp(e->d_name, "..")) ret = tree_list_push(names, e->d_name);
  }
  closedir(dir);
  if(names->count) qsort(names->items, names->count, sizeof(char *), by_name);
  return ret;
}

int
tree_walk(const char *root, tree_visit_t visit, void (*leave)(const char *path), void *ctx) {
  tree_list_t folders = {0}, names = {0};
  char *path = malloc(PATH_MAX);
  struct stat st;
  int ret = 0, stop = 0, v;

  if(!path) return -1;
  if(lstat(root, &st)) ret = -1;
  else if((v = visit(root, &st, ctx)) > 0) ret = stop = v;
  else if(!v && S_ISDIR(st.st_mode) && tree_list_push(&folders, root)) ret = stop = -1;
  /* `folders` is the queue: everything before i has been read, and it keeps them all for `leave`. */
  for(size_t i = 0; !stop && i < folders.count; i++) {
    size_t len = strlen(folders.items[i]);

    if(read_names(folders.items[i], &names)) ret = -1;
    for(size_t n = 0; !stop && n < names.count; n++) {
      if(len + 1 + strlen(names.items[n]) >= PATH_MAX) {
        ret = -1;
        continue;
      }
      snprintf(path, PATH_MAX, "%s/%s", folders.items[i], names.items[n]);
      if(library_is_settings(path)) continue;
      if(lstat(path, &st)) ret = -1;
      else if((v = visit(path, &st, ctx)) > 0) ret = stop = v;
      else if(!v && S_ISDIR(st.st_mode) && tree_list_push(&folders, path)) ret = stop = -1;
    }
    tree_list_clear(&names);
  }
  if(leave && !stop) {
    for(size_t i = folders.count; i > 0; i--) leave(folders.items[i - 1]);
  }
  tree_list_clear(&folders);
  free(path);
  return ret;
}

typedef struct {
  unsigned long long cluster;
  tree_size_t *size;
} measure_t;

static int
measure(const char *path, const struct stat *st, void *ctx) {
  measure_t *m = ctx;
  unsigned long long bytes = S_ISREG(st->st_mode) ? (unsigned long long)st->st_size : 0;

  (void)path;
  /* On exFAT many small files use far more space than their sizes add up to. */
  m->size->need += S_ISREG(st->st_mode) ? (bytes + m->cluster - 1) / m->cluster * m->cluster : m->cluster;
  m->size->bytes += bytes;
  m->size->files += S_ISREG(st->st_mode);
  if(bytes > m->size->largest) m->size->largest = bytes;
  return 0;
}

int
tree_measure(const char *path, unsigned long long cluster, tree_size_t *size) {
  measure_t m = {cluster, size};

  memset(size, 0, sizeof(*size));
  return tree_walk(path, measure, NULL, &m) ? -1 : 0;
}

static int
remove_entry(const char *path, const struct stat *st, void *ctx) {
  (void)ctx;
  if(!S_ISDIR(st->st_mode)) unlink(path);
  return 0;
}

static void
remove_folder(const char *path) {
  rmdir(path);
}

void
tree_remove(const char *path) {
  tree_walk(path, remove_entry, remove_folder, NULL);
}

int
tree_exists(const char *path) {
  struct stat st;

  return !lstat(path, &st);
}

int
tree_write_file(const char *path, const char *text, size_t len, mode_t mode) {
  char temp[PATH_MAX];
  int fd, err;

  if(snprintf(temp, sizeof(temp), "%s.tmp", path) >= (int)sizeof(temp)) return -1;
  unlink(temp);
  if((fd = open(temp, O_WRONLY | O_CREAT | O_TRUNC, mode)) < 0) return -1;
  err = write(fd, text, len) != (ssize_t)len || fsync(fd);
  close(fd);
  if(err || rename(temp, path)) {
    unlink(temp);
    return -1;
  }
  return 0;
}
