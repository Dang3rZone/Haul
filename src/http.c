#include "http.h"

#include <arpa/inet.h>
#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

#include "assets.h"
#include "drives.h"
#include "files.h"
#include "games.h"
#include "install.h"
#include "klog.h"
#include "lang.h"
#include "library.h"
#include "repack.h"
#include "launcher.h"
#include "loader.h"
#include "log.h"
#include "pins.h"
#include "play.h"
#include "probe.h"
#include "quit.h"
#include "running.h"
#include "tasks.h"
#include "uninstall.h"
#include "update.h"

#define LOCAL_REPLY_MAX (8 * 1024 * 1024)

static unsigned short bound;

/* `drives` is read once for the request when the route needs it, else NULL. */
typedef enum MHD_Result (*handler_t)(struct MHD_Connection *conn, const drives_t *drives);

typedef struct {
  const char *method;
  const char *url;
  handler_t handler;
  int drives;
} route_t;

static enum MHD_Result
api_version(struct MHD_Connection *conn, const drives_t *drives) {
  strbuf_t body = {0};

  strbuf_appendf(&body, "{\"name\":\"Haul\",\"version\":\"%s\"}", HAUL_VERSION);
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

static const route_t routes[] = {
  {MHD_HTTP_METHOD_GET, "/api/version", api_version, 0},
  {MHD_HTTP_METHOD_GET, "/api/probe/tone", api_probe_tone, 0},
  {MHD_HTTP_METHOD_GET, "/api/drives", api_drives, 1},
  {MHD_HTTP_METHOD_GET, "/api/games", api_games, 1},
  {MHD_HTTP_METHOD_GET, "/api/running", api_running, 0},
  {MHD_HTTP_METHOD_POST, "/api/play", api_play, 0},
  {MHD_HTTP_METHOD_GET, "/api/size", api_size, 1},
  {MHD_HTTP_METHOD_GET, "/api/icon", api_icon, 1},
  {MHD_HTTP_METHOD_GET, "/api/files", api_files, 1},
  {MHD_HTTP_METHOD_GET, "/api/files/info", api_files_info, 1},
  {MHD_HTTP_METHOD_GET, "/api/files/search", api_files_search, 1},
  {MHD_HTTP_METHOD_GET, "/api/files/languages", api_files_languages, 1},
  {MHD_HTTP_METHOD_GET, "/api/files/read", api_files_read, 0},
  {MHD_HTTP_METHOD_GET, "/api/files/download", api_files_download, 1},
  {MHD_HTTP_METHOD_GET, "/api/files/upload", api_upload_check, 1},
  {MHD_HTTP_METHOD_POST, "/api/files/mkdir", api_files_mkdir, 1},
  {MHD_HTTP_METHOD_POST, "/api/files/rename", api_files_rename, 1},
  {MHD_HTTP_METHOD_POST, "/api/files/delete", api_files_delete, 1},
  {MHD_HTTP_METHOD_POST, "/api/files/copy", api_files_copy, 1},
  {MHD_HTTP_METHOD_POST, "/api/files/move", api_files_move, 1},
  {MHD_HTTP_METHOD_POST, "/api/files/languages/remove", api_languages_remove, 1},
  {MHD_HTTP_METHOD_POST, "/api/files/languages/restore", api_languages_restore, 1},
  {MHD_HTTP_METHOD_POST, "/api/files/languages/confirm", api_languages_confirm, 1},
  {MHD_HTTP_METHOD_POST, "/api/move", api_move, 1},
  {MHD_HTTP_METHOD_GET, "/api/loader", api_loader, 0},
  {MHD_HTTP_METHOD_GET, "/api/leftovers", api_leftovers, 1},
  {MHD_HTTP_METHOD_POST, "/api/leftovers/clean", api_leftovers_clean, 1},
  {MHD_HTTP_METHOD_POST, "/api/uninstall", api_uninstall, 1},
  {MHD_HTTP_METHOD_POST, "/api/install", api_install, 1},
  {MHD_HTTP_METHOD_GET, "/api/install/pkg", api_install_pkg, 0},
  {MHD_HTTP_METHOD_GET, "/api/diagnostics", api_diagnostics, 1},
  {MHD_HTTP_METHOD_GET, "/api/log", api_log, 0},
  {MHD_HTTP_METHOD_GET, "/api/klog", api_klog, 0},
  {MHD_HTTP_METHOD_GET, "/api/pins", api_pins, 0},
  {MHD_HTTP_METHOD_POST, "/api/pins/add", api_pins_add, 1},
  {MHD_HTTP_METHOD_POST, "/api/pins/remove", api_pins_remove, 0},
  {MHD_HTTP_METHOD_GET, "/api/tasks", api_tasks, 0},
  {MHD_HTTP_METHOD_POST, "/api/tasks/cancel", api_task_cancel, 0},
  {MHD_HTTP_METHOD_POST, "/api/update", api_update, 0},
  {MHD_HTTP_METHOD_POST, "/api/quit", api_quit, 0},
  {MHD_HTTP_METHOD_GET, "/api/library", api_library, 0},
  {MHD_HTTP_METHOD_POST, "/api/library/test", api_library_test, 0},
  {MHD_HTTP_METHOD_POST, "/api/library/save", api_library_save, 0},
  {MHD_HTTP_METHOD_POST, "/api/library/remove", api_library_remove, 0},
  {MHD_HTTP_METHOD_GET, "/api/library/games", api_library_games, 0},
  {MHD_HTTP_METHOD_GET, "/api/library/size", api_library_size, 0},
  {MHD_HTTP_METHOD_GET, "/api/library/icon", api_library_icon, 0},
};

const char *
http_local(unsigned short port, const char *port_env, const char *request, int timeout, strbuf_t *reply) {
  struct sockaddr_in addr = {0};
  struct timeval wait = {timeout, 0};
  char chunk[4096];
  const char *body;
  ssize_t n;
  int fd = socket(AF_INET, SOCK_STREAM, 0);

#ifndef __PROSPERO__
  if(getenv(port_env)) port = (unsigned short)atoi(getenv(port_env));
#else
  (void)port_env;
#endif
  if(fd < 0) return NULL;
  addr.sin_family = AF_INET;
  addr.sin_port = htons(port);
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &wait, sizeof(wait));
  setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &wait, sizeof(wait));
  if(connect(fd, (struct sockaddr *)&addr, sizeof(addr)) || send(fd, request, strlen(request), 0) != (ssize_t)strlen(request)) {
    close(fd);
    return NULL;
  }
  while(reply->len < LOCAL_REPLY_MAX && (n = recv(fd, chunk, sizeof(chunk) - 1, 0)) > 0) {
    chunk[n] = 0;
    strbuf_append(reply, chunk);
  }
  close(fd);
  if(reply->failed || !reply->data || reply->len >= LOCAL_REPLY_MAX || !(body = strstr(reply->data, "\r\n\r\n"))) return NULL;
  return body + 4;
}

