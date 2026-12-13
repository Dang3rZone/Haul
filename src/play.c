/* Play (#177): starts a game the way its home screen tile does. A launch goes by title ID, so the console
 * starts its install or the copy a loader mounted, whichever copy the page showed Play on. */
#include "play.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "http.h"
#include "json.h"
#include "log.h"
#include "running.h"

#define LAUNCH_ANOTHER_RUNNING 0x80940010u
#define LAUNCH_ALREADY_RUNNING 0x8094000cu
#define LAUNCH_NOT_FOUND 0x80940031u
#define LAUNCH_NOT_MOUNTED 0x80940033u

#ifdef __PROSPERO__
typedef struct {
  uint32_t size;
  uint32_t user;
  uint32_t options;
  uint64_t crash_report;
  uint64_t check_flags;
} launch_param_t;

int sceLncUtilLaunchApp(const char *title_id, const char *argv[], launch_param_t *param);
int sceUserServiceInitialize(void *param);
int sceUserServiceGetForegroundUser(uint32_t *user);

/* The signed-in user, asked at every launch since Haul can start at boot before anyone signs in. 0 when
 * nobody is: a game started for no user opens and closes at once. */
unsigned
play_user(void) {
  uint32_t user;

  sceUserServiceInitialize(0); /* answers "already initialized" after the first call */
  if(sceUserServiceGetForegroundUser(&user) || user == UINT32_MAX) return 0;
  return user;
}

static uint32_t
launch(const char *title_id, uint32_t user) {
  launch_param_t param = {sizeof(param), user, 0, 0, 0};

  return (uint32_t)sceLncUtilLaunchApp(title_id, 0, &param);
}
#else
unsigned
play_user(void) {
  const char *user = getenv("HAUL_USER");

  return user ? (unsigned)strtoul(user, 0, 10) : 1;
}

/* The tests' stand-in: notes the title ID in the file HAUL_LAUNCH names, and answers HAUL_LAUNCH_CODE (hex). */
static uint32_t
launch(const char *title_id, uint32_t user) {
  const char *file = getenv("HAUL_LAUNCH"), *code = getenv("HAUL_LAUNCH_CODE");
  FILE *f = file ? fopen(file, "a") : 0;

  (void)user;
  if(f) {
    fprintf(f, "%s\n", title_id);
    fclose(f);
  }
  return code ? (uint32_t)strtoul(code, 0, 16) : 0x19;
}
#endif

/* Four capitals and five digits, not Haul's own tile or a system app. */
static int
playable_id(const char *id) {
  if(!id || strlen(id) != 9 || !strcmp(id, "HAUL00001") || !strncmp(id, "NPXS", 4)) return 0;
  for(int i = 0; i < 9; i++) {
    if(i < 4 ? (id[i] < 'A' || id[i] > 'Z') : (id[i] < '0' || id[i] > '9')) return 0;
  }
  return 1;
}

/* One log line per launch, then {"started":true}, or {"error"} with the running title ID when one is given. */
static enum MHD_Result
answer(struct MHD_Connection *conn, unsigned int status, const char *id, const char *message, const char *running) {
  strbuf_t body = {0};

  log_line("play %s: %s", id ? id : "", message);
  if(status == MHD_HTTP_OK) {
    strbuf_append(&body, "{\"started\":true}");
  } else {
    strbuf_append(&body, "{\"error\":");
    strbuf_append_json_string(&body, message);
    if(running) {
      strbuf_append(&body, ",\"titleId\":");
      strbuf_append_json_string(&body, running);
    }
    strbuf_append(&body, "}");
  }
  return http_send_json(conn, status, &body);
}

enum MHD_Result
api_play(struct MHD_Connection *conn, const drives_t *drives) {
  const char *id = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "id");
  const char *replace = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "replace");
  int replacing = replace && !strcmp(replace, "1");
  running_t running;
  uint32_t user, code;
  char failed[48];

  (void)drives;
  if(!playable_id(id)) return answer(conn, MHD_HTTP_BAD_REQUEST, id, "not a game's title ID", 0);
  running_read(&running);
  if(!strcmp(running.title_id, id)) return answer(conn, MHD_HTTP_CONFLICT, id, "already running", 0);
  /* The console closes a running game to start another, so the page asks first. */
  if(running.title_id[0] && !replacing) {
    return answer(conn, MHD_HTTP_CONFLICT, id, "another game is running", running.title_id);
  }
  if(!(user = play_user())) return answer(conn, MHD_HTTP_CONFLICT, id, "nobody is signed in", 0);
  code = launch(id, user);
  /* A positive answer is the new app's ID. With another game running the call answers an error, yet the
   * console closes that game and starts this one. */
  if(!(code & 0x80000000u) || (replacing && code == LAUNCH_ANOTHER_RUNNING)) return answer(conn, MHD_HTTP_OK, id, "started", 0);
  if(code == LAUNCH_NOT_MOUNTED) return answer(conn, MHD_HTTP_CONFLICT, id, "waiting for the loader", 0);
  if(code == LAUNCH_ALREADY_RUNNING) return answer(conn, MHD_HTTP_CONFLICT, id, "already running", 0);
  if(code == LAUNCH_NOT_FOUND) return answer(conn, MHD_HTTP_NOT_FOUND, id, "the console has no game with this title ID", 0);
  snprintf(failed, sizeof(failed), "couldn't start it (0x%08x)", (unsigned)code);
  return answer(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, id, failed, 0);
}
