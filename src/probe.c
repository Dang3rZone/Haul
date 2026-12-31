#include "probe.h"

#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

#include "http.h"
#include "log.h"

#define GRAIN 1024
#define RATE 48000
#define TONE_STACK (64 * 1024)

/* Blocks left to play. 0 stops the tone. */
static volatile long left;

#ifdef __PROSPERO__
int sceAudioOutInit(void);
int sceAudioOutOpen(int user, int type, int index, unsigned int grain, unsigned int rate, unsigned int format);
int sceAudioOutOutput(int handle, const void *samples);
int sceAudioOutClose(int handle);
#else
#include <unistd.h>

static int sceAudioOutInit(void) { return 0; }
static int sceAudioOutOpen(int user, int type, int index, unsigned int grain, unsigned int rate, unsigned int format) { return 1; }
static int sceAudioOutOutput(int handle, const void *samples) { return samples ? usleep(GRAIN * 1000000LL / RATE) : 0; }
static int sceAudioOutClose(int handle) { return 0; }
#endif

/* A beep of half a second every second, so a gap or a stop is easy to hear. */
static void *
play(void *unused) {
  static short samples[GRAIN * 2];
  time_t start = time(NULL);
  unsigned long at = 0;
  int handle, ret = 0, init = sceAudioOutInit();

  (void)unused;
  /* System user, main port, 16-bit stereo. */
  handle = sceAudioOutOpen(0xff, 0, 0, GRAIN, RATE, 1);
  log_line("PROBE native: init 0x%x, open 0x%x", (unsigned)init, (unsigned)handle);
  while(handle > 0 && left > 0 && ret >= 0) {
    for(int i = 0; i < GRAIN; i++, at++) {
      int step = (int)(at % 100);
      int wave = (step < 50 ? step : 100 - step) * 240 - 6000;
      samples[i * 2] = samples[i * 2 + 1] = at % RATE < RATE / 2 ? (short)wave : 0;
    }
    ret = sceAudioOutOutput(handle, samples);
    left--;
    if(at % (RATE * 10) < GRAIN) log_line("PROBE native: %lu s of sound in %ld s, output 0x%x", at / RATE, (long)(time(NULL) - start), (unsigned)ret);
  }
  if(handle > 0) {
    sceAudioOutOutput(handle, NULL);
    sceAudioOutClose(handle);
  }
  log_line("PROBE native: stopped after %lu s, output 0x%x", at / RATE, (unsigned)ret);
  left = -1;
  return NULL;
}

enum MHD_Result
api_probe_tone(struct MHD_Connection *conn, const drives_t *drives) {
  const char *seconds = MHD_lookup_connection_value(conn, MHD_GET_ARGUMENT_KIND, "seconds");
  strbuf_t body = {0};
  pthread_attr_t attr;
  pthread_t thread;
  static int running;

  (void)drives;
  if(left < 0) running = 0;
  left = seconds ? atol(seconds) * RATE / GRAIN : 0;
  if(!running && left > 0) {
    pthread_attr_init(&attr);
    pthread_attr_setstacksize(&attr, TONE_STACK);
    running = !pthread_create(&thread, &attr, play, NULL);
    pthread_attr_destroy(&attr);
    if(running) pthread_detach(thread);
  }
  strbuf_appendf(&body, "{\"playing\":%s}", running && left > 0 ? "true" : "false");
  return http_send_json(conn, MHD_HTTP_OK, &body);
}
