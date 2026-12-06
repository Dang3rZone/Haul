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
#include "meta.h"
#include "tree.h"

static const char *image_exts[] = {".exfat", ".ffpkg", ".ffpfs", ".ffpfsc"};

static int
has_ext(const char *name, const char *ext) {
  size_t n = strlen(name);
  size_t e = strlen(ext);

  return n > e && !strcasecmp(name + n - e, ext);
}

/* "payload", "package" or "image" for a file Haul lists, else NULL. */
static const char *
file_kind(const char *name) {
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

/* A packed game folder has an index at its top: ampr_zstd.index for zstd, else ampr_assets.index for LZ4. */
static const char *
folder_packing(const char *dir) {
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
append_item(strbuf_t *body, const char **sep, const running_t *running, const char *drive, const char *kind, const char *name,
            const char *title_id, const char *path, int icon, const struct stat *st, const char *version, int dlc, int update, const char *packing) {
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
  if(running && running_is(running, path, title_id, !strcmp(kind, "installed"))) strbuf_append(body, ",\"running\":true");
  strbuf_append(body, "}");
  *sep = ",";
}

static void
scan_root(strbuf_t *body, const char **sep, const running_t *running, const char *drive, const char *root, strbuf_t *seen) {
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
      append_item(body, sep, running, drive, "folder", name[0] ? name : e->d_name, title_id[0] ? title_id : "",
                  path, !stat(icon, &ist) && S_ISREG(ist.st_mode), NULL, version, 0, 0, folder_packing(path));
      if(title_id[0]) strbuf_appendf(seen, "%s|", title_id);
    } else if(S_ISREG(st.st_mode)) {
      const char *kind = file_kind(e->d_name);
      int package = kind && !strcmp(kind, "package"), dlc = 0, update = 0, icon = 0;
      char content_id[META_CONTENT_ID_MAX];

      if(!kind) continue;
      title_id[0] = name[0] = version[0] = 0;
      if(package && !meta_package(path, content_id, &dlc, &update, name, version, &icon)) games_title_id(content_id, title_id);
      if(!title_id[0]) games_title_id(e->d_name, title_id);
      append_item(body, sep, running, drive, kind, name[0] ? name : e->d_name, title_id, path, icon, &st, version, dlc, update, NULL);
      /* A package's installed copy is its own install, so it stays listed. */
      if(title_id[0] && !package) strbuf_appendf(seen, "%s|", title_id);
    }
  }
  closedir(dir);
}

/* The console's metadata for an installed title: <appmeta>/<id>/param.json (PS5) or param.sfo (PS4),
 * from the drive's own appmeta first, then internal storage's. Copies the folder it was found in. */
static int
read_appmeta(const char *const *metas, const char *id, char *title_id, char *name, char *version, char *found) {
  for(int i = 0; i < 2 && metas[i]; i++) {
    char param[PATH_MAX];

    if(snprintf(param, sizeof(param), "%s/%s/param.json", metas[i], id) < (int)sizeof(param) &&
       !meta_param_json(param, title_id, name, version) && name[0]) {
      if(meta_is_media_app(param)) return -1;
    } else if(snprintf(param, sizeof(param), "%s/%s/param.sfo", metas[i], id) >= (int)sizeof(param) ||
              meta_param_sfo(param, title_id, name, version) || !name[0]) {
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
scan_installed(strbuf_t *body, const char **sep, const running_t *running, const drive_t *drive, const char *internal_meta, const strbuf_t *seen) {
  const char *metas[2] = {drive->appmeta, strcmp(drive->appmeta, internal_meta) ? internal_meta : NULL};
  DIR *dir = opendir(drive->apps);
  struct dirent *e;

  if(!dir) return;
  while((e = readdir(dir))) {
    char path[PATH_MAX], meta[PATH_MAX], icon[PATH_MAX], pkg[PATH_MAX];
    char id[16], key[20], title_id[16], name[META_NAME_MAX], version[META_VERSION_MAX];
    struct stat st;
    int pkg_icon = 0;

    games_title_id(e->d_name, id);
    if(strcmp(id, e->d_name)) continue;
    /* A folder or image registered with the console also shows up here. List only the real one. */
    snprintf(key, sizeof(key), "|%s|", id);
    if(seen->data && strstr(seen->data, key)) continue;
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
    append_item(body, sep, running, drive->id, "installed", name, title_id[0] ? title_id : id, path,
                pkg_icon || (snprintf(icon, sizeof(icon), "%s/icon0.png", meta) < (int)sizeof(icon) && !stat(icon, &st) && S_ISREG(st.st_mode)),
                NULL, version, 0, 0, NULL);
  }
  closedir(dir);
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

void
games_list(const drives_t *drives, const running_t *running, strbuf_t *body) {
  const drive_t *d = drives->drive;
  strbuf_t seen = {0};
  const char *sep = "";

  strbuf_append(body, "{\"games\":[");
  strbuf_append(&seen, "|");
  for(size_t i = 0; i < drives->count; i++) {
    for(size_t r = 0; r < DRIVE_ROOTS; r++) scan_root(body, &sep, running, d[i].id, d[i].roots[r], &seen);
  }
  for(size_t i = 0; i < drives->count; i++) scan_installed(body, &sep, running, &d[i], d[0].appmeta, &seen);
  strbuf_free(&seen);
  strbuf_append(body, "]}");
}

enum MHD_Result
api_games(struct MHD_Connection *conn, const drives_t *drives) {
  strbuf_t body = {0};
  running_t running;

  running_read(&running);
  games_list(drives, &running, &body);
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
  char path[PATH_MAX];
  struct MHD_Response *resp;
  struct stat st;
  enum MHD_Result ret;
  size_t len = 0;
  char *data;
  int fd;

  if(!arg) return error;
  if(file_kind(arg) && !strcmp(file_kind(arg), "package")) {
    if(!(data = (char *)meta_package_icon(arg, &len))) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
    goto send;
  }
  if(snprintf(path, sizeof(path), "%s/sce_sys/icon0.png", arg) >= (int)sizeof(path) ||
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
