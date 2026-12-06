VERSION ?= 0.1.0-dev

SRCS := $(wildcard src/*.c) build/assets.c
HDRS := $(wildcard src/*.h)
PS5_SRCS := $(wildcard src/ps5/*.c)
WEB  := $(shell find web -type f) package.json vite.config.ts

PS5_BIN   := haul.elf
LINUX_BIN := haul-linux

.PHONY: all linux clean

all: $(PS5_BIN)

linux: $(LINUX_BIN)

clean:
	rm -rf $(PS5_BIN) $(LINUX_BIN) build

build/assets.c: $(WEB) scripts/embed.mjs
	npx vite build
	node scripts/embed.mjs build/web $@

$(PS5_BIN): $(SRCS) $(HDRS) $(PS5_SRCS) assets/param.json assets/icon0.png Makefile
ifndef PS5_PAYLOAD_SDK
	$(error PS5_PAYLOAD_SDK is not set)
endif
	$(PS5_PAYLOAD_SDK)/bin/prospero-clang -Oz -Wall -Werror -Isrc -DHAUL_VERSION=\"$(VERSION)\" \
	  `$(PS5_PAYLOAD_SDK)/bin/prospero-pkg-config libmicrohttpd --cflags` \
	  -o $@ $(SRCS) $(PS5_SRCS) `$(PS5_PAYLOAD_SDK)/bin/prospero-pkg-config libmicrohttpd --libs` -lSceIpmi -lSceAppInstUtil \
	  -lSceSystemService -lSceNet -lSceSsl -lSceHttp
	$(PS5_PAYLOAD_SDK)/bin/prospero-strip $@

$(LINUX_BIN): $(SRCS) $(HDRS) Makefile
	cc -O2 -Wall -Werror -Isrc -DHAUL_VERSION=\"$(VERSION)\" `pkg-config libmicrohttpd --cflags` \
	  -o $@ $(SRCS) `pkg-config libmicrohttpd --libs` -pthread
