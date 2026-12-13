/* A read-only reader for SQLite database files, enough to scan one rowid table (the file format is at
 * sqlite.org/fileformat.html). Every offset read from the file is bounds-checked. */
#include "sqlite.h"

#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>

#define DB_MAX (64 * 1024 * 1024)
#define COLS_MAX 16

typedef struct {
  const unsigned char *data;
  size_t len;
  size_t page; /* page size */
  size_t usable;
} db_t;

static unsigned
be(const unsigned char *p, int n) {
  unsigned v = 0;

  while(n--) v = v << 8 | *p++;
  return v;
}

/* Reads a varint at `p`, never past `end`. Returns its length, or 0 when it runs past the end. */
static int
varint(const unsigned char *p, const unsigned char *end, unsigned long long *v) {
  *v = 0;
  for(int i = 0; i < 9; i++) {
    if(p + i >= end) return 0;
    if(i == 8) {
      *v = *v << 8 | p[i];
      return 9;
    }
    *v = *v << 7 | (p[i] & 0x7f);
    if(!(p[i] & 0x80)) return i + 1;
  }
  return 0;
}

/* Splits the record at [p, end) into columns. Returns how many, or -1 when it's malformed. */
static int
record(const unsigned char *p, const unsigned char *end, sqlite_value_t *cols) {
  static const int int_sizes[] = {0, 1, 2, 3, 4, 6, 8};
  unsigned long long size, type;
  const unsigned char *h, *body;
  int n, count = 0;

  if(!(n = varint(p, end, &size)) || size > (unsigned long long)(end - p)) return -1;
  body = p + size;
  for(h = p + n; h < p + size && count < COLS_MAX; count++) {
    sqlite_value_t *c = &cols[count];
    unsigned long long len = 0;

    if(!(n = varint(h, p + size, &type))) return -1;
    h += n;
    memset(c, 0, sizeof(*c));
    if(type == 0) c->type = SQLITE_NULL;
    else if(type <= 6) {
      len = (unsigned long long)int_sizes[type];
      c->type = SQLITE_INT;
    } else if(type == 8 || type == 9) {
      c->type = SQLITE_INT;
      c->i = type == 9;
    } else if(type == 7 || type >= 12) {
      len = type == 7 ? 8 : (type - 12) / 2;
      c->type = type >= 13 && type % 2 ? SQLITE_TEXT : SQLITE_OTHER;
    } else return -1;
    if(len > (unsigned long long)(end - body)) return -1;
    if(c->type == SQLITE_INT && len) {
      /* Big-endian two's complement, 1 to 8 bytes. */
      unsigned long long v = body[0] & 0x80 ? ~0ULL : 0;
      for(unsigned long long k = 0; k < len; k++) v = v << 8 | body[k];
      c->i = (long long)v;
    }
    c->text = (const char *)body;
    c->len = (size_t)len;
    body += len;
  }
  return count;
}

/* Visits every row of the table b-tree rooted at `root`, without recursion: a list of pages still to read,
 * and never more page reads than the file has pages, so a looping file can't hang it. */
static int
walk(const db_t *db, unsigned root, sqlite_row_t row, void *ctx) {
  size_t pages = db->len / db->page, todo_cap = 64, todo_n = 0, reads = 0;
  unsigned *todo = malloc(todo_cap * sizeof(unsigned));
  sqlite_value_t cols[COLS_MAX];
  int ret = 0;

  if(!todo) return -1;
  todo[todo_n++] = root;
  while(todo_n && !ret) {
    unsigned p = todo[--todo_n];
    const unsigned char *base, *hdr, *end;
    unsigned cells;
    int leaf;

    if(!p || p > pages || ++reads > pages) {
      ret = -1;
      break;
    }
    base = db->data + (size_t)(p - 1) * db->page;
    end = base + db->usable;
    hdr = base + (p == 1 ? 100 : 0);
    if(hdr[0] != 0x0d && hdr[0] != 0x05) continue; /* not a table page: an index or a free page */
    leaf = hdr[0] == 0x0d;
    cells = be(hdr + 3, 2);
    if(hdr + (leaf ? 8 : 12) + cells * 2 > end) {
      ret = -1;
      break;
    }
    if(!leaf) {
      if(todo_n + cells + 1 > todo_cap) {
        unsigned *grown = realloc(todo, (todo_cap = todo_n + cells + 1) * sizeof(unsigned));
        if(!grown) {
          ret = -1;
          break;
        }
        todo = grown;
      }
      todo[todo_n++] = be(hdr + 8, 4);
    }
    for(unsigned c = 0; c < cells && !ret; c++) {
      const unsigned char *cell = base + be(hdr + (leaf ? 8 : 12) + c * 2, 2);
      unsigned long long size, rowid;
      int n, m, count;

      if(cell + 4 > end) {
        ret = -1;
        break;
      }
      if(!leaf) {
        todo[todo_n++] = be(cell, 4);
        continue;
      }
      if(!(n = varint(cell, end, &size)) || !(m = varint(cell + n, end, &rowid))) {
        ret = -1;
        break;
      }
      /* A payload over usable - 35 bytes goes on in overflow pages: not needed here, so skipped. */
      if(size > db->usable - 35 || size > (unsigned long long)(end - cell - n - m)) continue;
      if((count = record(cell + n + m, cell + n + m + size, cols)) >= 0) ret = row(cols, count, ctx);
    }
  }
  free(todo);
  return ret < 0 ? -1 : 0;
}

