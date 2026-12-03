#pragma once

#include <stddef.h>

/* Adds a Haul tile to the PS5 Media tab that opens the UI in the browser. Does nothing on Linux. */
int launcher_install(void);

/* The tile's icon, also served as the browser tab icon. Returns 0 when it's built in (PS5 only). */
int launcher_icon(const unsigned char **data, size_t *size);
