#include "games.h"

#include <ctype.h>
#include <dirent.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>

#include "drives.h"
#include "http.h"

#define PARAM_MAX (256 * 1024)
#define ICON_MAX (4 * 1024 * 1024)
#define VERSION_MAX 32
#define SFO_MAX (64 * 1024)
#define PKG_MAGIC 0x7f434e54u /* "\x7fCNT" */
#define PKG_HEADER 0xa0
#define PKG_ENTRIES_MAX 65536
#define NAME_MAX_BYTES GAMES_NAME_MAX

static const char *image_exts[] = {".exfat", ".ffpkg", ".ffpfsc"};

static int
has_ext(const char *name, const char *ext) {
  size_t n = strlen(name);
  size_t e = strlen(ext);

  return n > e && !strcasecmp(name + n - e, ext);
}

/* "payload" or "image" for a file Haul lists, else NULL. */
static const char *
file_kind(const char *name) {
  if(has_ext(name, ".elf")) return "payload";
  for(size_t i = 0; i < sizeof(image_exts) / sizeof(image_exts[0]); i++) {
    if(has_ext(name, image_exts[i])) return "image";
  }
  return NULL;
}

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

static void
put_utf8(char **out, char *end, unsigned cp) {
  char tmp[4];
  int n;

  if(cp < 0x80) tmp[0] = (char)cp, n = 1;
  else if(cp < 0x800) tmp[0] = (char)(0xC0 | cp >> 6), tmp[1] = (char)(0x80 | (cp & 0x3F)), n = 2;
  else tmp[0] = (char)(0xE0 | cp >> 12), tmp[1] = (char)(0x80 | ((cp >> 6) & 0x3F)),
       tmp[2] = (char)(0x80 | (cp & 0x3F)), n = 3;
  if(*out + n >= end) return;
  memcpy(*out, tmp, (size_t)n);
  *out += n;
}

/* Copies the JSON string value of `"key":` found at or after `from` into `out`. Returns where the
 * value ends, or NULL. Enough for param.json, not a general JSON parser. */
static const char *
json_string(const char *from, const char *key, char *out, size_t out_size) {
  char pattern[NAME_MAX_BYTES];
  const char *p = from;
  char *w = out;
  char *end = out + out_size;

  snprintf(pattern, sizeof(pattern), "\"%s\"", key);
  while((p = strstr(p, pattern))) {
    p += strlen(pattern);
    while(isspace((unsigned char)*p)) p++;
    if(*p != ':') continue;
    p++;
    while(isspace((unsigned char)*p)) p++;
    if(*p != '"') return NULL;
    for(p++; *p && *p != '"'; p++) {
      if(*p != '\\') {
        if(w + 1 < end) *w++ = *p;
        continue;
      }
      p++;
      if(*p == 'u' && isxdigit((unsigned char)p[1]) && isxdigit((unsigned char)p[2]) &&
         isxdigit((unsigned char)p[3]) && isxdigit((unsigned char)p[4])) {
        char hex[5] = {p[1], p[2], p[3], p[4], 0};
        put_utf8(&w, end, (unsigned)strtoul(hex, NULL, 16));
        p += 4;
      } else if(*p && w + 1 < end) {
        *w++ = *p == 'n' ? ' ' : *p == 't' ? ' ' : *p;
      } else if(!*p) {
        break;
      }
    }
    *w = 0;
    return *p == '"' ? p + 1 : NULL;
  }
  return NULL;
}

