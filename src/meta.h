#pragma once

#include <stddef.h>

/* The readers fill `title_id` (16 bytes), `name` (META_NAME_MAX bytes) and, when given, `version`
 * (META_VERSION_MAX bytes). They return 0 when the file was read, even if a field was missing. */
#define META_NAME_MAX 256
#define META_VERSION_MAX 32
#define META_CONTENT_ID_MAX 37
#define META_TAG_MAX 16
#define ICON_MAX (4 * 1024 * 1024)

int meta_param_json(const char *path, char *title_id, char *name, char *version);
/* The same from param.json's text, for one read some other way (the library's share). */
void meta_param_json_text(const char *json, char *title_id, char *name, char *version);
/* The languages a param.json declares: the keys of localizedParameters that hold an object, at most `max`, and
 * its defaultLanguage ("" when it has none). Returns how many, or -1 when the file can't be read. */
int meta_languages(const char *path, char tags[][META_TAG_MAX], int max, char *dflt);
int meta_param_sfo(const char *path, char *title_id, char *name, char *version);
/* An installed PS4 game's app.pkg, which carries an unencrypted param.sfo. */
int meta_pkg(const char *path, char *title_id, char *name, char *version);
/* An open file read by offset: `read` fills up to `len` bytes from `offset` and returns how many, fewer only at the
 * end or on an error. Package headers are read through it from a local file or the library's share alike. */
typedef struct {
  size_t (*read)(void *file, unsigned long long offset, void *buf, size_t len);
  void *file;
} meta_file_t;
/* A game package's content ID (META_CONTENT_ID_MAX bytes), whether it is a DLC, its name and version
 * (left as they are when the package has no readable param.json or param.sfo), and whether it carries an icon. */
int meta_package(const char *path, char *content_id, int *dlc, int *update, char *name, char *version, int *icon);
/* The same from a package opened some other way. */
int meta_package_read(const meta_file_t *f, char *content_id, int *dlc, int *update, char *name, char *version, int *icon);
/* A game package's icon0.png, at most ICON_MAX bytes, in a new heap buffer. NULL if it has none. */
unsigned char *meta_package_icon(const char *path, size_t *len);
/* The same from a package opened some other way. */
unsigned char *meta_package_icon_read(const meta_file_t *f, size_t *len);
/* A game folder: sce_sys/param.json, else sce_sys/param.sfo. */
int meta_folder(const char *dir, char *title_id, char *name, char *version);
/* A param.json's applicationCategoryType, -1 when it has none. 65536 is a media app or web shortcut (like Haul's
 * own tile), not a game. */
int meta_category(const char *param_json);
/* Reads a game's title ID, name and version (NULL to skip it) from the param.json, param.sfo or PS4 app.pkg at
 * `param`. Returns 0 when it has a name. */
int meta_read(const char *param, char *title_id, char *name, char *version);
