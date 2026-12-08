/* Throwaway probe for #98, never merged: GET /api/probe/msgbuf answers the kern.msgbuf sysctl snapshot
 * (what dmesg reads) as text, after a first line with its size and the read's result. Never /dev/klog. */
#include "probe.h"

#include <errno.h>
#include <stdlib.h>
#include <string.h>

#ifdef __PROSPERO__
#include <sys/types.h>
#include <sys/sysctl.h>
#endif

#include "json.h"

enum MHD_Result
api_probe_msgbuf(struct MHD_Connection *conn, const drives_t *drives) {
  strbuf_t body = {0};
  struct MHD_Response *resp;
  enum MHD_Result ret;

  (void)drives;
#ifdef __PROSPERO__
  {
    size_t size = 0;
    char *buf = NULL;
    int err = sysctlbyname("kern.msgbuf", NULL, &size, NULL, 0) ? errno : 0;

    /* The log can grow between asking its size and reading it: leave room. */
    if(!err && (size += 65536) && !(buf = malloc(size + 1))) err = ENOMEM;
    if(!err && sysctlbyname("kern.msgbuf", buf, &size, NULL, 0)) err = errno;
    strbuf_appendf(&body, "kern.msgbuf: %zu bytes, %s\n", err ? 0 : size, err ? strerror(err) : "ok");
    if(!err) {
      /* Shown as text: a NUL would end it early. */
      for(size_t i = 0; i < size; i++) buf[i] = buf[i] ? buf[i] : '\n';
      buf[size] = 0;
      strbuf_append(&body, buf);
    }
    free(buf);
  }
#else
  strbuf_append(&body, "kern.msgbuf: PS5 only\n");
#endif
  if(body.failed || !body.data) {
    strbuf_free(&body);
    return MHD_NO;
  }
  resp = MHD_create_response_from_buffer(body.len, body.data, MHD_RESPMEM_MUST_FREE);
  if(!resp) {
    strbuf_free(&body);
    return MHD_NO;
  }
  MHD_add_response_header(resp, MHD_HTTP_HEADER_CONTENT_TYPE, "text/plain; charset=utf-8");
  ret = MHD_queue_response(conn, MHD_HTTP_OK, resp);
  MHD_destroy_response(resp);
  return ret;
}
