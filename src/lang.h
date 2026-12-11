#pragma once

#include <microhttpd.h>
#include <stddef.h>
#include <stdint.h>

#include "drives.h"

/* GET /api/files/languages?path=: the languages a game folder declares, each with the bytes of the files that
 * name it alone, the console's language and any removed languages kept aside (repack.h). */
enum MHD_Result api_files_languages(struct MHD_Connection *conn, const drives_t *drives);

/* Languages as masks: a bit per PS5 language. */

/* The mask of a comma separated list of language tags, 0 when the list is empty or names something else. */
uint64_t lang_mask(const char *tags);
/* The tags of `mask`, comma separated. */
void lang_tags(uint64_t mask, char *out, size_t size);
/* The console's language, 0 when unknown. */
uint64_t lang_console(void);

typedef struct {
  char *path; /* relative to the game folder */
  int packed; /* inside its zstd packs, else a loose file */
} lang_file_t;

typedef struct {
  lang_file_t *files;          /* sorted by path, case ignored */
  size_t n, cap;
  unsigned long long packed;   /* the stored bytes of the packed ones */
  uint64_t keep;               /* the default language, never dropped */
} lang_drop_t;

/* The files of the game folder `game` that name one language of `drop` alone. Returns -1 when the game's packs
 * are LZ4, or something below or its pack index can't be read. */
int lang_drop(const char *game, uint64_t drop, lang_drop_t *d);
void lang_drop_free(lang_drop_t *d);
/* True when the `len` bytes at `path` name one of the dropped files. */
int lang_dropped(const lang_drop_t *d, const char *path, size_t len);
