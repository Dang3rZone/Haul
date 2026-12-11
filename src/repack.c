/* Removing languages from a game folder: a zstd game's packs written again without the languages' files and a
 * fresh ampr_emu.index (#172), a plain folder's files only moved (#164), and the shelf that keeps the old files
 * until Confirm or Put back. */
#include "repack.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>
#include <unistd.h>

#include "files.h"
#include "games.h"
#include "http.h"
#include "lang.h"
#include "running.h"
#include "tasks.h"
#include "tree.h"
#include "zpak.h"

#define ARG(name) MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, name)
/* Forge's volume size, so the offsets fit in 32 bits and a FAT32 drive holds each volume. */
#define VOLUME_MAX 4294901760ull
#define STATE "/data/haul/languages"
#define MANIFEST ".haul-languages"
#define EMU_MAX (256 * 1024 * 1024)

/* `dir`/`name` into `out` (PATH_MAX bytes). Returns -1 when it doesn't fit. */
static int
join(char *out, const char *dir, const char *name) {
  return snprintf(out, PATH_MAX, "%s/%s", dir, name) >= PATH_MAX ? -1 : 0;
}

/* The shelf beside the game folder: .<name>.languages. Returns -1 when the path doesn't fit. */
static int
shelf_path(const char *game, char *out) {
  const char *name = strrchr(game, '/') + 1;

  return snprintf(out, PATH_MAX, "%.*s.%s.languages", (int)(name - game), game, name) >= PATH_MAX ? -1 : 0;
}

int
repack_shelved(const char *game) {
  char shelf[PATH_MAX];

  return !shelf_path(game, shelf) && tree_exists(shelf);
}

int
repack_shelf(const char *game, char *tags, size_t size, unsigned long long *bytes) {
  char shelf[PATH_MAX], manifest[PATH_MAX];
  tree_size_t measured;
  ssize_t n = -1;
  int fd;

  if(shelf_path(game, shelf) || !tree_exists(shelf)) return -1;
  if(!join(manifest, shelf, MANIFEST) && (fd = open(manifest, O_RDONLY)) >= 0) {
    n = read(fd, tags, size - 1);
    close(fd);
  }
  tags[n > 0 ? n : 0] = 0;
  tree_measure(shelf, 4096, &measured);
  *bytes = measured.bytes;
  return 0;
}

/* Writes `n` bytes to a new file and flushes it. */
static int
write_file(const char *path, const void *data, size_t n) {
  int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0666), ret = -1;

  if(fd < 0) return -1;
  if(write(fd, data, n) == (ssize_t)n && !fsync(fd)) ret = 0;
  return close(fd) || ret ? -1 : 0;
}

/* The state file names the game while its files are being swapped, so a start after a crash puts it back. */
static int
note_state(const char *game) {
  char path[PATH_MAX];

  snprintf(path, sizeof(path), "%s/data/haul", drives_root_prefix());
  mkdir(path, 0777);
  snprintf(path, sizeof(path), "%s" STATE, drives_root_prefix());
  return write_file(path, game, strlen(game));
}

static void
clear_state(void) {
  char path[PATH_MAX];

  snprintf(path, sizeof(path), "%s" STATE, drives_root_prefix());
  unlink(path);
}

/* Volume `id`'s file in `dir`. */
static int
volume_name(char *out, const char *dir, uint32_t id) {
  char name[32];

  snprintf(name, sizeof(name), "ampr_zstd-%03u.pak", id);
  return join(out, dir, name);
}

typedef struct {
  const char *temp;
  int fd;              /* the volume being written */
  uint32_t count, max; /* volumes written, and the old count it must stay within */
  uint64_t pos;        /* where the next chunk goes in it */
  uint64_t *sizes;     /* each volume's size */
} out_t;

/* Ends the volume being written and starts the next. Returns -1 when it can't, or there would be more volumes
 * than before (put back writes the old ones over the new ones by name). */