static enum MHD_Result
send_body(struct MHD_Connection *conn, unsigned int status, strbuf_t *body, const char *type) {
  struct MHD_Response *resp;
  enum MHD_Result ret;

  if(body->failed || !body->data) {
    strbuf_free(body);
    return MHD_NO;
  }
  resp = MHD_create_response_from_buffer(body->len, body->data, MHD_RESPMEM_MUST_FREE);
  if(!resp) {
    strbuf_free(body);
    return MHD_NO;
  }
  MHD_add_response_header(resp, MHD_HTTP_HEADER_CONTENT_TYPE, type);
  MHD_add_response_header(resp, MHD_HTTP_HEADER_CACHE_CONTROL, "no-store");
  ret = MHD_queue_response(conn, status, resp);
  MHD_destroy_response(resp);
  return ret;
}

enum MHD_Result
http_send_json(struct MHD_Connection *conn, unsigned int status, strbuf_t *body) {
  return send_body(conn, status, body, "application/json");
}

enum MHD_Result
http_send_text(struct MHD_Connection *conn, strbuf_t *body) {
  return send_body(conn, MHD_HTTP_OK, body, "text/plain; charset=utf-8");
}

enum MHD_Result
http_send_png(struct MHD_Connection *conn, void *data, size_t len) {
  struct MHD_Response *resp = MHD_create_response_from_buffer(len, data, MHD_RESPMEM_MUST_FREE);
  enum MHD_Result ret;

  if(!resp) {
    free(data);
    return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
  }
  MHD_add_response_header(resp, MHD_HTTP_HEADER_CONTENT_TYPE, "image/png");
  MHD_add_response_header(resp, MHD_HTTP_HEADER_CACHE_CONTROL, "max-age=3600");
  ret = MHD_queue_response(conn, MHD_HTTP_OK, resp);
  MHD_destroy_response(resp);
  return ret;
}

