#pragma once

#include <microhttpd.h>

int games_is_movable(const char *path);
enum MHD_Result api_games(struct MHD_Connection *conn);
enum MHD_Result api_size(struct MHD_Connection *conn);
enum MHD_Result api_icon(struct MHD_Connection *conn);