/* Reads titleId and the default language's titleName from sce_sys/param.json. */
static int
read_param_file(const char *path, char *title_id, char *name, char *version) {
  char lang[32];
  const char *lang_at = NULL;
  char *json;

  if(!(json = read_file(path, PARAM_MAX))) return -1;
  title_id[0] = name[0] = 0;
  json_string(json, "titleId", title_id, 16);
  if(version && !json_string(json, "contentVersion", version, VERSION_MAX)) version[0] = 0;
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
  if(!lang_at || !json_string(lang_at, "titleName", name, NAME_MAX_BYTES)) {
    json_string(json, "titleName", name, NAME_MAX_BYTES);
  }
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

/* Reads TITLE_ID and TITLE from PS4 param.sfo data: a 20 byte header, 16 byte index entries, then a
 * key table and a data table, all little-endian. Every offset is checked against the length. */
static int
parse_sfo(const unsigned char *buf, size_t len, char *title_id, char *name, char *version) {
  unsigned keys, data, count;

  if(len < 20 || memcmp(buf, "\0PSF", 4)) return -1;
  keys = le(buf + 8, 4);
  data = le(buf + 12, 4);
  count = le(buf + 16, 4);
  title_id[0] = name[0] = 0;
  if(version) version[0] = 0;
  for(unsigned i = 0; i < count && 20 + 16 * (size_t)i + 16 <= len; i++) {
    const unsigned char *entry = buf + 20 + 16 * i;
    size_t key = keys + le(entry, 2), value = data + le(entry + 12, 4), size = le(entry + 4, 4);

    if(key >= len || value >= len || size > len - value) continue;
    if(!strncmp((const char *)buf + key, "TITLE_ID", len - key)) sfo_copy(title_id, 16, buf + value, size);
    else if(!strncmp((const char *)buf + key, "TITLE", len - key)) sfo_copy(name, NAME_MAX_BYTES, buf + value, size);
    else if(version && !strncmp((const char *)buf + key, "APP_VER", len - key)) sfo_copy(version, VERSION_MAX, buf + value, size);
  }
  return 0;
}

/* Reads up to `max` bytes at `offset` into a new heap buffer (request threads have a small stack). */
static unsigned char *
read_at(FILE *f, unsigned long offset, size_t max, size_t *len) {
  unsigned char *buf = malloc(max ? max : 1);

  if(!buf) return NULL;
  if(fseek(f, (long)offset, SEEK_SET) || (*len = fread(buf, 1, max, f)) == 0) {
    free(buf);
    return NULL;
  }
  return buf;
}

static int
read_sfo(const char *path, char *title_id, char *name, char *version) {
  FILE *f = fopen(path, "rb");
  unsigned char *buf;
  size_t len;
  int err;

  if(!f) return -1;
  buf = read_at(f, 0, SFO_MAX, &len);
  fclose(f);
  if(!buf) return -1;
  err = parse_sfo(buf, len, title_id, name, version);
  free(buf);
  return err;
}

static unsigned
be32(const unsigned char *p) {
  return (unsigned)p[0] << 24 | (unsigned)p[1] << 16 | (unsigned)p[2] << 8 | p[3];
}

/* Installed PS4 games keep their metadata inside /user/app/<id>/app.pkg. A PS4 package starts with a
 * big-endian header and a table of 32 byte entries, and param.sfo (entry 0x1000) is stored unencrypted,
 * so the name is read from the first few KB without touching the rest of the file. Same layout as
 * pkg_info.c in owendswang/ps5-web-file-manager. */
static int
read_pkg(const char *path, char *title_id, char *name, char *version) {
  FILE *f = fopen(path, "rb");
  unsigned char header[PKG_HEADER];
  unsigned char *table = NULL, *sfo = NULL;
  unsigned count, table_offset;
  size_t len;
  int err = -1;

  if(!f) return -1;
  if(fread(header, 1, sizeof(header), f) != sizeof(header) || be32(header) != PKG_MAGIC) goto done;
  count = be32(header + 0x10);
  table_offset = be32(header + 0x18);
  if(!count || count > PKG_ENTRIES_MAX || !(table = read_at(f, table_offset, (size_t)count * 32, &len)) ||
     len != (size_t)count * 32) goto done;
  for(unsigned i = 0; i < count; i++) {
    const unsigned char *entry = table + 32 * (size_t)i;
    unsigned size = be32(entry + 0x14);

    if(be32(entry) != 0x1000 || (be32(entry + 0x08) & 0x80000000u) || !size || size > SFO_MAX) continue;
    if((sfo = read_at(f, be32(entry + 0x10), size, &len))) err = parse_sfo(sfo, len, title_id, name, version);
    break;
  }
done:
  free(sfo);
  free(table);
  fclose(f);
  return err;
}

/* PS5 games describe themselves in sce_sys/param.json, PS4 games in sce_sys/param.sfo. */
static int
read_param(const char *dir, char *title_id, char *name) {
  char path[PATH_MAX];

  if(snprintf(path, sizeof(path), "%s/sce_sys/param.json", dir) >= (int)sizeof(path)) return -1;
  if(!read_param_file(path, title_id, name, NULL)) return 0;
  if(snprintf(path, sizeof(path), "%s/sce_sys/param.sfo", dir) >= (int)sizeof(path)) return -1;
  return read_sfo(path, title_id, name, NULL);
}

/* Finds a PS4/PS5 title ID such as PPSA01234 or CUSA01234 in a file name. */
void
games_title_id(const char *name, char *out) {
  out[0] = 0;
  for(const char *p = name; strlen(p) >= 9; p++) {
    int ok = isupper((unsigned char)p[0]) && isupper((unsigned char)p[1]) &&
             isupper((unsigned char)p[2]) && isupper((unsigned char)p[3]);
    for(int i = 4; ok && i < 9; i++) ok = isdigit((unsigned char)p[i]);
    if(ok && !isdigit((unsigned char)p[9])) {
      memcpy(out, p, 9);
      out[9] = 0;
      return;
    }
  }
}

static void
append_item(strbuf_t *body, const char **sep, const char *drive, const char *kind, const char *name,
            const char *title_id, const char *path, int icon, const struct stat *st, const char *version) {
  strbuf_appendf(body, "%s{\"drive\":\"%s\",\"kind\":\"%s\",\"name\":", *sep, drive, kind);
  strbuf_append_json_string(body, name);
  strbuf_append(body, ",\"titleId\":");
  if(title_id[0]) strbuf_append_json_string(body, title_id);
  else strbuf_append(body, "null");
  strbuf_append(body, ",\"path\":");
  strbuf_append_json_string(body, path);
  strbuf_appendf(body, ",\"icon\":%s,\"size\":", icon ? "true" : "false");
  if(st) strbuf_appendf(body, "%llu", (unsigned long long)st->st_size);
  else strbuf_append(body, "null");
  strbuf_append(body, ",\"version\":");
  if(version && version[0]) strbuf_append_json_string(body, version);
  else strbuf_append(body, "null");
  strbuf_append(body, "}");
  *sep = ",";
}

static void
scan_root(strbuf_t *body, const char **sep, const char *drive, const char *root, strbuf_t *seen) {
  DIR *dir = opendir(root);
  struct dirent *e;

  if(!dir) return;
  while((e = readdir(dir))) {
    char path[PATH_MAX];
    char title_id[16];
    char name[NAME_MAX_BYTES];
    struct stat st;

    if(e->d_name[0] == '.') continue;
    snprintf(path, sizeof(path), "%s/%s", root, e->d_name);
    if(lstat(path, &st)) continue;
    if(S_ISDIR(st.st_mode)) {
      char icon[PATH_MAX];
      struct stat ist;

      if(read_param(path, title_id, name)) continue;
      if(snprintf(icon, sizeof(icon), "%s/sce_sys/icon0.png", path) >= (int)sizeof(icon)) continue;
      append_item(body, sep, drive, "folder", name[0] ? name : e->d_name, title_id[0] ? title_id : "",
                  path, !stat(icon, &ist) && S_ISREG(ist.st_mode), NULL, NULL);
      if(title_id[0]) strbuf_appendf(seen, "%s|", title_id);
    } else if(S_ISREG(st.st_mode)) {
      const char *kind = file_kind(e->d_name);
      if(!kind) continue;
      games_title_id(e->d_name, title_id);
      append_item(body, sep, drive, kind, e->d_name, title_id, path, 0, &st, NULL);
      if(title_id[0]) strbuf_appendf(seen, "%s|", title_id);
    }
  }
  closedir(dir);
}

/* Web shortcuts such as Haul's own Media tab tile are installed apps too, but not games. */
static int
is_media_app(const char *param_json) {
  char *json = read_file(param_json, PARAM_MAX);
  const char *p;
  int media = 0;

  if(!json) return 0;
  if((p = strstr(json, "\"applicationCategoryType\""))) {
    p += strlen("\"applicationCategoryType\"");
    while(isspace((unsigned char)*p) || *p == ':') p++;
    media = strtol(p, NULL, 10) == 65536;
  }
  free(json);
  return media;
}

/* The console's metadata for an installed title: <appmeta>/<id>/param.json (PS5) or param.sfo (PS4),
 * from the drive's own appmeta first, then internal storage's. Copies the folder it was found in. */
static int
read_appmeta(const char *const *metas, const char *id, char *title_id, char *name, char *version, char *found) {
  for(int i = 0; i < 2 && metas[i]; i++) {
    char param[PATH_MAX];

    if(snprintf(param, sizeof(param), "%s/%s/param.json", metas[i], id) < (int)sizeof(param) &&
       !read_param_file(param, title_id, name, version) && name[0]) {
      if(is_media_app(param)) return -1;
    } else if(snprintf(param, sizeof(param), "%s/%s/param.sfo", metas[i], id) >= (int)sizeof(param) ||
              read_sfo(param, title_id, name, version) || !name[0]) {
      continue;
    }
    return snprintf(found, PATH_MAX, "%s/%s", metas[i], id) < PATH_MAX ? 0 : -1;
  }
  return -1;
}

/* Games installed through the console (store games and FPKGs) live in <drive>/user/app/<title ID>. They're
 * listed so everything is in one place, but never moved: the console's own database points at them.
 * `seen` holds "|ID|ID|" for every folder and image already listed. */
static void
scan_installed(strbuf_t *body, const char **sep, const drive_t *drive, const char *internal_meta, const strbuf_t *seen) {
  const char *metas[2] = {drive->appmeta, strcmp(drive->appmeta, internal_meta) ? internal_meta : NULL};
  DIR *dir = opendir(drive->apps);
  struct dirent *e;

  if(!dir) return;
  while((e = readdir(dir))) {
    char path[PATH_MAX], meta[PATH_MAX], icon[PATH_MAX];
    char id[16], key[20], title_id[16], name[NAME_MAX_BYTES], version[VERSION_MAX];
    struct stat st;

    games_title_id(e->d_name, id);
    if(strcmp(id, e->d_name)) continue;
    /* A folder or image registered with the console also shows up here. List only the real one. */
    snprintf(key, sizeof(key), "|%s|", id);
    if(seen->data && strstr(seen->data, key)) continue;
    if(snprintf(path, sizeof(path), "%s/%s", drive->apps, e->d_name) >= (int)sizeof(path) ||
       lstat(path, &st) || !S_ISDIR(st.st_mode)) continue;
    meta[0] = 0;
    if(read_appmeta(metas, id, title_id, name, version, meta)) {
      /* Installed PS4 games: the metadata is inside app.pkg. */
      char pkg[PATH_MAX];
      if(snprintf(pkg, sizeof(pkg), "%s/app.pkg", path) >= (int)sizeof(pkg) || read_pkg(pkg, title_id, name, version) ||
         !name[0]) continue;
      if(snprintf(meta, sizeof(meta), "%s/%s", drive->appmeta, id) >= (int)sizeof(meta)) continue;
    }
    append_item(body, sep, drive->id, "installed", name, title_id[0] ? title_id : id, path,
                snprintf(icon, sizeof(icon), "%s/icon0.png", meta) < (int)sizeof(icon) && !stat(icon, &st) && S_ISREG(st.st_mode),
                NULL, version);
  }
  closedir(dir);
}

int
games_title_name(const char *param, char *name) {
  char title_id[16];
  size_t len = strlen(param);
  int err = len > 4 && !strcmp(param + len - 4, ".sfo")   ? read_sfo(param, title_id, name, NULL)
            : len > 4 && !strcmp(param + len - 4, ".pkg") ? read_pkg(param, title_id, name, NULL)
                                                          : read_param_file(param, title_id, name, NULL);
  return err || !name[0] ? -1 : 0;
}

int
games_is_movable(const char *path) {
  char param[PATH_MAX];
  struct stat st;

  if(lstat(path, &st)) return 0;
  if(S_ISREG(st.st_mode)) return file_kind(path) != NULL;
  if(!S_ISDIR(st.st_mode)) return 0;
  if(snprintf(param, sizeof(param), "%s/sce_sys/param.json", path) >= (int)sizeof(param)) return 0;
  if(!stat(param, &st) && S_ISREG(st.st_mode)) return 1;
  if(snprintf(param, sizeof(param), "%s/sce_sys/param.sfo", path) >= (int)sizeof(param)) return 0;
  return !stat(param, &st) && S_ISREG(st.st_mode);
}

enum MHD_Result
api_games(struct MHD_Connection *conn) {
  drive_t *drives = malloc(sizeof(drive_t) * DRIVES_MAX);
  strbuf_t body = {0}, seen = {0};
  const char *sep = "";
  size_t count;

  if(!drives) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  count = drives_mounted(drives);
  strbuf_append(&body, "{\"games\":[");
  strbuf_append(&seen, "|");
  for(size_t i = 0; i < count; i++) {
    for(size_t r = 0; r < DRIVE_ROOTS; r++) scan_root(&body, &sep, drives[i].id, drives[i].roots[r], &seen);
  }
  for(size_t i = 0; i < count; i++) scan_installed(&body, &sep, &drives[i], drives[0].appmeta, &seen);
  strbuf_free(&seen);
  strbuf_append(&body, "]}");
  free(drives);
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

/* Total size of a file or folder tree. Symbolic links are counted, never followed. */
static unsigned long long
tree_size(char *path, size_t len, size_t cap) {
  struct stat st;
  unsigned long long total;
  DIR *dir;
  struct dirent *e;

  if(lstat(path, &st)) return 0;
  total = (unsigned long long)st.st_size;
  if(!S_ISDIR(st.st_mode) || !(dir = opendir(path))) return S_ISDIR(st.st_mode) ? 0 : total;
  total = 0;
  while((e = readdir(dir))) {
    size_t n = strlen(e->d_name);

    if(!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..") || len + 1 + n >= cap) continue;
    path[len] = '/';
    memcpy(path + len + 1, e->d_name, n + 1);
    total += tree_size(path, len + 1 + n, cap);
    path[len] = 0;
  }
  closedir(dir);
  return total;
}

unsigned long long
games_tree_size(const char *path) {
  char buf[PATH_MAX];

  snprintf(buf, sizeof(buf), "%s", path);
  return tree_size(buf, strlen(buf), sizeof(buf));
}

static const char *
item_arg(struct MHD_Connection *conn, enum MHD_Result *error) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");

  if(!path || !path[0]) *error = http_send_error(conn, MHD_HTTP_BAD_REQUEST, "missing path");
  else if(strlen(path) >= PATH_MAX || (drives_locate(path, 1, NULL, 0) && drives_app_item(path, NULL)))
    *error = http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  else return path;
  return NULL;
}

enum MHD_Result
api_size(struct MHD_Connection *conn) {
  enum MHD_Result error;
  const char *arg = item_arg(conn, &error);
  char path[PATH_MAX];
  strbuf_t body = {0};
  struct stat st;

  if(!arg) return error;
  if(lstat(arg, &st)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  snprintf(path, sizeof(path), "%s", arg);
  strbuf_appendf(&body, "{\"size\":%llu}", tree_size(path, strlen(path), sizeof(path)));
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

enum MHD_Result
api_icon(struct MHD_Connection *conn) {
  enum MHD_Result error;
  const char *arg = item_arg(conn, &error);
  char path[PATH_MAX];
  struct MHD_Response *resp;
  struct stat st;
  enum MHD_Result ret;
  size_t len = 0;
  char *data;
  int fd;

  if(!arg) return error;
  if(snprintf(path, sizeof(path), "%s/sce_sys/icon0.png", arg) >= (int)sizeof(path) ||
     (fd = open(path, O_RDONLY)) < 0) {
    /* Installed games keep their icon in the console's appmeta folder instead. */
    char appmeta[PATH_MAX];
    const char *id = strrchr(arg, '/') + 1;

    if(drives_app_item(arg, appmeta)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
    if(snprintf(path, sizeof(path), "%s/%s/icon0.png", appmeta, id) >= (int)sizeof(path) ||
       (fd = open(path, O_RDONLY)) < 0) {
      if(snprintf(path, sizeof(path), "%s/user/appmeta/%s/icon0.png", drives_root_prefix(), id) >= (int)sizeof(path) ||
         (fd = open(path, O_RDONLY)) < 0) {
        return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
      }
    }
  }
  /* Read into memory: sending straight from the file (sendfile) cut icons short on the console. */
  if(fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_size > ICON_MAX || !(data = malloc(st.st_size + 1))) {
    close(fd);
    return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  }
  while(len < (size_t)st.st_size) {
    ssize_t n = read(fd, data + len, (size_t)st.st_size - len);
    if(n <= 0) break;
    len += (size_t)n;
  }
  close(fd);
  if(!(resp = MHD_create_response_from_buffer(len, data, MHD_RESPMEM_MUST_FREE))) {
    free(data);
    return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  }
  MHD_add_response_header(resp, MHD_HTTP_HEADER_CONTENT_TYPE, "image/png");
  MHD_add_response_header(resp, MHD_HTTP_HEADER_CACHE_CONTROL, "max-age=3600");
  ret = MHD_queue_response(conn, MHD_HTTP_OK, resp);
  MHD_destroy_response(resp);
  return ret;
}
