#pragma once

#include <microhttpd.h>

#include "json.h"

int http_start(unsigned short port, unsigned short *bound_port);
enum MHD_Result http_send_json(struct MHD_Connection *conn, unsigned int status, strbuf_t *body);
enum MHD_Result http_send_error(struct MHD_Connection *conn, unsigned int status, const char *message);