enum MHD_Result
http_send_error(struct MHD_Connection *conn, unsigned int status, const char *message) {
  const char *path = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "path");
  const char *dest = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "dest");
  strbuf_t body = {0};

  /* Only Haul's own POSTs send X-Haul, so this logs refused and failed actions but no GET. */
  if(MHD_lookup_connection_value(conn, MHD_HEADER_KIND, "X-Haul")) {
    log_line("%s %s%s%s: %s", status >= 500 ? "failed" : "refused", path ? path : "", dest ? " -> " : "", dest ? dest : "", message);
  }
  strbuf_append(&body, "{\"error\":");
  strbuf_append_json_string(&body, message);
  strbuf_append(&body, "}");
  return http_send_json(conn, status, &body);
}

/* Serves the embedded UI. Built files under /assets/ have hashed names, so they can be cached for good. */
static enum MHD_Result
serve_asset(struct MHD_Connection *conn, const char *url) {
  struct MHD_Response *resp;
  enum MHD_Result ret;

  if(!strcmp(url, "/")) url = "/index.html";
  for(size_t i = 0; i < assets_count; i++) {
    if(strcmp(url, assets[i].path)) continue;
    resp = MHD_create_response_from_buffer(assets[i].size, (void *)assets[i].data, MHD_RESPMEM_PERSISTENT);
    if(!resp) return MHD_NO;
    MHD_add_response_header(resp, MHD_HTTP_HEADER_CONTENT_TYPE, assets[i].type);
    MHD_add_response_header(resp, MHD_HTTP_HEADER_CACHE_CONTROL,
                            strncmp(url, "/assets/", 8) ? "no-store" : "max-age=31536000, immutable");
    ret = MHD_queue_response(conn, MHD_HTTP_OK, resp);
    MHD_destroy_response(resp);
    return ret;
  }
  if(!strcmp(url, "/favicon.png")) {
    const unsigned char *icon;
    size_t size;

    /* The tab icon is the tile's icon0.png, so the picture is stored once. */
    if(!launcher_icon(&icon, &size) &&
       (resp = MHD_create_response_from_buffer(size, (void *)icon, MHD_RESPMEM_PERSISTENT))) {
      MHD_add_response_header(resp, MHD_HTTP_HEADER_CONTENT_TYPE, "image/png");
      MHD_add_response_header(resp, MHD_HTTP_HEADER_CACHE_CONTROL, "max-age=86400");
      ret = MHD_queue_response(conn, MHD_HTTP_OK, resp);
      MHD_destroy_response(resp);
      return ret;
    }
  }
  return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
}

/* Haul is reached by IP or as localhost (the tile). Any other Host means a page on some other site
 * pointed its own domain at the console (DNS rebinding), so it could read and change things. */
