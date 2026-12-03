/* Media tab launcher, based on app_installer.c from owendswang/ps5-web-file-manager (GPL-3.0),
 * which follows ps5-payload-dev/ftpsrv. */
#include "launcher.h"

#ifdef __PROSPERO__
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/stat.h>

#include <ps5/kernel.h>

#define TITLE_ID "HAUL00001"
#define APP_DIR "/user/app/" TITLE_ID

#define INCASSET(name, file)                  \
  __asm__(".section .rodata\n"                \
          ".global " #name "\n"               \
          ".global " #name "_end\n"           \
          ".align 16\n" #name ":\n"           \
          ".incbin \"" file "\"\n" #name "_end:\n" \
          ".previous\n");                     \
  extern const uint8_t name[], name##_end[];

INCASSET(param_json, "assets/param.json");
INCASSET(icon0_png, "assets/icon0.png");

int sceAppInstUtilInitialize(void);
int sceAppInstUtilAppInstallAll(void *);

/* Writes a launcher file only when it's missing, so a user's own icon or name is kept. */
static int
write_missing(const char *path, const uint8_t *data, const uint8_t *end) {
  struct stat st;
  FILE *f;
  int ok;

  if(!stat(path, &st)) return 0;
  if(!(f = fopen(path, "wb"))) return -1;
  ok = fwrite(data, (size_t)(end - data), 1, f) == 1;
  return fclose(f) || !ok ? -1 : 0;
}

static int
register_app(void) {
  int (*install_title_dir)(const char *, const char *, void *) = 0;
  uint32_t handle;

  if(!kernel_dynlib_handle(-1, "libSceAppInstUtil.sprx", &handle)) {
    install_title_dir = (void *)kernel_dynlib_resolve(-1, handle, "Wudg3Xe3heE");
  }
  return install_title_dir ? install_title_dir(TITLE_ID, "/user/app/", 0) : sceAppInstUtilAppInstallAll(0);
}

int
launcher_install(void) {
  struct stat st;
  int err;

  if(!stat(APP_DIR "/sce_sys/param.json", &st) && !stat(APP_DIR "/sce_sys/icon0.png", &st)) return 0;
  if((mkdir(APP_DIR, 0755) && errno != EEXIST) || (mkdir(APP_DIR "/sce_sys", 0755) && errno != EEXIST) ||
     write_missing(APP_DIR "/sce_sys/param.json", param_json, param_json_end) ||
     write_missing(APP_DIR "/sce_sys/icon0.png", icon0_png, icon0_png_end)) {
    perror("launcher files");
    return -1;
  }
  if((err = sceAppInstUtilInitialize()) || (err = register_app())) {
    printf("launcher install: error 0x%08X\n", err);
    return -1;
  }
  return 0;
}

int
launcher_icon(const unsigned char **data, size_t *size) {
  *data = icon0_png;
  *size = (size_t)(icon0_png_end - icon0_png);
  return 0;
}

#else

int
launcher_install(void) {
  return 0;
}

int
launcher_icon(const unsigned char **data, size_t *size) {
  (void)data;
  (void)size;
  return -1;
}

#endif
