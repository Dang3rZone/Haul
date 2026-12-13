#include "quit.h"

#include <pthread.h>
#include <stdlib.h>
#include <unistd.h>

#include "http.h"
#include "log.h"
#include "notify.h"
#include "tasks.h"

#define QUIT_STACK (64 * 1024)

static void *
quit(void *unused) {
  (void)unused;
  /* The reply goes out first. */
  sleep(1);
  log_line("Haul quit from the page");
  notify_user("Haul stopped");
  exit(0);
}

enum MHD_Result
api_quit(struct MHD_Connection *conn, const drives_t *drives) {
  strbuf_t body = {0};
  pthread_attr_t attr;
  pthread_t thread;
  int started;

  (void)drives;
  /* Every path starts with "", so this is true while any task is queued or running. */
  if(tasks_busy("", 0)) return http_send_error(conn, MHD_HTTP_CONFLICT, "wait for the tasks to finish, then quit");
  pthread_attr_init(&attr);
  pthread_attr_setstacksize(&attr, QUIT_STACK);
  started = !pthread_create(&thread, &attr, quit, NULL);
  pthread_attr_destroy(&attr);
  if(!started) return http_send_error(conn, MHD_HTTP_INTERNAL_SERVER_ERROR, "couldn't stop Haul");
  pthread_detach(thread);
  strbuf_append(&body, "{\"ok\":true}");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}
