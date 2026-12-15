#pragma once

#include <stddef.h>
#include <stdint.h>

/* An LZ4 pack set's index, ampr_assets.index (AMPRPAK4 version 4), read whole into memory. */
typedef struct {
  unsigned char *b;
  uint64_t size, files, chunks, files_off, chunks_off, strings_off, strings_len;
} lpak_t;

/* Reads and checks an index: its magic, version, record sizes and that its sections lie back to back up to its end.
 * Returns -1 for an index that can't be read or fails a check. */
int lpak_open(const char *path, lpak_t *l);
void lpak_close(lpak_t *l);
/* File record `i`: its path below /app0/ (not NUL terminated), whether it's packed, and its first chunk and chunk
 * count. Returns -1 when the record points outside the index or its path isn't under /app0/. */
int lpak_file(const lpak_t *l, uint64_t i, const char **path, size_t *len, int *packed, uint64_t *first, uint64_t *count);
/* Chunk `c`'s size inside its pack. */
uint64_t lpak_stored(const lpak_t *l, uint64_t c);
