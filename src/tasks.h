#pragma once

#include <microhttpd.h>

enum MHD_Result api_move(struct MHD_Connection *conn);
enum MHD_Result api_tasks(struct MHD_Connection *conn);
enum MHD_Result api_task_cancel(struct MHD_Connection *conn);
