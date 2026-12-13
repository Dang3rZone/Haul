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
#include "loader.h"
#include "meta.h"
#include "played.h"
#include "tree.h"

static const char *image_exts[] = {".exfat", ".ffpkg", ".ffpfs", ".ffpfsc"};

static int
has_ext(const char *name, const char *ext) {
  size_t n = strlen(name);
  size_t e = strlen(ext);

  return n > e && !strcasecmp(name + n - e, ext);
}

/* "payload", "package" or "image" for a file Haul lists, else NULL. */
const char *
games_file_kind(const char *name) {
  if(has_ext(name, ".elf")) return "payload";
  if(has_ext(name, ".pkg")) return "package";
  for(size_t i = 0; i < sizeof(image_exts) / sizeof(image_exts[0]); i++) {
    if(has_ext(name, image_exts[i])) return "image";
  }
  return NULL;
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

/* True when `s` is a title ID and nothing else, so it can name a folder. */
static int
is_title_id(const char *s) {
  char id[16];

  games_title_id(s, id);
  return id[0] && !strcmp(id, s);
}

/* A packed game folder has an index at its top: ampr_zstd.index for zstd, else ampr_assets.index for LZ4. */
const char *
games_folder_packing(const char *dir) {
  static const char *const index[][2] = {{"ampr_zstd.index", "zstd"}, {"ampr_assets.index", "lz4"}};
  char path[PATH_MAX];
  struct stat st;

  for(size_t i = 0; i < sizeof(index) / sizeof(index[0]); i++) {
    if(snprintf(path, sizeof(path), "%s/%s", dir, index[i][0]) < (int)sizeof(path) && !lstat(path, &st) && S_ISREG(st.st_mode)) {
      return index[i][1];
    }
  }
  return "plain";
}

static void
append_item(strbuf_t *body, const char **sep, const char *drive, const char *kind, const char *name,
            const char *title_id, const char *path, int icon, const struct stat *st, const char *version, int dlc, int update, const char *packing,
            int mounted, const played_t *played) {
  const played_entry_t *p = title_id[0] ? played_find(played, title_id) : NULL;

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
  if(dlc) strbuf_append(body, ",\"dlc\":true");
  if(update) strbuf_append(body, ",\"update\":true");
  if(packing) strbuf_appendf(body, ",\"packing\":\"%s\"", packing);
  if(mounted) strbuf_append(body, ",\"mounted\":true");
  if(p && p->when[0]) {
    strbuf_append(body, ",\"lastPlayed\":");
    strbuf_append_json_string(body, p->when);
  }
  if(p && p->seconds) strbuf_appendf(body, ",\"playTime\":%llu", p->seconds);
  strbuf_append(body, "}");
  *sep = ",";
}

/* The console's metadata for a title: <appmeta>/<id>/param.json (PS5) or param.sfo (PS4), from the first
 * folder in `metas` that has it. Copies the folder it was found in. */
static int
read_appmeta(const char *const *metas, const char *id, char *title_id, char *name, char *version, char *found) {
  for(int i = 0; i < 2 && metas[i]; i++) {
    char param[PATH_MAX];

    if(snprintf(param, sizeof(param), "%s/%s/param.json", metas[i], id) < (int)sizeof(param) &&
       !meta_param_json(param, title_id, name, version) && name[0]) {
      if(meta_category(param) == 65536) return -1;
    } else if(snprintf(param, sizeof(param), "%s/%s/param.sfo", metas[i], id) >= (int)sizeof(param) ||
              meta_param_sfo(param, title_id, name, version) || !name[0]) {
      continue;
    }
    return snprintf(found, PATH_MAX, "%s/%s", metas[i], id) < PATH_MAX ? 0 : -1;
  }
  return -1;
}

/* True when the appmeta folder `meta` holds an icon0.png. */
static int
appmeta_icon(const char *meta) {
  char icon[PATH_MAX];
  struct stat st;

  return snprintf(icon, sizeof(icon), "%s/icon0.png", meta) < (int)sizeof(icon) && !stat(icon, &st) && S_ISREG(st.st_mode);
}

/* An image a loader registered takes its title ID from the loader's list, and its name, version and icon from
 * internal storage's appmeta. Returns whether it has an icon. */
static int
image_meta(const char *loader, const char *appmeta, const char *path, char *title_id, char *name, char *version) {
  const char *metas[2] = {appmeta, NULL};
  char id[16], meta[PATH_MAX];

  /* The title ID names a folder, so only a real one counts. */
  if(loader_title_id(loader, path, id) || !is_title_id(id)) return 0;
  /* PS4 titles have no param.sfo in appmeta, so they keep the file name. read_appmeta may fill these and still fail. */
  if(read_appmeta(metas, id, title_id, name, version, meta)) name[0] = version[0] = 0;
  strcpy(title_id, id);
  return snprintf(meta, sizeof(meta), "%s/%s", appmeta, id) < (int)sizeof(meta) && appmeta_icon(meta);
}

static void
scan_root(strbuf_t *body, const char **sep, const char *drive, const char *root, const char *loader, const char *appmeta,
          const played_t *played) {
  DIR *dir = opendir(root);
  struct dirent *e;

  if(!dir) return;
  while((e = readdir(dir))) {
    char path[PATH_MAX];
    char title_id[16];
    char name[META_NAME_MAX];
    char version[META_VERSION_MAX];
    struct stat st;

    if(e->d_name[0] == '.') continue;
    snprintf(path, sizeof(path), "%s/%s", root, e->d_name);
    if(lstat(path, &st)) continue;
    if(S_ISDIR(st.st_mode)) {
      char icon[PATH_MAX];
      struct stat ist;

      if(meta_folder(path, title_id, name, version)) continue;
      if(snprintf(icon, sizeof(icon), "%s/sce_sys/icon0.png", path) >= (int)sizeof(icon)) continue;
      append_item(body, sep, drive, "folder", name[0] ? name : e->d_name, title_id[0] ? title_id : "",
                  path, !stat(icon, &ist) && S_ISREG(ist.st_mode), NULL, version, 0, 0, games_folder_packing(path),
                  loader_mounted_at(loader, path), played);
    } else if(S_ISREG(st.st_mode)) {
      const char *kind = games_file_kind(e->d_name);
      int package = kind && !strcmp(kind, "package"), dlc = 0, update = 0, icon = 0;
      char content_id[META_CONTENT_ID_MAX];

      if(!kind) continue;
      title_id[0] = name[0] = version[0] = 0;
      if(package && !meta_package(path, content_id, &dlc, &update, name, version, &icon)) games_title_id(content_id, title_id);
      else if(!strcmp(kind, "image")) icon = image_meta(loader, appmeta, path, title_id, name, version);
      if(!title_id[0]) games_title_id(e->d_name, title_id);
      append_item(body, sep, drive, kind, name[0] ? name : e->d_name, title_id, path, icon, &st, version, dlc, update, NULL,
                  loader_mounted_at(loader, path), played);
    }
  }
  closedir(dir);
}

/* Games installed through the console (store games and FPKGs) live in <drive>/user/app/<title ID>. They're
 * listed so everything is in one place, but never moved: the console's own database points at them. */
static void
scan_installed(strbuf_t *body, const char **sep, const drive_t *drive, const char *internal_meta, const played_t *played) {
  const char *metas[2] = {drive->appmeta, strcmp(drive->appmeta, internal_meta) ? internal_meta : NULL};
  DIR *dir = opendir(drive->apps);
  struct dirent *e;

  if(!dir) return;
  while((e = readdir(dir))) {
    char path[PATH_MAX], meta[PATH_MAX], pkg[PATH_MAX];
    char id[16], title_id[16], name[META_NAME_MAX], version[META_VERSION_MAX];
    struct stat st;
    int pkg_icon = 0;

    games_title_id(e->d_name, id);
    if(strcmp(id, e->d_name)) continue;
    if(snprintf(path, sizeof(path), "%s/%s", drive->apps, e->d_name) >= (int)sizeof(path) ||
       lstat(path, &st) || !S_ISDIR(st.st_mode)) continue;
    /* Every real install has app.pkg. Without one it's a mounted game's stub, an empty folder the console left
     * on another drive (seen on the M.2), or what's left of a game deleted by hand. None of them holds a game. */
    if(snprintf(pkg, sizeof(pkg), "%s/app.pkg", path) >= (int)sizeof(pkg) || lstat(pkg, &st) || !S_ISREG(st.st_mode)) continue;
    meta[0] = 0;
    if(read_appmeta(metas, id, title_id, name, version, meta)) {
      /* Installed PS4 games: the metadata and icon are inside app.pkg. */
      char content_id[META_CONTENT_ID_MAX];
      int dlc, update;
      if(meta_pkg(pkg, title_id, name, version) || !name[0]) continue;
      meta_package(pkg, content_id, &dlc, &update, name, version, &pkg_icon);
      if(snprintf(meta, sizeof(meta), "%s/%s", drive->appmeta, id) >= (int)sizeof(meta)) continue;
    }
    append_item(body, sep, drive->id, "installed", name, title_id[0] ? title_id : id, path, pkg_icon || appmeta_icon(meta),
                NULL, version, 0, 0, NULL, 0, played);
  }
  closedir(dir);
}

int
games_is_movable(const char *path) {
  char param[PATH_MAX];
  struct stat st;

  if(lstat(path, &st)) return 0;
  if(S_ISREG(st.st_mode)) return games_file_kind(path) != NULL;
  if(!S_ISDIR(st.st_mode)) return 0;
  if(snprintf(param, sizeof(param), "%s/sce_sys/param.json", path) >= (int)sizeof(param)) return 0;
  if(!stat(param, &st) && S_ISREG(st.st_mode)) return 1;
  if(snprintf(param, sizeof(param), "%s/sce_sys/param.sfo", path) >= (int)sizeof(param)) return 0;
  return !stat(param, &st) && S_ISREG(st.st_mode);
}

void
games_list(const drives_t *drives, strbuf_t *body) {
  const drive_t *d = drives->drive;
  strbuf_t reply = {0};
  /* One call to the loader for the whole list, whatever the number of images. */
  const char *loader = loader_games(&reply);
  const char *sep = "";
  played_t played;

  played_read(&played);
  strbuf_append(body, "{\"games\":[");
  for(size_t i = 0; i < drives->count; i++) {
    for(size_t r = 0; r < DRIVE_ROOTS; r++) scan_root(body, &sep, d[i].id, d[i].roots[r], loader, d[0].appmeta, &played);
  }
  for(size_t i = 0; i < drives->count; i++) scan_installed(body, &sep, &d[i], d[0].appmeta, &played);
  played_free(&played);
  strbuf_free(&reply);
  strbuf_appendf(body, "],\"loader\":%s}", loader ? "true" : "false");
}

enum MHD_Result
api_games(struct MHD_Connection *conn, const drives_t *drives) {
  strbuf_t body = {0};

  games_list(drives, &body);
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

static const char *
item_arg(struct MHD_Connection *conn, const drives_t *drives, enum MHD_Result *error) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");

  if(!path || !path[0]) *error = http_send_error(conn, MHD_HTTP_BAD_REQUEST, "missing path");
  else if(strlen(path) >= PATH_MAX || (drives_locate(drives, path, 1, NULL, 0) && drives_app_item(drives, path, NULL)))
    *error = http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  else return path;
  return NULL;
}

enum MHD_Result
api_size(struct MHD_Connection *conn, const drives_t *drives) {
  enum MHD_Result error;
  const char *arg = item_arg(conn, drives, &error);
  tree_size_t size;
  strbuf_t body = {0};
  struct stat st;

  if(!arg) return error;
  if(lstat(arg, &st)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  /* A tree that couldn't be fully read has no known size, rather than a partial one. */
  if(tree_measure(arg, 1, &size)) strbuf_append(&body, "{\"size\":null}");
  else strbuf_appendf(&body, "{\"size\":%llu}", size.bytes);
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

enum MHD_Result
api_icon(struct MHD_Connection *conn, const drives_t *drives) {
  enum MHD_Result error;
  const char *arg = item_arg(conn, drives, &error);
  const char *kind;
  char path[PATH_MAX];
  struct MHD_Response *resp;
  struct stat st;
  enum MHD_Result ret;
  size_t len = 0;
  char *data;
  int fd;

  if(!arg) return error;
  kind = games_file_kind(arg);
  if(kind && !strcmp(kind, "package")) {
    if(!(data = (char *)meta_package_icon(arg, &len))) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
    goto send;
  }
  if(kind && !strcmp(kind, "image")) {
    /* A registered image's icon is in appmeta, under the title ID its listing gave, so it costs no loader call. */
    const char *id = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "id");

    if(!id || !is_title_id(id) ||
       snprintf(path, sizeof(path), "%s/%s/icon0.png", drives->drive[0].appmeta, id) >= (int)sizeof(path) ||
       (fd = open(path, O_RDONLY)) < 0) {
      return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
    }
  } else if(snprintf(path, sizeof(path), "%s/sce_sys/icon0.png", arg) >= (int)sizeof(path) ||
            (fd = open(path, O_RDONLY)) < 0) {
    /* Installed games keep their icon in the console's appmeta folder instead. */
    char appmeta[PATH_MAX];
    const char *id = strrchr(arg, '/') + 1;

    if(drives_app_item(drives, arg, appmeta)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
    if(snprintf(path, sizeof(path), "%s/%s/icon0.png", appmeta, id) >= (int)sizeof(path) ||
       (fd = open(path, O_RDONLY)) < 0) {
      if(snprintf(path, sizeof(path), "%s/user/appmeta/%s/icon0.png", drives_root_prefix(), id) >= (int)sizeof(path) ||
         (fd = open(path, O_RDONLY)) < 0) {
        /* Installed PS4 games keep theirs inside app.pkg. */
        if(snprintf(path, sizeof(path), "%s/app.pkg", arg) >= (int)sizeof(path) || !(data = (char *)meta_package_icon(path, &len))) {
          return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
        }
        goto send;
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
send:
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
