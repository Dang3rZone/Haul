/* The languages a game declares and which of its files name one of them (#164). For now it only reads:
 * Files' Info lists each language with the size of the files that name it alone. */
#include "lang.h"

#include <ctype.h>
#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <strings.h>
#include <sys/stat.h>

#include "files.h"
#include "http.h"
#include "meta.h"
#include "tree.h"

#define WORDS_MAX 256
#define TAGS_MAX 48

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

typedef struct {
  size_t root;                    /* length of the game folder's path */
  uint64_t declared;              /* a bit per entry of langs */
  unsigned long long size[LANGS]; /* bytes of the files that name that language alone */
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

/* The declared languages a file's path names: its tag (with - or _) or its English or own name as a word of
 * its own, or its two letter code as a whole folder name, like audio/fr/. */
static uint64_t
named(const char *rel, uint64_t declared) {
  word_t w[WORDS_MAX];
  uint64_t hit = 0;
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

static int
visit(const char *path, const struct stat *st, void *ctx) {
  walk_t *w = ctx;
  const char *rel, *base, *ext;
  uint64_t hit;

  if(!S_ISREG(st->st_mode)) return 0;
  rel = path + w->root + 1;
  base = strrchr(rel, '/');
  base = base ? base + 1 : rel;
  ext = strrchr(base, '.');
  /* Never sce_sys, the game's executables, or its packs, their indexes and the journal. */
  if(!strncmp(rel, "sce_sys/", 8) || !strcasecmp(base, "eboot.bin") || !strncasecmp(base, "ampr_", 5) ||
     (ext && (!strcasecmp(ext, ".elf") || !strcasecmp(ext, ".self") || !strcasecmp(ext, ".prx") || !strcasecmp(ext, ".sprx"))))
    return 0;
  hit = named(rel, w->declared);
  /* A file that names no language or several counts for none. */
  if(hit && !(hit & (hit - 1))) w->size[__builtin_ctzll(hit)] += (unsigned long long)st->st_size;
  return 0;
}

enum MHD_Result
api_files_languages(struct MHD_Connection *conn, const drives_t *drives) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  char param[PATH_MAX], tags[TAGS_MAX][META_TAG_MAX], dflt[META_TAG_MAX];
  strbuf_t body = {0};
  walk_t w = {0};
  struct stat st;
  int n = -1, def = -1, skipped = 0;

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
    w.root = strlen(path);
    skipped = tree_walk(path, visit, NULL, &w) < 0;
  }
  strbuf_append(&body, "{\"languages\":[");
  for(size_t l = 0, first = 1; l < LANGS; l++) {
    if(!(w.declared >> l & 1)) continue;
    strbuf_appendf(&body, "%s{\"tag\":\"%s\",\"name\":\"%s\",\"size\":", first ? "" : ",", langs[l].tag, langs[l].name);
    /* Like Info's size: unknown when something below couldn't be read, never a partial count. */
    if(skipped) strbuf_append(&body, "null");
    else strbuf_appendf(&body, "%llu", w.size[l]);
    strbuf_appendf(&body, ",\"default\":%s}", (int)l == def ? "true" : "false");
    first = 0;
  }
  strbuf_append(&body, "]}");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}
