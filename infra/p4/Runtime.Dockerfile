FROM obsidian-radio-api:edge-tts-7.3.1 AS runtime
FROM scratch
COPY --from=runtime /usr/local/bin/node /usr/local/bin/node
COPY --from=runtime /lib/x86_64-linux-gnu/libdl.so.2 /lib/x86_64-linux-gnu/libstdc++.so.6 /lib/x86_64-linux-gnu/libm.so.6 /lib/x86_64-linux-gnu/libgcc_s.so.1 /lib/x86_64-linux-gnu/libpthread.so.0 /lib/x86_64-linux-gnu/libc.so.6 /lib/x86_64-linux-gnu/
COPY --from=runtime /lib64/ld-linux-x86-64.so.2 /lib64/ld-linux-x86-64.so.2
COPY --from=runtime /app/node_modules/better-sqlite3 /app/node_modules/better-sqlite3
COPY --from=runtime /app/node_modules/bindings /app/node_modules/bindings
COPY --from=runtime /app/node_modules/file-uri-to-path /app/node_modules/file-uri-to-path
WORKDIR /app
USER 1000:1001
ENTRYPOINT ["/usr/local/bin/node"]
