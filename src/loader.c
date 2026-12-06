/* Asks the game loader running on the console which games it registered. Loaders answer
 * POST /api/v1/games on 127.0.0.1:10101 (loopback only) with {"games":[{"path":...},...]}, where path is
 * the game's folder, image or installed app.pkg. No loader, a timeout or an answer that can't be read
 * all mean "not registered", so they never get in the way. */
#include "loader.h"

#include <arpa/inet.h>
#include <limits.h>
#include <netinet/in.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

#include "files.h"
#include "http.h"
#include "json.h"

#define LOADER_PORT 10101
#define REPLY_MAX (8 * 1024 * 1024)

static unsigned short
loader_port(void) {
#ifndef __PROSPERO__
  const char *port = getenv("HAUL_LOADER_PORT");
  if(port) return (unsigned short)atoi(port);
#endif
  return LOADER_PORT;
}

/* Reads the loader's whole reply, headers included, into `reply`. -1 when none came or it was too big. */
static int
ask(strbuf_t *reply) {
  static const char request[] = "POST /api/v1/games HTTP/1.0\r\nHost: 127.0.0.1\r\n"
                                "Content-Type: application/json\r\nContent-Length: 2\r\n\r\n{}";
  struct sockaddr_in addr = {0};
  struct timeval timeout = {2, 0};
  char chunk[4096];
  ssize_t n;
  int fd = socket(AF_INET, SOCK_STREAM, 0);

  if(fd < 0) return -1;
  addr.sin_family = AF_INET;
  addr.sin_port = htons(loader_port());
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout));
  setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout));
  if(connect(fd, (struct sockaddr *)&addr, sizeof(addr)) ||
     send(fd, request, sizeof(request) - 1, 0) != (ssize_t)sizeof(request) - 1) {
    close(fd);
    return -1;
  }
  while(reply->len < REPLY_MAX && (n = recv(fd, chunk, sizeof(chunk) - 1, 0)) > 0) {
    chunk[n] = 0;
    strbuf_append(reply, chunk);
  }
  close(fd);
  return reply->failed || !reply->data || reply->len >= REPLY_MAX ? -1 : 0;
}

/* True when `game` is `path` or inside it. The loader may name /data by its /user/data alias. */
static int
covers(const char *path, const char *game) {
  size_t len = strlen(path);

  if(!strncmp(game, "/user/data/", 11)) game += 5;
  return !strncmp(game, path, len) && (game[len] == 0 || game[len] == '/');
}

/* The loader's game list: its reply from the "games" key on, or NULL. */
static const char *
games(strbuf_t *reply) {
  const char *p;

  if(ask(reply) || strncmp(reply->data, "HTTP/1.", 7) || strncmp(reply->data + 8, " 200", 4) ||
     !(p = strstr(reply->data, "\r\n\r\n"))) return NULL;
  return strstr(p, "\"games\"");
}

int
loader_answers(void) {
  strbuf_t reply = {0};
  int answers = games(&reply) != NULL;

  strbuf_free(&reply);
  return answers;
}

int
loader_mounted(const char *title_id, char *path, size_t size) {
  strbuf_t reply = {0};
  const char *p = games(&reply);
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

static int
registered(const char *path) {
  strbuf_t reply = {0};
  const char *p = games(&reply);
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
