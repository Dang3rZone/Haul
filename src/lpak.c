/* ampr_assets.index, the index of a game's LZ4 packs (AMPRPAK4 version 4): reading and checking it. Our own code
 * from the format's description. */
#include "lpak.h"

#include <stdlib.h>
#include <string.h>
#include <strings.h>

#include "zpak.h"

#define HEADER 128
#define FILE_RECORD 48
#define CHUNK_RECORD 12
#define PACK_RECORD 32

int
lpak_open(const char *path, lpak_t *l) {
  unsigned char *b;
  uint64_t size, packs, packs_off;

  memset(l, 0, sizeof(*l));
  if(!(b = zpak_load(path, &size))) return -1;
  l->b = b;
  l->size = size;
  l->files = zpak_le(b + 40, 8);
  l->chunks = zpak_le(b + 48, 8);
  packs = zpak_le(b + 56, 4);
  l->files_off = zpak_le(b + 72, 8);
  l->chunks_off = zpak_le(b + 80, 8);
  packs_off = zpak_le(b + 88, 8);
  l->strings_off = zpak_le(b + 96, 8);
  l->strings_len = zpak_le(b + 104, 8);
  /* Counts fit 32 bits, so the section ends can't overflow. */
  if(memcmp(b, "AMPRPAK4", 8) || zpak_le(b + 8, 4) != 4 || zpak_le(b + 12, 4) != HEADER || zpak_le(b + 16, 4) ||
     zpak_le(b + 20, 4) != 0x01020304 || zpak_le(b + 60, 4) != FILE_RECORD || zpak_le(b + 64, 4) != CHUNK_RECORD ||
     zpak_le(b + 68, 4) != PACK_RECORD || zpak_le(b + 120, 8) || l->files > UINT32_MAX || l->chunks > UINT32_MAX ||
     packs > UINT16_MAX || l->files_off != HEADER || l->chunks_off != l->files_off + l->files * FILE_RECORD ||
     packs_off != l->chunks_off + l->chunks * CHUNK_RECORD || l->strings_off != packs_off + packs * PACK_RECORD ||
     l->strings_off > size || l->strings_len != size - l->strings_off) {
    lpak_close(l);
    return -1;
  }
  return 0;
}

void
lpak_close(lpak_t *l) {
  free(l->b);
  l->b = NULL;
}

int
lpak_file(const lpak_t *l, uint64_t i, const char **path, size_t *len, int *packed, uint64_t *first, uint64_t *count) {
  const unsigned char *r = l->b + l->files_off + i * FILE_RECORD;
  uint64_t at = zpak_le(r + 32, 4), n = zpak_le(r + 36, 4);
  const char *p = (const char *)l->b + l->strings_off + at;

  *packed = zpak_le(r + 40, 4) & 1;
  *first = zpak_le(r + 24, 4);
  *count = zpak_le(r + 28, 4);
  /* Each path is NUL terminated and starts with /app0/. */
  if(at >= l->strings_len || n >= l->strings_len - at || p[n] || n <= 6 || strncasecmp(p, "/app0/", 6) || *first > l->chunks ||
     *count > l->chunks - *first) {
    return -1;
  }
  *path = p + 6;
  *len = (size_t)n - 6;
  return 0;
}

uint64_t
lpak_stored(const lpak_t *l, uint64_t c) {
  /* The chunk's descriptor keeps its stored size less one in bits 0 to 19. */
  return (zpak_le(l->b + l->chunks_off + c * CHUNK_RECORD + 8, 4) & 0xfffff) + 1;
}
