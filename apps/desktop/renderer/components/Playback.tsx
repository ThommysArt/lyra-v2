import { useState } from "react";
import type { Command, PlaybackSession, Snapshot } from "@lyra-v2/protocol";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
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
