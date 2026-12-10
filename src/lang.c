/* The languages a game declares and which of its files name one of them (#164). For now it only reads:
 * Files' Info lists each language with the size of the files that name it alone. */
#include "lang.h"

#include <ctype.h>
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>

#include "files.h"
#include "games.h"
#include "http.h"
#include "meta.h"
#include "tree.h"

#define WORDS_MAX 256
#define TAGS_MAX 48
#define INDEX_MAX (256 * 1024 * 1024)
#define CHUNK (256 * 1024)

typedef struct {
  const char *tag;  /* its key in param.json's localizedParameters */
  const char *name; /* in English */
  const char *own;  /* in the language itself, when that's one word */
} lang_t;

/* The languages a PS5 game can declare, in the order Info gets them. */
static const lang_t langs[] = {
  {"ar-AE", "Arabic", "العربية"},
  {"cs-CZ", "Czech", "Čeština"},
  {"da-DK", "Danish", "Dansk"},
  {"de-DE", "German", "Deutsch"},
  {"el-GR", "Greek", "Ελληνικά"},
  {"en-GB", "English", NULL},
  {"en-US", "English", NULL},
  {"es-419", "Spanish", "Español"},
  {"es-ES", "Spanish", "Español"},
  {"fi-FI", "Finnish", "Suomi"},
  {"fr-CA", "French", "Français"},
  {"fr-FR", "French", "Français"},
  {"hu-HU", "Hungarian", "Magyar"},
  {"id-ID", "Indonesian", NULL},
  {"it-IT", "Italian", "Italiano"},
  {"ja-JP", "Japanese", "日本語"},
  {"ko-KR", "Korean", "한국어"},
  {"nl-NL", "Dutch", "Nederlands"},
  {"no-NO", "Norwegian", "Norsk"},
  {"pl-PL", "Polish", "Polski"},
  {"pt-BR", "Portuguese", "Português"},
  {"pt-PT", "Portuguese", "Português"},
  {"ro-RO", "Romanian", "Română"},
  {"ru-RU", "Russian", "Русский"},
  {"sv-SE", "Swedish", "Svenska"},
  {"th-TH", "Thai", "ไทย"},
  {"tr-TR", "Turkish", "Türkçe"},
  {"uk-UA", "Ukrainian", "Українська"},
  {"vi-VN", "Vietnamese", NULL},
  {"zh-Hans", "Chinese", "简体中文"},
  {"zh-Hant", "Chinese", "繁體中文"},
};
#define LANGS (sizeof(langs) / sizeof(langs[0]))

/* A word of a path: a run of letters, digits and non-ASCII bytes. */
typedef struct {
  unsigned short at, len;
} word_t;

/* A language code in a file's path: the path with the code blanked, and the code's language. */
typedef struct {
  uint64_t hash;
  uint32_t file; /* in walk_t's held */
  uint8_t lang;
} code_t;

/* A file with a language code, held until every path is seen. */
typedef struct {
  unsigned long long bytes;
  uint64_t hit; /* languages its path names by the other rules */
  uint64_t sib; /* languages its codes name, once another code shows up in the same place */
} held_t;

typedef struct {
  size_t root;                    /* length of the game folder's path */
  uint64_t declared;              /* a bit per entry of langs */
  unsigned long long size[LANGS]; /* bytes of the files that name that language alone */
  code_t *codes;
  held_t *held;
  size_t ncodes, nheld, capcodes, capheld;
  int failed; /* out of memory */
} walk_t;

static int
lang_index(const char *tag) {
  for(size_t l = 0; l < LANGS; l++) {
    if(!strcasecmp(tag, langs[l].tag)) return (int)l;
  }
  return -1;
}

static int
word_char(char c) {
  return isalnum((unsigned char)c) || (unsigned char)c >= 0x80;
}

/* Whether a word is `text`, ignoring ASCII case. */
static int
is_word(const char *path, const word_t *w, const char *text) {
  return text && strlen(text) == w->len && !strncasecmp(path + w->at, text, w->len);
}

/* Splits a path into words. */
static int
words(const char *rel, word_t *w) {
  int n = 0;

  for(size_t i = 0; rel[i] && n < WORDS_MAX;) {
    if(!word_char(rel[i])) {
      i++;
      continue;
    }
    w[n].at = (unsigned short)i;
    while(word_char(rel[i])) i++;
    w[n].len = (unsigned short)(i - w[n].at);
    n++;
  }
  return n;
}

