/* When each title was last played, as the home screen orders them: the console keeps it in its app
 * database's tbl_appinfo (titleId, metaDataId, key, val), under the key #_last_access_time (#107). */
#include "played.h"

#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "drives.h"
#include "sqlite.h"

#define KEY "#_last_access_time"

static int
add(const sqlite_value_t *cols, int count, void *ctx) {
  played_t *p = ctx;
  played_entry_t *grown;

  if(count < 4 || cols[2].type != SQLITE_TEXT || cols[2].len != strlen(KEY) || memcmp(cols[2].text, KEY, strlen(KEY)) ||
     cols[0].type != SQLITE_TEXT || cols[0].len != 9 || cols[3].type != SQLITE_TEXT || cols[3].len >= sizeof(grown->when))
    return 0;
  if(!(grown = realloc(p->items, (p->count + 1) * sizeof(*grown)))) return 1;
  p->items = grown;
  grown = &p->items[p->count++];
  memcpy(grown->id, cols[0].text, 9);
  grown->id[9] = 0;
  memcpy(grown->when, cols[3].text, cols[3].len);
  grown->when[cols[3].len] = 0;
  return 0;
}

void
played_read(played_t *played) {
  char path[PATH_MAX];

  memset(played, 0, sizeof(*played));
  if(snprintf(path, sizeof(path), "%s/system_data/priv/mms/appinfo.db", drives_root_prefix()) < (int)sizeof(path))
    sqlite_rows(path, "tbl_appinfo", add, played);
}

const char *
played_last(const played_t *played, const char *title_id) {
  for(size_t i = 0; i < played->count; i++) {
    if(!strcmp(played->items[i].id, title_id)) return played->items[i].when;
  }
  return NULL;
}

void
played_free(played_t *played) {
  free(played->items);
  memset(played, 0, sizeof(*played));
}