static int
next_volume(out_t *o) {
  static const unsigned char zero[ZPAK_VOLUME_HEADER];
  char path[PATH_MAX];

  if(o->fd >= 0) {
    o->sizes[o->count - 1] = o->pos;
    if(fsync(o->fd) | close(o->fd)) return -1;
    o->fd = -1;
  }
  if(o->count == o->max || volume_name(path, o->temp, o->count)) return -1;
  if((o->fd = open(path, O_WRONLY | O_CREAT | O_EXCL, 0666)) < 0) return -1;
  o->count++;
  o->pos = ZPAK_VOLUME_HEADER;
  return write(o->fd, zero, sizeof(zero)) == (ssize_t)sizeof(zero) ? 0 : -1;
}

/* Writes each volume's header once the count is known. */
static int
volume_headers(const out_t *o, const unsigned char *archive_id) {
  for(uint32_t v = 0; v < o->count; v++) {
    unsigned char h[ZPAK_VOLUME_HEADER] = "AMPRZDT1";
    char path[PATH_MAX];
    int fd, bad;

    zpak_put(h + 8, 1, 4);
    zpak_put(h + 12, ZPAK_VOLUME_HEADER, 4);
    zpak_put(h + 16, v, 4);
    zpak_put(h + 20, o->count, 4);
    memcpy(h + 24, archive_id, 16);
    zpak_put(h + 40, o->sizes[v] - ZPAK_VOLUME_HEADER, 8);
    zpak_put(h + 60, zpak_crc32(0, h, sizeof(h)), 4);
    if(volume_name(path, o->temp, v) || (fd = open(path, O_WRONLY)) < 0) return -1;
    bad = pwrite(fd, h, sizeof(h), 0) != (ssize_t)sizeof(h) || fsync(fd);
    if(close(fd) || bad) return -1;
  }
  return 0;
}

