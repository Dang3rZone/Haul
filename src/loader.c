/* Asks the game loader running on the console which games it registered. Loaders answer
 * POST /api/v1/games on 127.0.0.1:10101 (loopback only) with {"games":[{"path":...},...]}, where path is
 * the game's folder, image or installed app.pkg. No loader, a timeout or an answer that can't be read
 * all mean "not registered", so they never get in the way. */
#include "loader.h"

#include <limits.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

#include "drives.h"
#include "files.h"
#include "http.h"
#include "json.h"
#include "log.h"

#define LOADER_PORT 10101

/* The loader may name /data by its /user/data alias. */
static const char *
unalias(const char *path) {
  return strncmp(path, "/user/data/", 11) ? path : path + 5;
}

/* True when `game` is `path` or inside it. */
static int
covers(const char *path, const char *game) {
  size_t len = strlen(path);

  game = unalias(game);
  return !strncmp(game, path, len) && (game[len] == 0 || game[len] == '/');
}

/* Counts `key` in `text`. */
static int
count(const char *text, const char *key) {
  int n = 0;

  while((text = strstr(text, key))) n++, text++;
  return n;
}

/* Logs the loader's answer only when it differs from the last one logged: the running game is polled every
 * 5 s, and a line per call would push everything else out of the log. */
static void
log_answer(const char *games) {
  static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
  static unsigned long last;
  static int logged;
  unsigned long hash = 5381;

  for(const char *p = games; p && *p; p++) hash = hash * 33 + (unsigned char)*p;
  if(!games) hash = 0;
  pthread_mutex_lock(&lock);
  if(!logged || hash != last) {
    if(games) log_line("loader: %d games, %d mounted", count(games, "\"path\":"), count(games, "\"mounted\":true"));
    else log_line("loader: not answering");
    last = hash;
    logged = 1;
  }
  pthread_mutex_unlock(&lock);
}

/* The loader's game list: its reply from the "games" key on, or NULL. */
const char *
loader_games(strbuf_t *reply) {
  static const char request[] = "POST /api/v1/games HTTP/1.0\r\nHost: 127.0.0.1\r\n"
                                "Content-Type: application/json\r\nContent-Length: 2\r\n\r\n{}";
  const char *body = http_local(LOADER_PORT, "HAUL_LOADER_PORT", request, 2, reply);
  const char *games = NULL;

  if(body && !strncmp(reply->data, "HTTP/1.", 7) && !strncmp(reply->data + 8, " 200", 4)) games = strstr(body, "\"games\"");
  log_answer(games);
  return games;
}

int
loader_answers(void) {
  strbuf_t reply = {0};
  int answers = loader_games(&reply) != NULL;

  strbuf_free(&reply);
  return answers;
}

int
loader_mounted(const char *title_id, char *path, size_t size) {
  strbuf_t reply = {0};
  const char *p = loader_games(&reply);
  char key[32] = "\"title_id\":\"";
  int found = 0;

  /* A title ID is 9 characters, so the key fits. */
  strcat(strcat(key, title_id), "\"");
  /* Each game's fields run from its "path" to the next one's. */
  while(!found && p && (p = json_string(p, "path", path, size))) {
    const char *next = strstr(p, "\"path\":"), *id = strstr(p, key), *mounted = strstr(p, "\"mounted\":true");

    found = id && mounted && (!next || (id < next && mounted < next));
  }
  strbuf_free(&reply);
  return found ? 0 : -1;
}

/* The loader's entry for the game at `path`: its fields run from its "path" to the next one's, *end (NULL
 * for the last). NULL when the loader doesn't list it. */
static const char *
entry(const char *list, const char *path, const char **end) {
  char game[PATH_MAX];

  while(list && (list = json_string(list, "path", game, sizeof(game)))) {
    *end = strstr(list, "\"path\":");
    if(covers(path, game)) return list;
  }
  return NULL;
}

int
loader_title_id(const char *list, const char *path, char *title_id) {
  const char *end, *p = entry(list, path, &end), *id = p ? strstr(p, "\"title_id\"") : NULL;

  return id && (!end || id < end) && json_string(id, "title_id", title_id, 16) ? 0 : -1;
}

int
loader_mounted_at(const char *list, const char *path) {
  const char *end, *p = entry(list, path, &end), *mounted = p ? strstr(p, "\"mounted\":true") : NULL;

  return mounted && (!end || mounted < end);
}

int
loader_cache(const char *list, const char *path, const char *title_id, char *cache) {
  const char *end, *p = entry(list, path, &end);
  char data[PATH_MAX], value[PATH_MAX];
  size_t id_len = strlen(title_id), data_len;

  data_len = (size_t)snprintf(data, sizeof(data), "%s/data/", drives_root_prefix());
  /* Every string value that starts like a path, from its key back to the quote before it. */
  for(const char *c = p; c && (c = strstr(c, "\":\"/")) && (!end || c < end); c++) {
    const char *key = c, *v;
    char name[64];
    size_t n;

    while(key > p && key[-1] != '"') key--;
    if(key == p || c - key >= (long)sizeof(name)) continue;
    snprintf(name, sizeof(name), "%.*s", (int)(c - key), key);
    if(!json_string(key - 1, name, value, sizeof(value))) continue;
    v = unalias(value);
    n = strlen(v);
    if(!strncmp(v, data, data_len) && strcmp(v, path) && n > data_len + id_len && v[n - id_len - 1] == '/' &&
       !strcmp(v + n - id_len, title_id) && files_valid_path(v)) {
      snprintf(cache, PATH_MAX, "%s", v);
      return 0;
    }
  }
  return -1;
}

int
loader_copy_left(const char *list, const char *title_id) {
  char game[PATH_MAX], id[16];
  struct stat st;

  /* Only each entry's own path counts: runtime paths like the cache aren't copies of the game. */
  for(const char *p = list; p && (p = json_string(p, "path", game, sizeof(game)));) {
    const char *next = strstr(p, "\"path\":"), *tid = strstr(p, "\"title_id\"");

    if(tid && (!next || tid < next) && json_string(tid, "title_id", id, sizeof(id)) && !strcmp(id, title_id) &&
       !lstat(unalias(game), &st)) return 1;
  }
  return 0;
}

static int
registered(const char *path) {
  strbuf_t reply = {0};
  const char *p = loader_games(&reply);
  char game[PATH_MAX];
  int found = 0;

  while(!found && p && (p = json_string(p, "path", game, sizeof(game)))) found = covers(path, game);
  strbuf_free(&reply);
  return found;
}

enum MHD_Result
api_loader(struct MHD_Connection *conn, const drives_t *drives) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  strbuf_t body = {0};

  if(!path || !files_valid_path(path)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad path");
  strbuf_appendf(&body, "{\"registered\":%s}", registered(path) ? "true" : "false");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}
