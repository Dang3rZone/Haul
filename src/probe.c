/* Throwaway probe for #48, never merged: what the loader answers, and what the console's uninstall call
 * removes. GET /api/probe/loader?route=version|games|games/info[&id=] relays {} (or {"title_id"}) to the
 * loader. POST /api/probe/uninstall?id= calls sceAppInstUtilAppUnInstall, refusing Haul's own tile and
 * any title with app.pkg on any drive. */
#include "probe.h"

#include <limits.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

#ifdef __PROSPERO__
#include <ps5/kernel.h>
#endif

#include "http.h"
#include "json.h"

/* Four capitals and five digits: the only IDs the uninstall probe takes. */
static int
title_shaped(const char *id) {
  if(!id || strlen(id) != 9) return 0;
  for(int i = 0; i < 9; i++) {
    if(i < 4 ? (id[i] < 'A' || id[i] > 'Z') : (id[i] < '0' || id[i] > '9')) return 0;
  }
  return 1;
}

enum MHD_Result
api_probe_loader(struct MHD_Connection *conn, const drives_t *drives) {
  const char *route = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "route");
  const char *id = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "id");
  char body[64], request[512];
  strbuf_t reply = {0}, out = {0};
  const char *answer;

  (void)drives;
  if(!route || (strcmp(route, "version") && strcmp(route, "games") && strcmp(route, "games/info"))) {
    return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "route: version, games or games/info");
  }
  if(id && !title_shaped(id)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad id");
  snprintf(body, sizeof(body), id ? "{\"title_id\":\"%s\"}" : "{}", id);
  snprintf(request, sizeof(request), "POST /api/v1/%s HTTP/1.0\r\nHost: 127.0.0.1\r\n"
           "Content-Type: application/json\r\nContent-Length: %zu\r\n\r\n%s", route, strlen(body), body);
  answer = http_local(10101, "HAUL_LOADER_PORT", request, 5, &reply);
  if(!answer) {
    strbuf_free(&reply);
    return http_send_error(conn, MHD_HTTP_BAD_GATEWAY, "no loader answer");
  }
  strbuf_append(&out, answer);
  strbuf_free(&reply);
  return http_send_json(conn, MHD_HTTP_OK, &out);
}

enum MHD_Result
api_probe_uninstall(struct MHD_Connection *conn, const drives_t *drives) {
  const char *id = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "id");
  strbuf_t out = {0};

  if(!title_shaped(id)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad id");
  if(!strcmp(id, "HAUL00001")) return http_send_error(conn, MHD_HTTP_CONFLICT, "Haul's own tile");
  for(size_t i = 0; i < drives->count; i++) {
    char pkg[PATH_MAX];
    struct stat st;

    snprintf(pkg, sizeof(pkg), "%s/%s/app.pkg", drives->drive[i].apps, id);
    if(!lstat(pkg, &st)) return http_send_error(conn, MHD_HTTP_CONFLICT, "a real install: has app.pkg");
  }
#ifdef __PROSPERO__
  {
    int (*uninstall)(const char *) = 0;
    uint32_t handle;

    if(!kernel_dynlib_handle(-1, "libSceAppInstUtil.sprx", &handle)) {
      uninstall = (void *)kernel_dynlib_resolve(-1, handle, "Sx4TTyrQccE");
    }
    if(!uninstall) return http_send_error(conn, MHD_HTTP_NOT_IMPLEMENTED, "sceAppInstUtilAppUnInstall not resolved");
    strbuf_appendf(&out, "{\"code\":\"0x%08x\"}", (unsigned)uninstall(id));
  }
  return http_send_json(conn, MHD_HTTP_OK, &out);
#else
  (void)out;
  return http_send_error(conn, MHD_HTTP_NOT_FOUND, "PS5 only");
#endif
}
