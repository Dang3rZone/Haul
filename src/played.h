#pragma once

#include <stddef.h>

typedef struct {
  char id[16];
  char when[24]; /* the console's own text, "2026-11-27 18:01:41.970" */
} played_entry_t;

typedef struct {
  played_entry_t *items;
  size_t count;
} played_t;

/* Reads when each title was last played from the console's app database (#107). Empty when it can't be read.
 * Free with played_free(). */
void played_read(played_t *played);
/* When `title_id` was last played, or NULL. */
const char *played_last(const played_t *played, const char *title_id);
void played_free(played_t *played);
