#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

#include "http.h"
#include "klog.h"
#include "launcher.h"
#include "log.h"
#include "notify.h"
#include "tasks.h"

#define DEFAULT_PORT 8910

#ifdef __PROSPERO__
#include <stdint.h>
#include <string.h>
#include <sys/syscall.h>
#include <sys/sysctl.h>

#define PROCESS_NAME "haul.elf"

/* Finds another running copy by thread name. Based on main.c from
 * ps5-web-file-manager by owendswang (GPL-3.0). */
static pid_t
find_other_instance(void) {
  int mib[4] = {1, 14, 8, 0};
  pid_t self = getpid();
  pid_t found = -1;
  size_t size;
  uint8_t *buf;

  if(sysctl(mib, 4, NULL, &size, NULL, 0) || !(buf = malloc(size))) return -1;
  if(!sysctl(mib, 4, buf, &size, NULL, 0)) {
    for(uint8_t *p = buf; p < buf + size; p += *(int *)p) {
      pid_t pid = *(pid_t *)&p[72];
      if(pid != self && !strcmp((const char *)&p[447], PROCESS_NAME)) found = pid;
    }
  }
  free(buf);
  return found;
}
#endif

int
main(void) {
  unsigned short port = DEFAULT_PORT;
  unsigned short bound;

#ifdef __PROSPERO__
  pid_t other;

  syscall(SYS_thr_set_name, -1, PROCESS_NAME);
  while((other = find_other_instance()) > 0) {
    kill(other, SIGKILL);
    sleep(1);
  }
#else
  const char *env_port = getenv("HAUL_PORT");

  if(env_port) port = (unsigned short)atoi(env_port);
#endif
  signal(SIGPIPE, SIG_IGN);
  /* The old instance is gone, so no move is running: anything half copied is a leftover. */
  tasks_clean_leftovers();
  if(http_start(port, &bound)) {
    perror("http_start");
    log_line("Haul %s could not start on port %u", HAUL_VERSION, port);
    notify_user("Haul could not start on port %u", port);
    return 1;
  }
  launcher_install();
  klog_start();
  log_line("Haul %s started on port %u", HAUL_VERSION, bound);
  printf("Haul %s listening on port %u\n", HAUL_VERSION, bound);
  fflush(stdout);
  notify_user("Haul %s by Dang3rZone\nPort: %u", HAUL_VERSION, bound);
  for(;;) pause();
}