/* The declared languages a file's path names: its tag (with - or _) or its English or own name as a word of
 * its own, or its two letter code as a whole folder name, like audio/fr/. */
static uint64_t
named(const char *rel, const word_t *w, int n, uint64_t declared) {
  uint64_t hit = 0;

  for(size_t l = 0; l < LANGS; l++) {
    const char *tag = langs[l].tag, *region = strchr(tag, '-') + 1;
    size_t code = (size_t)(region - tag - 1);

    if(!(declared >> l & 1)) continue;
    for(int k = 0; k < n && !(hit >> l & 1); k++) {
      const char *at = rel + w[k].at, *end = at + w[k].len;
      int lang = w[k].len == code && !strncasecmp(at, tag, code);
      int tagged = lang && (*end == '-' || *end == '_') && k + 1 < n && w[k + 1].at == w[k].at + code + 1 && is_word(rel, &w[k + 1], region);
      int folder = lang && code == 2 && (at == rel || at[-1] == '/') && *end == '/';

      if(tagged || folder || is_word(rel, &w[k], langs[l].name) || is_word(rel, &w[k], langs[l].own)) hit |= 1ull << l;
    }
  }
  return hit;
}

/* The language a code in a path stands for, or -1: a tag or a code games use that isn't a PS5 tag (es-mx, zh-cn,
 * zh-tw, ua), or a two letter code. A two letter code that fits several tags (en, es, fr, pt, zh) takes the one
 * the game declares, else the usual one. */
static int
code_lang(const char *code, uint64_t declared) {
  static const char *const other[][2] = {{"es-mx", "es-419"}, {"zh-cn", "zh-Hans"}, {"zh-tw", "zh-Hant"}, {"ua", "uk-UA"}};
  static const char *const usual[] = {"en-US", "es-ES", "fr-FR", "pt-BR", "zh-Hans"};
  uint64_t fits = 0;

  for(size_t i = 0; i < sizeof(other) / sizeof(other[0]); i++) {
    if(!strcasecmp(code, other[i][0])) return lang_index(other[i][1]);
  }
  if(strlen(code) != 2) return lang_index(code);
  for(size_t l = 0; l < LANGS; l++) {
    if(!strncasecmp(langs[l].tag, code, 2) && langs[l].tag[2] == '-') fits |= 1ull << l;
  }
  if((fits & declared) && !((fits & declared) & ((fits & declared) - 1))) return __builtin_ctzll(fits & declared);
  if(fits && !(fits & (fits - 1))) return __builtin_ctzll(fits);
  for(size_t i = 0; i < sizeof(usual) / sizeof(usual[0]); i++) {
    int l = lang_index(usual[i]);
    if(fits >> l & 1) return l;
  }
  return -1;
}

static void *
grow(void *items, size_t n, size_t *cap, size_t size) {
  void *more;

  if(n < *cap) return items;
  if(!(more = realloc(items, (*cap ? *cap * 2 : 256) * size))) return NULL;
  *cap = *cap ? *cap * 2 : 256;
  return more;
}

/* Holds a file whose path has language codes, each with its path hash where the code is blanked. Returns 0 when
 * the path has none. */
static int
hold(walk_t *w, const char *rel, const word_t *wd, int n, uint64_t hit, unsigned long long bytes) {
  int found = 0;

  for(int k = 0; k < n; k++) {
    char code[16];
    int two = k + 1 < n && wd[k + 1].at == wd[k].at + wd[k].len + 1 && strchr("-_", rel[wd[k].at + wd[k].len]) && wd[k].len == 2 &&
              wd[k + 1].len <= 4, end = two ? k + 1 : k, l;
    uint64_t h = 1469598103934665603ull;
    void *more;

    /* A tag or other code as two words (es-mx, zh_cn), else a two letter word. */
    snprintf(code, sizeof(code), "%.*s-%.*s", wd[k].len, rel + wd[k].at, wd[end].len, rel + wd[end].at);
    if(!two || (l = code_lang(code, w->declared)) < 0) {
      end = k;
      if(wd[k].len != 2) continue;
      snprintf(code, sizeof(code), "%.2s", rel + wd[k].at);
      if((l = code_lang(code, w->declared)) < 0) continue;
    }
    /* FNV-1a of the path with this code as one blank. */
    for(size_t i = 0; rel[i]; i++) {
      unsigned char c = (unsigned char)rel[i];
      if(i == wd[k].at) {
        c = 1;
        i = (size_t)(wd[end].at + wd[end].len - 1);
      }
      h = (h ^ c) * 1099511628211ull;
    }
    if(!(more = grow(w->codes, w->ncodes, &w->capcodes, sizeof(code_t)))) {
      w->failed = 1;
      return 1;
    }
    w->codes = more;
    w->codes[w->ncodes++] = (code_t){h, (uint32_t)w->nheld, (uint8_t)l};
    found = 1;
    k = end;
  }
  if(!found) return 0;
  if(!(w->held = grow(w->held, w->nheld, &w->capheld, sizeof(held_t)))) {
    w->failed = 1;
    return 1;
  }
  w->held[w->nheld++] = (held_t){bytes, hit, 0};
  return 1;
}

