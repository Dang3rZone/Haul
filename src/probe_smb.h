#pragma once
#include "drives.h"
#include "http.h"
/* Throwaway probe for #67: reaches an SMB share with libsmb2 and measures it. Never merged. */
enum MHD_Result api_probe_smb(struct MHD_Connection *conn, const drives_t *drives);
