#pragma once

#include <stddef.h>

typedef struct {
  const char *path;
  const char *type;
  const unsigned char *data;
  size_t size;
} asset_t;

extern const asset_t assets[];
extern const size_t assets_count;
