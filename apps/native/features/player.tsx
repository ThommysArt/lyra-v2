import {Text} from "./text";
import React, { useEffect, useRef, useState } from "react";
import {
	View,
	
	Modal,
	Pressable,
	StyleSheet,
	StatusBar,
	BackHandler,
} from "react-native";
import { RTCView } from "react-native-webrtc";
import * as Orientation from "expo-screen-orientation";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLyra } from "./lyra";
import { Button, Symbol, useTheme } from "./ui";
export function ScreenPlayer() {
	const { s, colors } = useTheme();

	const { screen, media, run, snapshot, fullscreen, setFullscreen } = useLyra();
	const [controls, setControls] = useState(true);
	const [paused, setPaused] = useState(false);
	const [fit, setFit] = useState(true);
	const [info, setInfo] = useState(false);
	const hide = useRef<ReturnType<typeof setTimeout> | null>(null);
	const dismissedLandscape = useRef(false);
	const insets = useSafeAreaInsets();
	const name =
		snapshot?.peers.find((p) => p.device.id === screen.peerId)?.device.name ||
		"Desktop";
	const exitFullscreen = () => {
		dismissedLandscape.current = true;
		setFullscreen(false);
	};
	const toggleControls = () => {
		setControls(true);
		if (hide.current) clearTimeout(hide.current);
		hide.current = setTimeout(() => setControls(false), 3500);
	};
	useEffect(() => {
		if (screen.stream) {
			setPaused(false);
			toggleControls();
		}
	}, [screen.stream]);
	useEffect(
		() => () => {
			if (hide.current) clearTimeout(hide.current);
		},
		[],
	);
	useEffect(() => {
		if (screen.status === "idle" || screen.status === "error")
			setFullscreen(false);
	}, [screen.status]);
	useEffect(() => {
		if (fullscreen) {
			void Orientation.lockAsync(Orientation.OrientationLock.LANDSCAPE);
			StatusBar.setHidden(true);
			toggleControls();
		} else {
			void Orientation.unlockAsync();
			StatusBar.setHidden(false);
		}
		return () => {
			void Orientation.unlockAsync();
			StatusBar.setHidden(false);
		};
	}, [fullscreen]);
	useEffect(() => {
		const listener = Orientation.addOrientationChangeListener((event) => {
			const orientation = event.orientationInfo.orientation;
			if (orientation === 1 || orientation === 2)
				dismissedLandscape.current = false;
			if (
				!fullscreen &&
				!dismissedLandscape.current &&
				orientation >= 3 &&
				screen.status === "viewing"
			)
				setFullscreen(true);
		});
		return () => Orientation.removeOrientationChangeListener(listener);
	}, [fullscreen, screen.status]);
	useEffect(() => {
		if (!fullscreen) return;
		const back = BackHandler.addEventListener("hardwareBackPress", () => {
			exitFullscreen();
			return true;
		});
		return () => back.remove();
	}, [fullscreen]);
	if (screen.status === "idle") return null;
	if (screen.status === "incoming") return null;
	if (screen.status !== "viewing" || !screen.stream)
		return (
			<View style={styles.notice}>
				<Text style={s.h2}>
					{screen.status === "sharing"
						? `Sharing your screen${screen.connection ? screen.connection === "usb" ? " via USB" : " via Wi-Fi / network" : ""}`
						: screen.status === "error"
							? "Screen connection failed"
							: "Connecting…"}
				</Text>
				<Text style={[s.body, { marginTop: 8 }]}>{screen.error || name}</Text>
				{screen.status === "sharing" && (
					<>
						<Button
							title="Stream details"
							onPress={() => setInfo(!info)}
							style={{ alignSelf: "flex-start", marginTop: 12 }}
						/>
						{info && (
							<Text selectable style={[s.small, { marginTop: 10 }]}>
								{screen.stats
									? `${screen.stats.width} × ${screen.stats.height} · ${Math.round(screen.stats.fps)} fps · ${(screen.stats.bitrate / 1e6).toFixed(1)} Mbps\n${screen.stats.codec || "Unknown codec"} · ${screen.stats.encoder || "Encoder not reported"}\nEncode ${screen.stats.encodeMs < 0 ? "not reported" : screen.stats.encodeMs.toFixed(1)} ms/frame · Limitation: ${screen.stats.limitation || "not reported"}\nQueue age ${screen.stats.queueAgeMs ?? "?"} ms · Dropped ${screen.stats.dropped ?? "?"} · Audio ${screen.stats.audio ? "on" : "off"}`
									: "Waiting for stream statistics…"}
							</Text>
						)}
					</>
				)}
				<Button
					title="Stop sharing"
					style={{ marginTop: 16, alignSelf: "flex-start" }}
					onPress={() => run(() => media.current!.stop())}
				/>
			</View>
		);
	const player = (full: boolean) => (
		<Pressable
			accessibilityLabel="Show player controls"
			onPress={toggleControls}
			style={full ? styles.full : styles.player}
		>
			{!paused && (
				<RTCView
					style={StyleSheet.absoluteFill}
					streamURL={screen.stream!.toURL!()}
					objectFit={fit ? "contain" : "cover"}
					zOrder={0}
				/>
			)}
			{paused && (
				<View style={styles.paused}>
					<Symbol name="pause" size={30} />
					<Text style={s.body}>View paused</Text>
				</View>
			)}
			{controls && (
				<View
					style={[
						styles.controls,
						{
							paddingHorizontal: full ? Math.max(insets.left, 20) : 16,
							paddingBottom: full ? Math.max(insets.bottom, 14) : 12,
						},
					]}
				>
					<View style={styles.top}>
						<Text style={styles.peer}>{name}</Text>
						<Pressable
							accessibilityLabel="Stream info"
							onPress={() => setInfo(!info)}
						>
							<Symbol name="info" size={19} />
						</Pressable>
					</View>
					<View style={styles.center}>
						<Pressable
							accessibilityRole="button"
							accessibilityLabel={paused ? "Resume view" : "Pause view"}
							onPress={() => {
								setPaused(!paused);
								toggleControls();
							}}
							style={styles.play}
						>
							<Symbol name={paused ? "play" : "pause"} size={26} />
						</Pressable>
					</View>
					<View style={styles.bottom}>
						<View style={styles.liveDot} />
						<Text style={styles.live}>LIVE</Text>
						<View style={{ flex: 1 }} />
						<Pressable
							accessibilityRole="button"
							accessibilityLabel="Fit screen"
							onPress={() => setFit(!fit)}
						>
							<Symbol name={fit ? "maximize" : "minimize"} size={20} />
						</Pressable>
						<Pressable
							accessibilityRole="button"
							accessibilityLabel={full ? "Exit fullscreen" : "Fullscreen"}
							onPress={() => {
								if (full) exitFullscreen();
								else {
									dismissedLandscape.current = false;
									setFullscreen(true);
								}
							}}
						>
							<Symbol name={full ? "minimize-2" : "maximize-2"} size={20} />
						</Pressable>
						<Pressable
							accessibilityRole="button"
							accessibilityLabel="Stop screen"
							onPress={() => run(() => media.current!.stop())}
						>
							<Symbol name="x" size={22} />
						</Pressable>
					</View>
					{info && (
						<Text style={styles.stats}>
							{screen.stats?.width || "—"} × {screen.stats?.height || "—"} ·{" "}
							{Math.round(screen.stats?.fps || 0)} fps ·{" "}
							{((screen.stats?.bitrate || 0) / 1e6).toFixed(1)} Mbps
							{` · ${screen.stats?.codec || "codec pending"}`}
						</Text>
					)}
				</View>
			)}
		</Pressable>
	);
	return (
		<View style={{ marginHorizontal: -24, marginBottom: 24 }}>
			{!fullscreen && player(false)}
			<View style={{ paddingHorizontal: 24, paddingTop: 16 }}>
				<Text style={s.h2}>{name}</Text>
				<Text style={[s.small, { marginTop: 5 }]}>Screen sharing</Text>
			</View>
			<Modal
				visible={fullscreen}
				animationType="fade"
				supportedOrientations={[
					"landscape",
					"landscape-left",
					"landscape-right",
					"portrait",
				]}
				onRequestClose={exitFullscreen}
			>
				{fullscreen && player(true)}
			</Modal>
		</View>
	);
}
const styles = StyleSheet.create({
	notice: {
		paddingVertical: 22,
		borderTopWidth: 1,
		borderBottomWidth: 1,
		borderColor: "#303030",
		marginBottom: 24,
	},
	player: { aspectRatio: 16 / 9, width: "100%", backgroundColor: "#000" },
	full: { flex: 1, backgroundColor: "#000" },
	controls: {
		position: "absolute",
		top: 0,
		left: 0,
		right: 0,
		bottom: 0,
		backgroundColor: "#0006",
		paddingTop: 14,
	},
	top: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
	},
	peer: { color: "#fff", fontSize: 13, fontWeight: "500" },
	center: { flex: 1, alignItems: "center", justifyContent: "center" },
	play: { padding: 12, borderRadius: 40, backgroundColor: "#0007" },
	bottom: { flexDirection: "row", alignItems: "center", gap: 22 },
	liveDot: { height: 5, width: 5, borderRadius: 3, backgroundColor: "#fff" },
	live: {
		color: "#fff",
		fontSize: 10,
		fontWeight: "600",
		letterSpacing: 1,
		marginLeft: -15,
	},
	paused: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10 },
	stats: { color: "#ddd", fontSize: 10, marginTop: 8 },
});
