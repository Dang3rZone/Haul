#pragma once

#include <stddef.h>
#include <stdint.h>

/* A zstd pack set's index, ampr_zstd.index (AMPRZPK1 version 1), read whole into memory. */
typedef struct {
  unsigned char *b;
  uint64_t size, files, chunks, volumes;
  uint64_t files_off, chunks_off, volumes_off, strings_off, strings_len;
} zpak_t;

#define ZPAK_HEADER 128
#define ZPAK_RECORD 32
#define ZPAK_VOLUME_HEADER 64
#define ZPAK_CHUNK (256 * 1024)

/* Reads and checks an index: its magic, version, chunk size, table offsets and, with `crc`, both CRCs.
 * Returns -1 for an index that can't be read or fails a check. */
int zpak_open(const char *path, zpak_t *z, int crc);
void zpak_close(zpak_t *z);
/* Reads a whole pack index (at least a header, at most 256 MiB) into memory. NULL when it can't. */
unsigned char *zpak_load(const char *path, uint64_t *size);
uint64_t zpak_le(const unsigned char *p, int bytes);
void zpak_put(unsigned char *p, uint64_t v, int bytes);
uint32_t zpak_crc32(uint32_t crc, const unsigned char *p, size_t n);
/* File record `i`: its path (not NUL terminated), logical size, first chunk and chunk count. Returns -1 when the
 * record points outside the index. */
int zpak_file(const zpak_t *z, uint64_t i, const char **path, size_t *len, uint64_t *size, uint64_t *first, uint64_t *count);
