/* Throwaway probe for #177, never merged: how a payload launches a title on the console and what a failed
 * launch returns. POST /api/probe/launch?id= calls sceLncUtilLaunchApp (sceSystemServiceLaunchApp with
 * fn=system) for the foreground user, or the user given as `user=` in hex. When the first call fails it runs
 * sceLncUtilInitialize and tries once more. */
#include "probe.h"

#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#ifdef __PROSPERO__
#include <ps5/kernel.h>
#endif

#include "http.h"
#include "json.h"

/* Four capitals and five digits. */
static int
title_shaped(const char *id) {
  if(!id || strlen(id) != 9) return 0;
  for(int i = 0; i < 9; i++) {
    if(i < 4 ? (id[i] < 'A' || id[i] > 'Z') : (id[i] < '0' || id[i] > '9')) return 0;
  }
  return 1;
}

#ifdef __PROSPERO__
typedef struct {
  uint32_t size;
  uint32_t user;
  uint32_t opt;
  uint64_t crash_report;
  uint64_t flags;
} launch_param_t;

int sceLncUtilInitialize(void);
int sceLncUtilLaunchApp(const char *id, const char *argv[], launch_param_t *param);
int sceSystemServiceLaunchApp(const char *id, const char *argv[], launch_param_t *param);

/* Looked up at runtime, so a library Haul's process lacks answers an error instead of stopping Haul. */
static void *
user_fn(const char *name) {
  uint32_t handle;

  if(kernel_dynlib_handle(-1, "libSceUserService.sprx", &handle)) return 0;
  return (void *)kernel_dynlib_dlsym(-1, handle, name);
}
#endif

enum MHD_Result
api_probe_launch(struct MHD_Connection *conn, const drives_t *drives) {
  const char *id = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "id");
  const char *fn = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "fn");
  const char *user = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "user");
  strbuf_t out = {0};

  (void)drives;
  if(!title_shaped(id)) return http_send_error(conn, MHD_HTTP_BAD_REQUEST, "bad id");
#ifdef __PROSPERO__
  {
    int system = fn && !strcmp(fn, "system");
    int (*launch)(const char *, const char *[], launch_param_t *) = system ? sceSystemServiceLaunchApp : sceLncUtilLaunchApp;
    launch_param_t param = {sizeof(param), 0, 0, 0, 0};
    int user_init = 0, user_code = 0, code;
    struct timespec start, end;

    if(user) {
      param.user = strtoul(user, 0, 16);
    } else {
      int (*init_user)(void *) = user_fn("sceUserServiceInitialize");
      int (*get_user)(uint32_t *) = user_fn("sceUserServiceGetForegroundUser");

      if(!init_user || !get_user) {
        return http_send_error(conn, MHD_HTTP_NOT_IMPLEMENTED, "sceUserService not resolved, pass user=");
      }
      user_init = init_user(0);
      user_code = get_user(&param.user);
    }
    clock_gettime(CLOCK_MONOTONIC, &start);
    code = launch(id, 0, &param);
    clock_gettime(CLOCK_MONOTONIC, &end);
    strbuf_appendf(&out, "{\"id\":\"%s\",\"fn\":\"%s\",\"user\":\"0x%08x\",\"userInit\":\"0x%08x\","
                   "\"userCode\":\"0x%08x\",\"code\":\"0x%08x\",\"ms\":%lld", id, system ? "system" : "lnc",
                   param.user, (unsigned)user_init, (unsigned)user_code, (unsigned)code,
                   (long long)(end.tv_sec - start.tv_sec) * 1000 + (end.tv_nsec - start.tv_nsec) / 1000000);
    if(code < 0) {
      int init = sceLncUtilInitialize();

      strbuf_appendf(&out, ",\"initCode\":\"0x%08x\",\"retryCode\":\"0x%08x\"", (unsigned)init,
                     (unsigned)launch(id, 0, &param));
    }
    strbuf_append(&out, "}");
  }
  return http_send_json(conn, MHD_HTTP_OK, &out);
#else
  (void)fn;
  (void)user;
  (void)out;
  return http_send_error(conn, MHD_HTTP_NOT_FOUND, "PS5 only");
#endif
}
