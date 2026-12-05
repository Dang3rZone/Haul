#include "json.h"

#include <ctype.h>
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

static void
put_utf8(char **out, char *end, unsigned cp) {
  char tmp[4];
  int n;

  if(cp < 0x80) tmp[0] = (char)cp, n = 1;
  else if(cp < 0x800) tmp[0] = (char)(0xC0 | cp >> 6), tmp[1] = (char)(0x80 | (cp & 0x3F)), n = 2;
  else tmp[0] = (char)(0xE0 | cp >> 12), tmp[1] = (char)(0x80 | ((cp >> 6) & 0x3F)),
       tmp[2] = (char)(0x80 | (cp & 0x3F)), n = 3;
  if(*out + n >= end) return;
  memcpy(*out, tmp, (size_t)n);
  *out += n;
}

/* Copies the JSON string value of `"key":` found at or after `from` into `out`. Returns where the
 * value ends, or NULL. Enough for param.json and the loader's game list, not a general JSON parser. */
const char *
json_string(const char *from, const char *key, char *out, size_t out_size) {
  char pattern[64];
  const char *p = from;
  char *w = out;
  char *end = out + out_size;

  snprintf(pattern, sizeof(pattern), "\"%s\"", key);
  while((p = strstr(p, pattern))) {
    p += strlen(pattern);
    while(isspace((unsigned char)*p)) p++;
    if(*p != ':') continue;
    p++;
    while(isspace((unsigned char)*p)) p++;
    if(*p != '"') return NULL;
    for(p++; *p && *p != '"'; p++) {
      if(*p != '\\') {
        if(w + 1 < end) *w++ = *p;
        continue;
      }
      p++;
      if(*p == 'u' && isxdigit((unsigned char)p[1]) && isxdigit((unsigned char)p[2]) &&
         isxdigit((unsigned char)p[3]) && isxdigit((unsigned char)p[4])) {
        char hex[5] = {p[1], p[2], p[3], p[4], 0};
        put_utf8(&w, end, (unsigned)strtoul(hex, NULL, 16));
        p += 4;
      } else if(*p && w + 1 < end) {
        *w++ = *p == 'n' ? ' ' : *p == 't' ? ' ' : *p;
      } else if(!*p) {
        break;
      }
    }
    *w = 0;
    return *p == '"' ? p + 1 : NULL;
  }
  return NULL;
}
