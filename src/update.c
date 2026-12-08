/* Self-update through the payload manager's local API on 127.0.0.1:8084 (API level 1). Haul's catalog id is
 * "haul", from the payloads.json every release carries. The manager checks the download's SHA-256 against
 * the catalog. */
#include "update.h"

#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "http.h"
#include "json.h"
#include "log.h"
#include "tasks.h"

#define MANAGER_PORT 8084
#define LAUNCH_STACK (64 * 1024)

/* One call to the payload manager. Returns its body when it answers "ok":true. Otherwise NULL, with why in
 * `why`. Refreshing the catalog and updating download from the internet, so the wait is long. */
static const char *
manager(const char *method, const char *call, strbuf_t *reply, char *why, size_t why_size) {
  char request[256];
  char message[200];
  const char *body;

  strbuf_free(reply);
  snprintf(request, sizeof(request),
           "%s /api/v1/%s HTTP/1.0\r\nHost: 127.0.0.1\r\nX-PLDMGR-Request: 1\r\nContent-Length: 0\r\n\r\n", method, call);
  if(!(body = http_local(MANAGER_PORT, "HAUL_MANAGER_PORT", request, 120, reply))) {
    snprintf(why, why_size, "the payload manager isn't answering");
    return NULL;
  }
  if(!strstr(body, "\"ok\":true")) {
    snprintf(why, why_size, "the payload manager said: %s",
             json_string(body, "message", message, sizeof(message)) ? message : "no");
    return NULL;
  }
  return body;
}

/* True when version `a` ("1.2.3" or "v1.2.3") is newer than `b`. A dev build's "-<sha>" is ignored. */
static int
newer(const char *a, const char *b) {
  unsigned x[3] = {0}, y[3] = {0};

  sscanf(a + (*a == 'v'), "%u.%u.%u", &x[0], &x[1], &x[2]);
  sscanf(b + (*b == 'v'), "%u.%u.%u", &y[0], &y[1], &y[2]);
  for(int i = 0; i < 3; i++) {
    if(x[i] != y[i]) return x[i] > y[i];
  }
  return 0;
}

/* True when `text` is in `from`, before `to` (or anywhere after `from` when `to` is NULL). */
static int
has(const char *from, const char *to, const char *text) {
  const char *at = strstr(from, text);

  return at && (!to || at < to);
}

/* Takes the first copy status lists as updatable into `slot`. Each copy's fields run from its "slot" to the
 * next one's. -1 when none, else whether its catalog is stale (the download failed, so it's an old one). */
static int
updatable_slot(const char *body, char *slot, size_t size) {
  const char *p = body;

  while((p = json_string(p, "slot", slot, size))) {
    const char *next = strstr(p, "\"slot\":");

    if(has(p, next, "\"updatable\":true")) return has(p, next, "\"stale\":true");
  }
  return -1;
}

static void *
launch(void *slot) {
  strbuf_t reply = {0};
  char call[160];
  char why[256];

  /* The reply goes out first: the new Haul stops this one as it starts. */
  sleep(1);
  snprintf(call, sizeof(call), "launch?slot=%s", (char *)slot);
  if(!manager("POST", call, &reply, why, sizeof(why))) log_line("update: couldn't start the new version: %s", why);
  strbuf_free(&reply);
  free(slot);
  return NULL;
}

enum MHD_Result
api_update(struct MHD_Connection *conn, const drives_t *drives) {
  strbuf_t reply = {0};
  char why[256];
  char slot[128];
  char version[32] = "";
  char call[160];
  const char *body;
  const char *api;
  pthread_attr_t attr;
  pthread_t thread;
  char *arg;
  int stale, started;

  (void)drives;
  /* Every path starts with "", so this is true while any task is queued or running. */
  if(tasks_busy("", 0)) return http_send_error(conn, MHD_HTTP_CONFLICT, "wait for the tasks to finish, then update");
  if(!(body = manager("GET", "info", &reply, why, sizeof(why)))) goto refuse;
  /* Levels only grow, each adding to the one before, so any level from 1 has what Haul uses. */
  if(!(api = strstr(body, "\"api\":")) || atoi(api + 6) < 1) {
    snprintf(why, sizeof(why), "this payload manager is too old to update Haul");
    goto refuse;
  }
  if(!strstr(body, "\"enabled\":true")) {
    snprintf(why, sizeof(why), "turn on the API in the payload manager's settings");
    goto refuse;
  }
  /* refresh=1 downloads the catalog again, so a release out for less than the manager's 3 hours is seen. */
  if(!(body = manager("GET", "status?id=haul&refresh=1", &reply, why, sizeof(why)))) goto refuse;
  if((stale = updatable_slot(body, slot, sizeof(slot))) < 0) {
    snprintf(why, sizeof(why), "this copy of Haul wasn't installed from its source in the payload manager");
    goto refuse;
  }
  if(stale) {
    snprintf(why, sizeof(why), "the payload manager couldn't check for a new version. Try again later");
    goto refuse;
  }
  snprintf(call, sizeof(call), "update?slot=%s", slot);
  if(!(body = manager("POST", call, &reply, why, sizeof(why)))) goto refuse;
  /* The slot can change in an update. Launch only a newer copy than this one, updated now or before. */
  json_string(body, "slot", slot, sizeof(slot));
  json_string(body, "version", version, sizeof(version));
  if(!newer(version, HAUL_VERSION)) {
    snprintf(why, sizeof(why), "the payload manager hasn't seen the new version yet. Try again in a few minutes");
    goto refuse;
  }
  pthread_attr_init(&attr);
  pthread_attr_setstacksize(&attr, LAUNCH_STACK);
  started = (arg = strdup(slot)) && !pthread_create(&thread, &attr, launch, arg);
  pthread_attr_destroy(&attr);
  if(!started) {
    free(arg);
    snprintf(why, sizeof(why), "couldn't start the new version");
    goto refuse;
  }
  pthread_detach(thread);
  log_line("update %s -> %s: starting it", HAUL_VERSION, version + (*version == 'v'));
  strbuf_free(&reply);
  strbuf_append(&reply, "{\"version\":");
  strbuf_append_json_string(&reply, version + (*version == 'v'));
  strbuf_append(&reply, "}");
  return http_send_json(conn, MHD_HTTP_OK, &reply);

refuse:
  strbuf_free(&reply);
  return http_send_error(conn, MHD_HTTP_CONFLICT, why);
}
