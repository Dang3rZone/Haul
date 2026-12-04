#pragma once

#include <microhttpd.h>

#include "drives.h"

enum MHD_Result api_pins(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_pins_add(struct MHD_Connection *conn, const drives_t *drives);
enum MHD_Result api_pins_remove(struct MHD_Connection *conn, const drives_t *drives);