/* Copies the kept files' chunks as they are stored into new volumes in `temp`, and writes their index there. */
static const char *
write_packs(const char *game, const zpak_t *z, const lang_drop_t *d, const char *temp, int (*step)(void *, unsigned long long),
            void *ctx) {
  unsigned char archive_id[16], *keep = calloc(z->files ? z->files : 1, 1), *buf = malloc(ZPAK_CHUNK), *idx = NULL;
  uint64_t files = 0, chunks = 0, strings = 0, logical = 0, *table = NULL;
  out_t o = {temp, -1, 0, (uint32_t)z->volumes, 0, calloc(z->volumes ? z->volumes : 1, sizeof(uint64_t))};
  const char *err = "out of memory";
  uint32_t in_vol = UINT32_MAX;
  int in = -1;

  if(!keep || !buf || !o.sizes) goto done;
  err = "the pack index failed its checks";
  for(uint64_t i = 0; i < z->files; i++) {
    uint64_t size, first, n;
    const char *path;
    size_t len;

    if(zpak_file(z, i, &path, &len, &size, &first, &n)) goto done;
    if(lang_dropped(d, path, len)) continue;
    keep[i] = 1;
    files++;
    chunks += n;
    strings += len;
    logical += size;
  }
  err = "out of memory";
  if(!(table = malloc((chunks ? chunks : 1) * 8))) goto done;
  arc4random_buf(archive_id, sizeof(archive_id));
  chunks = 0;
  for(uint64_t i = 0; i < z->files; i++) {
    uint64_t size, first, n;
    const char *path;
    size_t len;

    if(!keep[i]) continue;
    zpak_file(z, i, &path, &len, &size, &first, &n);
    for(uint64_t c = first; c < first + n; c++) {
      uint64_t e = zpak_le(z->b + z->chunks_off + c * 8, 8), off = e & 0xffffffffu, stored = (e >> 44 & 0x3ffff) + 1;
      uint32_t vol = (uint32_t)(e >> 32 & 0xfff);

      err = "the pack index failed its checks";
      if(vol >= z->volumes || off < ZPAK_VOLUME_HEADER) goto done;
      if(vol != in_vol) {
        char name[PATH_MAX];

        if(in >= 0) close(in);
        in_vol = vol;
        err = "a pack volume could not be read";
        if(volume_name(name, game, vol) || (in = open(name, O_RDONLY)) < 0) goto done;
      }
      err = "a pack volume could not be read";
      if(pread(in, buf, stored, (off_t)off) != (ssize_t)stored) goto done;
      err = "the new packs could not be written";
      if((o.fd < 0 || o.pos + stored > VOLUME_MAX) && next_volume(&o)) goto done;
      if(write(o.fd, buf, stored) != (ssize_t)stored) goto done;
      table[chunks++] = o.pos | (uint64_t)(o.count - 1) << 32 | (e & ~0xfffffffffffull);
      o.pos += stored;
      err = "canceled";
      if(step(ctx, stored)) goto done;
    }
  }
  err = "nothing would be left in the packs";
  if(!o.count) goto done;
  err = "the new packs could not be written";
  o.sizes[o.count - 1] = o.pos;
  if(fsync(o.fd) | close(o.fd)) {
    o.fd = -1;
    goto done;
  }
  o.fd = -1;
  if(volume_headers(&o, archive_id)) goto done;
  {
    /* Header, file records, chunk records, volume records, then the paths in file record order. */
    uint64_t chunks_off = ZPAK_HEADER + files * ZPAK_RECORD, volumes_off = chunks_off + chunks * 8;
    uint64_t strings_off = volumes_off + o.count * 8, size = strings_off + strings, at = 0, r = 0;
    char path[PATH_MAX];

    err = "out of memory";
    if(!(idx = malloc(size))) goto done;
    memcpy(idx, z->b, ZPAK_HEADER);
    memset(idx + 104, 0, ZPAK_HEADER - 104);
    zpak_put(idx + 20, o.count, 4);
    memcpy(idx + 24, archive_id, 16);
    zpak_put(idx + 40, files, 8);
    zpak_put(idx + 48, chunks, 8);
    zpak_put(idx + 56, ZPAK_HEADER, 8);
    zpak_put(idx + 64, chunks_off, 8);
    zpak_put(idx + 72, volumes_off, 8);
    zpak_put(idx + 80, strings_off, 8);
    zpak_put(idx + 88, strings, 8);
    zpak_put(idx + 96, logical, 8);
    for(uint64_t i = 0, c = 0; i < z->files; i++) {
      uint64_t fsize, first, n;
      const char *p;
      size_t len;

      if(!keep[i]) continue;
      zpak_file(z, i, &p, &len, &fsize, &first, &n);
      memcpy(idx + ZPAK_HEADER + r * ZPAK_RECORD, z->b + z->files_off + i * ZPAK_RECORD, ZPAK_RECORD);
      zpak_put(idx + ZPAK_HEADER + r * ZPAK_RECORD + 16, c, 4);
      zpak_put(idx + ZPAK_HEADER + r * ZPAK_RECORD + 20, at, 4);
      memcpy(idx + strings_off + at, p, len);
      at += len;
      c += n;
      r++;
    }
    for(uint64_t c = 0; c < chunks; c++) zpak_put(idx + chunks_off + c * 8, table[c], 8);
    for(uint32_t v = 0; v < o.count; v++) zpak_put(idx + volumes_off + v * 8, o.sizes[v], 8);
    /* The header's CRC first, while bytes 112 to 120 are still zero. */
    zpak_put(idx + 116, zpak_crc32(0, idx, ZPAK_HEADER), 4);
    zpak_put(idx + 112, zpak_crc32(0, idx + ZPAK_HEADER, size - ZPAK_HEADER), 4);
    err = "the new pack index could not be written";
    if(join(path, temp, "ampr_zstd.index") || write_file(path, idx, size)) goto done;
  }
  err = NULL;
done:
  if(o.fd >= 0) close(o.fd);
  if(in >= 0) close(in);
  free(o.sizes);
  free(table);
  free(keep);
  free(buf);
  free(idx);
  return err;
}

