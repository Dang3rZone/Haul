#include "json.h"

#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int
strbuf_reserve(strbuf_t *b, size_t extra) {
  size_t need = b->len + extra + 1;
  size_t cap = b->cap ? b->cap : 256;
  char *data;

  if(b->failed) return -1;
  if(need <= b->cap) return 0;
  while(cap < need) cap *= 2;
  if(!(data = realloc(b->data, cap))) {
    b->failed = 1;
    return -1;
  }
  b->data = data;
  b->cap = cap;
  return 0;
}

void
strbuf_append(strbuf_t *b, const char *text) {
  size_t len = strlen(text);

  if(strbuf_reserve(b, len)) return;
  memcpy(b->data + b->len, text, len + 1);
  b->len += len;
}

void
strbuf_appendf(strbuf_t *b, const char *fmt, ...) {
  va_list args;
  int len;

  va_start(args, fmt);
  len = vsnprintf(NULL, 0, fmt, args);
  va_end(args);
  if(len < 0 || strbuf_reserve(b, (size_t)len)) return;
  va_start(args, fmt);
  vsnprintf(b->data + b->len, (size_t)len + 1, fmt, args);
  va_end(args);
  b->len += (size_t)len;
}

void
strbuf_append_json_string(strbuf_t *b, const char *text) {
  const unsigned char *p = (const unsigned char *)text;

  strbuf_append(b, "\"");
  for(; *p; p++) {
    if(*p == '"' || *p == '\\') strbuf_appendf(b, "\\%c", *p);
    else if(*p < 0x20) strbuf_appendf(b, "\\u%04x", *p);
    else strbuf_appendf(b, "%c", *p);
  }
  strbuf_append(b, "\"");
}

void
strbuf_free(strbuf_t *b) {
  free(b->data);
  memset(b, 0, sizeof(*b));
}
