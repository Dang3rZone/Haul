#pragma once

#include <microhttpd.h>

#include "drives.h"

/* Starts the thread that reads the console log every 20 s. */
void klog_start(void);
/* GET /api/klog: the console lines Haul kept, oldest first, each as "YYYY-MM-DD HH:MM:SS text". */
enum MHD_Result api_klog(struct MHD_Connection *conn, const drives_t *drives);
