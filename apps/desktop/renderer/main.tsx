import { ScreenConnection } from "./components/ScreenConnection";
import { PlaybackPanel } from "./components/Playback";
import {AirPlay, type AirPlayRequest} from "./components/AirPlay";
import {Button as ShadcnButton} from "./components/ui/button";
import {Select,SelectTrigger,SelectValue,SelectContent,SelectItem} from "./components/ui/select";
import {Dialog,DialogContent,DialogHeader,DialogTitle} from "./components/ui/dialog";
import {Textarea} from "./components/ui/textarea";
import {Input} from "./components/ui/input";
import {Switch} from "./components/ui/switch";
import {Progress} from "./components/ui/progress";
import React, { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
	bytes,
	transferSpeed,
	transferChannels,
	type Snapshot,
	type TransferHistory,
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
import { PairDeviceDialog } from "./components/PairDeviceDialog";
import logo from "../../../assets/brand/lyra.svg";
import "./style.css";
const PlaybackViewer = lazy(() => import("./components/PlaybackViewer"));
const AirPlayViewer = lazy(() => import("./components/AirPlayViewer").then(({ AirPlayViewer }) => ({ default: AirPlayViewer })));
const Viewer = lazy(() => import("./components/Viewer").then(({ Viewer }) => ({ default: Viewer })));
type SelectedContent={path:string;name:string;size:number;kind:string};
declare global {
	interface Window {
		lyra: {
   usb: (value:Record<string,unknown>)=>Promise<any>;
   playback: (cmd:Command)=>Promise<any>;
   onPresentation: (callback:(fullscreen:boolean)=>void)=>()=>void;
   airplay: (value:AirPlayRequest)=>Promise<any>;
   airplayReceiver:(value:{cmd:string})=>Promise<any>;
			command: (cmd: Command) => Promise<any>;
			chooseFiles: () => Promise<string[]>;
   pickContent: (kind:string)=>Promise<SelectedContent[]>;
   stageText: (text:string)=>Promise<SelectedContent>;
   pasteContent: ()=>Promise<{text:string;files:SelectedContent[]}>;
   readText: (id:string)=>Promise<string>;
   copyText: (text:string)=>Promise<void>;
            chooseFolder: () => Promise<string|null>;
			reveal: (id: string) => Promise<void>;
			settings: (value?: unknown) => Promise<{ startAtLogin: boolean }>;
			takeSharedFiles: () => Promise<string[]>;
			onSharedFiles: (callback: () => void) => () => void;
			chromeInfo: () => Promise<{
				side: string;
				platform: string;
				maximized: boolean; fullscreen: boolean;
				label: string;
			}>;
			windowAction: (action: string) => Promise<void>;
			viewerSize: (value: {
				width: number;
				height: number;
				phone: boolean;
				insetX?: number;
				insetY?: number;
			}) => Promise<void>;
		};
		lyraViewer?: {
			stream?: MediaStream;
			nativeUrl?: string;
			feedback: (value:NonNullable<Signal["feedback"]>)=>Promise<void>;
            fail: (reason: string) => Promise<void>;
			name: string;
			phone: boolean;
			stop: () => Promise<void>;
		};
	}
}
function UiButton(props:React.ComponentProps<typeof ShadcnButton>){return <ShadcnButton variant="outline" size="sm" {...props}/>;}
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
const appearance=matchMedia("(prefers-color-scheme: dark)");
const syncAppearance=()=>document.documentElement.classList.toggle("dark",appearance.matches);syncAppearance();appearance.addEventListener("change",syncAppearance);
function App() {
	const [snapshot, setSnapshot] = useState<Snapshot>();
	const [error, setError] = useState("");
	const [selected, setSelected] = useState("");
	const [bundle,setBundle]=useState(false);
	const [files, setFiles] = useState<string[]>([]);
 const [fileInfo,setFileInfo]=useState<Record<string,SelectedContent>>({});
 const [textDraft,setTextDraft]=useState("");
 const [editingText,setEditingText]=useState(false);
 const [receivedText,setReceivedText]=useState<string|null>(null);
 const addItems=(items:SelectedContent[])=>{setFiles(prev=>[...new Set([...prev,...items.map(f=>f.path)])]);setFileInfo(prev=>({...prev,...Object.fromEntries(items.map(f=>[f.path,f]))}));};
	const [screen, setScreen] = useState<ScreenState>({ status: "idle" });
	const [tab, setTab] = useState("devices");
	const [history, setHistory] = useState<TransferHistory>();
	const [historyLimit, setHistoryLimit] = useState(40);
	const historyCursor = useRef<Pick<TransferHistory, "instance" | "revision"> & { limit: number }>(undefined);
	const loadMoreHistory = useRef<HTMLButtonElement>(null);
	const transfers = history?.transfers ?? [];
	useEffect(() => {
		if (tab !== "transfers") return;
		let live = true;
		let timer: ReturnType<typeof setTimeout>;
		const refresh = async () => {
			try {
				if (document.hidden) return;
				const cursor = historyCursor.current;
				const next: TransferHistory | null = await window.lyra.command({
					action: "transferHistory", limit: historyLimit,
					instance: cursor?.instance,
					revision: cursor?.limit === historyLimit ? cursor.revision : undefined,
				});
				if (live && next) {
					historyCursor.current = { instance: next.instance, revision: next.revision, limit: historyLimit };
					setHistory(next);
				}
			} catch (e) {
				if (live) setError(String(e));
			} finally {
				if (live) timer = setTimeout(refresh, 500);
			}
		};
		void refresh();
		return () => { live = false; clearTimeout(timer); };
	}, [tab, historyLimit]);
	const hasMoreHistory = history !== undefined && transfers.length < history.total;
	useEffect(() => {
		const button = loadMoreHistory.current;
		if (!button || tab !== "transfers") return;
		const observer = new IntersectionObserver(([entry]) => {
			if (entry.isIntersecting) setHistoryLimit((limit) => Math.max(limit, transfers.length + 40));
		});
		observer.observe(button);
		return () => observer.disconnect();
	}, [hasMoreHistory, tab, transfers.length]);
	const [pairing, setPairing] = useState(false);
	const [login, setLogin] = useState(false);
	const [releaseLabel, setReleaseLabel] = useState("");
	useEffect(() => {
		void window.lyra.chromeInfo().then((info) => setReleaseLabel(info.label));
	}, []);
	const [busy, setBusy] = useState(false);
 const [screenSetup, setScreenSetup] = useState<{peerId: string; mode: "share" | "view"} | null>(null);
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
            autoApprove: id => snapshotRef.current?.peers.some(p=>p.confirmed&&p.device.id===id&&p.autoApproveScreen===true)===true,
			makePeer: () =>
				new RTCPeerConnection({ iceServers: [] }) as unknown as Peer,
			capture: async () => {
				const stream = await navigator.mediaDevices.getDisplayMedia({
					video: {
						width: { ideal: 1920 },
						height: { ideal: 1080 },
						frameRate: { ideal: 30, max: 30 },
					},
					audio: true,
				});
				for (const track of stream.getVideoTracks())
					track.contentHint = "detail";
				return stream as unknown as Stream;
			},
			send: (peerId, message) => command({ action: "signal", peerId, message }),
			update: (s)=>{setScreen(s);if(s.status==="incoming")setScreenSetup(null);if(s.status==="idle"&&s.error)setError(s.error);},
		});
		media.current = controller;
		let live = true,
			fetching = false,
			refreshPending = false,
			last = 0,
			instance = "",
			previous = "";
		const refresh = async () => {
			if (fetching) {
				refreshPending = true;
				return;
			}
			fetching = true;
			try {
				const { instance: current, events, ...fields }: Omit<Snapshot, "transfers"> & { instance: string } =
					await command({ action: "dashboard", instance, afterEvent: last });
				if (!live) return;
				if (current !== instance) last = 0;
				instance = current;
				const key = JSON.stringify(fields);
				if (key !== previous) {
					previous = key;
					const s = { ...fields, transfers: [], events: [] };
					snapshotRef.current = s;
					setSnapshot(s);
				}
				for (const event of events) {
					last = event.seq;
					if(event.kind === "screenFeedback") await controller.feedback(event.data as NonNullable<Signal["feedback"]>);
                    if (event.kind === "signal")
						await controller.receive(
							event.data.peerId as string,
							event.data.message as unknown as Signal,
						);
					if(event.kind === "unpaired") { void media.current?.peerRevoked(String(event.data.peerId)); if(event.data.remote!==false)setError("The other device removed this pairing."); }
                    if(event.kind === "pairRejected") setError("The other device declined pairing.");
                    if (event.kind === "transferError")
						setError(String(event.data.error));
				}
			} catch (e) {
				if (live) setError(String(e));
			} finally {
				fetching = false;
				if (live && refreshPending) {
					refreshPending = false;
					void refresh();
				}
			}
		};
		const takeSharedFiles = async () => {
			try {
				const shared = await window.lyra.takeSharedFiles();
				if (live && shared.length) {
					setFiles((files) => [...new Set([...files, ...shared])]);
					setTab("devices");
				}
			} catch (e) {
				if (live) setError(String(e));
			}
		};
		const dropError = () => setError("Drop local files only. Use Folder to send a directory.");
		window.addEventListener("lyra-drop-error", dropError);
		const stopWatchingFiles = window.lyra.onSharedFiles(takeSharedFiles);
		void takeSharedFiles();
		void window.lyra.settings().then((s) => setLogin(s.startAtLogin));
		void refresh();
		// Hidden windows still handle signaling through the main process watcher.
		const refreshVisible = () => { if (!document.hidden) void refresh(); };
		window.addEventListener("lyra-state-changed", refresh);
		document.addEventListener("visibilitychange", refreshVisible);
		const timer = setInterval(refreshVisible, 500);
		return () => {
			live = false;
			window.removeEventListener("lyra-state-changed", refresh);
			document.removeEventListener("visibilitychange", refreshVisible);
			clearInterval(timer);
			stopWatchingFiles();
			window.removeEventListener("lyra-drop-error", dropError);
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
            feedback: value => media.current!.feedback(value),
			name: `${peer?.name || "Screen"}${screen.connection ? screen.connection === "usb" ? " · USB" : " · Wi-Fi / network" : ""}`,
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
 const send = () => run(async () => {
  if(!selected)throw new Error("Select a device");
  let pending=files;
  if(textDraft.length){const item=await window.lyra.stageText(textDraft);addItems([item]);pending=[...pending,item.path];setTextDraft("");}
  if(bundle && pending.length>1){
   await command({action:"sendBatch",peerId:selected,paths:pending});
   setFiles(v=>v.filter(f=>!pending.includes(f)));
   setBundle(false);
  }else for(const path of pending){await command({action:"send",peerId:selected,path});setFiles(v=>v.filter(f=>f!==path));}
  setEditingText(false);setTab("transfers");
 });
 const composer=(!!peers.length || !!files.length)&&<section className="send-area">
  <div className="selection-composer">
   <h2>New transfer</h2>
   <p>{peers.some(p=>p.confirmed) ? "Drop files here, then choose a device and press Send." : "Pair a device to send these files."}</p>
   <div className="actions">
    {(["file","media","folder","app"] as const).map(kind=><UiButton key={kind} disabled={busy} onClick={()=>run(async()=>addItems(await window.lyra.pickContent(kind)))}>{kind==="file"?"Choose files":kind==="app"?"App package":kind[0].toUpperCase()+kind.slice(1)}</UiButton>)}
    <UiButton disabled={busy} onClick={()=>run(async()=>{const clip=await window.lyra.pasteContent();addItems(clip.files);if(clip.text){setTextDraft(v=>v?v+"\n"+clip.text:clip.text);setEditingText(true)}else if(!clip.files.length)throw new Error("The clipboard is empty");})}>Paste</UiButton>
    <UiButton disabled={busy} onClick={()=>setEditingText(v=>!v)}>Text</UiButton>
   </div>
   {editingText&&<Textarea aria-label="Text to send" placeholder="Write or paste text…" value={textDraft} onChange={e=>setTextDraft(e.target.value)} rows={4} disabled={busy}/>}
   {files.map(path=><div key={path} className="selection-row"><span>{fileInfo[path]?.name??path.split(/[\\/]/).at(-1)}{fileInfo[path]?.size!==undefined&&<small> · {bytes(fileInfo[path].size)}</small>}</span><UiButton size="xs" disabled={busy} onClick={()=>setFiles(v=>v.filter(f=>f!==path))}>Remove</UiButton></div>)}
   {files.length>1&&<label className="setting-row"><span>Send {files.length} files as one ZIP <small>Uses temporary space for a copy</small></span><Switch aria-label="Send as one ZIP" disabled={busy} checked={bundle} onCheckedChange={setBundle}/></label>}
   {files.some(f=>fileInfo[f]?.kind==="folder")&&<p>Folders are sent as ZIP archives.</p>}
  </div>
  <div className="actions">
   <Select value={selected||null} onValueChange={value=>setSelected(value||"")}><SelectTrigger size="sm" aria-label="Destination device"><SelectValue placeholder="Select device">{peers.find(p=>p.device.id===selected)?.device.name}</SelectValue></SelectTrigger><SelectContent>{peers.filter(p=>p.confirmed).map(p=><SelectItem key={p.device.id} value={p.device.id}>{p.device.name}</SelectItem>)}</SelectContent></Select>
   <UiButton variant="default" disabled={!selected||(!files.length&&!textDraft.length)||busy} onClick={send}>Send <Icon name="arrow"/></UiButton>
  </div>
 </section>;

	return (
		<div className="app-shell">
			<div className="drop-target">Drop files to add to your transfer</div>
			<Chrome />
   <Dialog open={receivedText!==null} onOpenChange={open=>{if(!open)setReceivedText(null)}}><DialogContent><DialogHeader><DialogTitle>Received text</DialogTitle></DialogHeader><Textarea aria-label="Received text" value={receivedText??""} readOnly rows={10}/><UiButton onClick={()=>run(()=>window.lyra.copyText(receivedText??""))}>Copy text</UiButton></DialogContent></Dialog>
			<aside>
				<div className="wordmark">
					<img className="logo-mark" alt="" src={logo} />
					Lyra
				</div>
				<nav>
					{["devices", "transfers", "settings"].map((t) => (
						<UiButton
							key={t}
							className={tab === t ? "active" : ""}
							onClick={() => setTab(t)}
						>
							<Icon name={t} />
							{t[0].toUpperCase() + t.slice(1)}
						</UiButton>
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
						<UiButton className="primary" variant="default" onClick={() => setPairing(true)}>
							<Icon name="plus" />
							Add device
						</UiButton>
					)}
				</header>
				{error && (
					<div className="error" role="alert">
						<span>{error}</span>
						<UiButton variant="outline" onClick={() => setError("")}>Dismiss</UiButton>
					</div>
				)}
				{(snapshot?.pairings ?? []).filter(p=>!p.approved||p.outbound).map((p) => (
					<section className="approval" key={p.id}>
						<div>
							<h2>
								{p.outbound
									? p.approved ? "Pairing…" : "Waiting for approval"
									: `Pair with ${p.device.name}?`}
							</h2>
							{!p.approved && <><p>Compare this code on both devices.</p><strong className="verification">{p.code}</strong></>}
						</div>
						<div className="actions">
							{!p.outbound && (
								<UiButton
									className="primary" variant="default"
									onClick={() =>
										run(() => command({ action: "approvePair", id: p.id }))
									}
								>
									Codes match · Pair
								</UiButton>
							)}
							<UiButton
								onClick={() =>
									run(() => command({ action: "rejectPair", id: p.id }))
								}
							>
								Cancel
							</UiButton>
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
 {screen.connection && <small>{screen.connection === "usb" ? "USB cable" : "Wi-Fi / network"}</small>}
							<p>
								{screen.error ||
									peers.find((p) => p.device.id === screen.peerId)?.device.name}
							</p>
						</div>
						<div className="actions">
							{screen.status === "incoming" ? (
								<>
									<UiButton
										className="primary" variant="default"
										onClick={() => run(() => media.current!.accept())}
									>
										Allow
									</UiButton>
									<UiButton variant="outline" onClick={() => run(() => media.current!.reject())}>
										Decline
									</UiButton>
								</>
							) : (
								<>
									{screen.status === "viewing" && (
										<UiButton variant="outline" onClick={() => viewer.current?.focus()}>
											Open viewer
										</UiButton>
									)}
									<UiButton variant="outline" onClick={() => run(() => media.current!.stop())}>
										Stop
									</UiButton>
								</>
							)}
						</div>
					</section>
				)}
				{tab === "devices" && (
					<>
						<h2 className="section-label">Paired devices</h2><p className="settings-note">Your endpoints: {[snapshot?.device.address, ...(snapshot?.device.endpoints ?? [])].filter((a, i, all) => a && all.indexOf(a) === i).join(", ")}</p>
						{!peers.length ? (
							<div className="empty">
								<Icon name="devices" />
								<h2>Connect your first device</h2>
								<p>Request access to a nearby computer or exchange pairing links.</p>
								<UiButton variant="outline" onClick={() => setPairing(true)}>
									Connect a device <Icon name="arrow" />
								</UiButton>
							</div>
						) : (
							<div className="device-list">
								{peers.map((p) => (
									<article
										className={`device-row ${selected === p.device.id ? "selected" : ""}`}
										key={p.device.id}
									>
										<UiButton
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
										</UiButton>
										<div className="actions">
											<UiButton
												onClick={() => setScreenSetup({peerId:p.device.id, mode:"share"})}
											>
												Share screen
											</UiButton>
											<UiButton
												onClick={() => setScreenSetup({peerId:p.device.id, mode:"view"})}
											>
												View screen
											</UiButton>
										</div>
									</article>
								))}
							</div>
						)}
						{composer}
      <PlaybackPanel snapshot={snapshot} selected={selected} run={run}/>
      <>{screenSetup && snapshot && <ScreenConnection snapshot={snapshot} peerId={screenSetup.peerId} mode={screenSetup.mode} close={() => setScreenSetup(null)} run={run} start={connection => screenSetup.mode === "view" ? media.current!.view(screenSetup.peerId, connection) : media.current!.share(screenSetup.peerId, connection)}/>}</>
      <AirPlay />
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
											<UiButton variant="outline" disabled={busy} onClick={() => connect(d)}>Request access</UiButton>
										</div>
									))}
							</>
						)}
					</>
				)}
				{tab === "transfers" && (
					<div className="transfer-list">
						{composer}
      <PlaybackPanel snapshot={snapshot} selected={selected} run={run}/>
      <>{screenSetup && snapshot && <ScreenConnection snapshot={snapshot} peerId={screenSetup.peerId} mode={screenSetup.mode} close={() => setScreenSetup(null)} run={run} start={connection => screenSetup.mode === "view" ? media.current!.view(screenSetup.peerId, connection) : media.current!.share(screenSetup.peerId, connection)}/>}</>
      <AirPlay />
						{history && !transfers.length && (
							<div className="empty">
								<Icon name="transfers" />
								<h2>No transfers yet</h2>
							</div>
						)}
						{transfers.map((t) => (
							<article className="transfer-row" key={t.id}>
								<Icon name="file" />
								<div className="transfer-detail">
									<strong>{t.name}</strong>
									<p>
										{t.direction === "send" ? "Sent" : "Received"} ·{" "}
										{bytes(t.offset)} / {bytes(t.size)}
										{t.channel && ` · ${transferChannels[t.channel]}`}{transferSpeed(t) ? ` · ${transferSpeed(t)}` : ""} ·{" "}
										{t.state === "waiting" ? "Waiting for device" : t.state === "finalizing" ? "Saving to Downloads" : t.state}
									</p>
									{!["complete", "cancelled"].includes(t.state) && (
										<Progress value={100*t.offset/(t.size||1)} />
									)}{" "}
									{t.error && <p className="danger-text">{t.error}</p>}
								</div>
								<div className="actions">
									{t.state === "offered" && (
										<UiButton
											className="primary" variant="default"
											onClick={() =>
												run(() =>
													command({ action: "acceptTransfer", id: t.id }),
												)
											}
										>
											Accept
										</UiButton>
									)}
									{t.state==="waiting" && <UiButton onClick={()=>run(()=>command({action:"retryNow"}))}>Retry now</UiButton>}
                                    {t.direction === "send" && t.state === "paused" && (
										<UiButton
											onClick={() =>
												run(() => command({ action: "resume", id: t.id }))
											}
										>
											Resume
										</UiButton>
									)}
									{!["complete", "cancelled"].includes(t.state) && (
										<UiButton
											onClick={() =>
												run(() => command({ action: "cancel", id: t.id }))
											}
										>
											Cancel
										</UiButton>
									)}
									{t.direction === "receive" && t.state === "complete" && t.kind === "text" && <UiButton onClick={()=>run(async()=>setReceivedText(await window.lyra.readText(t.id)))}>View text</UiButton>}
         {t.direction === "receive" && t.state === "complete" && (
										<UiButton variant="outline" onClick={() => run(() => window.lyra.reveal(t.id))}>
											Show file
										</UiButton>
									)}
								</div>
							</article>
						))}
						{hasMoreHistory && (
							<UiButton
								ref={loadMoreHistory}
								onClick={() => setHistoryLimit((limit) => Math.max(limit, transfers.length + 40))}
							>
								Load more
							</UiButton>
						)}
					</div>
				)}
				{tab === "settings" && (
					<div className="settings-list">
                        <label className="setting-row"><span>Connect Tailscale when needed<p className="settings-note">For transfers to allowed devices only. Connects your current VPN profile for the whole computer and leaves it connected.</p></span><Switch aria-label="Connect Tailscale when needed" checked={snapshot?.autoTailscale??false} onCheckedChange={enabled=>run(()=>command({action:"setAutoTailscale",enabled}))}/></label>
						<div className="setting-row">
							<span>Version</span>
							<span>{releaseLabel}</span>
						</div>
						<h2 className="section-label">General</h2>
						<label className="setting-row">
							<span>Start at login</span>
							<Switch checked={login} onCheckedChange={(checked) => {
									setLogin(checked);
									run(() =>
										window.lyra.settings({ startAtLogin: checked }),
									);
								}} />
						</label>
						<label className="setting-row">
							<span>Automatically accept files from paired devices</span>
							<Switch checked={snapshot?.autoAccept ?? false} onCheckedChange={(checked) =>
									run(() =>
										command({
											action: "setAutoAccept",
											enabled: checked,
										}),
									)
								} />
						</label><div className="settings-row"><div><h3>Received files</h3><p>{snapshot?.downloads}</p></div><UiButton variant="outline" onClick={()=>run(async()=>{await window.lyra.chooseFolder();})}>Choose folder</UiButton></div>
						<p className="settings-note">
							Closing this window keeps transfers
							available.
						</p>
						<h2 className="section-label">Paired devices</h2><p className="settings-note">Your endpoints: {[snapshot?.device.address, ...(snapshot?.device.endpoints ?? [])].filter((a, i, all) => a && all.indexOf(a) === i).join(", ")}</p>
						{peers.map((p) => (
							<div className="setting-row" key={p.device.id}>
								<div style={{flex: 1}}><span>{p.device.name}</span><label className="setting-row"><span>Automatically approve screen sharing</span><Switch aria-label={`Automatically approve screen sharing for ${p.device.name}`} checked={p.autoApproveScreen===true} onCheckedChange={enabled=>run(()=>command({action:"setScreenApproval",peerId:p.device.id,enabled}))}/></label><FileShareSettings peer={p} change={(enabled) => run(() => command({action:"setFileAccess",peerId:p.device.id,enabled}))} /><PeerNetworkSettings peer={p} save={(value) => run(async () => { await media.current?.peerRevoked(p.device.id); await command(value); })} /></div>
								<UiButton
									className="danger-text"
									onClick={() => {
										if (confirm(`Remove ${p.device.name}?`))
											run(() =>
												command({ action: "unpair", peerId: p.device.id }),
											);
									}}
								>
									Remove
								</UiButton>
							</div>
						))}
						<UiButton onClick={() => setPairing(true)}>Add device</UiButton>
					</div>
				)}
			</main>
            <PairDeviceDialog open={pairing} onOpenChange={setPairing} snapshot={snapshot} command={command} />
		</div>
	);
}
document.documentElement.dataset.viewer=String(new URLSearchParams(location.search).has("viewer"));
createRoot(document.getElementById("root")!).render(
	<Suspense fallback={null}>
		{new URLSearchParams(location.search).has("playback") ? <PlaybackViewer /> : new URLSearchParams(location.search).has("airplay") ? <AirPlayViewer /> : new URLSearchParams(location.search).has("viewer") ? <Viewer /> : <App />}
	</Suspense>,
);