/* ampr_emu.index (AMPRIDX3) without the dropped files' records: their slots rebuilt, the path bytes kept as they
 * are (unused ones are allowed). The game's loader answers "no such file" for a path it doesn't list. A game
 * without one gets none. */
static const char *
write_emu(const char *game, const lang_drop_t *d, const char *temp, int *had) {
  char path[PATH_MAX];
  unsigned char *b = NULL, *out = NULL;
  const char *err = "ampr_emu.index could not be read";
  uint64_t count, path_bytes, paths_at, slots_at, slot_count, kept = 0, mask, most;
  struct stat st;
  FILE *f;

  if(join(path, game, "ampr_emu.index")) return err;
  if(!(f = fopen(path, "rb"))) return (*had = errno != ENOENT) ? err : NULL;
  *had = 1;
  if(fstat(fileno(f), &st) || st.st_size < 48 || st.st_size > EMU_MAX || !(b = malloc((size_t)st.st_size)) ||
     fread(b, 1, (size_t)st.st_size, f) != (size_t)st.st_size) goto done;
  count = zpak_le(b + 16, 8);
  path_bytes = zpak_le(b + 24, 8);
  slots_at = zpak_le(b + 32, 8);
  slot_count = zpak_le(b + 44, 4);
  paths_at = 48 + count * 24;
  if(memcmp(b, "AMPRIDX3", 8) || zpak_le(b + 8, 4) != 3 || zpak_le(b + 12, 4) != 24 || zpak_le(b + 40, 4) != 16 ||
     count > (uint64_t)st.st_size / 24 || path_bytes > (uint64_t)st.st_size || paths_at + path_bytes > slots_at ||
     slots_at > (uint64_t)st.st_size || slot_count > ((uint64_t)st.st_size - slots_at) / 16) goto done;
  err = "out of memory";
  /* At most every record kept, the same paths, slots for twice the records. */
  for(most = 2; most < count * 2; most *= 2) {}
  if(!(out = calloc(1, paths_at + path_bytes + 8 + most * 16))) goto done;
  for(uint64_t i = 0; i < count; i++) {
    const unsigned char *r = b + 48 + i * 24;
    uint64_t off = zpak_le(r, 4), len = zpak_le(r + 4, 4);
    const char *p = (const char *)b + paths_at + off;

    err = "ampr_emu.index could not be read";
    if(off >= path_bytes || len >= path_bytes - off) goto done;
    if(len > 6 && !strncasecmp(p, "/app0/", 6) && lang_dropped(d, p + 6, len - 6)) continue;
    memcpy(out + 48 + kept++ * 24, r, 24);
  }
  err = "ampr_emu.index could not be read";
  if(!kept) goto done;
  memmove(out + 48 + kept * 24, b + paths_at, path_bytes);
  paths_at = 48 + kept * 24;
  slots_at = (paths_at + path_bytes + 7) & ~7ull;
  for(slot_count = 2; slot_count < kept * 2; slot_count *= 2) {}
  mask = slot_count - 1;
  /* FNV-1a of the folded path, the loader's own lookup: linear probing, a shared hash flagged. */
  for(uint64_t i = 0; i < kept; i++) {
    const unsigned char *r = out + 48 + i * 24, *p = out + paths_at + zpak_le(r, 4);
    uint64_t h = 1469598103934665603ull, pos;
    int dup = 0;

    for(uint64_t k = 0, len = zpak_le(r + 4, 4); k < len; k++) {
      unsigned char c = p[k] == '\\' ? '/' : p[k] >= 'A' && p[k] <= 'Z' ? p[k] + 32 : p[k];
      h = (h ^ c) * 1099511628211ull;
    }
    if(!h) h = 1;
    for(pos = h & mask; zpak_le(out + slots_at + pos * 16 + 8, 4); pos = (pos + 1) & mask) {
      if(zpak_le(out + slots_at + pos * 16, 8) == h) {
        out[slots_at + pos * 16 + 12] |= 1;
        dup = 1;
      }
    }
    zpak_put(out + slots_at + pos * 16, h, 8);
    zpak_put(out + slots_at + pos * 16 + 8, i + 1, 4);
    zpak_put(out + slots_at + pos * 16 + 12, (uint64_t)dup, 4);
  }
  memcpy(out, b, 48);
  zpak_put(out + 16, kept, 8);
  zpak_put(out + 32, slots_at, 8);
  zpak_put(out + 44, slot_count, 4);
  err = "the new ampr_emu.index could not be written";
  if(join(path, temp, "ampr_emu.index") || write_file(path, out, slots_at + slot_count * 16)) goto done;
  err = NULL;
done:
  fclose(f);
  free(b);
  free(out);
  return err;
}