/* Adds a file's bytes to the one language its path (relative to the game folder) names. */
static void
count(walk_t *w, const char *rel, unsigned long long bytes) {
  const char *base = strrchr(rel, '/'), *ext;
  word_t wd[WORDS_MAX];
  uint64_t hit;
  int n;

  base = base ? base + 1 : rel;
  ext = strrchr(base, '.');
  /* Never sce_sys, the game's executables, or its packs, their indexes and the journal. */
  if(!strncmp(rel, "sce_sys/", 8) || !strcasecmp(base, "eboot.bin") || !strncasecmp(base, "ampr_", 5) ||
     (ext && (!strcasecmp(ext, ".elf") || !strcasecmp(ext, ".self") || !strcasecmp(ext, ".prx") || !strcasecmp(ext, ".sprx"))))
    return;
  n = words(rel, wd);
  hit = named(rel, wd, n, w->declared);
  if(hold(w, rel, wd, n, hit, bytes)) return;
  /* A file that names no language or several counts for none. */
  if(hit && !(hit & (hit - 1))) w->size[__builtin_ctzll(hit)] += bytes;
}

static int
by_hash(const void *a, const void *b) {
  uint64_t x = ((const code_t *)a)->hash, y = ((const code_t *)b)->hash;
  return (x > y) - (x < y);
}

/* A code counts when the same path with another language's code is there too (lang_de_voice next to
 * lang_fr_voice, audio/de/ next to audio/fr/), so a lone short word (it_menu, de_icon) stays a word. Counts the
 * held files and frees them. Returns -1 when holding them ran out of memory. */
static int
settle(walk_t *w) {
  int ret = w->failed ? -1 : 0;

  if(!ret) {
    qsort(w->codes, w->ncodes, sizeof(code_t), by_hash);
    for(size_t i = 0, j; i < w->ncodes; i = j) {
      uint64_t seen = 0;

      for(j = i; j < w->ncodes && w->codes[j].hash == w->codes[i].hash; j++) seen |= 1ull << w->codes[j].lang;
      if(seen & (seen - 1)) {
        for(size_t k = i; k < j; k++) w->held[w->codes[k].file].sib |= 1ull << w->codes[k].lang;
      }
    }
    for(size_t i = 0; i < w->nheld; i++) {
      uint64_t hit = w->held[i].hit | w->held[i].sib;
      if(hit && !(hit & (hit - 1))) w->size[__builtin_ctzll(hit)] += w->held[i].bytes;
    }
  }
  free(w->codes);
  free(w->held);
  return ret;
}

static int
visit(const char *path, const struct stat *st, void *ctx) {
  walk_t *w = ctx;

  if(S_ISREG(st->st_mode)) count(w, path + w->root + 1, (unsigned long long)st->st_size);
  return 0;
}

static uint64_t
le(const unsigned char *p, int bytes) {
  uint64_t v = 0;

  while(bytes--) v = v << 8 | p[bytes];
  return v;
}

/* Adds the files inside zstd packs from ampr_zstd.index (AMPRZPK1 version 1): each file's path and the stored
 * sizes of its 256 KiB chunks, so a language's size is the space it takes inside the packs. Returns -1 when the
 * index can't be read or fails its checks. */
