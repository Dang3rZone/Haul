#pragma once

#include <stddef.h>

typedef struct {
  char id[16];
  char when[24];               /* the console's own UTC text, "2026-11-27 18:01:41.970", or "" */
  unsigned long long seconds;  /* time played by the signed-in user, 0 when unknown */
} played_entry_t;

typedef struct {
  played_entry_t *items;
  size_t count;
} played_t;

/* Reads when each title was last played (#107) and how long the signed-in user played it (#215) from the
 * console's app databases. Empty when they can't be read. Free with played_free(). */
void played_read(played_t *played);
/* What the console has for `title_id`, or NULL. */
const played_entry_t *played_find(const played_t *played, const char *title_id);
void played_free(played_t *played);