void
repack_orphans(const drives_t *drives, strbuf_t *body, const char **sep) {
  for(size_t i = 0; i < drives->count; i++) {
    for(int r = 0; r < DRIVE_ROOTS; r++) {
      const char *root = drives->drive[i].roots[r];
      DIR *dir = opendir(root);
      struct dirent *e;

      while(dir && (e = readdir(dir))) {
        size_t n = strlen(e->d_name);
        char game[PATH_MAX], tags[512];
        unsigned long long bytes;

        if(e->d_name[0] != '.' || n < 12 || strcmp(e->d_name + n - 10, ".languages")) continue;
        if(snprintf(game, sizeof(game), "%s/%.*s", root, (int)(n - 11), e->d_name + 1) >= (int)sizeof(game) || tree_exists(game)) continue;
        /* Only Haul's own: the manifest is written once the files are swapped. */
        if(repack_shelf(game, tags, sizeof(tags), &bytes) || !tags[0]) continue;
        strbuf_appendf(body, "%s{\"titleId\":\"\",\"name\":", *sep);
        strbuf_append_json_string(body, strrchr(game, '/') + 1);
        strbuf_appendf(body, ",\"drive\":\"%s\",\"kind\":\"languages\",\"size\":%llu,\"path\":", drives->drive[i].id, bytes);
        strbuf_append_json_string(body, game);
        strbuf_append(body, "}");
        *sep = ",";
      }
      if(dir) closedir(dir);
    }
  }
}

/* Moves `from` to `to`, creating the folders above `to`. */
static int
move_file(const char *from, const char *to) {
  char dir[PATH_MAX];

  if(!rename(from, to)) return 0;
  snprintf(dir, sizeof(dir), "%s", to);
  for(char *p = dir + 1; (p = strchr(p, '/')); *p++ = '/') {
    *p = 0;
    mkdir(dir, 0777);
  }
  return rename(from, to);
}

typedef struct {
  const char *game;
  size_t shelf_len;
  int failed;
} restore_t;

static int
restore_file(const char *path, const struct stat *st, void *ctx) {
  restore_t *r = ctx;
  char to[PATH_MAX];

  if(!S_ISREG(st->st_mode) || !strcmp(path + r->shelf_len, "/" MANIFEST)) return 0;
  if(snprintf(to, sizeof(to), "%s%s", r->game, path + r->shelf_len) >= (int)sizeof(to) || move_file(path, to)) r->failed = 1;
  return 0;
}

/* Renames every file of the shelf back over the game's (the old volumes cover the new ones' names) and deletes
 * the shelf. Safe to run again after a stop at any point. */
static const char *
restore(const char *game) {
  char shelf[PATH_MAX];
  restore_t r = {game, 0, 0};

  if(shelf_path(game, shelf)) return "path too long";
  r.shelf_len = strlen(shelf);
  if(tree_exists(shelf) && (tree_walk(shelf, restore_file, NULL, &r) < 0 || r.failed)) return "some files could not be put back";
  tree_remove(shelf);
  return NULL;
}