static int
count_zstd(walk_t *w, const char *index) {
  FILE *f = fopen(index, "rb");
  unsigned char *b = NULL;
  struct stat st;
  int ret = -1;

  if(!f) return -1;
  if(!fstat(fileno(f), &st) && st.st_size >= 128 && st.st_size <= INDEX_MAX && (b = malloc((size_t)st.st_size)) &&
     fread(b, 1, (size_t)st.st_size, f) == (size_t)st.st_size) {
    uint64_t size = (uint64_t)st.st_size, files = le(b + 40, 8), chunks = le(b + 48, 8), files_off = le(b + 56, 8);
    uint64_t chunks_off = le(b + 64, 8), strings_off = le(b + 80, 8), strings_len = le(b + 88, 8);

    if(!memcmp(b, "AMPRZPK1", 8) && le(b + 8, 4) == 1 && b[16] == 18 && files_off <= size && files <= (size - files_off) / 32 &&
       chunks_off <= size && chunks <= (size - chunks_off) / 8 && strings_off <= size && strings_len <= size - strings_off) {
      ret = 0;
      for(uint64_t i = 0; i < files; i++) {
        const unsigned char *r = b + files_off + i * 32;
        uint64_t logical = le(r + 8, 8), first = le(r + 16, 4), at = le(r + 20, 4), len = le(r + 24, 2);
        uint64_t n = logical / CHUNK + (logical % CHUNK != 0), stored = 0;
        char rel[PATH_MAX];

        if(at > strings_len || len > strings_len - at || len >= sizeof(rel) || first > chunks || n > chunks - first) {
          ret = -1;
          break;
        }
        /* Each chunk record keeps its stored size less one in bits 44 to 61. */
        for(uint64_t c = first; c < first + n; c++) stored += (le(b + chunks_off + c * 8, 8) >> 44 & 0x3ffff) + 1;
        memcpy(rel, b + strings_off + at, len);
        rel[len] = 0;
        count(w, rel, stored);
      }
    }
  }
  free(b);
  fclose(f);
  return ret;
}

enum MHD_Result
api_files_languages(struct MHD_Connection *conn, const drives_t *drives) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  char param[PATH_MAX], tags[TAGS_MAX][META_TAG_MAX], dflt[META_TAG_MAX];
  strbuf_t body = {0};
  walk_t w = {0};
  struct stat st;
  int n = -1, def = -1, skipped = 0, lz4 = 0;

  if(!path || !files_valid_path(path)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  if(lstat(path, &st)) return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
  if(!S_ISDIR(st.st_mode)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "languages are for game folders");
  if(!files_on_game_drive(drives, path)) return http_send_error(conn, MHD_HTTP_FORBIDDEN, "not on a game drive");
  if(snprintf(param, sizeof(param), "%s/sce_sys/param.json", path) < (int)sizeof(param)) n = meta_languages(param, tags, TAGS_MAX, dflt);
  for(int i = 0; i < n; i++) {
    int l = lang_index(tags[i]);
    if(l >= 0) w.declared |= 1ull << l;
  }
  if(n >= 0 && (def = lang_index(dflt)) >= 0) w.declared |= 1ull << def;
  if(w.declared) {
    const char *packing = games_folder_packing(path);

    w.root = strlen(path);
    /* LZ4 packs keep only their files' path hashes, so their languages can't be listed yet. */
    if(!(lz4 = !strcmp(packing, "lz4"))) skipped = tree_walk(path, visit, NULL, &w) < 0;
    if(!skipped && !strcmp(packing, "zstd")) {
      skipped = snprintf(param, sizeof(param), "%s/ampr_zstd.index", path) >= (int)sizeof(param) || count_zstd(&w, param) < 0;
    }
    skipped = settle(&w) < 0 || skipped;
  }
  strbuf_append(&body, "{\"languages\":[");
  for(size_t l = 0, first = 1; l < LANGS; l++) {
    int declared = w.declared >> l & 1;

    /* Languages the game holds without declaring them count too. */
    if(!declared && (skipped || !w.size[l])) continue;
    strbuf_appendf(&body, "%s{\"tag\":\"%s\",\"name\":\"%s\",\"declared\":%s,\"size\":", first ? "" : ",", langs[l].tag, langs[l].name,
                   declared ? "true" : "false");
    /* Like Info's size: unknown when something below or the pack index couldn't be read, never a partial count. */
    if(skipped) strbuf_append(&body, "null");
    else strbuf_appendf(&body, "%llu", w.size[l]);
    strbuf_appendf(&body, ",\"default\":%s}", (int)l == def ? "true" : "false");
    first = 0;
  }
  strbuf_appendf(&body, "],\"lz4\":%s}", lz4 ? "true" : "false");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}
