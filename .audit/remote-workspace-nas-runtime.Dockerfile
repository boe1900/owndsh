FROM registry.cn-hangzhou.aliyuncs.com/cola1900/owndsh-server:sha-663c43e
USER root
RUN groupadd --gid 1001 dsh \
    && useradd --uid 1000 --gid 1001 --home-dir /data/home --shell /bin/bash dsh
ENV HOME=/data/home SHELL=/bin/bash
USER 1000:1001
