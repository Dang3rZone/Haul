/* When each title was last played and how long, as the home screen shows them: the console keeps both per user
 * in app.db's tbl_iconinfo_<user, 10 decimal digits>, columns lastPlayedDate (UTC text) and playedTimeOnConsole
 * (seconds). A game that was only registered or installed has neither (#107, #215). */
#include "played.h"

#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "drives.h"
#include "play.h"
#include "sqlite.h"

typedef struct {
  played_t *played;
  int at[3]; /* titleId, playedTimeOnConsole, lastPlayedDate */
} row_t;

static int
add_row(const sqlite_value_t *cols, int count, void *ctx) {
  row_t *r = ctx;
  const sqlite_value_t *id, *secs, *when;
  played_entry_t *e;

  for(int i = 0; i < 3; i++) {
    if(r->at[i] < 0 || r->at[i] >= count) return 1;
  }
  id = &cols[r->at[0]];
  secs = &cols[r->at[1]];
  when = &cols[r->at[2]];
  if(id->type != SQLITE_TEXT || id->len != 9) return 0;
  if(!(secs->type == SQLITE_INT && secs->i > 0) && !(when->type == SQLITE_TEXT && when->len)) return 0;
  if(!(e = realloc(r->played->items, (r->played->count + 1) * sizeof(*e)))) return 1;
  r->played->items = e;
  e = &e[r->played->count++];
  memset(e, 0, sizeof(*e));
  memcpy(e->id, id->text, 9);
  if(secs->type == SQLITE_INT && secs->i > 0) e->seconds = (unsigned long long)secs->i;
  if(when->type == SQLITE_TEXT && when->len < sizeof(e->when)) {
    memcpy(e->when, when->text, when->len);
    e->when[when->len] = 0;
  }
  return 0;
}

void
played_read(played_t *played) {
  static const char *const names[] = {"titleId", "playedTimeOnConsole", "lastPlayedDate", NULL};
  row_t r = {played, {-1, -1, -1}};
  char path[PATH_MAX], table[32];
  unsigned user = play_user();

  memset(played, 0, sizeof(*played));
  if(!user || snprintf(path, sizeof(path), "%s/system_data/priv/mms/app.db", drives_root_prefix()) >= (int)sizeof(path)) return;
  snprintf(table, sizeof(table), "tbl_iconinfo_%010u", user);
  sqlite_rows(path, table, names, r.at, add_row, &r);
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
