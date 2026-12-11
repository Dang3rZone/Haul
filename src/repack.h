#pragma once

#include <microhttpd.h>
#include <stdint.h>

#include "drives.h"
#include "json.h"

/* Removing languages from a zstd packed game folder (#172) or a plain one (#164). A zstd game's packs are written
 * again without the languages' files. The old packs and the languages' loose files are kept aside in the shelf, the
 * hidden folder .<game folder>.languages beside the game, until Confirm deletes it or Put back puts it back. */

/* POST /api/files/languages/remove?path=&remove=de-DE,fr-FR: queues the removal. */
enum MHD_Result api_languages_remove(struct MHD_Connection *conn, const drives_t *drives);
/* POST /api/files/languages/restore?path=: queues putting the shelf back. */
enum MHD_Result api_languages_restore(struct MHD_Connection *conn, const drives_t *drives);
/* POST /api/files/languages/confirm?path=: queues deleting the shelf. */
enum MHD_Result api_languages_confirm(struct MHD_Connection *conn, const drives_t *drives);

/* True when the game folder `game` has a shelf: it can't be moved, renamed or deleted until Confirm or Put back. */
int repack_shelved(const char *game);
/* The shelf's languages (comma separated) and size. Returns -1 when the game has none. */
int repack_shelf(const char *game, char *tags, size_t size, unsigned long long *bytes);
/* Run by the task worker. Writes the packs without the files of `drop` into the empty folder `temp`, then swaps
 * them in, with `step` told of each chunk's bytes (nonzero stops it). `temp` is NULL for a plain folder, whose
 * files are only moved into the shelf. Returns NULL or what went wrong. */
const char *repack_remove(const char *game, uint64_t drop, const char *temp, int (*step)(void *ctx, unsigned long long bytes),
                          void *ctx);
/* Run by the task worker. Puts the shelf's files back over the trimmed packs and deletes the shelf. */
const char *repack_restore(const char *game);
/* Adds Reclaim's leftovers of removed languages: shelves in a scan root whose game folder is gone, as
 * {titleId: "", name, drive, kind: "languages", size, path} with `path` the gone game's, which Confirm takes. */
void repack_orphans(const drives_t *drives, strbuf_t *body, const char **sep);
/* At start, before any task: puts back a removal or a Put back that a crash or power cut stopped mid-swap. */
void repack_recover(void);
