/* Game metadata readers: PS5 param.json, PS4 param.sfo, and the param.sfo inside a PS4 app.pkg.
 * The app.pkg layout follows pkg_info.c from ps5-web-file-manager by owendswang (GPL-3.0). */
#include "meta.h"

#include <ctype.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "json.h"

#define PARAM_MAX (256 * 1024)
#define SFO_MAX (64 * 1024)
#define PKG_MAGIC 0x7f434e54u /* "\x7fCNT" */
#define PKG_ENTRIES_MAX 65536
#define FIH_MAGIC 0x7f464948u /* "\x7fFIH" */

static char *
read_file(const char *path, size_t max) {
  FILE *f = fopen(path, "rb");
  char *buf;
  size_t len;

  if(!f) return NULL;
  if(!(buf = malloc(max + 1))) {
    fclose(f);
    return NULL;
  }
  len = fread(buf, 1, max, f);
  fclose(f);
  buf[len] = 0;
  return buf;
}

/* Reads titleId, contentVersion and the default language's titleName from param.json text. */
void
meta_param_json_text(const char *json, char *title_id, char *name, char *version) {
  char lang[32];
  const char *lang_at = NULL;

  title_id[0] = name[0] = 0;
  json_string(json, "titleId", title_id, 16);
  if(version && !json_string(json, "contentVersion", version, META_VERSION_MAX)) version[0] = 0;
  if(json_string(json, "defaultLanguage", lang, sizeof(lang))) {
    char key[40];
    snprintf(key, sizeof(key), "\"%s\"", lang);
    for(const char *p = json; (p = strstr(p, key)); p += strlen(key)) {
      const char *q = p + strlen(key);
      while(isspace((unsigned char)*q)) q++;
      if(*q == ':') {
        lang_at = q;
        break;
      }
    }
  }
  if(!lang_at || !json_string(lang_at, "titleName", name, META_NAME_MAX)) {
    json_string(json, "titleName", name, META_NAME_MAX);
  }
}

int
meta_languages(const char *path, char tags[][META_TAG_MAX], int max, char *dflt) {
  const char *key = "\"localizedParameters\"", *p;
  char *json;
  int n = 0, depth = 0;

  if(!(json = read_file(path, PARAM_MAX))) return -1;
  if(!json_string(json, "defaultLanguage", dflt, META_TAG_MAX)) dflt[0] = 0;
  if((p = strstr(json, key))) {
    for(p += strlen(key); isspace((unsigned char)*p) || *p == ':'; p++) {}
    /* Walks the object, skipping strings so their braces don't count. Its keys whose value is an object are
     * the languages (defaultLanguage's value is a string). */
    for(; *p && (*p == '{' || depth); p++) {
      if(*p == '{') depth++;
      else if(*p == '}' && !--depth) break;
      else if(*p == '"') {
        const char *start = ++p, *v;

        while(*p && *p != '"') p += *p == '\\' && p[1] ? 2 : 1;
        if(!*p) break;
        for(v = p + 1; isspace((unsigned char)*v); v++) {}
        if(depth != 1 || *v != ':') continue;
        for(v++; isspace((unsigned char)*v); v++) {}
        if(*v == '{' && n < max && p - start < META_TAG_MAX) {
          memcpy(tags[n], start, (size_t)(p - start));
          tags[n++][p - start] = 0;
        }
      }
    }
  }
  free(json);
  return n;
}

/* Reads sce_sys/param.json. */
int
meta_param_json(const char *path, char *title_id, char *name, char *version) {
  char *json;

  if(!(json = read_file(path, PARAM_MAX))) return -1;
  meta_param_json_text(json, title_id, name, version);
  free(json);
  return 0;
}

static unsigned
le(const unsigned char *p, int bytes) {
  unsigned v = 0;
  while(bytes--) v = (v << 8) | p[bytes];
  return v;
}

/* Copies a NUL-terminated or fixed-length SFO string, without overrunning either side. */
static void
sfo_copy(char *out, size_t out_size, const unsigned char *from, size_t len) {
  size_t n = 0;
  while(n < len && n + 1 < out_size && from[n]) n++;
  memcpy(out, from, n);
  out[n] = 0;
}

/* Reads TITLE_ID, TITLE and, when asked, APP_VER and CATEGORY from PS4 param.sfo data: a 20 byte header,
 * 16 byte index entries, then a key table and a data table, all little-endian. Every offset is checked against the length. */
