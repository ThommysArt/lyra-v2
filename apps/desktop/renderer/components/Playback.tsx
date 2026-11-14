import { useEffect, useRef, useState } from "react";
import type { Command, PlaybackSession, Snapshot } from "@lyra-v2/protocol";
import Hls from "hls.js";
import * as dashjs from "dashjs";
import { Chrome } from "./Chrome";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { useViewerPresentation } from "./useViewerPresentation";
const active = (s: PlaybackSession) => s.status !== "stopped";
export function PlaybackPanel({
	snapshot,
	selected,
	run,
}: {
	snapshot?: Snapshot;
	selected: string;
	run: (fn: () => Promise<unknown>) => void;
}) {
	const [url, setUrl] = useState("");
	const start = (source: unknown, title: string) =>
		window.lyra.command({
			action: "playbackStart",
			peerId: selected,
			source,
			title,
		});
	return (
		<section className="playback-panel">
			<h2>Play on device</h2>
			<p className="settings-note">
				Choose a paired destination, then play original media there.
			</p>
			<div className="actions">
				<Button
					variant="outline"
					size="sm"
					disabled={!selected}
					onClick={() =>
						run(async () => {
							const files = await window.lyra.pickContent("media");
							if (files[0])
								await start(
									{ kind: "peer-media", path: files[0].path },
									files[0].name,
								);
						})
					}
				>
					Choose media
				</Button>
				<Input
					aria-label="Direct media URL"
					placeholder="Direct HTTPS video or audio URL"
					value={url}
					onChange={(e) => setUrl(e.target.value)}
				/>
				<Button
					variant="outline"
					size="sm"
					disabled={!selected || !url}
					onClick={() =>
						run(() => start({ kind: "remote-media", url }, "Online media"))
					}
				>
					Play URL
				</Button>
			</div>
			{snapshot?.playback?.filter(active).map((s) => (
				<PlaybackControls key={s.id} session={s} run={run} />
			))}
		</section>
	);
}
function openViewer(id: string) {
	const url = new URL(location.href);
	url.searchParams.set("viewer", "1");
	url.searchParams.set("playback", id);
	window.open(url.toString(), `lyra-playback-${id}`, "width=960,height=640");
}
function PlaybackControls({
	session: s,
	run,
}: {
	session: PlaybackSession;
	run: (fn: () => Promise<unknown>) => void;
}) {
	const control = (command: string, extra: Record<string, unknown> = {}) =>
		run(() =>
			window.lyra.command({
				action: "playbackControl",
				id: s.id,
				command,
				...extra,
			}),
		);
	return (
		<div className="playback-session">
			<div>
				<strong>{s.title}</strong>
				<p>
					{s.status}
					{s.error ? ` · ${s.error}` : ""}
				</p>
			</div>
			<div className="actions">
				{s.status === "incoming" ? (
					<Button
						size="sm"
						onClick={() =>
							run(async () => {
								await window.lyra.command({
									action: "playbackAccept",
									id: s.id,
								});
								openViewer(s.id);
							})
						}
					>
						Allow playback
					</Button>
				) : (
					<>
						{s.direction === "receive" && (
							<Button
								size="sm"
								variant="outline"
								onClick={() => openViewer(s.id)}
							>
								Open player
							</Button>
						)}
						<Button
							size="sm"
							variant="outline"
							onClick={() => control(s.status === "playing" ? "pause" : "play")}
						>
							{s.status === "playing" ? "Pause" : "Play"}
						</Button>
						<label>
							Seek{" "}
							<input
								aria-label={`Seek ${s.title}`}
								type="range"
								min={0}
								max={s.duration || 1}
								step={1}
								value={Math.min(s.position, s.duration || 1)}
								disabled={!s.duration}
								onChange={(e) =>
									control("seek", { position: Number(e.target.value) })
								}
							/>
						</label>
						<label>
							Volume{" "}
							<input
								aria-label={`Volume ${s.title}`}
								type="range"
								min={0}
								max={1}
								step={0.05}
								value={s.volume}
								onChange={(e) =>
									control("volume", { volume: Number(e.target.value) })
								}
							/>
						</label>
					</>
				)}
				<Button size="sm" variant="outline" onClick={() => control("stop")}>
					{s.status === "incoming" ? "Decline" : "Stop"}
				</Button>
			</div>
		</div>
	);
}
export function PlaybackViewer() {
	const id = new URLSearchParams(location.search).get("playback")!;
	const presentation = useViewerPresentation();
	const [session, setSession] = useState<PlaybackSession>();
	const [error, setError] = useState("");
	const [fit, setFit] = useState(true);
	const video = useRef<HTMLVideoElement>(null);
	const latest = useRef<PlaybackSession>(undefined);
	const applied = useRef(-1);
	const appliedSeek = useRef(0);
	const call = (cmd: Command) => window.lyra.playback(cmd);
	const run = (fn: () => Promise<unknown>) =>
		void fn().catch((e) => setError(String(e.message || e)));
	useEffect(() => {
		let live = true,
			busy = false;
		const poll = async () => {
			if (busy) return;
			busy = true;
			try {
				const items: PlaybackSession[] = await call({
					action: "playbackSnapshot",
				});
				const s = items.find((s) => s.id === id);
				if (!live) return;
				if (!s || s.status === "stopped") {
					video.current?.pause();
					window.close();
					return;
				}
				latest.current = s;
				setSession(s);
			} catch (e) {
				if (live) setError(String(e));
			} finally {
				busy = false;
			}
		};
		void poll();
		const timer = setInterval(poll, 300);
		const report = setInterval(() => {
			const v = video.current,
				s = latest.current;
			if (!v || !s || applied.current !== s.revision) return;
			const status = v.error
				? "error"
				: v.ended
					? "ended"
					: v.readyState < 3
						? "buffering"
						: v.paused
							? "paused"
							: "playing";
			void call({
				action: "playbackReport",
				id,
				status,
				position: v.currentTime,
				duration: Number.isFinite(v.duration) ? v.duration : 0,
				revision: s.revision,
				volume: v.volume,
				error: v.error
					? "This media could not be played. Check its format and access permissions."
					: "",
			}).catch(() => {});
		}, 1000);
		const stop = () => {
			void call({ action: "playbackControl", id, command: "stop" });
		};
		window.addEventListener("beforeunload", stop);
		return () => {
			live = false;
			clearInterval(timer);
			clearInterval(report);
			window.removeEventListener("beforeunload", stop);
		};
	}, [id]);
	useEffect(() => {
		const s = session,
			v = video.current;
		if (!s?.url || !v) return;
		let hls: Hls | undefined;
		let dash: dashjs.MediaPlayerClass | undefined;
		if (s.mime === "application/vnd.apple.mpegurl" && Hls.isSupported()) {
			hls = new Hls();
			hls.loadSource(s.url);
			hls.attachMedia(v);
			hls.on(Hls.Events.ERROR, (_event, data) => {
				if (data.fatal)
					setError(
						"HLS playback failed. The source may require authentication or allow playback only in its own app.",
					);
			});
		} else if (s.mime === "application/dash+xml") {
			dash = dashjs.MediaPlayer().create();
			dash.initialize(v, s.url, true);
			dash.on(dashjs.MediaPlayer.events.ERROR, () =>
				setError(
					"DASH playback failed. Check source access and codec support.",
				),
			);
		} else v.src = s.url;
		const ready = () => {
			const current = latest.current || s;
			v.currentTime = current.seekRevision
				? current.seekPosition!
				: current.position;
			appliedSeek.current = current.seekRevision || 0;
			v.volume = current.volume;
			if (current.playWhenReady !== false)
				void v.play().catch((e) => setError(e.message));
			else v.pause();
			applied.current = current.revision;
		};
		v.addEventListener("loadedmetadata", ready, { once: true });
		return () => {
			v.removeEventListener("loadedmetadata", ready);
			hls?.destroy();
			dash?.reset();
			v.pause();
			v.removeAttribute("src");
			v.load();
		};
	}, [session?.url]);
	useEffect(() => {
		const s = session,
			v = video.current;
		if (!s || !v || v.readyState === 0 || s.revision === applied.current)
			return;
		if ((s.seekRevision || 0) > appliedSeek.current) {
			v.currentTime = s.seekPosition!;
			appliedSeek.current = s.seekRevision!;
		} else if (!s.seekRevision && s.command === "seek")
			v.currentTime = s.position;
		v.volume = s.volume;
		if (
			s.playWhenReady === false ||
			(s.playWhenReady === undefined && s.command === "pause")
		)
			v.pause();
		else if (s.playWhenReady === true || s.command === "play")
			void v.play().catch((e) => setError(e.message));
		applied.current = s.revision;
	}, [session?.revision]);
	return (
		<div
			className="viewer-shell playback-viewer"
			data-fullscreen={presentation.fullscreen}
			data-controls={presentation.controls}
			onPointerMove={presentation.wake}
			onFocusCapture={presentation.wake}
		>
			<Chrome title={session?.title || "Media"} />
			<div className="viewer-stage">
				<div className="display-frame">
					<video
						ref={video}
						autoPlay
						playsInline
						controls={presentation.controls}
						style={{ objectFit: fit ? "contain" : "cover" }}
					/>
				</div>
			</div>
			<div className="viewer-controls">
				<Button size="sm" variant="outline" onClick={() => setFit(!fit)}>
					{fit ? "Fill" : "Fit"}
				</Button>
				<Button size="sm" variant="outline" onClick={presentation.toggle}>
					Fullscreen
				</Button>
				<Button
					size="sm"
					variant="outline"
					onClick={() =>
						run(() => call({ action: "playbackControl", id, command: "stop" }))
					}
				>
					Stop
				</Button>
			</div>
			{error && <p role="alert">{error}</p>}
		</div>
	);
}