static int
host_allowed(const char *host) {
  char name[64];
  const char *colon;
  struct in_addr v4;
  struct in6_addr v6;
  size_t len;

  if(!host) return 1;
  if(host[0] == '[') {
    const char *end = strchr(host, ']');
    if(!end || (size_t)(end - host - 1) >= sizeof(name)) return 0;
    snprintf(name, sizeof(name), "%.*s", (int)(end - host - 1), host + 1);
    return inet_pton(AF_INET6, name, &v6) == 1 && (!end[1] || end[1] == ':');
  }
  colon = strchr(host, ':');
  len = colon ? (size_t)(colon - host) : strlen(host);
  if(len >= sizeof(name)) return 0;
  snprintf(name, sizeof(name), "%.*s", (int)len, host);
  return !strcasecmp(name, "localhost") || inet_pton(AF_INET, name, &v4) == 1;
}

static enum MHD_Result
on_request(void *cls, struct MHD_Connection *conn, const char *url, const char *method,
           const char *version, const char *upload_data, size_t *upload_data_size,
           void **con_cls) {
  int url_known = 0;

  (void)cls;
  (void)version;
  if(!host_allowed(MHD_lookup_connection_value(conn, MHD_HEADER_KIND, MHD_HTTP_HEADER_HOST))) {
    return http_send_error(conn, MHD_HTTP_FORBIDDEN, "open Haul by the console's IP address");
  }
  /* A custom header can't be sent by another site's page without a CORS preflight, which Haul never
   * answers, so every change has to come from Haul's own page. */
  if(!strcmp(method, MHD_HTTP_METHOD_POST) && !MHD_lookup_connection_value(conn, MHD_HEADER_KIND, "X-Haul")) {
    return http_send_error(conn, MHD_HTTP_FORBIDDEN, "missing X-Haul header");
  }
  /* The only request with a body, read as it arrives. */
  if(!strcmp(url, "/api/files/upload") && !strcmp(method, MHD_HTTP_METHOD_POST)) {
    return tasks_upload(conn, upload_data, upload_data_size, con_cls);
  }
  for(size_t i = 0; i < sizeof(routes) / sizeof(routes[0]); i++) {
    if(strcmp(url, routes[i].url)) continue;
    url_known = 1;
    if(!strcmp(method, routes[i].method)) {
      drives_t *drives = routes[i].drives ? drives_read() : NULL;
      enum MHD_Result ret;

      if(routes[i].drives && !drives) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "out of memory");
      ret = routes[i].handler(conn, drives);
      free(drives);
      return ret;
    }
  }
  if(url_known) return http_send_error(conn, MHD_HTTP_METHOD_NOT_ALLOWED, "method not allowed");
  if(strncmp(url, "/api/", 5) && !strcmp(method, MHD_HTTP_METHOD_GET)) return serve_asset(conn, url);
  return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
}

/* Called when a request ends. Only an unfinished upload still holds state then. */
static void
on_completed(void *cls, struct MHD_Connection *conn, void **con_cls, enum MHD_RequestTerminationCode toe) {
  (void)cls;
  (void)conn;
  (void)toe;
  tasks_upload_lost(con_cls);
}

int
http_start(unsigned short port, unsigned short *bound_port) {
  struct MHD_Daemon *daemon;
  const union MHD_DaemonInfo *info;

  daemon = MHD_start_daemon(MHD_USE_INTERNAL_POLLING_THREAD | MHD_USE_THREAD_PER_CONNECTION,
                            port, NULL, NULL, &on_request, NULL,
                            MHD_OPTION_NOTIFY_COMPLETED, &on_completed, NULL,
#ifndef __PROSPERO__
                            /* Same small thread stack as on the console, so Linux tests catch a request
                             * that puts too much on the stack instead of crashing only on the PS5. */
                            MHD_OPTION_THREAD_STACK_SIZE, (size_t)(64 * 1024),
#endif
                            MHD_OPTION_END);
  if(!daemon) return -1;
  info = MHD_get_daemon_info(daemon, MHD_DAEMON_INFO_BIND_PORT);
  *bound_port = bound = info ? info->port : port;
  return 0;
}

unsigned short
http_port(void) {
  return bound;
}