static int
parse_sfo(const unsigned char *buf, size_t len, char *title_id, char *name, char *version, char *category) {
  unsigned keys, data, count;

  if(len < 20 || memcmp(buf, "\0PSF", 4)) return -1;
  keys = le(buf + 8, 4);
  data = le(buf + 12, 4);
  count = le(buf + 16, 4);
  title_id[0] = name[0] = 0;
  if(version) version[0] = 0;
  if(category) category[0] = 0;
  for(unsigned i = 0; i < count && 20 + 16 * (size_t)i + 16 <= len; i++) {
    const unsigned char *entry = buf + 20 + 16 * i;
    size_t key = keys + le(entry, 2), value = data + le(entry + 12, 4), size = le(entry + 4, 4);

    if(key >= len || value >= len || size > len - value) continue;
    if(!strncmp((const char *)buf + key, "TITLE_ID", len - key)) sfo_copy(title_id, 16, buf + value, size);
    else if(!strncmp((const char *)buf + key, "TITLE", len - key)) sfo_copy(name, META_NAME_MAX, buf + value, size);
    else if(version && !strncmp((const char *)buf + key, "APP_VER", len - key)) sfo_copy(version, META_VERSION_MAX, buf + value, size);
    else if(category && !strncmp((const char *)buf + key, "CATEGORY", len - key)) sfo_copy(category, 4, buf + value, size);
  }
  return 0;
}

/* Reads up to `max` bytes at `offset` into a new heap buffer (request threads have a small stack),
 * NUL-terminated so a JSON entry can be read as text. */
static unsigned char *
read_at(const meta_file_t *f, unsigned long offset, size_t max, size_t *len) {
  unsigned char *buf = malloc(max + 1);

  if(!buf) return NULL;
  if((*len = f->read(f->file, offset, buf, max)) == 0) {
    free(buf);
    return NULL;
  }
  buf[*len] = 0;
  return buf;
}

/* A local file, read with fseek and fread. */
static size_t
local_read(void *file, unsigned long long offset, void *buf, size_t len) {
  return offset > LONG_MAX || fseek(file, (long)offset, SEEK_SET) ? 0 : fread(buf, 1, len, file);
}

int
meta_param_sfo(const char *path, char *title_id, char *name, char *version) {
  FILE *f = fopen(path, "rb");
  meta_file_t file = {local_read, f};
  unsigned char *buf;
  size_t len;
  int err;

  if(!f) return -1;
  buf = read_at(&file, 0, SFO_MAX, &len);
  fclose(f);
  if(!buf) return -1;
  err = parse_sfo(buf, len, title_id, name, version, NULL);
  free(buf);
  return err;
}

static unsigned
be32(const unsigned char *p) {
  return (unsigned)p[0] << 24 | (unsigned)p[1] << 16 | (unsigned)p[2] << 8 | p[3];
}

/* Finds entry `id` of the \x7fCNT header at `base`: a big-endian header and a table of 32 byte entries,
 * offsets counted from `base`. Encrypted entries and ones over `max` bytes are skipped. Returns 0 with
 * the entry's file offset and size when found. */
static int
find_entry(const meta_file_t *f, unsigned long base, unsigned id, size_t max, unsigned long *at, size_t *size) {
  unsigned char header[0x20];
  unsigned char *table;
  unsigned count;
  size_t got;
  int err = -1;

  if(f->read(f->file, base, header, sizeof(header)) != sizeof(header) || be32(header) != PKG_MAGIC) {
    return -1;
  }
  count = be32(header + 0x10);
  if(!count || count > PKG_ENTRIES_MAX || !(table = read_at(f, base + be32(header + 0x18), (size_t)count * 32, &got))) {
    return -1;
  }
  for(unsigned i = 0; got == (size_t)count * 32 && i < count; i++) {
    const unsigned char *entry = table + 32 * (size_t)i;

    *size = be32(entry + 0x14);
    if(be32(entry) != id || (be32(entry + 0x08) & 0x80000000u) || !*size || *size > max) continue;
    *at = base + be32(entry + 0x10);
    err = 0;
    break;
  }
  free(table);
  return err;
}

/* Reads entry `id` (see find_entry) into a new heap buffer, or returns NULL. */
static unsigned char *
read_entry(const meta_file_t *f, unsigned long base, unsigned id, size_t max, size_t *len) {
  unsigned long at;
  size_t size;

  return find_entry(f, base, id, max, &at, &size) ? NULL : read_at(f, at, size, len);
}

/* PS4 packages store param.sfo unencrypted as entry 0x1000, so it's read without touching the rest. */
static int
read_sfo_entry(const meta_file_t *f, char *title_id, char *name, char *version, char *category) {
  size_t len;
  unsigned char *sfo = read_entry(f, 0, 0x1000, SFO_MAX, &len);
  int err = sfo ? parse_sfo(sfo, len, title_id, name, version, category) : -1;

  free(sfo);
  return err;
}

/* Installed PS4 games keep their metadata inside /user/app/<id>/app.pkg. */
int
meta_pkg(const char *path, char *title_id, char *name, char *version) {
  FILE *f = fopen(path, "rb");
  meta_file_t file = {local_read, f};
  int err;

  if(!f) return -1;
  err = read_sfo_entry(&file, title_id, name, version, NULL);
  fclose(f);
  return err;
}

