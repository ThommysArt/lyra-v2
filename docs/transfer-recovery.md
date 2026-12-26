# Transfer recovery and benchmarks

## What happens when a link drops

An outgoing transfer keeps its ID through the offer, approval, data and final save. Lyra can repeat control requests with fresh signatures and query the receiver after a lost completion reply. The receiver acknowledges a prefix after writing and syncing the data and checkpoint. The sender resumes at the receiver's offset. A reconnect uses smaller chunks and fewer simultaneous uploads to reduce wasted work on an unstable link.

When no permitted route works, the sender shows **Waiting for device**, releases its send slot and backs off with jitter up to one minute. A network change or **Retry now** wakes waiting sends. **Cancel** stops the transfer. Rejection, a changed source, revoked access, invalid data and storage problems need user action. A receiver must still approve an offer unless automatic acceptance is enabled.

After an engine restart, Lyra attempts to reopen previously sending or waiting transfers with a saved hash. Source contents must still match. Android also needs a readable source or persisted grant. An interrupted selection still queued or awaiting approval can require manual resume. A damaged temporary journal can fall back to a readable main journal.

**Files** downloads on Android have a separate lifetime. A read can take longer than 30 seconds overall if it keeps progressing. After an interruption Lyra retries up to three times within that operation. To append, the computer must verify the requested offset and hash of the retained bytes. Older versions can require an update. Exhausting retries removes the partial download. Restarting the app requires a new download.

## When to send as one ZIP

Use this option for many small files on a link with high round-trip latency. One archive needs one approval and one completion. Leave the switch off for separate files or when the sender lacks temporary storage. The recipient extracts the ZIP. A large single file gets no batching benefit.

## Reproduce the checks

From the repository root on Linux with workspace dependencies, Node 24, Rust and unzip installed, run the following commands.

```sh
cargo test --locked
cargo build --release --locked
pnpm test:recovery
pnpm benchmark:batch
```

The recovery script uses disposable profiles and two native processes. It removes a temporary loopback tunnel before the offer, during approval, mid-chunk and during a simulated Android final save. It also interrupts a Files download, throttles a progressing download to 0.1 MiB/s and injects a truncated temporary journal.

The batch benchmark uses a simulated 100 ms round trip at 8 MiB/s, 64 random 32 KiB files, automatic acceptance and discovery disabled. It times separate sends and the desktop ZIP helper in alternating order, includes archive creation and extraction, and checks file hashes. Two development runs measured 10.7× and 9.1× speedups. The 20-second idle sample in each run recorded zero TLS bytes through the test tunnels. The sample is shorter than a normal idle heartbeat interval. It does not measure total device traffic, CPU or battery use.

## Physical acceptance

- Test real USB removal, Wi-Fi roaming, suspend and reconnect, and a stopped Tailscale profile. Check the active route and compare saved bytes. Verify that disabled policy, missing permission and an existing Android VPN prevent unwanted activation.
- Stop and restart during an upload and during Android publication. Check Downloads for a single correct file and confirm cancellation survives a restart.
- Compare a large single file and a small-file selection on a Pixel, Ubuntu and Windows. Record end-to-end time, memory, CPU, idle wakeups and power with the screen off. Verify incoming offers still arrive while idle.
