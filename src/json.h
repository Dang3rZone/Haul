#pragma once

#include <stddef.h>

typedef struct {
  char *data;
  size_t len;
  size_t cap;
  int failed;
} strbuf_t;

void strbuf_append(strbuf_t *b, const char *text);
void strbuf_appendf(strbuf_t *b, const char *fmt, ...) __attribute__((format(printf, 2, 3)));
void strbuf_append_json_string(strbuf_t *b, const char *text);
void strbuf_free(strbuf_t *b);

/* Copies the JSON string value of the first `"key":` at or after `from` into `out` (cut to `out_size`).
 * Returns where the value ends, or NULL. */
const char *json_string(const char *from, const char *key, char *out, size_t out_size);