/* Finds a game package's \x7fCNT header and reads its first 0x78 bytes into `cnt`. PS4 packages start
 * with it. PS5 packages start with \x7fFIH, whose LE u64 at 0x58 is where it is. */
static int
find_cnt(const meta_file_t *f, unsigned char *cnt, unsigned long *base) {
  unsigned long long at = 0;

  if(f->read(f->file, 0, cnt, 0x78) != 0x78) return -1;
  if(be32(cnt) == FIH_MAGIC) {
    for(int i = 7; i >= 0; i--) at = at << 8 | cnt[0x58 + i];
    if(at > LONG_MAX || f->read(f->file, at, cnt, 0x78) != 0x78) return -1;
  }
  *base = (unsigned long)at;
  return be32(cnt) == PKG_MAGIC ? 0 : -1;
}

/* A game package (.pkg). Its \x7fCNT header holds the content ID (36 characters at 0x40) and the content
 * type (BE u32 at 0x74). The name and version come from param.json, unencrypted as entry 0x2000 in PS5
 * packages, or param.sfo in PS4 ones, whose CATEGORY gp marks an update. Nothing known marks a PS5
 * update yet. icon0.png is entry 0x1200: only looked up here, read by meta_package_icon. */
int
meta_package_read(const meta_file_t *f, char *content_id, int *dlc, int *update, char *name, char *version, int *icon) {
  unsigned char cnt[0x78];
  unsigned long at = 0, icon_at;
  unsigned char *json;
  char title_id[16], category[4] = "";
  size_t len;
  unsigned type;

  if(find_cnt(f, cnt, &at)) return -1;
  sfo_copy(content_id, META_CONTENT_ID_MAX, cnt + 0x40, 36);
  type = be32(cnt + 0x74);
  *dlc = type == 0x1b || type == 0x1c || type == 0x21;
  if(!at) {
    read_sfo_entry(f, title_id, name, version, category);
  } else if((json = read_entry(f, at, 0x2000, PARAM_MAX, &len))) {
    meta_param_json_text((const char *)json, title_id, name, version);
    free(json);
  }
  *update = !strcmp(category, "gp");
  *icon = !find_entry(f, at, 0x1200, ICON_MAX, &icon_at, &len);
  return 0;
}

int
meta_package(const char *path, char *content_id, int *dlc, int *update, char *name, char *version, int *icon) {
  FILE *f = fopen(path, "rb");
  meta_file_t file = {local_read, f};
  int err;

  if(!f) return -1;
  err = meta_package_read(&file, content_id, dlc, update, name, version, icon);
  fclose(f);
  return err;
}

/* PS5 games describe themselves in sce_sys/param.json, PS4 games in sce_sys/param.sfo. */
int
meta_folder(const char *dir, char *title_id, char *name, char *version) {
  char path[PATH_MAX];

  if(snprintf(path, sizeof(path), "%s/sce_sys/param.json", dir) >= (int)sizeof(path)) return -1;
  if(!meta_param_json(path, title_id, name, version)) return 0;
  if(snprintf(path, sizeof(path), "%s/sce_sys/param.sfo", dir) >= (int)sizeof(path)) return -1;
  return meta_param_sfo(path, title_id, name, version);
}

/* A game package's icon0.png (entry 0x1200), read into a new heap buffer, or NULL. */
unsigned char *
meta_package_icon_read(const meta_file_t *f, size_t *len) {
  unsigned char cnt[0x78];
  unsigned long at;

  return find_cnt(f, cnt, &at) ? NULL : read_entry(f, at, 0x1200, ICON_MAX, len);
}

unsigned char *
meta_package_icon(const char *path, size_t *len) {
  FILE *f = fopen(path, "rb");
  meta_file_t file = {local_read, f};
  unsigned char *icon;

  if(!f) return NULL;
  icon = meta_package_icon_read(&file, len);
  fclose(f);
  return icon;
}

int
meta_category(const char *param_json) {
  char *json = read_file(param_json, PARAM_MAX);
  const char *p;
  long category = -1;

  if(!json) return -1;
  if((p = strstr(json, "\"applicationCategoryType\""))) {
    p += strlen("\"applicationCategoryType\"");
    while(isspace((unsigned char)*p) || *p == ':') p++;
    category = strtol(p, NULL, 10);
  }
  free(json);
  return (int)category;
}

int
meta_read(const char *param, char *title_id, char *name, char *version) {
  size_t len = strlen(param);
  int err = len > 4 && !strcmp(param + len - 4, ".sfo")   ? meta_param_sfo(param, title_id, name, version)
            : len > 4 && !strcmp(param + len - 4, ".pkg") ? meta_pkg(param, title_id, name, version)
                                                          : meta_param_json(param, title_id, name, version);
  return err || !name[0] ? -1 : 0;
}