const char *
repack_restore(const char *game) {
  const char *err;

  if(note_state(game)) return "Haul's state could not be saved";
  if(!(err = restore(game))) clear_state();
  return err;
}

void
repack_recover(void) {
  char path[PATH_MAX], game[PATH_MAX];
  ssize_t n;
  int fd;

  snprintf(path, sizeof(path), "%s" STATE, drives_root_prefix());
  if((fd = open(path, O_RDONLY)) < 0) return;
  n = read(fd, game, sizeof(game) - 1);
  close(fd);
  game[n > 0 ? n : 0] = 0;
  /* Kept when some files can't be put back yet (a drive not mounted), so the next start tries again. */
  if(!strrchr(game, '/') || !restore(game)) clear_state();
}

/* Moves the old packs (`indexes` index files, 0 for a plain folder, and `volumes`) and the dropped loose files into
 * the shelf, then the new packs into the game folder. */
static const char *
swap(const char *game, uint32_t volumes, const lang_drop_t *d, const char *temp, int indexes, uint64_t drop) {
  char shelf[PATH_MAX], from[PATH_MAX], to[PATH_MAX], tags[512];
  static const char *index[] = {"ampr_zstd.index", "ampr_emu.index"};
  int failed = 0;

  if(shelf_path(game, shelf)) return "path too long";
  if(note_state(game)) return "Haul's state could not be saved";
  mkdir(shelf, 0777);
  for(int i = 0; i < indexes; i++) failed |= join(from, game, index[i]) || join(to, shelf, index[i]) || rename(from, to);
  for(uint32_t v = 0; v < volumes; v++) failed |= volume_name(from, game, v) || volume_name(to, shelf, v) || rename(from, to);
  for(size_t i = 0; i < d->n && !failed; i++) {
    if(!d->files[i].packed) failed |= join(from, game, d->files[i].path) || join(to, shelf, d->files[i].path) || move_file(from, to);
  }
  for(int i = 0; i < indexes && !failed; i++) failed |= join(from, temp, index[i]) || join(to, game, index[i]) || rename(from, to);
  for(uint32_t v = 0; indexes && !failed && !volume_name(from, temp, v) && tree_exists(from); v++) {
    failed |= volume_name(to, game, v) || rename(from, to);
  }
  lang_tags(drop, tags, sizeof(tags));
  if(failed || join(to, shelf, MANIFEST) || write_file(to, tags, strlen(tags))) {
    const char *err = restore(game);

    if(!err) clear_state();
    return err ? err : "the files could not be swapped, so the game was left as it was";
  }
  clear_state();
  return NULL;
}

const char *
repack_remove(const char *game, uint64_t drop, const char *temp, int (*step)(void *ctx, unsigned long long bytes), void *ctx) {
  char path[PATH_MAX];
  const char *err;
  lang_drop_t d;
  zpak_t z;
  int emu = 0;

  if(lang_drop(game, drop, &d)) return "the game's files could not be read";
  if(!temp) err = swap(game, 0, &d, NULL, 0, drop);
  else if(join(path, game, "ampr_zstd.index") || zpak_open(path, &z, 1)) err = "the pack index failed its checks";
  else {
    if(!(err = write_packs(game, &z, &d, temp, step, ctx)) && !(err = write_emu(game, &d, temp, &emu))) {
      err = swap(game, z.volumes, &d, temp, 1 + emu, drop);
    }
    zpak_close(&z);
  }
  lang_drop_free(&d);
  return err;
}

/* True when the folder `game` holds an ampr_ file: LZ4 packs, or an index that a plain folder's removal would leave
 * disagreeing with its files. */
static int
has_ampr(const char *game) {
  DIR *dir = opendir(game);
  struct dirent *e;
  int found = !dir;

  while(dir && !found && (e = readdir(dir))) found = !strncmp(e->d_name, "ampr_", 5);
  if(dir) closedir(dir);
  return found;
}

