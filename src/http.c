#include "http.h"

#include <stdlib.h>
#include <string.h>

#include "assets.h"
#include "drives.h"
#include "files.h"
#include "games.h"
#include "launcher.h"
#include "tasks.h"

typedef enum MHD_Result (*handler_t)(struct MHD_Connection *conn);

typedef struct {
  const char *method;
  const char *url;
  handler_t handler;
} route_t;

static enum MHD_Result
api_version(struct MHD_Connection *conn) {
  strbuf_t body = {0};

  strbuf_appendf(&body, "{\"name\":\"Haul\",\"version\":\"%s\"}", HAUL_VERSION);
  return http_send_json(conn, MHD_HTTP_OK, &body);
}

static const route_t routes[] = {
  {MHD_HTTP_METHOD_GET, "/api/version", api_version},
  {MHD_HTTP_METHOD_GET, "/api/drives", api_drives},
  {MHD_HTTP_METHOD_GET, "/api/games", api_games},
  {MHD_HTTP_METHOD_GET, "/api/size", api_size},
  {MHD_HTTP_METHOD_GET, "/api/icon", api_icon},
  {MHD_HTTP_METHOD_GET, "/api/files", api_files},
  {MHD_HTTP_METHOD_GET, "/api/files/size", api_files_size},
  {MHD_HTTP_METHOD_GET, "/api/files/read", api_files_read},
  {MHD_HTTP_METHOD_POST, "/api/files/mkdir", api_files_mkdir},
  {MHD_HTTP_METHOD_POST, "/api/files/rename", api_files_rename},
  {MHD_HTTP_METHOD_POST, "/api/files/delete", api_files_delete},
  {MHD_HTTP_METHOD_POST, "/api/files/copy", api_files_copy},
  {MHD_HTTP_METHOD_POST, "/api/move", api_move},
  {MHD_HTTP_METHOD_GET, "/api/tasks", api_tasks},
  {MHD_HTTP_METHOD_POST, "/api/tasks/cancel", api_task_cancel},
};

enum MHD_Result
http_send_json(struct MHD_Connection *conn, unsigned int status, strbuf_t *body) {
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
  MHD_add_response_header(resp, MHD_HTTP_HEADER_CONTENT_TYPE, "application/json");
  MHD_add_response_header(resp, MHD_HTTP_HEADER_CACHE_CONTROL, "no-store");
  ret = MHD_queue_response(conn, status, resp);
  MHD_destroy_response(resp);
  return ret;
}

enum MHD_Result
http_send_error(struct MHD_Connection *conn, unsigned int status, const char *message) {
  strbuf_t body = {0};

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

static enum MHD_Result
on_request(void *cls, struct MHD_Connection *conn, const char *url, const char *method,
           const char *version, const char *upload_data, size_t *upload_data_size,
           void **con_cls) {
  int url_known = 0;

  (void)cls;
  (void)version;
  (void)upload_data;
  (void)upload_data_size;
  (void)con_cls;
  for(size_t i = 0; i < sizeof(routes) / sizeof(routes[0]); i++) {
    if(strcmp(url, routes[i].url)) continue;
    url_known = 1;
    if(!strcmp(method, routes[i].method)) return routes[i].handler(conn);
  }
  if(url_known) return http_send_error(conn, MHD_HTTP_METHOD_NOT_ALLOWED, "method not allowed");
  if(strncmp(url, "/api/", 5) && !strcmp(method, MHD_HTTP_METHOD_GET)) return serve_asset(conn, url);
  return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
}

int
http_start(unsigned short port, unsigned short *bound_port) {
  struct MHD_Daemon *daemon;
  const union MHD_DaemonInfo *info;

  daemon = MHD_start_daemon(MHD_USE_INTERNAL_POLLING_THREAD | MHD_USE_THREAD_PER_CONNECTION,
                            port, NULL, NULL, &on_request, NULL,
#ifndef __PROSPERO__
                            /* Same small thread stack as on the console, so Linux tests catch a request
                             * that puts too much on the stack instead of crashing only on the PS5. */
                            MHD_OPTION_THREAD_STACK_SIZE, (size_t)(64 * 1024),
#endif
                            MHD_OPTION_END);
  if(!daemon) return -1;
  info = MHD_get_daemon_info(daemon, MHD_DAEMON_INFO_BIND_PORT);
  *bound_port = info ? info->port : port;
  return 0;
}
