/* ampr_zstd.index, the index of a game's zstd packs (AMPRZPK1 version 1): reading and checking it. Our own
 * code from the format's description. */
#include "zpak.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#define INDEX_MAX (256 * 1024 * 1024)

uint64_t
zpak_le(const unsigned char *p, int bytes) {
  uint64_t v = 0;

  while(bytes--) v = v << 8 | p[bytes];
  return v;
}

void
zpak_put(unsigned char *p, uint64_t v, int bytes) {
  for(int i = 0; i < bytes; i++, v >>= 8) p[i] = (unsigned char)v;
}

/* CRC-32 (IEEE), bit by bit: only headers and the index go through it. */
uint32_t
zpak_crc32(uint32_t crc, const unsigned char *p, size_t n) {
  crc = ~crc;
  while(n--) {
    crc ^= *p++;
    for(int k = 0; k < 8; k++) crc = crc >> 1 ^ (0xEDB88320u & -(crc & 1));
  }
  return ~crc;
}

unsigned char *
zpak_load(const char *path, uint64_t *size) {
  FILE *f = fopen(path, "rb");
  struct stat st;
  unsigned char *b = NULL;

  if(!f) return NULL;
  if(!fstat(fileno(f), &st) && st.st_size >= ZPAK_HEADER && st.st_size <= INDEX_MAX && (b = malloc((size_t)st.st_size)) &&
     fread(b, 1, (size_t)st.st_size, f) != (size_t)st.st_size) {
    free(b);
    b = NULL;
  }
  fclose(f);
  *size = b ? (uint64_t)st.st_size : 0;
  return b;
}

int
zpak_open(const char *path, zpak_t *z, int crc) {
  unsigned char *b;
  uint64_t size;

  memset(z, 0, sizeof(*z));
  if(!(b = zpak_load(path, &size))) return -1;
  z->b = b;
  z->size = size;
  z->volumes = zpak_le(b + 20, 4);
  z->files = zpak_le(b + 40, 8);
  z->chunks = zpak_le(b + 48, 8);
  z->files_off = zpak_le(b + 56, 8);
  z->chunks_off = zpak_le(b + 64, 8);
  z->volumes_off = zpak_le(b + 72, 8);
  z->strings_off = zpak_le(b + 80, 8);
  z->strings_len = zpak_le(b + 88, 8);
  if(memcmp(b, "AMPRZPK1", 8) || zpak_le(b + 8, 4) != 1 || zpak_le(b + 12, 4) != ZPAK_HEADER || b[16] != 18 ||
     z->volumes > 4096 || z->files_off > size || z->files > (size - z->files_off) / ZPAK_RECORD || z->chunks_off > size ||
     z->chunks > (size - z->chunks_off) / 8 || z->volumes_off > size || z->volumes > (size - z->volumes_off) / 8 ||
     z->strings_off > size || z->strings_len > size - z->strings_off) {
    zpak_close(z);
    return -1;
  }
  if(crc) {
    unsigned char header[ZPAK_HEADER];

    memcpy(header, b, ZPAK_HEADER);
    memset(header + 112, 0, 8);
    if(z->strings_off + z->strings_len != size || zpak_le(b + 112, 4) != zpak_crc32(0, b + ZPAK_HEADER, size - ZPAK_HEADER) ||
       zpak_le(b + 116, 4) != zpak_crc32(0, header, ZPAK_HEADER)) {
      zpak_close(z);
      return -1;
    }
  }
  return 0;
}

void
zpak_close(zpak_t *z) {
  free(z->b);
  z->b = NULL;
}

int
zpak_file(const zpak_t *z, uint64_t i, const char **path, size_t *len, uint64_t *size, uint64_t *first, uint64_t *count) {
  const unsigned char *r = z->b + z->files_off + i * ZPAK_RECORD;
  uint64_t at = zpak_le(r + 20, 4);

  *len = (size_t)zpak_le(r + 24, 2);
  *size = zpak_le(r + 8, 8);
  *first = zpak_le(r + 16, 4);
  *count = *size / ZPAK_CHUNK + (*size % ZPAK_CHUNK != 0);
  *path = (const char *)z->b + z->strings_off + at;
  return at > z->strings_len || *len > z->strings_len - at || *first > z->chunks || *count > z->chunks - *first ? -1 : 0;
}
