import React, {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { AppState, Platform, Linking, Dimensions, PixelRatio } from "react-native";
import * as Crypto from "expo-crypto";

import {
	mediaDevices,
	RTCPeerConnection,
	RTCRtpSender,
} from "react-native-webrtc";
import Native from "../modules/lyra-engine";
import type { Snapshot, Command, Device } from "@lyra-v2/protocol";
import {
	ScreenController,
	type ScreenState,
	type Peer,
	type Stream,
	type Signal,
} from "@lyra-v2/protocol/screen";
export type SendItem = { url?:string; uri: string; name: string; kind?: import("@lyra-v2/protocol").ContentKind; size?: number };
type ContextValue = {
 composerVisible: boolean;
 closeComposer: () => void;
 shared: SendItem[];
 sendItems: (peerId: string, items: SendItem[], bundle?: boolean) => Promise<void>;
	snapshot?: Snapshot;
	running: boolean;
	error: string;
	setError: (v: string) => void;
	busy: boolean;
	selected: string;
	setSelected: (v: string) => void;
	invite: string;
	setInvite: (v: string) => void;
	screen: ScreenState;
	media: React.MutableRefObject<ScreenController | null>;
	command: (c: Command) => Promise<any>;
	run: (fn: () => Promise<unknown>) => void;
	start: () => Promise<void>;
	connect: (value: string | Device) => Promise<void>;
	sendFiles: (peerId?: string) => Promise<void>;
	fullscreen: boolean;
	setFullscreen: (v: boolean) => void;
};
const Lyra = createContext<ContextValue | null>(null);
export const useLyra = () => {
	const value = useContext(Lyra);
	if (!value) throw new Error("Lyra context missing");
	return value;
};
export function LyraProvider({ children }: { children: React.ReactNode }) {
	const [snapshot, setSnapshot] = useState<Snapshot>();
	const [running, setRunning] = useState(false);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [selected, setSelected] = useState("");
	const [invite, setInvite] = useState("");
	const [screen, setScreen] = useState<ScreenState>({ status: "idle" });
	const [shared, setShared] = useState<SendItem[]>([]);
	const [composerVisible, setComposerVisible] = useState(false);
 const [fullscreen, setFullscreen] = useState(false);
	const media = useRef<ScreenController | null>(null);
 const snapshotRef=useRef(snapshot);snapshotRef.current=snapshot;
	const command = useCallback(async (c: Command) => {
		const value = JSON.parse(await Native.commandAsync(JSON.stringify(c)));
		if (value.error) throw new Error(value.error);
		return value.result;
	}, []);
	const run = (fn: () => Promise<unknown>) => {
		setBusy(true);
		setError("");
		void fn()
			.catch((e) => setError(String(e.message || e)))
			.finally(() => setBusy(false));
	};
	const start = async () => {
		await Native.requestPermissionsAsync();
		if (Platform.OS === "android") await Native.requestNotificationsAsync();
		await Native.startAsync();
	};
	const connect = async (value: string | Device) => {
		await command(
			typeof value === "string"
				? { action: "pair", invite: value }
				: { action: "pair", device: value },
		);
		setInvite("");
	};
 const sendFiles = async (peerId?: string) => {
  if (peerId) setSelected(peerId);
  setComposerVisible(true);
 };
 const sendItems = async (peerId: string, items: SendItem[], bundle = false) => {
  const sources: SendItem[] = bundle ? [JSON.parse(await Native.stageBatchAsync(JSON.stringify(items)))] : items;
  for (const file of sources) {
   const result = JSON.parse(await Native.sendUriAsync(peerId,file.uri,file.name,file.kind ?? "file"));
   if (result.error) throw new Error(result.error);
   setShared(previous=>previous.filter(f=>bundle ? !items.some(i=>i.uri===f.uri) : f.uri!==file.uri));
  }
 };
	useEffect(() => {
		let live = true,
			fetching = false,
			last = 0,
			instance = "",
			previous = "",
			screenStatus: ScreenState["status"] = "idle";
		const controller = new ScreenController({
			nativeSender: {
				start: async (target, peerId, sessionId) => {
					const state: Snapshot = await command({ action: "dashboard" });
					const peer = state.peers.find(
						(p) => p.device.id === peerId && p.confirmed,
					)?.device;
					if (
						!peer ||
						peer.fingerprint !== target.fingerprint
					)
						throw new Error(
							"Screen destination does not match the paired device",
						);
					const resolved = await command({ action: "resolveScreenTarget", peerId, target });
					const options = JSON.parse(await Native.screenOptionsAsync("{}"));
					if (options.audio) await Native.requestScreenAudioAsync();
					await Native.startScreenAsync(
						JSON.stringify({ ...target, url: resolved.url, sessionId }),
					);
				},
				stop: (sessionId) => Native.stopScreenAsync(sessionId),
                feedback: (sessionId,feedback) => Native.screenFeedbackAsync(JSON.stringify({sessionId,...feedback})),
			},
			id: () => Crypto.randomUUID(),
            autoApprove: id => snapshotRef.current?.peers.some(p=>p.confirmed&&p.device.id===id&&p.autoApproveScreen===true)===true,
			makePeer: () =>
				new RTCPeerConnection({ iceServers: [] }) as unknown as Peer,
			prepareVideoSender: (peer) => {
				const codecs = RTCRtpSender.getCapabilities("video").codecs;
				const h264 = codecs.filter(
					(c) => c.mimeType.toLowerCase() === "video/h264",
				);
				if (!h264.length) return;
				const preferred = [
					...h264,
					...codecs.filter((c) => c.mimeType.toLowerCase() !== "video/h264"),
				];
				for (const transceiver of (
					peer as unknown as RTCPeerConnection
				).getTransceivers()) {
					if (transceiver.sender.track?.kind === "video")
						transceiver.setCodecPreferences(preferred);
				}
			},
			capture: async () =>
				(await mediaDevices.getDisplayMedia({
					android: {
						resolutionScale: Math.min(
							1,
							1920 /
								(Math.max(
									Dimensions.get("screen").width,
									Dimensions.get("screen").height,
								) *
									PixelRatio.get()),
						),
					},
				} as any)) as unknown as Stream,
			send: (peerId, message) => command({ action: "signal", peerId, message }),
			update: (s) => {
				screenStatus = s.status;
                if(s.status==="idle"&&s.error)setError(s.error);
				if (live) setScreen(s);
			},
		});
		media.current = controller;
		const readDashboard = () => command({ action: "dashboard", instance, afterEvent: last }) as
			Promise<Omit<Snapshot, "transfers"> & { instance: string }>;
		const applyEvents = async (s: Awaited<ReturnType<typeof readDashboard>>) => {
			if (s.instance !== instance) last = 0;
			instance = s.instance;
			for (const event of s.events) {
				last = event.seq;
				if (event.kind === "signal")
					await controller.receive(
						event.data.peerId as string,
						event.data.message as unknown as Signal,
					);
				if(event.kind === "unpaired") { void controller.peerRevoked(String(event.data.peerId)); if(event.data.remote!==false)setError("The other device removed this pairing."); }
                    if(event.kind === "pairRejected") setError("The other device declined pairing.");
                    if (event.kind === "transferError")
					setError(String(event.data.error));
			}
		};
		const refresh = async () => {
			if (fetching) return;
			fetching = true;
			try {
				const dashboard = await readDashboard();
				if (!live) return;
				const { instance: _, events: _events, ...fields } = dashboard;
				const key = JSON.stringify(fields);
				if (key !== previous) {
					previous = key;
					const s = { ...fields, transfers: [], events: [] };
					snapshotRef.current = s;
					setSnapshot(s);
				}
				setRunning(true);
				await applyEvents(dashboard);
				if (screenStatus !== "idle") {
					const capture = JSON.parse(await Native.screenStatusAsync());
					// A stop signal can arrive before the socket reports an error.
					if (capture.error) await applyEvents(await readDashboard());
					await controller.nativeStatus(capture);
				}
				if (AppState.currentState !== "background") {
					const files = JSON.parse(await Native.takeSharedFilesAsync());
					if (files.length) {setShared((v) => [...v, ...files]);setComposerVisible(true);}
				}
			} catch {
				if (live) setRunning(false);
			} finally {
				fetching = false;
			}
		};
		const initial = (url: string | null) => {
			if (url?.startsWith("lyra://pair/")) setInvite(url);
		};
		void Linking.getInitialURL().then(initial);
		const urls = Linking.addEventListener("url", (e) => initial(e.url));
		const active = AppState.addEventListener("change", (s) => {
			if (s === "active") void refresh();
		});
		void refresh();
		const timer = setInterval(() => { if (AppState.currentState === "active" || screenStatus !== "idle") void refresh(); }, 500);
		return () => {
			live = false;
			clearInterval(timer);
			urls.remove();
			active.remove();
			void controller.stop();
		};
	}, []);
	return (
		<Lyra.Provider
			value={{
				composerVisible, closeComposer: () => setComposerVisible(false), shared, sendItems,
				snapshot,
				running,
				error,
				setError,
				busy,
				selected,
				setSelected,
				invite,
				setInvite,
				screen,
				media,
				command,
				run,
				start,
				connect,
				sendFiles,
				fullscreen,
				setFullscreen,
			}}
		>
			{children}
		</Lyra.Provider>
	);
}
