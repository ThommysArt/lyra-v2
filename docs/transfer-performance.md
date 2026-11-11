# Transfer performance in dev0.0.9

The reported bursts had a software measurement error: two overlapping requests
used the greatest absolute file offset as the byte count. Receiving a small part
of a later chunk could count most of an earlier chunk before it arrived. The
following samples then appeared to stall. Progress now counts unique bytes per
chunk, adds them to the durable prefix and removes committed chunk counters.
Retries of the same chunk do not count its bytes twice. The existing three-second
rate filter is unchanged.

Uploads now negotiate up to four requests of at most 8 MiB each. Older receivers
retain their advertised concurrency limit, and the receiver still accepts old
16 MiB requests. Concurrent payload remains bounded to 32 MiB, with one chunk of
read-ahead. The receiver still verifies each signed chunk, commits in order and
syncs the data before acknowledging it. This does not trade resume correctness
for a larger displayed number.

Recent successful local TLS routes are reused instead of probing before every
chunk. Cache entries bind the peer fingerprint and requested address, expire
after 30 seconds and refresh on authenticated TLS traffic. A failed upload, an
endpoint update, a manual route/policy change or unpairing invalidates the entry.
Certificate pinning remains active on every connection. Tailscale routes are not
cached this way, so a working local route can still replace an overlay route.

## Validation

The core unit/integration suite and strict Clippy passed. Restart/resume,
certificate mismatch, route-policy and cancellation checks remain enabled. The
slow-link test completed a 16 MiB transfer taking over 43 seconds without a retry,
then recovered an interrupted transfer automatically. Both saved files matched
their SHA-256 hashes.

The synthetic network test now verifies that the entire payload crossed its
shaper. A recovered direct endpoint can otherwise bypass a simulated slow link
and produce an invalid result. Tests settle the initial signed heartbeat before
shaping and reject any transfer whose payload bypassed the shaper.

For a 100 ms RTT, 8 MiB/s simulated link, four 64 MiB cases per build produced a
median of 4.96 MiB/s before and 7.11 MiB/s after. These are Linux process tests,
not physical Wi-Fi measurements. Reports are generated under `artifacts/`.

The physical Pixel and Linux host also transferred 32 MiB in each direction,
using the real pinned TLS protocol over Wi-Fi. ADB only controlled the test and
returned results; no forwarding or USB carried file data. Both saved destinations
were checked against their SHA-256 hashes.

| Direction | dev0.0.8 | dev0.0.9 |
| --- | ---: | ---: |
| Phone to laptop | 2.04 MiB/s | 2.80 MiB/s |
| Laptop to phone | 2.68 MiB/s | 2.62 MiB/s |

These are single physical cases per build, not a sustained-network guarantee.
Reverse-direction throughput was essentially unchanged. Both devices were on
2412 MHz Wi-Fi, and the recorded transfer time was dominated by network upload,
not source hashing or disk writes. The results do not establish the maximum
capacity or sole bottleneck of that wireless network.

The physical test creates a temporary peer and generated files, removes them at
the end and does not change automatic approval preferences. Use
`LYRA_BENCH_PAUSE_DESKTOP=1` to test on Lyra's normal port: the runner verifies and
pauses the user's installed main process, uses an isolated engine profile and
restarts the existing installation afterward. The profile, identity and existing
pairings are not reset. Test-only ports may be unreachable on some networks.

```sh
LYRA_BENCH_MB=64 LYRA_BENCH_RUNS=2 LYRA_BENCH_RTT_MS=100 \
  LYRA_BENCH_LINK_MIB=8 node scripts/benchmark.mjs
LYRA_ENGINE_BINARY=target/release/lyra-engine node scripts/slow-transfer-smoke.mjs
# Requires the matching instrumentation APK installed on the physical phone.
ANDROID_SERIAL=<serial> LYRA_BENCH_PAUSE_DESKTOP=1 \
  LYRA_BENCH_CASE=current node scripts/physical-wifi-benchmark.mjs
```

The dev0.0.9 AppImage was installed and verified with the existing identity and
two pairings retained. The Pixel upgrade to version code 10 retained its app ID
and first-install record. The Windows x64 installer was cross-built and packaged;
Windows runtime testing remains pending.