function PeerNetworkSettings({peer, save}: {peer: Snapshot["peers"][number]; save: (value: Command) => void}) {
 const [address, setAddress] = useState(peer.network?.endpoints.join(", ") ?? "");
 const update = (allowTailscale: boolean) => save({action: "setPeerNetwork", peerId: peer.device.id, allowTailscale, endpoints: address.split(",").map(a => a.trim()).filter(Boolean)});
 return <div style={{display: "grid", gap: 6, marginTop: 6}}>
  <label className="setting-row"><span>{peer.network?.allowTailscale ? "Local first, Tailscale fallback" : "Local only (default)"}</span><Switch aria-label={`Allow Tailscale for ${peer.device.name}`} checked={peer.network?.allowTailscale ?? false} onCheckedChange={update} /></label>
  <div style={{display: "flex", gap: 6}}><Input aria-label={`Alternate endpoints for ${peer.device.name}`} placeholder="https://100.x.x.x:port" value={address} onChange={e => setAddress(e.target.value)} /><UiButton variant="outline" onClick={() => update(peer.network?.allowTailscale ?? false)}>Save addresses</UiButton></div>
  <p className="settings-note">Use HTTPS IP addresses from the other device's Settings, separated by commas. Enable Tailscale on both paired devices. Screen video also needs a working media route.</p>
 </div>;
}

function FileShareSettings({ peer, change }: { peer: Snapshot["peers"][number]; change: (enabled: boolean) => void }) {
 if (!peer.confirmed) return null;
 return <label className="setting-row">
  <span>Allow read-only file browsing</span>
  <Switch aria-label={`Allow file browsing for ${peer.device.name}`} checked={peer.filesAccess ?? true} onCheckedChange={change} />
 </label>;
}
