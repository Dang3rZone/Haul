#pragma once

#include <microhttpd.h>

#define GAMES_NAME_MAX 256

int games_is_movable(const char *path);
/* Copies the 9 character title ID found in `name` into `out` (16 bytes), or "" when there is none. */
void games_title_id(const char *name, char *out);
/* Reads the game name from the param.json, param.sfo or PS4 app.pkg at `param` into `name` (GAMES_NAME_MAX bytes). Returns 0 when found. */
int games_title_name(const char *param, char *name);
/* Total size of a file or folder tree, counting links without following them. */
unsigned long long games_tree_size(const char *path);
enum MHD_Result api_games(struct MHD_Connection *conn);
enum MHD_Result api_size(struct MHD_Connection *conn);
enum MHD_Result api_icon(struct MHD_Connection *conn);
