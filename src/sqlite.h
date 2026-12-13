#pragma once

#include <stddef.h>

/* One column of a row: SQLITE_NULL, an integer, text (not 0-terminated) or anything else (a float, a blob). */
enum { SQLITE_NULL, SQLITE_INT, SQLITE_TEXT, SQLITE_OTHER };

typedef struct {
  int type;
  long long i;
  const char *text;
  size_t len;
} sqlite_value_t;

/* Called for each row. Return 0 to go on, anything else to stop. */
typedef int (*sqlite_row_t)(const sqlite_value_t *cols, int count, void *ctx);

/* Reads every row of `table` in the SQLite database file at `path`, read-only, with no SQLite library: the
 * console's own databases (#107). Rows too big for their page (they go on in overflow pages) are skipped.
 * With `names` (NULL-terminated), `at` gets each name's column index from the table's CREATE TABLE, or -1, since
 * the column order can differ between firmwares. Returns 0, or -1 when the file can't be read, isn't a database
 * or has no such table. */
int sqlite_rows(const char *path, const char *table, const char *const *names, int *at, sqlite_row_t row, void *ctx);
