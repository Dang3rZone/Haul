#pragma once

#include <microhttpd.h>

enum MHD_Result api_files(struct MHD_Connection *conn);
enum MHD_Result api_files_size(struct MHD_Connection *conn);
enum MHD_Result api_files_read(struct MHD_Connection *conn);
