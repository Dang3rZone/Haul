#pragma once

#include <microhttpd.h>

enum MHD_Result api_files(struct MHD_Connection *conn);
enum MHD_Result api_files_size(struct MHD_Connection *conn);
enum MHD_Result api_files_read(struct MHD_Connection *conn);
enum MHD_Result api_files_download(struct MHD_Connection *conn);
enum MHD_Result api_files_mkdir(struct MHD_Connection *conn);
enum MHD_Result api_files_rename(struct MHD_Connection *conn);
enum MHD_Result api_files_delete(struct MHD_Connection *conn);
enum MHD_Result api_files_copy(struct MHD_Connection *conn);
enum MHD_Result api_files_move(struct MHD_Connection *conn);
