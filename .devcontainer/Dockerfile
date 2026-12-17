# TinadecOffice development container (headless).
# Versions mirror .github/workflows: Node 24 (devcontainer feature), Bun 1.3.14,
# .NET SDK 11.0.100 (pinned by global.json).
FROM mcr.microsoft.com/devcontainers/base:ubuntu-24.04

ARG DOTNET_SDK_VERSION=11.0.100
ARG BUN_VERSION=1.3.14

ENV DOTNET_ROOT=/usr/share/dotnet \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_SKIP_FIRST_TIME_EXPERIENCE=1 \
    DOTNET_NOLOGO=1 \
    BUN_INSTALL=/usr/local/bun \
    PATH=/usr/share/dotnet:/usr/local/bun/bin:${PATH}

# Linux sandbox build dependencies (`bun run setup:bwrap`) and the Electron/Xvfb
# runtime libraries used by the desktop build and smoke tests. Matches the apt
# list in .github/workflows/_desktop-build.yml and ci-core.yml.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl unzip libicu74 \
      build-essential pkg-config meson ninja-build libcap-dev \
      xvfb libnss3 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libdrm2 libgbm1 \
      libasound2t64 libgtk-3-0t64 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 \
 && rm -rf /var/lib/apt/lists/*

# .NET SDK pinned to global.json. Installed in the image so `dotnet --version`
# resolves inside the checkout (a bare Ubuntu image only ships .NET 10 or none).
RUN curl -fsSL https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh \
 && bash /tmp/dotnet-install.sh --version "${DOTNET_SDK_VERSION}" --install-dir /usr/share/dotnet --no-path \
 && ln -sf /usr/share/dotnet/dotnet /usr/local/bin/dotnet \
 && rm -f /tmp/dotnet-install.sh \
 && dotnet --version

# Bun is the only JS package manager and script runner for the whole repository
# (all workspaces, TinadecGateway included); the version matches CI.
RUN curl -fsSL https://bun.sh/install | bash -s "bun-v${BUN_VERSION}" \
 && ln -sf /usr/local/bun/bin/bun /usr/local/bin/bun \
 && rm -rf /usr/local/bun/install/cache \
 && bun --version
