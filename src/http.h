#pragma once

#include <microhttpd.h>

#include "json.h"

int http_start(unsigned short port, unsigned short *bound_port);
/* The port Haul listens on. */
unsigned short http_port(void);
enum MHD_Result http_send_json(struct MHD_Connection *conn, unsigned int status, strbuf_t *body);
enum MHD_Result http_send_text(struct MHD_Connection *conn, strbuf_t *body);
enum MHD_Result http_send_error(struct MHD_Connection *conn, unsigned int status, const char *message);
/* Sends a PNG from a heap buffer, which it frees, kept by the browser for an hour. */
enum MHD_Result http_send_png(struct MHD_Connection *conn, void *data, size_t len);
/* Sends `request` to a server on the console's loopback and reads the whole reply into `reply`. Returns the body,
 * or NULL when nothing came back within `timeout` seconds, it had no body or passed 8 MB. The status
 * line is at reply->data. The Linux build takes the port from `port_env` when set, for the tests. */
const char *http_local(unsigned short port, const char *port_env, const char *request, int timeout, strbuf_t *reply);
