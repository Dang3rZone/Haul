#pragma once

/* Adds up the bytes of every regular file in a file or folder tree, and the space they take on a drive
 * with `cluster` sized clusters. Links are counted as one cluster, never followed. Keeps going past what
 * it can't read and returns -1 if anything was skipped. */
int tree_measure(const char *path, unsigned long long cluster, unsigned long long *bytes, unsigned long long *need);
/* Removes a file or a whole folder tree, links included (never followed). */
void tree_remove(const char *path);
