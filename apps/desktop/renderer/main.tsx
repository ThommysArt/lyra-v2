import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
	bytes,
	orderedTransfers,
	transferSpeed,
	type Snapshot,
	type Command,
	type Device,
} from "@lyra-v2/protocol";
import {
	ScreenController,
	type ScreenState,
	type Signal,
	type Peer,
	type Stream,
} from "@lyra-v2/protocol/screen";
import { Chrome } from "./components/Chrome";
import { PairingQr } from "./components/PairingQr";
import { Viewer } from "./components/Viewer";
import logo from "../../../assets/brand/lyra.svg";
import "./style.css";
declare global {
	interface Window {
		lyra: {
			command: (cmd: Command) => Promise<any>;
			chooseFiles: () => Promise<string[]>;
			reveal: (id: string) => Promise<void>;
			settings: (value?: unknown) => Promise<{ startAtLogin: boolean }>;
			takeSharedFiles: () => Promise<string[]>;
			chromeInfo: () => Promise<{
				side: string;
				platform: string;
				maximized: boolean;
				label: string;
			}>;
			windowAction: (action: string) => Promise<void>;
			viewerSize: (value: {
				width: number;
				height: number;
				phone: boolean;
			}) => Promise<void>;
		};
		lyraViewer?: {
			stream?: MediaStream;
			nativeUrl?: string;
			fail: (reason: string) => Promise<void>;
			name: string;
			phone: boolean;
			stop: () => Promise<void>;
		};
	}
}
export function Icon({ name }: { name: string }) {
	const paths: Record<string, string> = {
		devices: "M4 3h11v14H4zM9 21h12V9h-3M8 14h3",
		transfers: "m7 3-4 4 4 4M3 7h13M17 21l4-4-4-4m4 4H8",
		settings:
			"M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2",
		plus: "M12 4v16M4 12h16",
		phone: "M7 2h10v20H7zM10 18h4",
		monitor: "M3 4h18v13H3zM8 22h8m-4-5v5",
		file: "M6 2h8l5 5v15H6zM14 2v6h5",
		arrow: "M5 12h14m-6-6 6 6-6 6",
		scan: "M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5M7 12h10",
	};
	return (
		<svg aria-hidden="true" className="icon" viewBox="0 0 24 24">
			<path d={paths[name] || paths.devices} />
		</svg>
	);
}
function App() {
	const [snapshot, setSnapshot] = useState<Snapshot>();
	const [error, setError] = useState("");
	const [selected, setSelected] = useState("");
	const [files, setFiles] = useState<string[]>([]);
	const [screen, setScreen] = useState<ScreenState>({ status: "idle" });
	const [tab, setTab] = useState("devices");
	const [pairing, setPairing] = useState(false);
	const [invite, setInvite] = useState("");
	const [advanced, setAdvanced] = useState(false);
	const [login, setLogin] = useState(false);
	const [releaseLabel, setReleaseLabel] = useState("");
	useEffect(() => {
		void window.lyra.chromeInfo().then((info) => setReleaseLabel(info.label));
	}, []);
	const [busy, setBusy] = useState(false);
	const media = useRef<ScreenController | null>(null);
	const viewer = useRef<Window | null>(null);
	const snapshotRef = useRef(snapshot);
	snapshotRef.current = snapshot;
	const command = (c: Command) => window.lyra.command(c);
	const run = (fn: () => Promise<unknown>) => {
		setBusy(true);
		setError("");
		void fn()
			.catch((e) => setError(String(e.message || e)))
			.finally(() => setBusy(false));
	};
	useEffect(() => {
		const controller = new ScreenController({
			nativeReceiver: {
				prepare: (peerId, sessionId) =>
					window.lyra.command({ action: "screenReceive", peerId, sessionId }),
				stop: async (sessionId) => {
					await window.lyra.command({ action: "screenClose", sessionId });
				},
				isNativePeer: (id) =>
					snapshotRef.current?.peers.find((p) => p.device.id === id)?.device
						.platform === "android",
			},
			id: () => crypto.randomUUID(),
			makePeer: () =>
				new RTCPeerConnection({ iceServers: [] }) as unknown as Peer,
			capture: async () => {
				const stream = await navigator.mediaDevices.getDisplayMedia({
					video: {
						width: { ideal: 1920 },
						height: { ideal: 1080 },
						frameRate: { ideal: 30, max: 30 },
					},
					audio: false,
				});
				for (const track of stream.getVideoTracks())
					track.contentHint = "detail";
				return stream as unknown as Stream;
			},
			send: (peerId, message) => command({ action: "signal", peerId, message }),
			update: setScreen,
		});
		media.current = controller;
		let live = true,
			fetching = false,
			last = 0;
		const refresh = async () => {
			if (fetching) return;
			fetching = true;
			try {
				const s: Snapshot = await command({ action: "snapshot" });
				if (!live) return;
				setSnapshot(s);
				if (s.events.length && s.events.at(-1)!.seq < last) last = 0;
				for (const event of s.events.filter((e) => e.seq > last)) {
					last = event.seq;
					if (event.kind === "signal")
						await controller.receive(
							event.data.peerId as string,
							event.data.message as unknown as Signal,
						);
					if (event.kind === "transferError")
						setError(String(event.data.error));
				}
				const shared = await window.lyra.takeSharedFiles();
				if (shared.length) {
					setFiles((v) => [...v, ...shared]);
					setTab("devices");
				}
			} catch (e) {
				if (live) setError(String(e));
			} finally {
				fetching = false;
			}
		};
		void window.lyra.settings().then((s) => setLogin(s.startAtLogin));
		void refresh();
		const timer = setInterval(refresh, 500);
		return () => {
			live = false;
			clearInterval(timer);
			void controller.stop();
			viewer.current?.close();
		};
	}, []);
	useEffect(() => {
		if (!screen.stream && !screen.nativeUrl) {
			viewer.current?.close();
			viewer.current = null;
			delete window.lyraViewer;
			return;
		}
		const peer = snapshotRef.current?.peers.find(
			(p) => p.device.id === screen.peerId,
		)?.device;
		window.lyraViewer = {
			stream: screen.stream as unknown as MediaStream,
			nativeUrl: screen.nativeUrl,
			fail: (reason) => media.current!.nativeError(reason),
			name: peer?.name || "Screen",
			phone: peer?.platform === "android",
			stop: () => media.current!.stop(),
		};
		if (!viewer.current || viewer.current.closed) {
			const url = new URL(window.location.href);
			url.searchParams.set("viewer", "1");
			viewer.current = window.open(
				url.toString(),
				"lyra-screen",
				"width=440,height=760",
			);
		}
		const check = setInterval(() => {
			if (viewer.current?.closed) {
				viewer.current = null;
				void media.current?.stop();
			}
		}, 300);
		return () => clearInterval(check);
	}, [screen.stream, screen.nativeUrl]);
	const peers = snapshot?.peers ?? [];
	const connect = (device: Device) =>
		run(async () => {
			await command({ action: "pair", device });
			setPairing(false);
		});
	const send = () =>
		run(async () => {
			if (!selected) throw new Error("Select a device");
			for (const path of files)
				await command({ action: "send", peerId: selected, path });
			setFiles([]);
			setTab("transfers");
		});
	const composer = !!peers.length && (
		<section className="send-area">
			<div>
				<h2>Send files</h2>
				<p>
					{files.length
						? `${files.length} file${files.length === 1 ? "" : "s"} selected`
						: "Select a device, then choose your files."}
				</p>
			</div>
			<div className="actions">
				<select
					aria-label="Destination device"
					value={selected}
					onChange={(e) => setSelected(e.target.value)}
				>
					<option value="">Select device</option>
					{peers.map((p) => (
						<option key={p.device.id} value={p.device.id}>
							{p.device.name}
						</option>
					))}
				</select>
				<button
					onClick={() =>
						run(async () => setFiles(await window.lyra.chooseFiles()))
					}
				>
					Choose files
				</button>
				<button
					className="primary"
					disabled={!selected || !files.length || busy}
					onClick={send}
				>
					Send <Icon name="arrow" />
				</button>
			</div>
		</section>
	);

	return (
		<div className="app-shell">
			<Chrome />
			<aside>
				<div className="wordmark">
					<img className="logo-mark" alt="" src={logo} />
					Lyra
				</div>
				<nav>
					{["devices", "transfers", "settings"].map((t) => (
						<button
							key={t}
							className={tab === t ? "active" : ""}
							onClick={() => setTab(t)}
						>
							<Icon name={t} />
							{t[0].toUpperCase() + t.slice(1)}
						</button>
					))}
				</nav>
				<div className="local-device">
					<Icon name="monitor" />
					<span>{snapshot?.device.name || "Starting…"}</span>
				</div>
			</aside>
			<main>
				<header>
					<h1>{tab[0].toUpperCase() + tab.slice(1)}</h1>
					{tab === "devices" && (
						<button className="primary" onClick={() => setPairing(true)}>
							<Icon name="plus" />
							Add device
						</button>
					)}
				</header>
				{error && (
					<div className="error" role="alert">
						<span>{error}</span>
						<button onClick={() => setError("")}>Dismiss</button>
					</div>
				)}
				{(snapshot?.pairings ?? []).map((p) => (
					<section className="approval" key={p.id}>
						<div>
							<h2>
								{p.outbound
									? "Waiting for approval"
									: `Pair with ${p.device.name}?`}
							</h2>
							<p>Compare this code on both devices.</p>
							<strong className="verification">{p.code}</strong>
						</div>
						<div className="actions">
							{!p.outbound && (
								<button
									className="primary"
									onClick={() =>
										run(() => command({ action: "approvePair", id: p.id }))
									}
								>
									Codes match · Pair
								</button>
							)}
							<button
								onClick={() =>
									run(() => command({ action: "rejectPair", id: p.id }))
								}
							>
								Cancel
							</button>
						</div>
					</section>
				))}
				{screen.status !== "idle" && (
					<section className="screen-session">
						<div>
							<h2>
								{screen.status === "incoming"
									? "Screen request"
									: screen.status === "sharing"
										? "Sharing your screen"
										: screen.status === "viewing"
											? "Screen open in viewer"
											: screen.status === "error"
												? "Screen connection failed"
												: "Connecting screen…"}
							</h2>
							<p>
								{screen.error ||
									peers.find((p) => p.device.id === screen.peerId)?.device.name}
							</p>
						</div>
						<div className="actions">
							{screen.status === "incoming" ? (
								<>
									<button
										className="primary"
										onClick={() => run(() => media.current!.accept())}
									>
										Allow
									</button>
									<button onClick={() => run(() => media.current!.reject())}>
										Decline
									</button>
								</>
							) : (
								<>
									{screen.status === "viewing" && (
										<button onClick={() => viewer.current?.focus()}>
											Open viewer
										</button>
									)}
									<button onClick={() => run(() => media.current!.stop())}>
										Stop
									</button>
								</>
							)}
						</div>
					</section>
				)}
				{tab === "devices" && (
					<>
						<h2 className="section-label">Paired devices</h2>
						{!peers.length ? (
							<div className="empty">
								<Icon name="devices" />
								<h2>Connect your first device</h2>
								<p>Scan this computer’s code with Lyra on your phone.</p>
								<button onClick={() => setPairing(true)}>
									Show pairing code <Icon name="arrow" />
								</button>
							</div>
						) : (
							<div className="device-list">
								{peers.map((p) => (
									<article
										className={`device-row ${selected === p.device.id ? "selected" : ""}`}
										key={p.device.id}
									>
										<button
											className="device-select"
											onClick={() => setSelected(p.device.id)}
										>
											<span className="device-glyph">
												<Icon
													name={
														p.device.platform === "android"
															? "phone"
															: "monitor"
													}
												/>
											</span>
											<span>
												<strong>{p.device.name}</strong>
												<small>{p.online ? "Connected" : "Offline"}</small>
											</span>
										</button>
										<div className="actions">
											<button
												disabled={!p.online}
												onClick={() =>
													run(() => media.current!.share(p.device.id))
												}
											>
												Share screen
											</button>
											<button
												disabled={!p.online}
												onClick={() =>
													run(() => media.current!.view(p.device.id))
												}
											>
												View screen
											</button>
										</div>
									</article>
								))}
							</div>
						)}
						{composer}
						{(snapshot?.nearby ?? []).filter(
							(d) => !peers.some((p) => p.device.id === d.id),
						).length > 0 && (
							<>
								<h2 className="section-label">Nearby</h2>
								{snapshot?.nearby
									.filter((d) => !peers.some((p) => p.device.id === d.id))
									.map((d) => (
										<div className="setting-row" key={d.id}>
											<span>{d.name}</span>
											<button onClick={() => connect(d)}>Pair</button>
										</div>
									))}
							</>
						)}
					</>
				)}
				{tab === "transfers" && (
					<div className="transfer-list">
						{composer}
						{!snapshot?.transfers.length && (
							<div className="empty">
								<Icon name="transfers" />
								<h2>No transfers yet</h2>
							</div>
						)}
						{orderedTransfers(snapshot?.transfers ?? []).map((t) => (
							<article className="transfer-row" key={t.id}>
								<Icon name="file" />
								<div className="transfer-detail">
									<strong>{t.name}</strong>
									<p>
										{t.direction === "send" ? "Sent" : "Received"} ·{" "}
										{bytes(t.offset)} / {bytes(t.size)}
										{transferSpeed(t) ? ` · ${transferSpeed(t)}` : ""} ·{" "}
										{t.state === "finalizing" ? "Saving to Downloads" : t.state}
									</p>
									{!["complete", "cancelled"].includes(t.state) && (
										<progress value={t.offset} max={t.size || 1} />
									)}{" "}
									{t.error && <p className="danger-text">{t.error}</p>}
								</div>
								<div className="actions">
									{t.state === "offered" && (
										<button
											className="primary"
											onClick={() =>
												run(() =>
													command({ action: "acceptTransfer", id: t.id }),
												)
											}
										>
											Accept
										</button>
									)}
									{t.direction === "send" && t.state === "paused" && (
										<button
											onClick={() =>
												run(() => command({ action: "resume", id: t.id }))
											}
										>
											Resume
										</button>
									)}
									{!["complete", "cancelled"].includes(t.state) && (
										<button
											onClick={() =>
												run(() => command({ action: "cancel", id: t.id }))
											}
										>
											Cancel
										</button>
									)}
									{t.direction === "receive" && t.state === "complete" && (
										<button onClick={() => run(() => window.lyra.reveal(t.id))}>
											Show file
										</button>
									)}
								</div>
							</article>
						))}
					</div>
				)}
				{tab === "settings" && (
					<div className="settings-list">
						<div className="setting-row">
							<span>Version</span>
							<span>{releaseLabel}</span>
						</div>
						<h2 className="section-label">General</h2>
						<label className="setting-row">
							<span>Start at login</span>
							<input
								type="checkbox"
								checked={login}
								onChange={(e) => {
									setLogin(e.target.checked);
									run(() =>
										window.lyra.settings({ startAtLogin: e.target.checked }),
									);
								}}
							/>
						</label>
						<label className="setting-row">
							<span>Automatically accept files from paired devices</span>
							<input
								type="checkbox"
								checked={snapshot?.autoAccept ?? false}
								onChange={(e) =>
									run(() =>
										command({
											action: "setAutoAccept",
											enabled: e.target.checked,
										}),
									)
								}
							/>
						</label>
						<p className="settings-note">
							Files save to Downloads. Closing this window keeps transfers
							available.
						</p>
						<h2 className="section-label">Paired devices</h2>
						{peers.map((p) => (
							<div className="setting-row" key={p.device.id}>
								<span>{p.device.name}</span>
								<button
									className="danger-text"
									onClick={() => {
										if (confirm(`Remove ${p.device.name}?`))
											run(() =>
												command({ action: "unpair", peerId: p.device.id }),
											);
									}}
								>
									Remove
								</button>
							</div>
						))}
						<button
							className="disclosure"
							onClick={() => setAdvanced(!advanced)}
						>
							Advanced pairing {advanced ? "−" : "+"}
						</button>
						{advanced && (
							<>
								<div className="setting-row">
									<span>Pairing link</span>
									<button
										onClick={() =>
											run(() =>
												navigator.clipboard.writeText(snapshot?.invite || ""),
											)
										}
									>
										Copy link
									</button>
								</div>
								<div className="manual-pair">
									<input
										aria-label="Pairing link"
										placeholder="lyra://pair/…"
										value={invite}
										onChange={(e) => setInvite(e.target.value)}
									/>
									<button
										disabled={!invite}
										onClick={() =>
											run(async () => {
												await command({ action: "pair", invite });
												setInvite("");
											})
										}
									>
										Connect
									</button>
								</div>
							</>
						)}
					</div>
				)}
			</main>
			{pairing && (
				<div className="modal-backdrop" onClick={() => setPairing(false)}>
					<section
						className="pair-modal"
						role="dialog"
						aria-label="Pair a device"
						onClick={(e) => e.stopPropagation()}
					>
						<button
							className="modal-close"
							aria-label="Close pairing"
							onClick={() => setPairing(false)}
						>
							×
						</button>
						<h2>Scan to connect</h2>
						<p>Open Lyra on your phone and tap Scan.</p>
						{snapshot?.invite && <PairingQr value={snapshot.invite} />}
						<span className="qr-caption">{snapshot?.device.name}</span>
						<p className="fine">
							Compare the code on both devices before approving.
						</p>
					</section>
				</div>
			)}
		</div>
	);
}
createRoot(document.getElementById("root")!).render(
	new URLSearchParams(location.search).has("viewer") ? <Viewer /> : <App />,
);
