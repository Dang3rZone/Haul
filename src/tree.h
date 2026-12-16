#pragma once

#include <stddef.h>
#include <sys/stat.h>
/* A growing list of strings, each its own copy. */
typedef struct {
  char **items;
  size_t count;
  size_t cap;
} tree_list_t;
/* Adds a copy of `text`. -1 when memory runs out. */
int tree_list_push(tree_list_t *l, const char *text);
void tree_list_clear(tree_list_t *l);

/* Called for each entry of a walk. `path` is only valid during the call. Return 0 to go on, a negative value
 * to go on without going into this folder, or a positive value to stop the walk. */
typedef int (*tree_visit_t)(const char *path, const struct stat *st, void *ctx);

/* Walks `root` and everything below it without recursion (threads have a small stack): breadth first,
 * folders before what they hold, each folder's entries in name order, one folder open at a time, lstat
 * only, links never followed. With `leave`, calls it for every folder after the walk, deepest first.
 * Keeps going past what it can't read. Returns what `visit` returned if it stopped the walk, else -1 if
 * anything was skipped, else 0. */
int tree_walk(const char *root, tree_visit_t visit, void (*leave)(const char *path), void *ctx);

typedef struct {
  unsigned long long bytes;   /* every regular file's size added up */
  unsigned long long need;    /* the space they take on a drive with the given cluster size */
  unsigned long long largest; /* the biggest single file */
  unsigned long long files;   /* how many regular files */
} tree_size_t;

/* Measures a file or folder tree. Links count as one cluster. Returns -1 if anything was skipped. */
int tree_measure(const char *path, unsigned long long cluster, tree_size_t *size);
/* Removes a file or a whole folder tree, links included (never followed). */
void tree_remove(const char *path);
/* Whether a path exists. access() fails on the console for paths under user/ while lstat works (#48), so this
 * checks with lstat. */
int tree_exists(const char *path);
/* Writes `text` to `path` through `path`.tmp: written, flushed, then renamed over it, so a crash never leaves
 * half a file. A new file gets `mode`. -1 on any failure, with the old file left as it was. */
int tree_write_file(const char *path, const char *text, size_t len, mode_t mode);
