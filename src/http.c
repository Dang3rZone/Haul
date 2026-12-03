#include "http.h"

#include <stdlib.h>
#include <string.h>

#include "drives.h"
#include "games.h"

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
  return http_send_error(conn, MHD_HTTP_NOT_FOUND, "not found");
}

int
http_start(unsigned short port, unsigned short *bound_port) {
  struct MHD_Daemon *daemon;
  const union MHD_DaemonInfo *info;

  daemon = MHD_start_daemon(MHD_USE_INTERNAL_POLLING_THREAD | MHD_USE_THREAD_PER_CONNECTION,
                            port, NULL, NULL, &on_request, NULL, MHD_OPTION_END);
  if(!daemon) return -1;
  info = MHD_get_daemon_info(daemon, MHD_DAEMON_INFO_BIND_PORT);
  *bound_port = info ? info->port : port;
  return 0;
}
