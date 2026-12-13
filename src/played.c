/* When each title was last played, as the home screen orders them: the console keeps it in appinfo.db's
 * tbl_appinfo (titleId, metaDataId, key, val), under the key #_last_access_time (#107). How long each was played
 * is in app.db's tbl_iconinfo_<user, 10 decimal digits>, column playedTimeOnConsole, in seconds (#215). */
#include "played.h"

#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "drives.h"
#include "play.h"
#include "sqlite.h"

#define KEY "#_last_access_time"

/* The entry for an ID of `len` bytes, added when missing. NULL when out of memory or not a title ID's length. */
static played_entry_t *
entry(played_t *p, const char *id, size_t len) {
  played_entry_t *e;

  if(len != 9) return NULL;
  for(size_t i = 0; i < p->count; i++) {
    if(!memcmp(p->items[i].id, id, 9)) return &p->items[i];
  }
  if(!(e = realloc(p->items, (p->count + 1) * sizeof(*e)))) return NULL;
  p->items = e;
  e = &p->items[p->count++];
  memset(e, 0, sizeof(*e));
  memcpy(e->id, id, 9);
  return e;
}

static int
add_when(const sqlite_value_t *cols, int count, void *ctx) {
  played_entry_t *e;

  if(count < 4 || cols[2].type != SQLITE_TEXT || cols[2].len != strlen(KEY) || memcmp(cols[2].text, KEY, strlen(KEY)) ||
     cols[0].type != SQLITE_TEXT || cols[3].type != SQLITE_TEXT || cols[3].len >= sizeof(e->when) || !(e = entry(ctx, cols[0].text, cols[0].len)))
    return 0;
  memcpy(e->when, cols[3].text, cols[3].len);
  e->when[cols[3].len] = 0;
  return 0;
}

typedef struct {
  played_t *played;
  int at[2]; /* titleId, playedTimeOnConsole */
} seconds_t;

static int
add_time(const sqlite_value_t *cols, int count, void *ctx) {
  seconds_t *t = ctx;
  const sqlite_value_t *id, *secs;
  played_entry_t *e;

  if(t->at[0] < 0 || t->at[1] < 0 || t->at[0] >= count || t->at[1] >= count) return 1;
  id = &cols[t->at[0]];
  secs = &cols[t->at[1]];
  if(id->type == SQLITE_TEXT && secs->type == SQLITE_INT && secs->i > 0 && (e = entry(t->played, id->text, id->len)))
    e->seconds = (unsigned long long)secs->i;
  return 0;
}

void
played_read(played_t *played) {
  static const char *const names[] = {"titleId", "playedTimeOnConsole", NULL};
  seconds_t t = {played, {-1, -1}};
  const char *prefix = drives_root_prefix();
  char path[PATH_MAX], table[32];
  unsigned user = play_user();

  memset(played, 0, sizeof(*played));
  if(snprintf(path, sizeof(path), "%s/system_data/priv/mms/appinfo.db", prefix) < (int)sizeof(path))
    sqlite_rows(path, "tbl_appinfo", NULL, NULL, add_when, played);
  if(user && snprintf(path, sizeof(path), "%s/system_data/priv/mms/app.db", prefix) < (int)sizeof(path)) {
    snprintf(table, sizeof(table), "tbl_iconinfo_%010u", user);
    sqlite_rows(path, table, names, t.at, add_time, &t);
  }
}

const played_entry_t *
played_find(const played_t *played, const char *title_id) {
  for(size_t i = 0; i < played->count; i++) {
    if(!strcmp(played->items[i].id, title_id)) return &played->items[i];
  }
  return NULL;
}

void
played_free(played_t *played) {
  free(played->items);
  memset(played, 0, sizeof(*played));
}