/* The space the new packs need: the volumes less the dropped chunks, and both indexes at most their old size.
 * Returns -1 when the index fails its checks. */
static int
pack_need(const char *game, unsigned long long dropped, uint64_t *need) {
  char file[PATH_MAX];
  struct stat st;
  zpak_t z;

  if(join(file, game, "ampr_zstd.index") || zpak_open(file, &z, 1)) return -1;
  for(uint64_t v = 0; v < z.volumes; v++) *need += zpak_le(z.b + z.volumes_off + v * 8, 8);
  *need = *need - (dropped < *need ? dropped : *need) + z.size;
  if(!join(file, game, "ampr_emu.index") && !lstat(file, &st)) *need += (uint64_t)st.st_size;
  zpak_close(&z);
  return 0;
}

/* Checks a request's game folder: on a game drive, a folder, not running and not used by a task. */
static int
check_game(struct MHD_Connection *conn, const drives_t *drives, const char *path, char *drive, enum MHD_Result *answer) {
  struct stat st;

  if(!path || !files_valid_path(path) || !strrchr(path, '/')) *answer = http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  else if(!files_writable(drives, path, 0, drive)) *answer = http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive");
  else if(lstat(path, &st) || !S_ISDIR(st.st_mode)) *answer = http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  else if(running_blocks(path)) *answer = http_send_error(conn, MHD_HTTP_CONFLICT, "close the game first");
  else if(tasks_busy(path, 0)) *answer = http_send_error(conn, MHD_HTTP_CONFLICT, "in use by another task");
  else return 0;
  return -1;
}

enum MHD_Result
api_languages_remove(struct MHD_Connection *conn, const drives_t *drives) {
  const char *path = ARG("path");
  uint64_t drop = lang_mask(ARG("remove")), need = 0;
  char drive[16], shelf[PATH_MAX];
  enum MHD_Result answer;
  lang_drop_t d;
  int zstd, bad;

  if(check_game(conn, drives, path, drive, &answer)) return answer;
  if(!drop) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad languages");
  zstd = !strcmp(games_folder_packing(path), "zstd");
  if(!zstd && has_ampr(path)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "only zstd packed games and plain folders");
  if(shelf_path(path, shelf)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "path too long");
  if(tree_exists(shelf)) return http_send_error(conn, MHD_HTTP_CONFLICT, "confirm or put back the removed languages first");
  if(lang_drop(path, drop, &d)) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "the game's files could not be read");
  if(drop & (d.keep | lang_console())) {
    lang_drop_free(&d);
    return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "the default and the console's language stay");
  }
  if(!d.n) {
    lang_drop_free(&d);
    return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "nothing to remove");
  }
  /* A plain folder's files are only renamed into the shelf, so it needs no space. */
  bad = zstd && pack_need(path, d.packed, &need);
  lang_drop_free(&d);
  if(bad) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "the pack index failed its checks");
  return tasks_queue_languages(conn, TASK_LANGUAGES, path, shelf, drop, need, drive);
}

enum MHD_Result
api_languages_restore(struct MHD_Connection *conn, const drives_t *drives) {
  const char *path = ARG("path");
  char drive[16], shelf[PATH_MAX];
  enum MHD_Result answer;

  if(check_game(conn, drives, path, drive, &answer)) return answer;
  if(shelf_path(path, shelf) || !tree_exists(shelf)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "no removed languages");
  return tasks_queue_languages(conn, TASK_RESTORE, path, shelf, 0, 0, drive);
}

enum MHD_Result
api_languages_confirm(struct MHD_Connection *conn, const drives_t *drives) {
  const char *path = ARG("path");
  char shelf[PATH_MAX];

  if(!path || !files_valid_path(path) || !strrchr(path, '/')) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  if(!files_writable(drives, path, 0, NULL)) return http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive");
  if(shelf_path(path, shelf) || !tree_exists(shelf)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "no removed languages");
  return tasks_queue_delete(conn, shelf, 0);
}