typedef struct {
  const char *table;
  unsigned root;
  const char *const *names;
  int *at;
} find_t;

/* Fills `at` with the index of each of `names` among the column definitions of a CREATE TABLE statement: the
 * comma-separated parts of its outer parentheses up to the first table constraint. Quoted names and strings
 * are skipped whole. */
static void
columns(const char *sql, size_t len, const char *const *names, int *at) {
  static const char *const constraints[] = {"CONSTRAINT", "PRIMARY", "UNIQUE", "CHECK", "FOREIGN"};
  const char *p = memchr(sql, '(', len), *end = sql + len;
  int index = 0, depth = 1, start = 1;

  for(int n = 0; names[n]; n++) at[n] = -1;
  if(!p) return;
  for(p++; p < end && depth > 0; p++) {
    if(start && *p != ' ' && *p != '\t' && *p != '\n' && *p != '\r') {
      const char *name = p, *close;
      size_t n;

      start = 0;
      if(*p == '"' || *p == '`' || *p == '[') {
        close = memchr(p + 1, *p == '[' ? ']' : *p, (size_t)(end - p - 1));
        if(!close) return;
        name = p + 1;
        n = (size_t)(close - name);
        p = close;
      } else {
        for(n = 0; p + n < end && (p[n] == '_' || (p[n] | 32) - 'a' < 26u || p[n] - '0' < 10u); n++);
        for(size_t c = 0; c < sizeof(constraints) / sizeof(constraints[0]); c++) {
          if(n == strlen(constraints[c]) && !strncasecmp(name, constraints[c], n)) return;
        }
        if(!n) continue;
        p += n - 1;
      }
      for(int k = 0; names[k]; k++) {
        if(strlen(names[k]) == n && !strncmp(name, names[k], n)) at[k] = index;
      }
    } else if(*p == '\'') {
      const char *close = memchr(p + 1, '\'', (size_t)(end - p - 1));
      if(!close) return;
      p = close;
    } else if(*p == '(') depth++;
    else if(*p == ')') depth--;
    else if(*p == ',' && depth == 1) {
      index++;
      start = 1;
    }
  }
}

/* sqlite_schema rows: type, name, tbl_name, rootpage, sql. */
static int
find_table(const sqlite_value_t *cols, int count, void *ctx) {
  find_t *f = ctx;
  size_t len = strlen(f->table);

  if(count < 4 || cols[0].type != SQLITE_TEXT || cols[0].len != 5 || memcmp(cols[0].text, "table", 5) ||
     cols[1].type != SQLITE_TEXT || cols[1].len != len || memcmp(cols[1].text, f->table, len) || cols[3].type != SQLITE_INT)
    return 0;
  f->root = cols[3].i > 0 && cols[3].i <= 0xffffffffLL ? (unsigned)cols[3].i : 0;
  if(f->names) columns(count > 4 && cols[4].type == SQLITE_TEXT ? cols[4].text : "", count > 4 && cols[4].type == SQLITE_TEXT ? cols[4].len : 0,
                       f->names, f->at);
  return 1;
}

int
sqlite_rows(const char *path, const char *table, const char *const *names, int *at, sqlite_row_t row, void *ctx) {
  find_t f = {table, 0, names, at};
  db_t db = {0};
  unsigned char *data;
  struct stat st;
  size_t got = 0;
  int fd, ret = -1;

  if(lstat(path, &st) || !S_ISREG(st.st_mode) || st.st_size < 100 || st.st_size > DB_MAX) return -1;
  if((fd = open(path, O_RDONLY)) < 0) return -1;
  if(!(data = malloc((size_t)st.st_size))) {
    close(fd);
    return -1;
  }
  while(got < (size_t)st.st_size) {
    ssize_t n = read(fd, data + got, (size_t)st.st_size - got);
    if(n <= 0) break;
    got += (size_t)n;
  }
  close(fd);
  db.data = data;
  db.len = got;
  db.page = be(data + 16, 2) == 1 ? 65536 : be(data + 16, 2);
  /* A page size is a power of two from 512 to 65536, and leaves at least 480 usable bytes. */
  if(got == (size_t)st.st_size && !memcmp(data, "SQLite format 3", 16) && db.page >= 512 && !(db.page & (db.page - 1)) &&
     data[20] <= db.page - 480 && got >= db.page) {
    db.usable = db.page - data[20];
    if(!walk(&db, 1, find_table, &f) && f.root) ret = walk(&db, f.root, row, ctx);
  }
  free(data);
  return ret;
}
