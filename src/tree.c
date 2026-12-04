/* Walks over file and folder trees with lstat only: links are never followed. */
#include "tree.h"

#include <dirent.h>
#include <limits.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

/* `path` is a PATH_MAX buffer shared by every level, so each level only adds its own stat. */
static int
measure(char *path, size_t len, unsigned long long cluster, unsigned long long *bytes, unsigned long long *need) {
  struct stat st;
  struct dirent *e;
  DIR *dir;
  int ret = 0;

  if(lstat(path, &st)) return -1;
  /* On exFAT many small files use far more space than their sizes add up to. */
  *need += S_ISREG(st.st_mode) ? ((unsigned long long)st.st_size + cluster - 1) / cluster * cluster : cluster;
  if(S_ISREG(st.st_mode)) *bytes += (unsigned long long)st.st_size;
  if(!S_ISDIR(st.st_mode)) return 0;
  if(!(dir = opendir(path))) return -1;
  while((e = readdir(dir))) {
    size_t n = strlen(e->d_name);

    if(!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..")) continue;
    if(len + 1 + n >= PATH_MAX) {
      ret = -1;
      continue;
    }
    path[len] = '/';
    memcpy(path + len + 1, e->d_name, n + 1);
    if(measure(path, len + 1 + n, cluster, bytes, need)) ret = -1;
    path[len] = 0;
  }
  closedir(dir);
  return ret;
}

int
tree_measure(const char *path, unsigned long long cluster, unsigned long long *bytes, unsigned long long *need) {
  char buf[PATH_MAX];

  if(snprintf(buf, sizeof(buf), "%s", path) >= (int)sizeof(buf)) return -1;
  return measure(buf, strlen(buf), cluster, bytes, need);
}

void
tree_remove(const char *path) {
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
      if(snprintf(child, sizeof(child), "%s/%s", path, e->d_name) < (int)sizeof(child)) tree_remove(child);
    }
    closedir(dir);
  }
  rmdir(path);
}
